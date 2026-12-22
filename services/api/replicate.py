"""Reproduction of statistics and browser-only corpus downloads (contracts/p13-2.md)."""

import io
import zipfile
from datetime import datetime
from pathlib import Path
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Response
from sqlalchemy import select

from engine import antconc, cwb, nlp, replicate
from services.api import stats
from services.api.access import human_only, require_project
from services.api.auth import CurrentUser, Db
from services.api.errors import ApiError
from services.api.jobs import enqueue
from services.api.metadata import field_types, validate_filter
from services.api.models import Corpus, Document, ReferenceWordlist, Subcorpus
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
    rows = db.execute(
        select(
            Document.id,
            Document.title,
            Document.language,
            Document.import_settings,
            Document.word_count,
            Document.token_count,
        ).where(*scope_where(db, corpus, scope))
    )
    docs = {str(row.id): row for row in rows}
    try:
        return [docs[i] for i in ids]
    except KeyError:
        raise _changed() from None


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
    sources = {
        antconc.word_source(d.language, d.import_settings, nlp.lang_code) for d in docs
    }
    kind = (
        "segmented"
        if "tokens" in sources
        else "conllu"
        if "conllu" in sources
        else "plain"
    )
    return {
        "role": role,
        "name": name,
        "files": len(docs),
        "tokens": sum(d.word_count for d in docs),
        "get": "download",
        "text": kind,
        "download": body.model_dump(mode="json", exclude_none=True),
    }, docs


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
    ids = [
        s["corpus_id"]
        for s in (stat.scope, p.get("reference") or {})
        if s.get("corpus_id")
    ]
    builtin = db.scalar(
        select(Corpus.id).where(Corpus.id.in_(ids), Corpus.project_id.is_(None))
    )
    reason = replicate.unsupported(method, p, builtin=bool(builtin))
    if reason:
        return replicate.recipe_base(source, method, p, reason)
    snapshot = p.get("snapshot") or {}
    corpora, filenames = [], {}
    for role in ("target", "reference") if method == "keywords" else ("target",):
        side, docs = _side(
            db,
            stat.project_id,
            role,
            snapshot.get(role, {}),
            corpora[0]["name"] if corpora else None,
        )
        corpora.append(side)
        if method == "distribution":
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


@router.post("/projects/{project_id}/corpus-text")
def corpus_text(project_id: UUID, body: CorpusTextInput, user: CurrentUser, db: Db):
    human_only(user)
    require_project(db, project_id, user)
    checked_documents(db, project_id, body)
    body.name = replicate.clean_name(body.name)
    params = {
        "source": "corpus_text",
        "format": "zip",
        "project_id": str(project_id),
        **body.model_dump(mode="json", exclude_none=True),
    }
    job = enqueue(db, "export", params, user.id, project_id)
    db.commit()
    return job_view(job)
