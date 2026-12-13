"""Evidence basket (contracts/p2.md §四): pinned hits, stat rows and text, kept per project."""

import re
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert

from services.api.access import (
    WRITE,
    Paging,
    human_only,
    load_corpus,
    require_project,
)
from services.api.auth import CurrentUser, Db
from services.api.errors import ApiError, forbidden, not_found
from services.api.jobs import enqueue
from services.api.models import Corpus, Document, Evidence, StatResult
from services.api.search import (
    SearchRef,
    aligned_texts,
    reject_cross_sentence,
    search_hits,
)
from services.api.stats import check_current, row_search
from services.api.views import (
    SCHEMA,
    SEARCH_SCHEMA,
    evidence_outdated,
    evidence_view,
    job_view,
)

router = APIRouter(prefix="/api")

PIN = ("owner", "editor", "annotator")


class EvidenceRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    search: SearchRef | None = None
    hit_id: str | None = Field(default=None, max_length=200)
    document_id: UUID | None = None
    start_cp: int | None = Field(default=None, ge=0)
    end_cp: int | None = Field(default=None, ge=0)
    stat_id: UUID | None = None
    row_key: str | None = Field(default=None, max_length=2000)
    sentence_index: int | None = Field(default=None, ge=0)


class EvidenceInput(BaseModel):
    kind: Literal["hit", "stat_row", "text"]
    ref: EvidenceRef = EvidenceRef()
    text: str = Field(min_length=1, max_length=20000)
    source: str = Field(max_length=1000)
    note: str | None = Field(default=None, max_length=5000)


class StatRowKey(BaseModel):
    stat_id: UUID
    row_key: str = Field(max_length=2000)


class LookupInput(BaseModel):
    hit_ids: list[Annotated[str, Field(max_length=200)]] = Field(
        default=[], max_length=1000
    )
    stat_rows: list[StatRowKey] = Field(default=[], max_length=1000)


HIT_ID = re.compile(
    r"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})"
    r":(\d+)-(\d+)"
)


class ExportInput(BaseModel):
    format: Literal["csv", "xlsx", "docx"]


def _flat(s: str) -> str:
    """Whitespace runs → one space (edge spaces kept, so the pieces around the match join correctly)."""
    return re.sub(r"\s+", " ", s)


def sentence_evidence(db, doc, ref):
    """A pinned hit is kept as its own sentence (parallel corpora: its sentence pair), never the KWIC window,
    which can run into unrelated neighbouring sentences. Returns (text, source, ref fields) or None:
    text = the sentence with the match in **bold** plus one `XX：…` line per aligned translation;
    ref gets sentence_index, sentence (plain), match [start, end) code points in it, aligned, document_title.
    A hit running past its sentence is refused (422 HIT_CROSSES_SENTENCE), not cut to the first sentence."""
    if ref.start_cp is None or ref.end_cp is None:
        return None
    s = reject_cross_sentence(db, doc.id, ref.start_cp, ref.end_cp, ref.sentence_index)
    if s is None or not (s.start_cp <= ref.start_cp < s.end_cp):
        return None
    a = ref.start_cp - s.start_cp
    b = min(max(ref.end_cp - s.start_cp, a), len(s.text))
    before = _flat(s.text[:a]).lstrip()
    match = _flat(s.text[a:b])
    after = _flat(s.text[b:]).rstrip()
    aligned = aligned_texts(db, [s.id]).get(s.id, [])
    sentence = before + match + after
    lines = [f"{before}**{match}**{after}"] + [
        f"{x['language'].upper()}：{_flat(x['text'])}" for x in aligned
    ]
    corpus = db.get(Corpus, doc.corpus_id)
    source = f"{doc.title} · 句 {s.idx + 1} · {corpus.name}"
    fields = {
        "sentence_index": s.idx,
        "sentence": sentence,
        "match": [len(before), len(before) + len(match)],
        "aligned": aligned,
        "document_title": doc.title,
    }
    return "\n".join(lines), source, fields


@router.get("/projects/{project_id}/evidence")
def list_evidence(project_id: UUID, user: CurrentUser, db: Db, paging: Paging):
    require_project(db, project_id, user)
    stmt = (
        select(Evidence)
        .where(Evidence.project_id == project_id)
        .order_by(Evidence.created_at.desc(), Evidence.id)
    )
    return paging.run(db, stmt, evidence_view)


@router.post("/projects/{project_id}/evidence/lookup")
def lookup_evidence(project_id: UUID, body: LookupInput, user: CurrentUser, db: Db):
    """Basket items for the given hits (same document + match offsets, or same hit_id) and stat rows, so pin
    buttons show the right state for items beyond the loaded basket pages."""
    require_project(db, project_id, user)
    hits = {
        (m[1].lower(), int(m[2]), int(m[3]))
        for h in body.hit_ids
        if (m := HIT_ID.fullmatch(h))
    }
    hit_ids = set(body.hit_ids)
    rows = {(str(r.stat_id), r.row_key) for r in body.stat_rows}
    out = []
    if hits:
        docs = {d for d, _, _ in hits}
        for e in db.scalars(
            select(Evidence).where(
                Evidence.project_id == project_id,
                Evidence.kind == "hit",
                Evidence.ref["document_id"].astext.in_(docs),
            )
        ):
            r = e.ref or {}
            key = (
                str(r.get("document_id")).lower(),
                r.get("start_cp"),
                r.get("end_cp"),
            )
            if key in hits or r.get("hit_id") in hit_ids:
                out.append(e)
    if rows:
        stats = {sid for sid, _ in rows}
        for e in db.scalars(
            select(Evidence).where(
                Evidence.project_id == project_id,
                Evidence.kind == "stat_row",
                Evidence.ref["stat_id"].astext.in_(stats),
            )
        ):
            r = e.ref or {}
            if (str(r.get("stat_id")), r.get("row_key")) in rows:
                out.append(e)
    return {"items": [evidence_view(e) for e in out]}


@router.post("/projects/{project_id}/evidence")
def create_evidence(project_id: UUID, body: EvidenceInput, user: CurrentUser, db: Db):
    require_project(db, project_id, user, PIN)
    ref = body.ref
    text, source, extra = body.text, body.source, {}
    record = None
    if body.kind == "hit":
        if ref.search:
            corpus, _, _, record = search_hits(db, user, ref.search, project_id)
    elif ref.search:
        raise ApiError(422, "VALIDATION_ERROR", "只有检索命中可以附带检索条件")
    if body.kind == "hit" and not ref.document_id and ref.hit_id:
        # hit_id is "<document id>:<start_cp>-<end_cp>" (engine.model.Hit); assistant cards send only that
        m = HIT_ID.fullmatch(ref.hit_id)
        if m:
            ref = ref.model_copy(
                update={
                    "document_id": UUID(m[1]),
                    "start_cp": int(m[2]),
                    "end_cp": int(m[3]),
                }
            )
    if ref.document_id:  # the pinned document must be readable by this user
        doc = db.get(Document, ref.document_id)
        if not doc:
            raise not_found("文档")
        load_corpus(db, doc.corpus_id, user)
        if record and doc.corpus_id != corpus.id:
            raise not_found("文档")
        if body.kind == "hit" and (built := sentence_evidence(db, doc, ref)):
            text, source, extra = built
    if ref.stat_id:
        stat = db.get(StatResult, ref.stat_id)
        if not stat or stat.project_id != project_id:
            raise not_found("统计结果")
        check_current(stat)
        if body.kind == "stat_row" and ref.row_key is not None:
            row = row_search(stat, ref.row_key)
            extra["search"] = row.get("search")
            if stat.method == "compare" and (names := stat.params.get("item_scopes")):
                # Ordinary rows are numbered by item, grouped rows cover all items.
                name = (
                    "、".join(dict.fromkeys(names))
                    if "searches" in row
                    else names[int(ref.row_key) - 1]
                )
                source = f"对比 · {name}"
    if (
        body.kind == "hit"
        and ref.document_id
        and ref.start_cp is not None
        and ref.end_cp is not None
        and not ref.hit_id
    ):  # one key for the same hit, however it was sent (the basket matches pins by hit_id)
        ref = ref.model_copy(
            update={"hit_id": f"{ref.document_id}:{ref.start_cp}-{ref.end_cp}"}
        )
    stored = {
        "schema": SEARCH_SCHEMA if body.kind == "hit" else SCHEMA,
        **ref.model_dump(mode="json", exclude_none=True, exclude={"search"}),
    } | extra
    if record:
        stored.update(search=record, search_query=record["definition"]["query"])
    if existing := _existing(db, project_id, body.kind, ref):
        if evidence_outdated(existing):  # the note and what refers to the item stay
            existing.text, existing.source, existing.ref = text, source, stored
            db.commit()
        return evidence_view(existing) | {"existing": True}
    # a concurrent pin of the same hit / stat row may win the unique index (uq_evidence_hit,
    # uq_evidence_stat_row): then that item is returned
    new_id = db.scalar(
        insert(Evidence)
        .values(
            project_id=project_id,
            kind=body.kind,
            ref=stored,
            text=text,
            source=source,
            note=body.note,
            created_by=user.id,
        )
        .on_conflict_do_nothing()
        .returning(Evidence.id)
    )
    db.commit()
    if new_id is None:
        existing = _existing(db, project_id, body.kind, ref)
        if existing is None:  # the other item was deleted meanwhile
            raise ApiError(409, "EVIDENCE_CONFLICT", "证据篮刚有变动，请重试")
        return evidence_view(existing) | {"existing": True}
    return evidence_view(db.get(Evidence, new_id)) | {"existing": False}


def _existing(db, project_id, kind, ref):
    """The basket keeps one item per hit (document + match offsets) and per stat row: pinning it again from the
    search page or the assistant returns that item, brought up to date when it is outdated, instead of adding a
    duplicate."""
    if kind == "hit" and ref.document_id and None not in (ref.start_cp, ref.end_cp):
        key = {
            "document_id": str(ref.document_id),
            "start_cp": ref.start_cp,
            "end_cp": ref.end_cp,
        }
    elif kind == "stat_row" and ref.stat_id and ref.row_key is not None:
        key = {"stat_id": str(ref.stat_id), "row_key": ref.row_key}
    else:
        return None
    return db.scalar(
        select(Evidence)
        .where(
            Evidence.project_id == project_id,
            Evidence.kind == kind,
            Evidence.ref.contains(key),
        )
        .order_by(Evidence.created_at)
        .limit(1)
    )


@router.delete("/evidence/{evidence_id}", status_code=204)
def delete_evidence(evidence_id: UUID, user: CurrentUser, db: Db):
    human_only(user)
    item = db.get(Evidence, evidence_id)
    if not item:
        raise not_found("证据")
    role = require_project(db, item.project_id, user)
    if role not in WRITE and item.created_by != user.id:
        raise forbidden()
    db.delete(item)
    db.commit()


@router.delete("/projects/{project_id}/evidence")
def clear_my_evidence(project_id: UUID, user: CurrentUser, db: Db, mine: bool = False):
    """Delete every item the current user pinned in the project; others' items stay (contracts/p7.md §四)."""
    human_only(user)
    require_project(db, project_id, user)
    if not mine:
        raise ApiError(422, "MINE_REQUIRED", "只能清空自己钉的证据")
    result = db.execute(
        delete(Evidence).where(
            Evidence.project_id == project_id, Evidence.created_by == user.id
        )
    )
    db.commit()
    return {"deleted": result.rowcount}


@router.post("/projects/{project_id}/evidence/export")
def export_evidence(project_id: UUID, body: ExportInput, user: CurrentUser, db: Db):
    require_project(db, project_id, user)
    params = {
        "source": "evidence",
        "project_id": str(project_id),
        "format": body.format,
    }
    job = enqueue(db, "export", params, user.id, project_id)
    db.commit()
    return job_view(job)
