from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import object_session

from engine.methods import METHODS

SCHEMA = 2  # statistics, saved queries and statistic excerpts (contracts/p15.md §7.2)
SEARCH_SCHEMA = (
    3  # a search recorded in a sample layer or pinned hit (contracts/p15-a.md)
)


def is_outdated(record: dict | None) -> bool:
    """Whether the params or ref of a stored result date from before SCHEMA: its numbers no longer hold."""
    return (record or {}).get("schema") != SCHEMA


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


def document_processing(db, *where):
    """Group once per language and import setting, including documents reached by several scopes."""
    from engine.nlp import lang_code
    from services.api.models import Document

    rows = db.execute(
        select(Document.language, Document.import_settings, func.count())
        .where(*where)
        .group_by(Document.language, Document.import_settings)
    )
    result = {
        "auto": 0,
        "whitespace": 0,
        "traditional": 0,
        "languages": set(),
        "conllu": False,
    }
    for language, settings, n in rows:
        settings = settings or {}
        lang = lang_code(language)
        if settings.get("format") == "conllu":
            result["conllu"] = True
        elif lang != "zh":
            result["languages"].add(lang)
        elif settings.get("segmentation") == "whitespace":
            result["whitespace"] += n
        else:
            result["auto"] += n
            if settings.get("zh_dict") == "hant":
                result["traditional"] += n
    return result


def _corpus_segmentation(c) -> dict | None:
    from services.api.models import Document

    db = object_session(c)
    if db is None:
        return None
    summary = document_processing(db, Document.corpus_id == c.id)
    auto, whitespace = summary["auto"], summary["whitespace"]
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
    (simplified | traditional | mixed, Chinese text only), languages (by text share) and indexed_at.
    index_progress: services.api.jobs.index_progress."""
    from services.api.jobs import index_progress

    db = object_session(c)
    progress = index_progress(db, c.id) if db else None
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
        "index_pending": progress is not None,
        "index_progress": progress,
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
        "tokens": d.word_count,
        "created_at": d.created_at,
    }


EXPORT_SOURCES = {
    "excerpts": "摘录",
    "kb_terms": "术语表",
    "qdpx": "质性分析软件",
    "tidy": "整洁数据",
}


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
    method = METHODS.get(p.get("method"), p.get("method") or "")
    if p.get("method") == "keywords":
        target = _scope_name(db, p.get("target"))
        return f"{method} · {target} 对 {_scope_name(db, p.get('reference'))}"
    if p.get("method") == "compare":  # items carry their own scopes
        return f"{method} · {len(p.get('items') or [])} 项"
    scope = p.get("search", {}).get("definition", {}).get("scope", p.get("scope"))
    return f"{method} · {_scope_name(db, scope)}"


def job_summary(db, j) -> str:
    """Short text naming what a job works on: corpus and files, stat method and scope, layer, document."""
    from services.api.models import AnnotationLayer, Corpus, KbDocument, StatResult

    p = j.params or {}
    if j.kind == "antconc_check":
        from services.api.models import AntconcCheck

        return f"核对 AntConc · {_name(db, AntconcCheck, p['check_id'])}"
    if j.kind == "import":
        files = p.get("files") or []
        if pairs := p.get("pairs"):
            first = pairs[0]
            indexes = [first[k]["file"] for k in ("source", "target")]
            names = files[indexes[0]].rsplit("/", 1)[-1]
            if len(pairs) > 1:
                names += f" 等 {len(pairs)} 对"
            elif indexes[0] != indexes[1]:
                names += "、" + files[indexes[1]].rsplit("/", 1)[-1]
        else:
            names = "、".join(files[:3])
            if len(files) > 3:
                names += f" 等 {len(files)} 个文件"
        return f"{_name(db, Corpus, p.get('corpus_id'))}：{names}"
    if j.kind == "index":
        return _name(db, Corpus, p.get("corpus_id"))
    if j.kind == "embed_corpus":
        return _name(db, Corpus, p.get("corpus_id"))  # shown as 语义索引 · <name>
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
            request = p.get("request") or p  # jobs queued before: one flat dict
            what = f"检索 {request.get('query', '')} · {_scope_name(db, request.get('scope'))}"
        elif source == "corpus_text":
            what = f"语料文本 · {p['name']}"
        elif source == "stats":
            stat = db.get(StatResult, UUID(p["stat_id"])) if p.get("stat_id") else None
            what = (
                f"{METHODS.get(stat.method, stat.method)} · {(stat.scope or {}).get('name', '')}"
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
    # system jobs (the rebuild of every index by migration 0017) have no owner
    owner = db.get(User, j.owner_id) if db and j.owner_id else None
    return {
        "id": j.id,
        "project_id": j.project_id,
        "owner_id": j.owner_id,
        "owner_email": owner.email if owner else None,
        "owner_name": owner.display_name if owner else None,
        "summary": job_summary(db, j) if db else j.kind,
        # the corpus an import, index or corpus-level job works on (pages match a corpus status to its job)
        "corpus_id": (j.params or {}).get("corpus_id"),
        "queue_ahead": _queue_ahead(db, j),
        "kind": j.kind,
        **({"origin": (j.params or {}).get("origin")} if j.kind == "stats" else {}),
        "state": j.state,
        "progress": j.progress,
        "result": j.result,
        "error": j.error,
        "created_at": j.created_at,
        "finished_at": j.finished_at,
    }


def query_scope(db, q):
    from services.api.models import Corpus, Subcorpus

    scope = q.scope
    sub_id = scope.get("subcorpus_id")
    sub = db.get(Subcorpus, UUID(sub_id)) if sub_id else None
    cid = sub.corpus_id if sub else scope.get("corpus_id")
    corpus = db.get(Corpus, cid) if cid else None
    info = {
        **scope,
        "corpus_id": str(cid) if cid else None,
        "subcorpus_id": sub_id,
        "name": sub.name if sub else corpus.name if corpus else "已删除",
    }
    return info, corpus


def query_summary(record, corpus):
    if not record or not record["counts"]["complete"]:
        return "未计数"
    if not corpus or corpus.index_version != record["index_version"]:
        return "语料已更新"
    counts = record["counts"]
    detail = (
        f"{counts['sentences']:,} 句"
        if corpus.parallel
        else f"{counts['documents']:,} 篇"
    )
    return f"{counts['hits']:,} 次 · {detail}"


def saved_query_view(q):
    """An outdated one gives its query and scope only, the rest as by default."""
    outdated = is_outdated(q.params) or "definition" not in q.params
    params = {} if outdated else q.params
    record = params.get("record")
    corpus = query_scope(object_session(q), q)[1] if record else None
    return {
        "summary": query_summary(record, corpus),
        "index_version": record["index_version"]
        if record and record["counts"]["complete"]
        else None,
        "id": q.id,
        "project_id": q.project_id,
        "name": q.name,
        "definition": params.get(
            "definition",
            {
                "query": q.query,
                "scope": q.scope,
                "match": "word",
                "case_sensitive": False,
                "script_variants": False,
            },
        ),
        "sort": params.get("sort") or "right3",
        "sort_mode": params.get("sort_mode") or "freq",
        "seed": params.get("seed"),
        "sample": params.get("sample"),
        "outdated": outdated,
        "created_at": q.created_at,
    }


def stat_outdated(stat):
    p = stat.params or {}
    if stat.method == "collocations" and "r1" not in (stat.totals or {}):
        return True  # Older results counted partial windows at document boundaries.
    if stat.method == "translations" and "top" in p:  # pre-pagination result file
        return True
    if stat.method == "compare" and (
        not p.get("items") or any(not i.get("search") for i in p["items"])
    ):
        return True
    if stat.method in {
        "distribution",
        "breakdown",
        "collocations",
        "translations",
    } and not p.get("search"):
        return True
    return is_outdated(p)


def stat_summary(s):
    if s.method == "collocations" and stat_outdated(s):
        return "搭配结果已过时，请重算"
    n = s.row_count
    if s.method == "frequency":
        unit = {
            "word": "词",
            "lemma": "词元",
            "pos": "词性",
            "deprel": "依存关系",
            "span_label": "片段标签",
            "relation_label": "关系标签",
        }
        return f"{n:,} 个{unit.get(s.params.get('unit'), '词')}"
    if s.method in {"ngrams", "collocations", "keywords"}:
        unit = {
            "ngrams": "个 n-gram",
            "collocations": "个搭配词",
            "keywords": "个关键词",
        }[s.method]
        return f"{n:,} {unit}"
    if s.method in {"distribution", "breakdown", "translations"} and "hits" in s.totals:
        hits = s.totals["hits"]
        if s.method == "distribution":
            by = s.params.get("by")
            if by == "document":
                return f"命中 {hits:,} · {s.totals.get('documents_hit', n):,} 篇有命中"
            suffix = "段" if by == "position" else "组"
        else:
            suffix = "项" if s.method == "breakdown" else "个译词"
        return f"命中 {hits:,} · {n:,} {suffix}"
    return f"{n:,} 项"


def stat_actions(s, user, role):
    from services.api.access import WRITE, token_project

    if user.is_demo or (role not in WRITE and s.created_by != user.id):
        return []
    actions = [] if stat_outdated(s) else ["save"]
    if not token_project(user):
        actions.append("delete")
    return actions


def stat_view(s, rows=None, *, user, role, creator=None):
    from services.api.models import User
    from services.api.replicate import stat_check_reason

    if creator is None:
        creator = object_session(s).get(User, s.created_by).display_name
    view = {
        "name": s.name,
        "saved_by": s.saved_by,
        "saved_at": s.saved_at,
        "origin": s.origin,
        "created_by_name": creator,
        "summary": stat_summary(s),
        "actions": stat_actions(s, user, role),
        "id": s.id,
        "project_id": s.project_id,
        "method": s.method,
        "params": s.params,
        "scope": s.scope,
        "index_version": s.index_version,
        "totals": s.totals,
        "created_by": s.created_by,
        "created_at": s.created_at,
        "columns": s.columns,
        "row_count": s.row_count,
        "outdated": stat_outdated(s),
        "antconc_check": stat_check_reason(object_session(s), s),
    }
    if (
        s.method == "distribution"
        and s.params.get("by") == "document"
        and "per_million" not in s.totals
        and not view["outdated"]
    ):
        from engine.stats import plot_rate

        view["totals"] = {
            **s.totals,
            "per_million": plot_rate(s.totals["hits"], s.totals["tokens"]),
        }
    if s.method in ("word_sketch", "sketch_diff"):
        view["totals"] = {**s.totals, "examples": "sentence"}
    if s.method == "keywords":
        view["params"] = {
            **s.params,
            "sort": "items" if s.params.get("items") is not None else "likelihood",
        }
    if rows is not None:
        view["rows"] = rows
    return view


def semantic_example(e):
    # Semantic hits carry the whole sentence as their location and no query search.
    return (
        e.kind == "example"
        and not e.ref.get("search")
        and e.content["match"] == [0, len(e.content["sentence"])]
    )


def excerpt_outdated(e):
    if e.kind == "example":
        return not e.ref.get("schema") or (
            "search_query" in e.ref and not e.ref.get("search")
        )
    return e.ref.get("legacy_row", False) and (
        is_outdated(e.ref) or "search" not in e.ref
    )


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
