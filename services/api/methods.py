"""Method appendix (contracts/p8.md §六): collect statistics results, searches, annotation layers and excerpts of a
project, then write the appendix with engine.methods. JSON {markdown, citations}, or ?format=docx (synchronous)."""

import re
from datetime import UTC, datetime
from importlib import metadata as pkg
from types import SimpleNamespace
from typing import Literal
from urllib.parse import quote
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, func, or_, select

from engine import methods as em
from engine.docx_markdown import to_docx
from services.api import agreement as agreement_api
from services.api import search as search_api
from services.api import spans as spans_api
from services.api.access import require_project
from services.api.annotators import layer_annotators
from services.api.auth import CurrentUser, Db
from services.api.errors import ApiError, not_found
from services.api.metadata import field_types, filter_clause
from services.api.models import (
    AlignmentAnnotation,
    Annotation,
    AnnotationLayer,
    Corpus,
    Document,
    Excerpt,
    LabelSet,
    RelationAnnotation,
    SpanAnnotation,
    StatResult,
    Subcorpus,
)
from services.api.views import (
    document_processing,
    excerpt_outdated,
    semantic_example,
    stat_outdated,
)

router = APIRouter(prefix="/api")

LAYER_ROWS = {
    "pos": Annotation,
    "dep": Annotation,
    "span": SpanAnnotation,
    "relation": RelationAnnotation,
    "alignment": AlignmentAnnotation,
}
DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


class AppendixInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stat_ids: list[UUID] = Field(default=[], max_length=50)
    searches: list[search_api.SearchRef] = Field(default=[], max_length=20)
    layer_ids: list[UUID] = Field(default=[], max_length=20)
    excerpts: bool = False
    style: Literal["gbt7714", "apa"] = "gbt7714"


def _date(iso):
    """Day of an ISO timestamp (corpus meta indexed_at, UTC): readers get the date, not the internal index hash."""
    if not iso:
        return None
    time = datetime.fromisoformat(iso)
    if time.tzinfo is None:
        time = time.replace(tzinfo=UTC)
    return time.astimezone(ZoneInfo("Asia/Shanghai")).date().isoformat()


def _uses_dep(definition):
    return bool(
        (definition.get("layers") or {}).get("dep")
        or any(
            re.search(r"[{,]\s*dep\s*=", text, re.IGNORECASE)
            for text in (
                definition["query"],
                (definition.get("aligned") or {}).get("query", ""),
            )
        )
    )


class _Corpora:
    """Corpora and subcorpora the appendix mentions, in order of first use."""

    def __init__(self, db):
        self.db = db
        self.items = {}
        self.selections = {}

    def _corpus(self, corpus_id):
        cid = str(corpus_id)
        if cid not in self.items:
            corpus = self.db.get(Corpus, UUID(cid))
            if corpus is None:
                return None
            self.items[cid] = (corpus, {})
        return self.items[cid]

    def _select(self, corpus, scope, filters, dep, documents):
        clauses = []
        if filters:
            fields = field_types(self.db, corpus.id)
            if not filters.keys() <= fields.keys():
                return
            clauses.append(filter_clause(filters, fields))
        if scope.get("document_id"):
            clauses.append(Document.id == UUID(str(scope["document_id"])))
        if documents is not None:
            clauses.append(Document.id.in_([UUID(str(d)) for d in documents]))
        self.selections.setdefault(corpus.id, []).append((and_(True, *clauses), dep))

    @staticmethod
    def _subset(subs, key, name, filters, size):
        # One line can describe several results. Show only counts they agree on.
        if key not in subs:
            subs[key] = {
                "name": name,
                "filter": filters,
                "temporary": key.startswith("filter:"),
                **size,
            }
        else:
            for field in ("documents", "sentences", "tokens"):
                if subs[key].get(field) != size.get(field):
                    subs[key].pop(field, None)

    def scope(self, scope, *, dep=False, documents=None, size=None) -> str:
        """Register a scope dict ({corpus_id} | {subcorpus_id} | {corpus_id, filter}); return its display name."""
        scope = scope or {}
        size = {} if scope.get("document_id") or scope.get("position") else size or {}
        if scope.get("subcorpus_id"):
            sub = self.db.get(Subcorpus, UUID(str(scope["subcorpus_id"])))
            if sub is None:
                return "（子库已删除）"
            entry = self._corpus(sub.corpus_id)
            if entry is None:
                return sub.name
            self._select(entry[0], scope, sub.filter, dep, documents)
            self._subset(entry[1], f"sub:{sub.id}", sub.name, sub.filter, size)
            return f"{entry[0].name} / {sub.name}"
        if not scope.get("corpus_id"):
            return scope.get("name") or "—"
        entry = self._corpus(scope["corpus_id"])
        if entry is None:
            return "（语料库已删除）"
        self._select(entry[0], scope, scope.get("filter"), dep, documents)
        if scope.get("filter"):
            name = "临时筛选"
            key = f"filter:{em.as_json(scope['filter'])}"
            self._subset(entry[1], key, name, scope["filter"], size)
            return f"{entry[0].name}（临时筛选：{em.filter_text(scope['filter'])}）"
        return entry[0].name

    def view(self):
        out = []
        for corpus, subs in self.items.values():
            item = {
                "name": corpus.name,
                "language": corpus.language,
                **(corpus.stats or {}),
                "indexed_at": _date((corpus.meta or {}).get("indexed_at")),
                "meta": corpus.meta or {},
                "builtin": corpus.project_id is None,
                "subcorpora": list(subs.values()),
            }
            out.append(item)
        return out

    def tools(self):
        tools = {
            "auto": 0,
            "whitespace": 0,
            "traditional": 0,
            "languages": set(),
            "conllu": [],
            "zh_dep": False,
        }
        for corpus, _ in self.items.values():
            selections = self.selections.get(corpus.id)
            if not selections:
                continue
            where = Document.corpus_id == corpus.id
            counts = document_processing(
                self.db, where, or_(*(cond for cond, _ in selections))
            )
            if counts["conllu"]:
                tools["conllu"].append(corpus.name)
            tools["languages"].update(counts["languages"])
            for key in ("auto", "whitespace", "traditional"):
                tools[key] += counts[key]
            dep = [cond for cond, used in selections if used]
            if dep and (counts["auto"] or counts["whitespace"]):
                parsed = (
                    counts
                    if len(dep) == len(selections)
                    else document_processing(self.db, where, or_(*dep))
                )
                tools["zh_dep"] |= bool(parsed["auto"] or parsed["whitespace"])
        if tools["auto"] or tools["whitespace"]:
            tools["jieba"] = pkg.version("jieba")
        if tools["languages"] or tools["zh_dep"]:
            tools["stanza"] = pkg.version("stanza")
        return tools


def _scope_size(totals, prefix=""):
    """Only use counts persisted with this result, never the current document selection."""
    totals = totals or {}
    size = {
        "documents": totals.get(prefix + "docs", totals.get(prefix + "documents")),
        "sentences": totals.get(prefix + "sentences"),
        "tokens": totals.get(prefix + "tokens"),
    }
    return {k: v for k, v in size.items() if v is not None}


def _stat_view(stat: StatResult, corpora: _Corpora):
    p = stat.params or {}
    reference = p.get("reference")
    searches = (
        [p] if "search" in p else p.get("items", []) if stat.method == "compare" else []
    )
    conditions = []
    columns = [c["key"] for c in stat.columns or []]
    outdated = stat_outdated(stat)
    size = _scope_size(stat.totals, "target_" if stat.method == "keywords" else "")
    if outdated:
        scope = corpora.scope(stat.scope, size=size)
    elif not searches:
        scope = corpora.scope(
            p.get("scope") or p.get("target") or stat.scope,
            dep=em.uses_dependencies(stat.method, p, columns),
            size=size,
        )
    else:
        names = []
        for item in searches:
            d = item["search"]["definition"]
            names.append(corpora.scope(d["scope"], dep=_uses_dep(d), size=size))
            label = item.get("label", "查询式")
            text = search_api.condition_text(
                corpora.db,
                d,
                collocations=stat.method == "collocations",
                sample=item["search"].get("sample"),
                counts=item["search"].get("counts"),
            )
            conditions.append(f"{label}：`{d['query']}`；{text}")
        scope = "、".join(dict.fromkeys(names))
    return {
        "conditions": conditions,
        "method": stat.method,
        "outdated": outdated,
        "params": p,
        "scope": scope,
        "reference": corpora.scope(reference, size=_scope_size(stat.totals, "ref_"))
        if reference
        else None,
        "totals": stat.totals,
        "columns": columns,
        "created_at": stat.created_at,
    }


def _items(db, layer):
    model = LAYER_ROWS[layer.kind]
    where = [model.layer_id == layer.id]
    if layer.kind == "span":
        where += [SpanAnnotation.label != "", SpanAnnotation.status != "rejected"]
    elif layer.kind == "relation":
        where.append(RelationAnnotation.status != "rejected")
    return db.scalar(select(func.count()).select_from(model).where(*where)) or 0


def _agreement(db, layer, user):
    if layer.mode != "multi" or len(layer_annotators(layer)) < 2:
        return None
    try:
        out = agreement_api.agreement(layer.id, user, db)
    except ApiError:
        return None
    kappas = [
        p["kappa"] for p in out.get("pairwise") or [] if p.get("kappa") is not None
    ]
    return {
        "kappa": sum(kappas) / len(kappas) if kappas else None,
        "alpha": out.get("alpha"),
        "n": out.get("n", 0),
    }


def _sample(db, layer, user):
    sample = (layer.meta or {}).get("sample")
    if not sample:
        return None, None
    summary = spans_api.sample_summary(layer_id=layer.id, user=user, db=db)
    return dict(sample), summary


def _layer_view(db, layer, user, corpora):
    if not (layer.meta or {}).get("sample"):
        corpora.scope(
            {"corpus_id": layer.corpus_id},
            dep=layer.kind == "dep",
            documents=layer.document_ids,
        )
    if layer.tgt_corpus_id:
        corpora.scope({"corpus_id": layer.tgt_corpus_id})
    label_set = db.get(LabelSet, layer.label_set_id) if layer.label_set_id else None
    sample, summary = _sample(db, layer, user)
    return {
        "name": layer.name,
        "kind": layer.kind,
        "label_set": label_set.name if label_set else None,
        "labels": len(label_set.labels or []) if label_set else None,
        "mode": layer.mode,
        "annotators": len(layer_annotators(layer)),
        "items": _items(db, layer),
        "agreement": _agreement(db, layer, user),
        "sample": sample,
        "sample_summary": summary,
    }


def collect(db, project_id, body: AppendixInput, user, *, selected=None) -> dict:
    corpora = _Corpora(db)
    stat_ids = list(dict.fromkeys(body.stat_ids))
    searches = []
    numbers = {}

    def add_search(record, *, pinned=False):
        sample = record.get("sample") or {}
        key = (
            record["key"],
            record["index_version"],
            record["doc_sig"],
            sample.get("size"),
            sample.get("seed"),
        )
        # Layer edits can change the counts without changing the query or the index.
        # A complete snapshot supersedes an uncounted one, never a different total.
        versions = numbers.setdefault(key, {})
        counts = record["counts"]
        if not counts["complete"] and versions:
            return next(iter(versions.values()))
        totals = (
            (counts["hits"], counts["sentences"], counts["documents"])
            if counts["complete"]
            else None
        )
        if totals in versions:
            return versions[totals]
        number = versions.pop(None, None)
        definition = record["definition"]
        corpora.scope(definition["scope"], dep=_uses_dep(definition))
        item = {
            "query": definition["query"],
            "conditions": search_api.condition_text(
                db, definition, sample=record.get("sample"), counts=record.get("counts")
            ),
            "counts": record["counts"],
            "searched_at": record["searched_at"],
            "changed": search_api.scope_changed(db, record),
            "pinned": pinned,
        }
        if number:
            searches[number - 1] = item
        else:
            searches.append(item)
            number = len(searches)
        versions[totals] = number
        return number

    for ref in body.searches:
        try:
            record = search_api.search_hits(db, user, ref, project_id)[3]
        except ApiError as e:
            if e.status != 422:
                raise
            searches.append({"query": ref.definition.query, "error": e.message})
        else:
            add_search(record)

    frozen_stats = {}
    frozen_layers = {}
    if body.excerpts:
        rows = (
            selected
            if selected is not None
            else db.scalars(
                select(Excerpt)
                .where(Excerpt.project_id == project_id)
                .order_by(Excerpt.created_at, Excerpt.id)
            )
        )
        outdated = 0
        for e in rows:
            if excerpt_outdated(e):
                outdated += 1
                continue
            ref = e.ref or {}
            if ref.get("index_versions"):
                sid = UUID(ref["stat_id"])
                if sid not in stat_ids:
                    frozen_stats[sid] = SimpleNamespace(
                        method=ref["method"],
                        params=ref["params"],
                        scope=ref["scope"],
                        totals=ref["totals"],
                        columns=ref["stat_columns"],
                        created_at=ref["computed_at"],
                    )
            elif ref.get("sample"):
                frozen_layers[ref["layer_id"]] = ref["layer"]
            elif ref.get("legacy_row") and ref.get("stat_id"):
                sid = UUID(str(ref["stat_id"]))
                stat = db.get(StatResult, sid)  # deleted results are skipped
                if sid not in stat_ids and stat and stat.project_id == project_id:
                    stat_ids.append(sid)
            elif e.kind in ("example", "table") and ref.get("search"):
                add_search(ref["search"], pinned=True)
            elif semantic_example(e):
                if {"semantic": True} not in searches:
                    searches.append({"semantic": True})
        if outdated:
            searches.append({"outdated": True, "count": outdated})
    stats = [_stat_view(stat, corpora) for stat in frozen_stats.values()]
    for sid in stat_ids:
        stat = db.get(StatResult, sid)
        if stat is None or stat.project_id != project_id:
            raise not_found("统计结果")
        stats.append(_stat_view(stat, corpora))
    layers = []
    for snapshot in frozen_layers.values():
        layer = dict(snapshot)
        layer["sample"] = dict(layer["sample"])
        if record := layer["sample"].get("search"):
            layer["sample"]["search_number"] = add_search(record)
        layers.append(layer)
    for lid in dict.fromkeys(body.layer_ids):
        layer = db.get(AnnotationLayer, lid)
        if layer is None or layer.project_id != project_id:
            raise not_found("标注层")
        layers.append(_layer_view(db, layer, user, corpora))
        sample = layers[-1]["sample"]
        if sample and sample.get("search"):
            sample["search_number"] = add_search(sample["search"])
    return {
        "corpora": corpora.view(),
        "tools": corpora.tools(),
        "searches": searches,
        "stats": stats,
        "layers": layers,
    }


@router.post("/projects/{project_id}/method-appendix")
def method_appendix(
    project_id: UUID,
    body: AppendixInput,
    user: CurrentUser,
    db: Db,
    format: Literal["json", "docx"] = "json",
):
    require_project(db, project_id, user)
    result = em.build(collect(db, project_id, body, user), body.style)
    if format == "json":
        return result
    name = f"方法附录-{datetime.now():%Y%m%d-%H%M}.docx"
    return Response(
        to_docx(result["markdown"]),
        media_type=DOCX_MIME,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )
