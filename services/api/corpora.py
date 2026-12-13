import json
import math
import shutil
import time
import uuid
from pathlib import Path, PurePath
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, File, Form, Query, Request, UploadFile
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictFloat,
    StrictInt,
    TypeAdapter,
    ValidationError,
)
from sqlalchemy import Text, and_, cast, func, literal_column, or_, select, update

from engine.methods import FIELD_LABELS
from engine.nlp import (
    SEGMENTATIONS,
    SUPPORTED,
    ZH_SCRIPTS,
    lang_code,
    unsupported_message,
)
from engine.parsers.table import number_or_text
from services.api import metadata
from services.api.access import (
    WRITE,
    Paging,
    human_only,
    load_corpus,
    require_project,
    token_project,
)
from services.api.audit import record
from services.api.auth import CurrentUser, Db
from services.api.errors import ApiError, forbidden, not_found
from services.api.jobs import (
    ACTIVE,
    corpus_tokens,
    enqueue,
    has_active_job,
    live_index,
    retry_job,
)
from services.api.metadata import metadata_fields
from services.api.models import (
    AlignmentAnnotation,
    Annotation,
    AnnotationLayer,
    Corpus,
    Document,
    Excerpt,
    Job,
    NoteRef,
    RelationAnnotation,
    Sentence,
    SentenceAlignment,
    SpanAnnotation,
    Subcorpus,
    Token,
)
from services.api.storage import corpus_dir, upload_dir
from services.api.views import corpus_view, document_view, job_view

router = APIRouter(prefix="/api")

FORMATS = {
    ".txt",
    ".docx",
    ".pdf",
    ".csv",
    ".tsv",
    ".xlsx",
    ".jsonl",
    ".conllu",
    ".tmx",
}
TABLES = {".csv", ".tsv", ".xlsx", ".jsonl"}  # files with a field mapping
WHITESPACE_FORMATS = {".txt", ".docx", ".pdf", *TABLES}
SEGMENTATION_UNSUPPORTED_MSG = "保留原分词只用于中文的 TXT、DOCX、PDF 与表格文件"
MAX_UPLOAD = 500 * 1024 * 1024
# the web client sends at most this much of a CSV / TSV / JSONL for preview; an XLSX (zip) is sent whole
PREVIEW_BYTES = 256 * 1024
XLSX_PREVIEW_MAX = 50 * 1024 * 1024
AUTO = "auto"  # upload/corpus language: detected per document from its text


class TableMapping(BaseModel):
    """CSV/TSV/XLSX columns or JSONL fields for one upload batch; see engine/parsers/table.py."""

    text: list[str] = Field(min_length=1, max_length=2)
    title: str | None = None
    language: str | None = None
    metadata: list[str] | None = None  # None = every other column
    sheet: str | None = Field(default=None, max_length=200)  # XLSX; None = first sheet


class CorpusMeta(BaseModel):
    """Source and license shown on the corpus page and written into exports."""

    license: str | None = Field(default=None, max_length=200)
    attribution: str | None = Field(default=None, max_length=2000)
    source_url: str | None = Field(default=None, max_length=1000)
    version: str | None = Field(default=None, max_length=200)


class CorpusInput(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    language: str = Field(min_length=1, max_length=20)
    description: str = Field(default="", max_length=2000)
    meta: CorpusMeta | None = None


Cell = str | StrictInt | StrictFloat | None


class DocumentPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    title: str | None = Field(default=None, min_length=1, max_length=500)
    set: dict[str, Cell] = Field(default_factory=dict)
    base: dict


class DocumentBatch(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    field: str
    value: Cell = None
    filter: dict | None = None
    q: str | None = Field(default=None, max_length=200)
    document_ids: list[UUID] | None = Field(default=None, min_length=1, max_length=5000)
    values: list[tuple[UUID, Cell]] | None = Field(
        default=None, min_length=1, max_length=5000
    )
    dry_run: bool = False


def _create(db, project_id, body):
    corpus = Corpus(
        project_id=project_id,
        name=body.name.strip(),
        language=body.language.strip(),
        description=body.description,
        meta=body.meta.model_dump(exclude_none=True) if body.meta else {},
        status="empty",
    )
    db.add(corpus)
    db.commit()
    return corpus_view(corpus)


def _mark_stale(corpus):
    if corpus.status == "ready":
        corpus.status = "stale"


def queue_reindex(db, corpus, user, *, delayed=False):
    """After documents were deleted or their metadata changed (contracts/p9.md §八): queue one index build
    of an indexed corpus, unless one is already queued. A first build may already have read the
    changed document. Call after the change is flushed."""
    if not corpus.index_version and not has_active_job(db, corpus.id, ["index"]):
        return  # the next import builds the index
    queued = db.scalar(
        select(Job)
        .where(
            Job.kind == "index",
            Job.state == "queued",
            Job.params["corpus_id"].astext == str(corpus.id),
        )
        .limit(1)
        .with_for_update()
    )
    if queued is None:
        queued = enqueue(
            db,
            "index",
            {"corpus_id": str(corpus.id), "tokens": corpus_tokens(db, corpus.id)},
            user.id,
            corpus.project_id,
        )
    elif delayed and not queued.params.get("not_before"):
        # Never postpone an immediate rebuild (deletion or manual request).
        return
    params = dict(queued.params)
    if delayed:
        params["not_before"] = time.time() + 10
    else:
        params.pop("not_before", None)
    queued.params = params


@router.get("/corpora")
def list_corpora(
    user: CurrentUser, db: Db, paging: Paging, project_id: UUID | None = None
):
    scope = Corpus.project_id.is_(None)
    if project_id:
        require_project(db, project_id, user)
        scope = or_(scope, Corpus.project_id == project_id)
    stmt = (
        select(Corpus)
        .where(scope)
        .order_by(Corpus.project_id.is_not(None), Corpus.created_at, Corpus.id)
    )
    page = paging.run(db, stmt, corpus_view)
    if project_id:
        ids = [
            str(c["id"])
            for c in page["items"]
            if c["project_id"] or (user.is_admin and not token_project(user))
        ]
        cid = Job.params["corpus_id"].astext
        ranked = (
            select(
                cid.label("cid"),
                Job.id,
                Job.result,
                func.row_number()
                .over(partition_by=cid, order_by=(Job.finished_at.desc(), Job.id))
                .label("rank"),
            )
            .where(
                Job.kind == "import",
                Job.state == "succeeded",
                cid.in_(ids),
                or_(Job.project_id == project_id, Job.project_id.is_(None)),
            )
            .subquery()
        )
        latest = db.execute(
            select(ranked.c.cid, ranked.c.id, ranked.c.result).where(ranked.c.rank == 1)
        )
        imports = {
            key: {
                "job_id": jid,
                "skipped": result.get("skipped_duplicates", 0),
                "warnings": len(result.get("warnings") or []),
            }
            for key, jid, result in latest
            if result
        }
        for item in page["items"]:
            item["last_import"] = imports.get(str(item["id"]))
    return page


@router.post("/projects/{project_id}/corpora")
def create_corpus(project_id: UUID, body: CorpusInput, user: CurrentUser, db: Db):
    require_project(db, project_id, user, WRITE)
    return _create(db, project_id, body)


@router.post("/corpora")
def create_builtin_corpus(body: CorpusInput, user: CurrentUser, db: Db):
    if not user.is_admin or token_project(user):
        raise forbidden()
    return _create(db, None, body)


@router.get("/corpora/{corpus_id}")
def get_corpus(corpus_id: UUID, user: CurrentUser, db: Db):
    return corpus_view(load_corpus(db, corpus_id, user))


# Statuses only a person sets: the model writes `suggested`; confirming, editing, rejecting or drawing by hand
# changes it (services/api/annotations.py, spans.py, alignments.py).
HUMAN_STATUSES = ("confirmed", "modified", "rejected")
REVIEWED = (Annotation, SpanAnnotation, RelationAnnotation, AlignmentAnnotation)


def _layer_counts(db, conditions):
    """{layer_id: (rows, human rows)} over the annotation tables, each filtered by its condition."""
    counts = {}
    for model, cond in conditions:
        stmt = (
            select(
                model.layer_id,
                func.count(),
                func.count().filter(model.status.in_(HUMAN_STATUSES)),
            )
            .where(cond)
            .group_by(model.layer_id)
        )
        for layer_id, n, human in db.execute(stmt):
            a, b = counts.get(layer_id, (0, 0))
            counts[layer_id] = (a + n, b + human)
    return counts


def _impact(db, docs, layers, counts, *, corpus_id=None):
    """docs: select of the affected document ids; layers: the affected AnnotationLayer rows."""
    doc_ids = select(cast(Document.id, Text)).where(Document.id.in_(docs))
    # the documents an excerpt lists, looked up among these: not every document in every excerpt
    listed = func.jsonb_array_elements_text(Excerpt.ref["document_ids"]).table_valued(
        "value"
    )
    linked = or_(
        Excerpt.ref["document_id"].astext.in_(doc_ids),
        select(listed.c.value).where(listed.c.value.in_(doc_ids)).exists(),
    )
    if corpus_id:
        linked = or_(
            linked,
            Excerpt.ref["index_versions"].has_key(str(corpus_id)),
            Excerpt.ref["layer_id"].astext.in_([str(layer.id) for layer in layers]),
        )
    # A note may point to a document through its excerpt alone.
    excerpt_ids = select(cast(Excerpt.id, Text)).where(linked)

    def count(model, *where):
        return db.scalar(select(func.count()).select_from(model).where(*where))

    items = [
        {
            "id": layer.id,
            "name": layer.name,
            "kind": layer.kind,
            "human": counts.get(layer.id, (0, 0))[1],
        }
        for layer in layers
    ]
    return {
        "documents": count(Document, Document.id.in_(docs)),
        "sentences": count(Sentence, Sentence.document_id.in_(docs)),
        "layers": items,
        "human_annotations": sum(x["human"] for x in items),
        "excerpts": count(Excerpt, linked),
        "kb_refs": count(
            NoteRef,
            NoteRef.kind != "chunk",  # chunk refs carry a knowledge-base document_id
            or_(
                NoteRef.ref["document_id"].astext.in_(doc_ids),
                func.split_part(NoteRef.ref["hit_id"].astext, ":", 1).in_(doc_ids),
                and_(
                    NoteRef.kind == "excerpt",
                    NoteRef.ref["excerpt_id"].astext.in_(excerpt_ids),
                ),
            ),
        ),
    }


@router.get("/corpora/{corpus_id}/delete-impact")
def corpus_delete_impact(corpus_id: UUID, user: CurrentUser, db: Db):
    """What deleting the corpus removes with it (cascade): its documents and every layer on it, whole."""
    human_only(user)
    load_corpus(db, corpus_id, user, write=True)
    layers = db.scalars(
        select(AnnotationLayer)
        .where(
            or_(
                AnnotationLayer.corpus_id == corpus_id,
                AnnotationLayer.tgt_corpus_id == corpus_id,
            )
        )
        .order_by(AnnotationLayer.created_at, AnnotationLayer.id)
    ).all()
    ids = [layer.id for layer in layers]
    counts = _layer_counts(db, [(m, m.layer_id.in_(ids)) for m in REVIEWED])
    docs = select(Document.id).where(Document.corpus_id == corpus_id)
    impact = _impact(db, docs, layers, counts, corpus_id=corpus_id)
    impact["subcorpora"] = db.scalar(
        select(func.count()).where(Subcorpus.corpus_id == corpus_id)
    )
    return impact


@router.get("/documents/{document_id}/delete-impact")
def document_delete_impact(document_id: UUID, user: CurrentUser, db: Db):
    """What deleting one document removes: its rows in each layer (relations touching its spans, alignment
    rows on either side); the layers themselves stay."""
    human_only(user)
    doc = db.get(Document, document_id)
    if not doc:
        raise not_found("文档")
    load_corpus(db, doc.corpus_id, user, write=True)
    spans = select(SpanAnnotation.id).where(SpanAnnotation.document_id == document_id)
    counts = _layer_counts(
        db,
        [
            (Annotation, Annotation.document_id == document_id),
            (SpanAnnotation, SpanAnnotation.document_id == document_id),
            (
                RelationAnnotation,
                or_(
                    RelationAnnotation.from_span_id.in_(spans),
                    RelationAnnotation.to_span_id.in_(spans),
                ),
            ),
            (
                AlignmentAnnotation,
                or_(
                    AlignmentAnnotation.src_document_id == document_id,
                    AlignmentAnnotation.tgt_document_id == document_id,
                ),
            ),
        ],
    )
    layers = db.scalars(
        select(AnnotationLayer)
        .where(AnnotationLayer.id.in_(list(counts)))
        .order_by(AnnotationLayer.created_at, AnnotationLayer.id)
    ).all()
    docs = select(Document.id).where(Document.id == document_id)
    return _impact(db, docs, layers, counts)


@router.delete("/corpora/{corpus_id}", status_code=204)
def delete_corpus(corpus_id: UUID, request: Request, user: CurrentUser, db: Db):
    human_only(user)
    corpus = load_corpus(db, corpus_id, user, write=True)
    record(
        db,
        user,
        "corpus_delete",
        "corpus",
        corpus.id,
        corpus.name,
        corpus.project_id,
        {"documents": (corpus.stats or {}).get("documents")},
        request,
    )
    db.execute(
        update(Job)
        .where(Job.state.in_(ACTIVE), Job.params["corpus_id"].astext == str(corpus_id))
        .values(state="cancelled")
    )
    db.delete(corpus)
    db.commit()
    shutil.rmtree(corpus_dir(corpus_id), ignore_errors=True)


class PairSide(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    file: int = Field(ge=0)
    column: int | None = Field(default=None, ge=0)
    language: str | None = Field(default=None, max_length=20)
    zh_script: str | None = Field(default=None, max_length=20)


class FilePair(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    source: PairSide
    target: PairSide
    skip_blank: bool = False
    header: bool | None = None
    sheet: str | None = Field(default=None, max_length=200)


def _pairs(raw, files, *, preview=False):
    try:
        pairs = (
            [FilePair.model_validate_json(raw)]
            if preview
            else TypeAdapter(list[FilePair]).validate_json(raw)
        )
    except ValidationError as e:
        raise ApiError(422, "INVALID_PAIRS", "请选择配对的原文和译文") from e
    used = set()
    for pair in pairs:
        a, b = pair.source, pair.target
        indexes = {a.file, b.file}
        if used & indexes or max(indexes) >= len(files):
            raise ApiError(422, "INVALID_PAIRS", "每个文件只能用在一对里")
        used.update(indexes)
        for side in (a, b):
            ext = PurePath(files[side.file].filename).suffix.lower()
            if ext == ".tmx":
                raise ApiError(422, "INVALID_PAIRS", "TMX 自带对齐，请改为逐个文件")
            if ext not in {".txt", ".csv", ".xlsx", ".tsv"}:
                raise ApiError(
                    422, "INVALID_PAIRS", "按行对齐只支持 TXT、TSV、CSV、XLSX"
                )
            if len(indexes) == 2 and (
                ext != ".txt"
                or side.column is not None
                or pair.header is not None
                or pair.sheet
            ):
                raise ApiError(422, "INVALID_PAIRS", "两份文件配对时，请选择两份 TXT")
            if len(indexes) == 1 and not preview and side.column is None:
                raise ApiError(422, "INVALID_PAIRS", "请选择原文列和译文列")
            if side.language:
                side.language = lang_code(side.language)
                if side.language not in SUPPORTED:
                    raise ApiError(
                        422,
                        "LANGUAGE_UNSUPPORTED",
                        unsupported_message([side.language]),
                    )
            elif not preview:
                raise ApiError(422, "INVALID_PAIRS", "请选择语言")
            if side.zh_script is not None:
                if side.language != "zh":
                    raise ApiError(
                        422, "SEGMENTATION_UNSUPPORTED", SEGMENTATION_UNSUPPORTED_MSG
                    )
                if side.zh_script not in ZH_SCRIPTS:
                    raise ApiError(
                        422, "VALIDATION_ERROR", "中文用字请选择自动、简体或繁体"
                    )
        if len(indexes) == 1 and a.column is not None and a.column == b.column:
            raise ApiError(422, "INVALID_PAIRS", "请选择不同的原文列和译文列")
    for i, f in enumerate(files):
        if i not in used:
            raise ApiError(422, "INVALID_PAIRS", f"未配对：{f.filename}")
    return [p.model_dump(exclude_none=True, exclude_unset=True) for p in pairs]


@router.post("/imports/align-check")
def align_check(
    user: CurrentUser,
    files: Annotated[list[UploadFile], File()],
    pair: Annotated[str, Form()],
):
    from engine.parsers import ParseError, lines

    human_only(user)
    [item] = _pairs(pair, files, preview=True)
    remaining = lines.PAIR_BYTES + 1
    data = {}
    for i, f in enumerate(files):
        name = PurePath(f.filename.replace("\\", "/")).name
        data[i] = name, f.file.read(remaining)
        remaining -= len(data[i][1])
    try:
        report, _ = lines.check(item, data)
    except ParseError as e:
        details = {"sheets": e.sheets} if e.sheets is not None else None
        raise ApiError(422, "PARSE_ERROR", str(e), details) from e
    return report


def _save_upload(
    db,
    corpus,
    user,
    files,
    language,
    metadata,
    mapping,
    segmentation="auto",
    zh_script="auto",
    pairs=None,
):
    job_id = uuid.uuid4()
    target = upload_dir(job_id)
    target.mkdir(parents=True)
    names, size = [], 0
    for i, f in enumerate(files):
        name = PurePath(f.filename.replace("\\", "/")).name
        if pairs:
            # Keep the original basename on both sides, even for en/ch1.txt and zh/ch1.txt.
            if name in ("", ".", ".."):
                raise ApiError(422, "INVALID_PAIRS", "请选择文件")
            (target / str(i)).mkdir()
            name = f"{i}/{name}"
        elif name in names:
            name = f"{i}_{name}"
        with open(target / name, "wb") as out:
            shutil.copyfileobj(f.file, out)
            size += out.tell()
        names.append(name)
    language = language or corpus.language
    job = enqueue(
        db,
        "import",
        {
            "corpus_id": str(corpus.id),
            "dir": str(target),
            "files": names,
            # None: detect per document (engine.nlp.detect_language)
            **(
                {"pairs": pairs}
                if pairs
                else {"language": None if language == AUTO else language}
            ),
            "metadata": metadata,
            "bytes": size,  # short-lane rule, services.api.jobs.small_heavy
            "segmentation": segmentation,
            "zh_script": zh_script,
            **({"mapping": mapping} if mapping else {}),
        },
        user.id,
        corpus.project_id,
        job_id,
    )
    if not live_index(corpus):  # a searchable corpus keeps serving its index meanwhile
        corpus.status = "importing"
    corpus.error = None
    db.commit()
    return job_view(job)


@router.post("/corpora/{corpus_id}/documents")
def upload_documents(
    corpus_id: UUID,
    request: Request,
    user: CurrentUser,
    db: Db,
    files: Annotated[list[UploadFile], File()],
    language: Annotated[str | None, Form(max_length=20)] = None,
    metadata: Annotated[str | None, Form()] = None,
    mapping: Annotated[str | None, Form()] = None,
    pairs: Annotated[str | None, Form()] = None,
    source: Annotated[str | None, Form(max_length=4000)] = None,
    segmentation: Annotated[str | None, Form(max_length=20)] = None,
    zh_script: Annotated[str | None, Form(max_length=20)] = None,
):
    """source: optional JSON {license, attribution, source_url, version} for the corpus (shown on the corpus
    page and written into the source line of exports): a given non-empty field is set, a given empty one
    is removed, fields not given stay."""
    human_only(user)
    corpus = load_corpus(db, corpus_id, user, write=True)
    if int(request.headers.get("content-length") or 0) > MAX_UPLOAD:
        raise ApiError(413, "TOO_LARGE", "单次上传不超过 500 MB")
    seg = (segmentation or "").strip() or "auto"
    if seg not in SEGMENTATIONS:
        raise ApiError(422, "VALIDATION_ERROR", "分词方式请选择自动分词或保留原分词")
    script = (zh_script or "").strip() or "auto"
    if script not in ZH_SCRIPTS:
        raise ApiError(422, "VALIDATION_ERROR", "中文用字请选择自动、简体或繁体")
    files = [f for f in files if f.filename]
    if not files:
        raise ApiError(422, "NO_FILES", "请选择文件")
    file_pairs = None
    if pairs is not None:
        if language is not None or mapping is not None:
            raise ApiError(422, "INVALID_PAIRS", "按行对齐时，请在配对表中选择语言和列")
        file_pairs = _pairs(pairs, files)
        if (segmentation is not None or zh_script is not None) and not any(
            p[k]["language"] == "zh" for p in file_pairs for k in ("source", "target")
        ):
            raise ApiError(
                422, "SEGMENTATION_UNSUPPORTED", SEGMENTATION_UNSUPPORTED_MSG
            )
    else:
        for f in files:
            name = f.filename.lower()
            if not (PurePath(name).suffix in FORMATS or name.endswith(".tsv.bz2")):
                raise ApiError(
                    422, "UNSUPPORTED_FORMAT", f"不支持的文件格式：{f.filename}"
                )
        given = (language or "").strip() or corpus.language
        if (
            given != AUTO
            and lang_code(given) not in SUPPORTED
            and not all(f.filename.lower().endswith(".conllu") for f in files)
        ):  # CoNLL-U brings its own tokens and tags: no NLP runs on it
            raise ApiError(422, "LANGUAGE_UNSUPPORTED", unsupported_message([given]))
        if (seg == "whitespace" or script != "auto") and (
            (given != AUTO and lang_code(given) != "zh")
            or any(
                PurePath(f.filename.lower()).suffix not in WHITESPACE_FORMATS
                or f.filename.lower().endswith(".tsv.bz2")
                or "links" in PurePath(f.filename.lower()).name
                for f in files
            )
        ):
            raise ApiError(
                422, "SEGMENTATION_UNSUPPORTED", SEGMENTATION_UNSUPPORTED_MSG
            )
    try:
        meta = json.loads(metadata or "{}")
    except json.JSONDecodeError:
        meta = None
    if not isinstance(meta, dict):
        raise ApiError(422, "INVALID_METADATA", "元数据须为 JSON 对象")
    table_mapping = None
    if mapping:
        try:
            table_mapping = TableMapping.model_validate_json(mapping).model_dump()
        except ValidationError as e:
            raise ApiError(
                422,
                "INVALID_MAPPING",
                "请选择 1 至 2 列正文，并检查标题、语言和元数据列",
            ) from e
    if source:
        try:
            given_src = CorpusMeta.model_validate_json(source).model_dump(
                exclude_unset=True
            )
        except ValidationError as e:
            raise ApiError(
                422,
                "INVALID_SOURCE",
                "请检查许可、署名、来源网址和版本的格式与长度",
            ) from e
        db.refresh(corpus, with_for_update=True)
        merged = dict(corpus.meta or {})
        for key, value in given_src.items():
            if (value or "").strip():
                merged[key] = value.strip()
            else:
                merged.pop(key, None)
        corpus.meta = merged
    return _save_upload(
        db,
        corpus,
        user,
        files,
        (language or "").strip() or None,
        meta,
        table_mapping,
        seg,
        script,
        file_pairs,
    )


@router.post("/imports/preview")
def preview_table(
    user: CurrentUser,
    file: Annotated[UploadFile, File()],
    sheet: Annotated[str | None, Form(max_length=200)] = None,
):
    """Header, first rows and default field mapping of a CSV/TSV/JSONL (or its first PREVIEW_BYTES) or of an
    XLSX (whole file, `sheet` or the first non-empty sheet; the response adds `sheets`). A plain def: FastAPI runs it
    in its thread pool, so reading a large XLSX does not block the event loop."""
    from engine.parsers import ParseError, table

    human_only(user)
    name = PurePath((file.filename or "").replace("\\", "/")).name
    if PurePath(name.lower()).suffix not in TABLES:
        raise ApiError(
            422, "UNSUPPORTED_FORMAT", f"只有 CSV/TSV/XLSX/JSONL 需要字段映射：{name}"
        )
    if table.kind_of(name) == "xlsx":
        data = file.file.read(XLSX_PREVIEW_MAX + 1)
        if len(data) > XLSX_PREVIEW_MAX:
            raise ApiError(
                413, "TOO_LARGE", "XLSX 预览不超过 50 MB，可另存为 CSV 后上传"
            )
        partial = False
    else:
        data = file.file.read(PREVIEW_BYTES)
        partial = len(data) >= PREVIEW_BYTES
    try:
        return table.preview(data, name, partial=partial, sheet=sheet or None)
    except ParseError as e:
        details = {"sheets": e.sheets} if e.sheets is not None else None
        raise ApiError(422, "PARSE_ERROR", str(e), details) from e


def document_where(corpus_id, q, filters, fields):
    where = [Document.corpus_id == corpus_id]
    if q:
        where.append(Document.title.icontains(q, autoescape=True))
    if filters:
        where.append(metadata.filter_clause(filters, fields, table=True))
    return where


def _document_order(db, corpus_id, q, filter, sort):
    filters = metadata.parse_filter(filter)
    key = (sort or "").removeprefix("-")
    fields = (
        metadata.field_types(db, corpus_id)
        if filters or key.startswith("meta:")
        else {}
    )
    where = document_where(corpus_id, q, filters, fields)
    # All documents in an import share the transaction timestamp. Sort digit runs as
    # numbers before pagination; never change the index's ordering of documents.
    title_parts = literal_column("""
        ARRAY(SELECT CASE WHEN part[1] IS NULL THEN to_jsonb(lower(part[2]))
                          ELSE to_jsonb(part[1]::numeric) END
              FROM regexp_matches(documents.title, '([0-9]+)|([^0-9]+)', 'g') AS part)
    """)
    order = [Document.created_at, title_parts, Document.title]
    if sort is not None:
        columns = {
            "title": title_parts,
            "sentences": Document.sentence_count,
            "tokens": Document.word_count,
        }
        field = key.removeprefix("meta:")
        if (
            key.startswith("meta:")
            and field in fields
            and not metadata.row_index(field)
        ):
            col = metadata.column(field, fields[field])
        elif key in columns:
            col = columns[key]
        else:
            raise ApiError(422, "VALIDATION_ERROR", "排序字段无效")
        order = [(col.desc() if sort.startswith("-") else col.asc()).nulls_last()]
    return where, [*order, Document.id]


@router.get("/corpora/{corpus_id}/documents")
def list_documents(
    corpus_id: UUID,
    user: CurrentUser,
    db: Db,
    paging: Paging,
    q: Annotated[str | None, Query(max_length=200)] = None,
    filter: str | None = None,
    sort: str | None = None,
):
    load_corpus(db, corpus_id, user)
    where, order = _document_order(db, corpus_id, q, filter, sort)
    totals = metadata.document_stats(db, where)
    rows = db.scalars(
        select(Document)
        .where(*where)
        .order_by(*order)
        .offset((paging.page - 1) * paging.size)
        .limit(paging.size)
    )
    return {
        "items": [document_view(d) for d in rows],
        "total": totals["documents"],
        "words": totals["tokens"],
    }


def _document(db, corpus_id, document_id):
    doc = db.get(Document, document_id)
    if not doc or doc.corpus_id != corpus_id:
        raise not_found("文档")
    return doc


@router.get("/corpora/{corpus_id}/documents/{document_id}")
def get_document(
    corpus_id: UUID,
    document_id: UUID,
    user: CurrentUser,
    db: Db,
    q: Annotated[str | None, Query(max_length=200)] = None,
    filter: str | None = None,
    sort: str | None = None,
):
    load_corpus(db, corpus_id, user)
    doc = _document(db, corpus_id, document_id)
    where, order = _document_order(db, corpus_id, q, filter, sort)
    ref = func.jsonb_build_object("id", Document.id, "title", Document.title)
    ordered = (
        select(
            Document.id,
            func.lag(ref).over(order_by=order).label("prev"),
            func.lead(ref).over(order_by=order).label("next"),
        )
        .where(*where)
        .subquery()
    )
    row = db.execute(select(ordered).where(ordered.c.id == document_id)).first()
    return {
        **document_view(doc),
        "prev": row.prev if row else None,
        "next": row.next if row else None,
    }


@router.get("/corpora/{corpus_id}/documents/{document_id}/sentences")
def list_sentences(
    corpus_id: UUID,
    document_id: UUID,
    request: Request,
    user: CurrentUser,
    db: Db,
    start: Annotated[int, Query(alias="from", ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=5000)] = 5000,
):
    corpus = load_corpus(db, corpus_id, user)
    doc = _document(db, corpus_id, document_id)
    if request.query_params.keys() - {"from", "limit"}:
        raise ApiError(422, "VALIDATION_ERROR", "请按起始句和句数读取文档")
    # Include the preceding sentence to detect paragraph breaks at segment boundaries.
    items = []
    if start < doc.sentence_count:
        text = Path(doc.text_path).read_text(encoding="utf-8")
        prev_end = 0
        for row in db.scalars(
            select(Sentence)
            .where(
                Sentence.document_id == document_id,
                Sentence.idx >= start - 1,
                Sentence.idx < start + limit,
            )
            .order_by(Sentence.idx)
        ):
            if row.idx >= start:
                items.append(
                    {
                        "id": row.id,
                        "idx": row.idx,
                        "text": row.text,
                        "start_cp": row.start_cp,
                        "end_cp": row.end_cp,
                        "paragraph": row.idx == 0
                        or "\n" in text[prev_end : row.start_cp],
                        "aligned": [],
                    }
                )
            prev_end = row.end_cp
    if corpus.parallel and items:
        by_id = {s["id"]: s for s in items}
        for mine, other in (
            (SentenceAlignment.src_sentence_id, SentenceAlignment.tgt_sentence_id),
            (SentenceAlignment.tgt_sentence_id, SentenceAlignment.src_sentence_id),
        ):
            for sid, sentence, language in db.execute(
                select(mine, Sentence, Document.language)
                .join_from(SentenceAlignment, Sentence, Sentence.id == other)
                .join(Document, Document.id == Sentence.document_id)
                .where(mine.in_(list(by_id)), Document.corpus_id == corpus_id)
                .order_by(Sentence.document_id, Sentence.idx)
            ):
                by_id[sid]["aligned"].append(
                    {
                        "document_id": sentence.document_id,
                        "sentence_index": sentence.idx,
                        "language": language,
                        "text": sentence.text,
                    }
                )
    return {"items": items, "total": doc.sentence_count}


@router.get("/corpora/{corpus_id}/documents/{document_id}/sentences/{sentence_index}")
def get_sentence(
    corpus_id: UUID, document_id: UUID, sentence_index: int, user: CurrentUser, db: Db
):
    """One stored sentence with its system tokens (index/head 1-based as in CoNLL-U, head 0 = root; start_cp /
    end_cp document offsets for highlighting a hit), no layer
    needed: read-only view of corpora that ship with POS / dependencies (UD) for the assistant and viewers."""
    load_corpus(db, corpus_id, user)
    _document(db, corpus_id, document_id)
    s = db.scalar(
        select(Sentence).where(
            Sentence.document_id == document_id, Sentence.idx == sentence_index
        )
    )
    if s is None:
        raise not_found("句子")
    tokens = db.scalars(
        select(Token).where(Token.sentence_id == s.id).order_by(Token.idx)
    ).all()
    return {
        "document_id": document_id,
        "sentence_index": s.idx,
        "text": s.text,
        "start_cp": s.start_cp,
        "end_cp": s.end_cp,
        "tokens": [
            {
                "index": t.idx + 1,
                "form": t.form,
                "start_cp": t.start_cp,
                "end_cp": t.end_cp,
                "pos": t.pos,
                "lemma": t.lemma,
                "head": t.head,
                "deprel": t.deprel,
            }
            for t in tokens
        ],
    }


def _cell(field, value):
    if not field.strip() or field != field.strip() or "\x00" in field:
        raise ApiError(422, "VALIDATION_ERROR", "请填写有效的字段名")
    if metadata.row_index(field):
        raise ApiError(
            422,
            "VALIDATION_ERROR",
            f"「{field}」是行号字段名，保存后不显示，请换一个名称",
        )
    if isinstance(value, str):
        if len(value) > 1000 or "\x00" in value:
            raise ApiError(
                422, "VALIDATION_ERROR", "字段值最多 1,000 字，不能包含空字符"
            )
        value = number_or_text(value) if value.strip() else None
    if isinstance(value, float) and not math.isfinite(value):
        raise ApiError(422, "VALIDATION_ERROR", "数字超出范围")
    return value


def _check_type(field, fields, values):
    if fields.get(field) == "number":
        invalid = [str(k) for k, v in values.items() if isinstance(v, str)]
        if invalid:
            label = FIELD_LABELS.get(field, field)
            raise ApiError(
                422,
                "FIELD_TYPE",
                f"「{label}」这一列都是数字，请填数字或留空",
                {"document_ids": invalid},
            )


def _changed(meta, key, value):
    if isinstance(meta.get(key), (list, dict)):
        raise ApiError(422, "VALIDATION_ERROR", "列表或对象不能在表格中修改")
    result = meta.copy()
    if value is None:
        result.pop(key, None)
    else:
        result[key] = value
    return result


def _save_metadata(db, corpus, user):
    db.flush()
    _mark_stale(corpus)
    queue_reindex(db, corpus, user, delayed=True)


@router.patch("/corpora/{corpus_id}/documents/{document_id}")
def patch_document(
    corpus_id: UUID, document_id: UUID, body: DocumentPatch, user: CurrentUser, db: Db
):
    corpus = load_corpus(db, corpus_id, user, write=True)
    if body.set:
        db.refresh(corpus, with_for_update=True)
    doc = db.get(Document, document_id, with_for_update=True)
    if not doc or doc.corpus_id != corpus_id:
        raise not_found("文档")
    current = {key: doc.meta.get(key) for key in body.set}
    if "title" in body.model_fields_set:
        if not body.title or not body.title.strip() or "title" in body.set:
            raise ApiError(422, "VALIDATION_ERROR", "请填写有效的标题")
        current["title"] = doc.title
    metadata.check_base(body.base, current, document_view(doc))
    if body.title:
        doc.title = body.title.strip()
    if body.set:
        fields = metadata.field_types(db, corpus_id)
        meta = doc.meta
        for key, raw in body.set.items():
            value = _cell(key, raw)
            _check_type(key, fields, {doc.id: value})
            meta = _changed(meta, key, value)
        if meta != doc.meta:
            doc.meta = meta
            metadata.remember_fields(corpus, fields, (k for k in body.set if k in meta))
            _save_metadata(db, corpus, user)
    db.commit()
    return document_view(doc)


@router.patch("/corpora/{corpus_id}/documents")
def batch_documents(corpus_id: UUID, body: DocumentBatch, user: CurrentUser, db: Db):
    human_only(user)
    corpus = load_corpus(db, corpus_id, user, write=True)
    choices = (body.filter, body.document_ids, body.values)
    if (
        sum(x is not None for x in choices) != 1
        or (body.values is not None) == ("value" in body.model_fields_set)
        or (body.q is not None and body.filter is None)
    ):
        raise ApiError(422, "VALIDATION_ERROR", "请选择文档和要修改的值")
    if not body.dry_run:
        db.refresh(corpus, with_for_update=True)
    fields = metadata.field_types(db, corpus_id)
    key = body.field
    values = {k: _cell(key, v) for k, v in body.values or []}
    if body.values and len(values) != len(body.values):
        raise ApiError(422, "VALIDATION_ERROR", "同一篇文档只能填写一次")
    value = _cell(key, body.value)
    ids = body.document_ids or list(values)
    where = document_where(corpus_id, body.q, body.filter, fields)
    if ids:
        where.append(Document.id.in_(ids))
    stmt = select(Document).where(*where).order_by(Document.id)
    docs = db.scalars(stmt if body.dry_run else stmt.with_for_update()).all()
    if ids and len(docs) != len(set(ids)):
        raise not_found("文档")
    if not values:
        values = dict.fromkeys((d.id for d in docs), value)
    _check_type(key, fields, values)
    overwritten = 0
    changed = False
    for d in docs:
        new = _changed(d.meta, key, values[d.id])
        overwritten += d.meta.get(key) is not None and new != d.meta
        if new != d.meta and not body.dry_run:
            d.meta = new
            changed = True
    if changed:
        metadata.remember_fields(corpus, fields, [key])
        _save_metadata(db, corpus, user)
        db.commit()
    return {"updated": len(docs), "overwrites": overwritten}


@router.delete("/corpora/{corpus_id}/documents/{document_id}", status_code=204)
def delete_document(
    corpus_id: UUID, document_id: UUID, request: Request, user: CurrentUser, db: Db
):
    human_only(user)
    corpus = load_corpus(db, corpus_id, user, write=True)
    db.refresh(corpus, with_for_update=True)
    doc = _document(db, corpus_id, document_id)
    path = doc.text_path
    record(
        db,
        user,
        "document_delete",
        "document",
        doc.id,
        doc.title,
        corpus.project_id,
        {"corpus_id": str(corpus.id), "corpus_name": corpus.name},
        request,
    )
    db.delete(doc)
    db.flush()
    queue_reindex(db, corpus, user)
    _mark_stale(corpus)
    db.commit()
    Path(path).unlink(missing_ok=True)


@router.post("/corpora/{corpus_id}/reindex")
def reindex(corpus_id: UUID, user: CurrentUser, db: Db):
    human_only(user)
    corpus = load_corpus(db, corpus_id, user, write=True)
    if has_active_job(db, corpus_id, ["import", "index"]):
        raise ApiError(409, "JOB_IN_PROGRESS", "语料库正在导入或索引")
    job = enqueue(
        db,
        "index",
        {"corpus_id": str(corpus_id), "tokens": corpus_tokens(db, corpus_id)},
        user.id,
        corpus.project_id,
    )
    if not live_index(corpus):
        corpus.status = "indexing"
    corpus.error = None
    db.commit()
    return job_view(job)


@router.post("/corpora/{corpus_id}/retry")
def retry_corpus(corpus_id: UUID, user: CurrentUser, db: Db):
    """Retry the failed corpus's latest import/index job (same params, so an import keeps its
    files and column mapping)."""
    human_only(user)
    load_corpus(db, corpus_id, user, write=True)
    job = db.scalar(
        select(Job)
        .where(
            Job.kind.in_(["import", "index"]),
            Job.params["corpus_id"].astext == str(corpus_id),
        )
        .order_by(Job.created_at.desc())
        .limit(1)
    )
    if job is None or job.state not in ("failed", "cancelled"):
        raise ApiError(409, "JOB_NOT_RETRYABLE", "没有可重试的导入或索引任务")
    return retry_job(job.id, user, db)


@router.get("/corpora/{corpus_id}/metadata-fields")
def get_metadata_fields(corpus_id: UUID, user: CurrentUser, db: Db):
    corpus = load_corpus(db, corpus_id, user)
    return metadata_fields(db, corpus)
