"""Reproduction of statistics and searches, and corpus downloads (contracts/p13-2.md)."""

import io
import subprocess
import zipfile
from datetime import datetime
from pathlib import Path
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Response
from sqlalchemy import select

from engine import antconc, cwb, model, nlp, replicate
from services.api import search, stats
from services.api.access import human_only, require_project
from services.api.auth import CurrentUser, Db
from services.api.errors import ApiError, not_found
from services.api.jobs import enqueue
from services.api.metadata import field_types, validate_filter
from services.api.models import (
    Corpus,
    Document,
    ReferenceWordlist,
    Sentence,
    Subcorpus,
    Token,
)
from services.api.search import (
    Scope,
    StrictInput,
    document_signature,
    scope_documents,
    scope_text,
    scope_where,
)
from services.api.storage import corpus_key, index_dir
from services.api.views import _stat_summary, job_view

router = APIRouter(prefix="/api")
CHANGED = "语料已更新，请关闭后重新打开复现步骤"
INPUT_CHANGED = "语料、子库或范围内的文档已变化，请重新计算"
PRE_RECIPE = "这条结果算于复现功能上线之前，请重新计算"


class SearchRecipeInput(search.SearchDefinition, search.Order):
    project_id: UUID | None = None
    index_version: str | None = None
    doc_sig: str | None = None


class CorpusTextInput(StrictInput):
    scope: Scope
    index_version: str
    doc_sig: str
    name: str


def _changed():
    return ApiError(409, "CORPUS_CHANGED", CHANGED)


def checked_documents(db, project_id, body: CorpusTextInput):
    """Same membership check for the drawer, enqueue and worker, in corpus order."""
    scope = body.scope
    if scope.position:
        raise ApiError(422, "VALIDATION_ERROR", "语料文本不能限定文档位置")
    cid = scope.corpus_id
    if scope.subcorpus_id:
        sub = db.get(Subcorpus, scope.subcorpus_id)
        if sub is None:
            raise _changed()
        if sub.project_id != project_id:
            raise ApiError(403, "CORPUS_TEXT_BUILTIN", "内置语料不提供文本下载")
        cid = sub.corpus_id
    corpus = db.get(Corpus, cid)
    if not corpus:
        raise _changed()
    if corpus.project_id != project_id:
        raise ApiError(403, "CORPUS_TEXT_BUILTIN", "内置语料不提供文本下载")
    if corpus.index_version != body.index_version:
        raise _changed()
    try:
        indexed = cwb.document_ids(index_dir(cid), corpus_key(cid))
        ids, *_ = scope_documents(db, corpus, scope, indexed)
    except (ValueError, FileNotFoundError, ApiError):
        raise _changed() from None
    if document_signature(ids) != body.doc_sig:
        raise _changed()
    if scope.filter:
        validate_filter(scope.filter, field_types(db, cid))
    try:
        return _scope_rows(db, corpus, scope, ids)
    except KeyError:
        raise _changed() from None


def _scope_rows(db, corpus, scope, ids):
    rows = db.execute(
        select(
            Document.id,
            Document.title,
            Document.language,
            Document.import_settings,
            Document.text_path,
            Document.word_count,
            Document.token_count,
        ).where(*scope_where(db, corpus, scope))
    )
    docs = {str(row.id): row for row in rows}
    return [docs[i] for i in ids]


def _side(db, project_id, role, snap, target_name):
    def changed():
        return ApiError(409, "RESULT_INPUT_CHANGED", INPUT_CHANGED)

    if snap.get("wordlist"):
        ref = db.get(ReferenceWordlist, snap["wordlist"])
        if not ref or ref.status != "ready" or ref.version != snap["version"]:
            raise changed()
        return {
            "role": role,
            "name": ref.name,
            "files": ref.files,
            "tokens": ref.tokens,
            "get": "online",
            "online_name": replicate.ONLINE,
        }, []
    if not snap.get("doc_sig"):
        raise ApiError(409, "RESULT_INPUT_CHANGED", PRE_RECIPE)
    if sid := snap.get("subcorpus_id"):
        sub = db.get(Subcorpus, UUID(sid))
        if (
            not sub
            or str(sub.corpus_id) != snap["corpus_id"]
            or sub.filter != snap["subcorpus_filter"]
        ):
            raise changed()
        scope = Scope(subcorpus_id=sid, document_id=snap.get("document_id"))
    else:
        scope = Scope(
            corpus_id=snap["corpus_id"],
            filter=snap.get("filter"),
            document_id=snap.get("document_id"),
        )
    body = CorpusTextInput(
        scope=scope,
        index_version=snap["index_version"],
        doc_sig=snap["doc_sig"],
        name=snap["name"],
    )
    try:
        docs = checked_documents(db, project_id, body)
    except ApiError:
        raise changed() from None
    name = replicate.clean_name(scope_text(db, scope, snap["name"]))
    if target_name and target_name.casefold() == name.casefold():
        name = name[:56] + "（参照）"
    body.name = name
    return _download_side(role, body, docs), docs


def corpus_text_kind(docs):
    sources = {
        antconc.word_source(d.language, d.import_settings, nlp.lang_code) for d in docs
    }
    return (
        "segmented"
        if "tokens" in sources
        else "conllu"
        if "conllu" in sources
        else "plain"
    )


def _download_side(role, body, docs):
    return {
        "role": role,
        "name": body.name,
        "files": len(docs),
        "tokens": sum(d.word_count for d in docs),
        "get": "download",
        "text": corpus_text_kind(docs),
        "download": body.model_dump(mode="json", exclude_none=True),
    }


def _unsupported_stat(db, stat):
    p = stat.params
    ids = [
        side["corpus_id"]
        for side in (
            stat.scope,
            p.get("reference") or {},
            (p.get("snapshot") or {}).get("reference") or {},
        )
        if side.get("corpus_id")
    ]
    if "builtin_corpora" not in db.info:
        db.info["builtin_corpora"] = {
            str(cid)
            for cid in db.scalars(select(Corpus.id).where(Corpus.project_id.is_(None)))
        }
    reason = replicate.unsupported(
        stat.method, p, builtin=not db.info["builtin_corpora"].isdisjoint(ids)
    )
    if not reason and any(
        (side or {}).get("doc_sig") == document_signature([])
        for side in (
            (p.get("snapshot") or {}).get("target"),
            (p.get("snapshot") or {}).get("reference"),
        )
    ):
        return replicate.EMPTY_SCOPE
    return reason


def stat_check_reason(db, stat):
    try:
        stats.check_current(stat)
    except ApiError as exc:
        return exc.message
    reason = _unsupported_stat(db, stat)
    if reason:
        return reason
    snapshot = stat.params.get("snapshot") or {}
    for role in ("target", "reference") if stat.method == "keywords" else ("target",):
        side = snapshot.get(role) or {}
        if not side.get("wordlist") and not side.get("doc_sig"):
            return PRE_RECIPE
    return replicate.check_reason(stat.method, stat.params)


def stat_recipe(db, user, stat_id):
    try:
        stat, _ = stats._load(db, stat_id, user)
    except ApiError as exc:
        if exc.status == 404:
            raise ApiError(404, "NOT_FOUND", "统计结果不存在或已删除") from None
        raise
    stats.check_current(stat)
    p, method = stat.params, stat.method
    source = {
        "kind": "stat",
        "stat_id": str(stat.id),
        "created_at": stat.created_at,
        "name": stat.name or _stat_summary(db, {**p, "method": method}),
    }
    reason = _unsupported_stat(db, stat)
    if reason:
        return replicate.recipe_base(source, method, p, reason)
    corpora, documents = stat_inputs(db, stat)
    filenames = {}
    if method == "distribution":
        docs = documents["target"]
        filenames = {
            str(d.id): replicate.document_filename(i, len(docs), d.title)
            for i, d in enumerate(docs, 1)
        }
    try:
        rows, _ = stats.read_page(Path(stat.rows_path), 1, 3, False)
    except FileNotFoundError:
        raise ApiError(404, "NOT_FOUND", "统计结果不存在或已删除") from None
    return replicate.stat_recipe(
        source, method, p, corpora, stat.totals, rows, filenames
    )


def stat_inputs(db, stat):
    snapshot = stat.params.get("snapshot") or {}
    corpora, documents = [], {}
    for role in ("target", "reference") if stat.method == "keywords" else ("target",):
        side, docs = _side(
            db,
            stat.project_id,
            role,
            snapshot.get(role, {}),
            corpora[0]["name"] if corpora else None,
        )
        corpora.append(side)
        documents[role] = docs
    return corpora, documents


def check_search_current(source, plan: search.HitPlan, index_version):
    """The upload and its worker compare the scope, independent of cache lifetime."""
    if (
        source.get("index_version") is not None
        and source["index_version"] != index_version
    ) or (source.get("doc_sig") is not None and source["doc_sig"] != plan.doc_sig):
        raise search.expired()


def _first_hits(db, plan, seq, body, record):
    cache = search.searches
    key = record["key"]
    entry = cache.done_entry(key, body)
    if entry:
        try:
            rows = cwb.read_rows(entry["dir"], 0, 3)
            return rows, entry["counts"]["hits"], entry["record"]["searched_at"]
        except FileNotFoundError:
            pass  # Evicted after lookup. Recount from the definition.
    with cache.lock:
        for item in reversed(cache.entries.values()):
            if item["key"] != key or item["order"] != search.row_order(body):
                continue
            if item["state"] != "done":
                raise ApiError(
                    409,
                    "SEARCH_INCOMPLETE",
                    item["message"] or "检索计数未完成，计数完成后可用",
                )
            break
    try:
        rows, counts = plan.counted(db, seq, body, None, search.COUNT_TIMEOUT)
    except subprocess.TimeoutExpired:
        raise ApiError(
            409, "SEARCH_INCOMPLETE", search.timeout_message(search.COUNT_TIMEOUT)
        ) from None
    except cwb.TooManyHits as exc:
        raise ApiError(409, "SEARCH_INCOMPLETE", search.too_many_text(exc)) from None
    return rows[:3], counts["hits"], record["searched_at"]


def _document_words(db, doc):
    source = antconc.word_source(doc.language, doc.import_settings, nlp.lang_code)
    try:
        text = Path(doc.text_path).read_text(encoding="utf-8")
    except FileNotFoundError:
        raise search.expired() from None
    sentences = []
    if source != "text":
        tokens = db.execute(
            select(
                Sentence.idx,
                Sentence.start_cp,
                Sentence.end_cp,
                Token.start_cp,
                Token.end_cp,
                Token.form,
            )
            .join(Token, Token.sentence_id == Sentence.id)
            .where(Sentence.document_id == doc.id)
            .order_by(Sentence.idx, Token.idx)
        )
        previous = None
        for idx, a, b, start, end, form in tokens:
            if idx != previous:
                sentences.append(model.Sentence(a, b, []))
                previous = idx
            sentences[-1].tokens.append(model.Token(start, end, form))
    stored = model.Document(doc.title, doc.language, text, {}, sentences)
    return [word.lower() for word, _, _ in antconc.document_words(stored, source)]


def _preview_hits(db, seq, docs, rows):
    needed = {row.doc_id for row in rows}
    files = {}
    for i, doc in enumerate(docs, 1):
        if str(doc.id) in needed:
            words = _document_words(db, doc)
            if len(words) != doc.word_count:
                raise search.expired()
            files[str(doc.id)] = (
                replicate.document_filename(i, len(docs), doc.title),
                words,
            )
    preview = []
    for row in rows:
        name, words = files[row.doc_id]
        start = seq.word_index(row.match, row.matchend, seq.number(row.doc_id))
        _, hit, _ = replicate.kwic_context(words, start, row.matchend - row.match + 1)
        preview.append([name, str(row.kpf), " ".join(hit)])
    return preview


def recipe_plan(db, user, body):
    try:
        return search.plan_request(db, user, body)
    except ApiError as exc:
        # A document may have left a filtered scope since the drawer opened.
        if (
            body.doc_sig is not None
            and (exc.details or {}).get("field") == "scope.document_id"
        ):
            raise search.expired() from None
        raise


def search_recipe(db, user, body: SearchRecipeInput):
    corpus, plan = recipe_plan(db, user, body)
    if body.project_id is not None:
        require_project(db, body.project_id, user)
        if corpus.project_id is not None and corpus.project_id != body.project_id:
            raise not_found("语料库")
    try:
        seq = plan.words()
        search.check_version(corpus.index_version, seq.version)
        check_search_current(
            {"index_version": body.index_version, "doc_sig": body.doc_sig},
            plan,
            seq.version,
        )
        record = plan.record(seq.version)
        name = scope_text(db, body.scope)
        source = {
            "kind": "search",
            "search_key": record["key"],
            "name": f"KWIC · 「{body.query}」· {name}",
            "sort": body.sort,
            "sort_mode": body.sort_mode,
            "index_version": record["index_version"],
            "doc_sig": record["doc_sig"],
            "created_at": record["searched_at"],
        }
        params = {
            "definition": record["definition"],
            "sort": body.sort,
            "sort_mode": body.sort_mode,
            "sample": body.sample,
        }
        reason = replicate.unsupported(
            "search", params, builtin=corpus.project_id is None
        )
        if reason or not plan.doc_ids:
            return replicate.recipe_base(
                source, "search", params, reason or replicate.EMPTY_SCOPE
            )
        rows, total, source["created_at"] = _first_hits(db, plan, seq, body, record)
        try:
            docs = _scope_rows(db, corpus, body.scope, plan.doc_ids)
        except KeyError:
            raise search.expired() from None
        download = CorpusTextInput(
            scope=body.scope,
            index_version=seq.version,
            doc_sig=record["doc_sig"],
            name=replicate.clean_name(name),
        )
        side = _download_side("target", download, docs)
        preview = _preview_hits(db, seq, docs, rows)
        seq.verify_unchanged()
        return replicate.search_recipe(source, body.query, side, total, preview)
    except antconc.IndexChanged:
        raise ApiError(409, "SEARCH_EXPIRED", search.UPDATED) from None


def package(recipe):
    if not recipe["supported"]:
        raise ApiError(409, "NOT_REPRODUCIBLE", recipe["reason"])
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("复现步骤.txt", recipe["text"])
        if stop := recipe["stoplist"]:
            z.writestr("停用词表.txt", "\r\n".join(stop["words"]) + "\r\n")
    name = replicate.clean_name(recipe["source"]["name"])
    filename = f"复现步骤-{name}-{datetime.now():%Y%m%d-%H%M}.zip"
    return Response(
        buf.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"
        },
    )


@router.get("/stats/{stat_id}/recipe")
def get_recipe(stat_id: UUID, user: CurrentUser, db: Db):
    return stat_recipe(db, user, stat_id)


@router.get("/stats/{stat_id}/recipe/package")
def get_package(stat_id: UUID, user: CurrentUser, db: Db):
    return package(stat_recipe(db, user, stat_id))


@router.post("/search/recipe")
def get_search_recipe(body: SearchRecipeInput, user: CurrentUser, db: Db):
    return search_recipe(db, user, body)


@router.post("/search/recipe/package")
def get_search_package(body: SearchRecipeInput, user: CurrentUser, db: Db):
    return package(search_recipe(db, user, body))


@router.post("/projects/{project_id}/corpus-text")
def corpus_text(project_id: UUID, body: CorpusTextInput, user: CurrentUser, db: Db):
    human_only(user)
    require_project(db, project_id, user)
    job = enqueue_corpus_text(db, project_id, user.id, body)
    db.commit()
    return job_view(job)


def enqueue_corpus_text(db, project_id, owner_id, body, *, helper_item_id=None):
    checked_documents(db, project_id, body)
    body.name = replicate.clean_name(body.name)
    params = {
        "source": "corpus_text",
        "format": "zip",
        "project_id": str(project_id),
        **body.model_dump(mode="json", exclude_none=True),
    }
    if helper_item_id:
        params["helper_item_id"] = str(helper_item_id)
    return enqueue(db, "export", params, owner_id, project_id)
