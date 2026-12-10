from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import object_session


def user_view(u):
    return {
        "id": u.id,
        "email": u.email,
        "display_name": u.display_name,
        "is_admin": u.is_admin,
    }


def project_view(p, role):
    return {
        "id": p.id,
        "name": p.name,
        "role": role,
        "stat_profile": p.stat_profile or "antconc",
        "created_at": p.created_at,
    }


def _corpus_updating(c) -> bool:
    """Searchable corpus with an import/index job queued or running (its old index still serves)."""
    if c.status not in ("ready", "stale") or not c.index_version:
        return False
    db = object_session(c)
    if db is None:
        return False
    from services.api.jobs import has_active_job

    return has_active_job(db, c.id, ["import", "index"])


def _index_pending(c) -> bool:
    """An index build of the corpus is queued or running (contracts/p9.md §八)."""
    db = object_session(c)
    if db is None:
        return False
    from services.api.jobs import has_active_job

    return has_active_job(db, c.id, ["index"])


def antconc_state(c) -> dict:
    """AntConc word sequence of a corpus (contracts/p13.md §2.3): {state: ready | building | failed | missing,
    version?, progress?, error?}; a usable version also reports updating (a build queued or running) and last_error
    (the last build failed). building always has a queued or running build; missing: no version, no build and no
    error (the first AntConc request queues the build, services.api.stats.check_antconc_index)."""
    from services.api.models import Job

    stored = c.antconc_index or {}
    db = object_session(c)
    job = None
    if db is not None:
        job = db.scalar(
            select(Job)
            .where(
                Job.state.in_(("queued", "running")),
                Job.kind.in_(("index", "antconc_index")),
                Job.params["corpus_id"].astext == str(c.id),
            )
            .order_by(Job.created_at.desc())
            .limit(1)
        )
    if stored.get("version"):
        view = {
            "state": "ready",
            "version": stored["version"],
            "updating": job is not None,
        }
        if stored.get("error"):
            view["last_error"] = stored["error"]
        return view
    if job is not None:
        return {"state": "building", "progress": job.progress}
    if stored.get("error"):
        return {"state": "failed", "error": stored["error"]}
    return {"state": "missing"}


def _corpus_segmentation(c) -> dict | None:
    """Chinese segmentation summary over non-CoNLL-U Chinese documents (contracts/p13.md §3.2):
    {mode: auto | whitespace | mixed, auto: int, whitespace: int}, or None when the corpus has none."""
    from engine.nlp import lang_code
    from services.api.models import Document

    db = object_session(c)
    if db is None:
        return None
    rows = db.execute(
        select(
            Document.language,
            Document.import_settings,
            func.count(),
        )
        .where(Document.corpus_id == c.id)
        .group_by(Document.language, Document.import_settings)
    ).all()
    auto = whitespace = 0
    for lang, settings, n in rows:
        settings = settings or {}
        if settings.get("format") == "conllu" or lang_code(lang) != "zh":
            continue
        if settings.get("segmentation") == "whitespace":
            whitespace += int(n)
        else:
            auto += int(n)
    if not auto and not whitespace:
        return None
    if auto and whitespace:
        mode = "mixed"
    elif whitespace:
        mode = "whitespace"
    else:
        mode = "auto"
    return {"mode": mode, "auto": auto, "whitespace": whitespace}


def corpus_view(c):
    """meta: source/license fields plus, after indexing, tagset (upos | jieba | mixed), script
    (simplified | traditional | mixed, Chinese text only), languages (by text share) and indexed_at."""
    return {
        "id": c.id,
        "project_id": c.project_id,
        "name": c.name,
        "language": c.language,
        "description": c.description,
        "parallel": c.parallel,
        "status": c.status,
        "error": c.error,
        "stats": c.stats,
        "index_version": c.index_version,
        "meta": c.meta or {},
        "segmentation": _corpus_segmentation(c),
        "updating": _corpus_updating(c),
        "index_pending": _index_pending(c),
        "antconc_index": antconc_state(c),
        "created_at": c.created_at,
    }


def document_view(d):
    return {
        "id": d.id,
        "corpus_id": d.corpus_id,
        "title": d.title,
        "language": d.language,
        "metadata": d.meta,
        "sentences": d.sentence_count,
        "tokens": d.token_count,
        "created_at": d.created_at,
    }


# the names the statistics page shows (apps/web/src/features/stats/methodLabels.ts)
METHOD_NAMES = {
    "frequency": "频次",
    "ngrams": "n-gram",
    "collocations": "搭配",
    "keywords": "关键词",
    "distribution": "分布",
    "breakdown": "命中分解",
    "translations": "译法",
    "text_metrics": "文本指标",
    "vocab_profile": "词汇等级",
    "compare": "对比",
    "word_sketch": "词汇画像",
    "sketch_diff": "近义词对比",
}
EXPORT_SOURCES = {"evidence": "证据篮", "kb_terms": "术语表", "tidy": "整洁数据"}


def _name(db, model, oid, attr="name"):
    obj = db.get(model, UUID(str(oid))) if oid else None
    return getattr(obj, attr) if obj else "已删除"


def _scope_name(db, scope):
    from services.api.models import Corpus, Subcorpus

    scope = scope or {}
    if scope.get("wordlist"):  # the BE06 reference (contracts/p13.md §六)
        return scope.get("name") or str(scope["wordlist"]).upper()
    if scope.get("subcorpus_id"):
        return _name(db, Subcorpus, scope["subcorpus_id"])
    name = _name(db, Corpus, scope.get("corpus_id"))
    return f"{name}（筛选）" if scope.get("filter") else name


def _stat_summary(db, p):
    method = METHOD_NAMES.get(p.get("method"), p.get("method") or "")
    if p.get("method") == "keywords":
        target = _scope_name(db, p.get("target"))
        return f"{method} · {target} 对 {_scope_name(db, p.get('reference'))}"
    if p.get("method") == "compare":  # items carry their own scopes
        return f"{method} · {len(p.get('items') or [])} 项"
    return f"{method} · {_scope_name(db, p.get('scope'))}"


def job_summary(db, j) -> str:
    """Short text naming what a job works on: corpus and files, stat method and scope, layer, document."""
    from services.api.models import AnnotationLayer, Corpus, KbDocument, StatResult

    p = j.params or {}
    if j.kind == "import":
        files = p.get("files") or []
        names = "、".join(files[:3])
        if len(files) > 3:
            names += f" 等 {len(files)} 个文件"
        return f"{_name(db, Corpus, p.get('corpus_id'))}：{names}"
    if j.kind == "index":
        return _name(db, Corpus, p.get("corpus_id"))
    if j.kind == "embed_corpus":
        return _name(db, Corpus, p.get("corpus_id"))  # shown as 语义索引 · <name>
    if j.kind == "antconc_index":
        return f"AntConc 口径索引 · {_name(db, Corpus, p.get('corpus_id'))}"
    if j.kind == "stats":
        return _stat_summary(db, p)
    if j.kind == "preannotate":
        return _name(db, AnnotationLayer, p.get("layer_id"))
    if j.kind in ("kb_import", "kb_summarize"):
        return _name(db, KbDocument, p.get("document_id"), "title")
    if j.kind == "kb_extract":
        if p.get("source") == "corpus":
            return f"术语抽取 · {_scope_name(db, p.get('scope'))}"
        return f"术语抽取 · {len(p.get('document_ids') or [])} 篇文献"
    if j.kind == "export":
        source = p.get("source", "search")
        if source == "search":
            what = f"检索 {p.get('query', '')} · {_scope_name(db, p.get('scope'))}"
        elif source == "stats":
            stat = db.get(StatResult, UUID(p["stat_id"])) if p.get("stat_id") else None
            what = (
                f"{METHOD_NAMES.get(stat.method, stat.method)} · {(stat.scope or {}).get('name', '')}"
                if stat
                else "统计 · 已删除"
            )
        elif source == "layer":
            what = _name(db, AnnotationLayer, p.get("layer_id"))
        elif source == "kb_note":
            what = _name(db, KbDocument, p.get("document_id"), "title")
        else:
            what = EXPORT_SOURCES.get(source, source)
        return f"{what} · {str(p.get('format', '')).upper()}"
    return j.kind


def _queue_ahead(db, j):
    if db is None or j.state != "queued":
        return None
    from services.api.jobs import queue_ahead

    return queue_ahead(db, j)


def job_view(j):
    from services.api.models import User

    db = object_session(j)
    # system jobs (AntConc word sequence backfill) have no owner
    owner = db.get(User, j.owner_id) if db and j.owner_id else None
    return {
        "id": j.id,
        "project_id": j.project_id,
        "owner_id": j.owner_id,
        "owner_email": owner.email if owner else None,
        "summary": job_summary(db, j) if db else j.kind,
        # the corpus an import, index or corpus-level job works on (pages match a corpus status to its job)
        "corpus_id": (j.params or {}).get("corpus_id"),
        "queue_ahead": _queue_ahead(db, j),
        "kind": j.kind,
        "state": j.state,
        "progress": j.progress,
        "result": j.result,
        "error": j.error,
        "created_at": j.created_at,
        "finished_at": j.finished_at,
    }


def saved_query_view(q):
    """Saved queries before profiles existed (contracts/p13.md §2.4) have empty params and open as platform."""
    params = q.params or {}
    profile = params.get("profile") or "platform"
    default_sort = "right3" if profile == "antconc" else "position"
    sort = params.get("sort") or default_sort
    sort_mode = params.get("sort_mode")
    if profile == "antconc" and sort in ("right3", "left3") and sort_mode is None:
        sort_mode = "freq"
    return {
        "id": q.id,
        "project_id": q.project_id,
        "name": q.name,
        "query": q.query,
        "scope": q.scope,
        "profile": profile,
        "match": params.get("match") or "word",
        "sort": sort,
        "sort_mode": sort_mode,
        "seed": params.get("seed"),
        "collocate": params.get("collocate"),
        "created_at": q.created_at,
    }


def stat_view(s, rows=None):
    """Results stored before profiles existed (contracts/p13.md §2.5) read as platform; so do their rows' 回到例句
    (search_profile)."""
    params = s.params or {}
    if "profile" not in params:
        params = {**params, "profile": "platform"}
    if rows is not None:
        rows = [
            r if "search_profile" in r else {**r, "search_profile": "platform"}
            for r in rows
        ]
    view = {
        "id": s.id,
        "project_id": s.project_id,
        "method": s.method,
        "params": params,
        "scope": s.scope,
        "index_version": s.index_version,
        "totals": s.totals,
        "created_by": s.created_by,
        "created_at": s.created_at,
        "columns": s.columns,
        "row_count": s.row_count,
    }
    if rows is not None:
        view["rows"] = rows
    return view


def evidence_view(e):
    return {
        "id": e.id,
        "project_id": e.project_id,
        "kind": e.kind,
        "ref": e.ref,
        "text": e.text,
        "source": e.source,
        "note": e.note,
        "created_by": e.created_by,
        "created_at": e.created_at,
    }


def kb_document_view(d, **extra):
    return {
        "id": d.id,
        "project_id": d.project_id,
        "kind": d.kind,
        "title": d.title,
        "source": d.source,
        "meta": d.meta,
        "status": d.status,
        "error": d.error,
        "chunk_count": d.chunk_count,
        "created_by": d.created_by,
        "created_at": d.created_at,
        "updated_at": d.updated_at,
        **extra,
    }


def chunk_view(c, score=None):
    view = {
        "id": c.id,
        "document_id": c.document_id,
        "ordinal": c.ordinal,
        "text": c.text,
        "locator": c.locator,
    }
    if score is not None:
        view["score"] = score
    return view


def term_view(t):
    return {
        "id": t.id,
        "project_id": t.project_id,
        "term": t.term,
        "language": t.language,
        "translations": t.translations,
        "definition": t.definition,
        "domain": t.domain,
        "examples": t.examples,
        "source": t.source,
        "status": t.status,
        "created_by": t.created_by,
        "confirmed_by": t.confirmed_by,
        "created_at": t.created_at,
        "updated_at": t.updated_at,
    }


def note_ref_view(r):
    return {
        "id": r.id,
        "note_id": r.note_id,
        "kind": r.kind,
        "ref": r.ref,
        "created_at": r.created_at,
    }
