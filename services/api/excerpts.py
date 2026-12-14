"""P17. A project excerpt freezes the material behind a result, independently of its lifetime."""

import json
import re
import zlib
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Body, Form, UploadFile
from fastapi.responses import FileResponse
from pydantic import Discriminator, Field, StringConstraints, Tag
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from engine import methods as em
from engine.numbers import EFFECTS, cell, column_type
from services.api import methods, samples, search, stats
from services.api.access import (
    WRITE,
    Paging,
    human_only,
    require_project,
    token_project,
)
from services.api.auth import CurrentUser, Db
from services.api.errors import ApiError, forbidden, not_found
from services.api.jobs import enqueue
from services.api.models import (
    AnnotationLayer,
    Corpus,
    Document,
    Excerpt,
    KbChunk,
    KbDocument,
    StatResult,
    Subcorpus,
    User,
)
from services.api.search import (
    SearchRef,
    StrictInput,
    aligned_texts,
    reject_cross_sentence,
    search_hits,
)
from services.api.storage import excerpt_path
from services.api.subcorpora import project_corpus
from services.api.views import SCHEMA, SEARCH_SCHEMA, excerpt_outdated, job_view

router = APIRouter(prefix="/api")
ADD = ("owner", "editor", "annotator")
Title = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
RowKey = Annotated[str, Field(min_length=1, max_length=2000)]
Columns = Annotated[list[str], Field(min_length=2, max_length=200)]


class TextRef(StrictInput):
    document_id: UUID | None = None
    start_cp: int | None = Field(None, ge=0)
    end_cp: int | None = Field(None, ge=0)
    sentence_index: int | None = Field(None, ge=0)
    layer_id: UUID | None = None
    chunk_id: int | None = None
    kb_document_id: UUID | None = None


class ExampleRef(StrictInput):
    search: SearchRef | None = None
    hit_id: str | None = Field(None, max_length=200)
    document_id: UUID | None = None
    start_cp: int | None = Field(None, ge=0)
    end_cp: int | None = Field(None, ge=0)
    sentence_index: int | None = Field(None, ge=0)


class Example(StrictInput):
    kind: Literal["example"]
    ref: ExampleRef
    note: str | None = Field(None, max_length=5000)


class Text(StrictInput):
    kind: Literal["text"]
    ref: TextRef = TextRef()
    text: str = Field(min_length=1, max_length=20000)
    source: str = Field(max_length=1000)
    note: str | None = Field(None, max_length=5000)


class Table(StrictInput):
    kind: Literal["table"]
    title: Title
    note: str | None = Field(None, max_length=5000)


class StatTable(Table):
    stat_id: UUID
    row_keys: list[RowKey] | None = Field(None, min_length=1, max_length=50)
    row_key: RowKey | None = None
    columns: Columns | None = None


class PageSearch(SearchRef, search.Order):
    context: search.ContextInput | None = None
    page: int = Field(1, ge=1)
    page_size: int = Field(50, ge=1, le=200)


class Kwic(Table):
    search: PageSearch
    hit_ids: list[Annotated[str, Field(max_length=200)]] = Field(
        min_length=1, max_length=50
    )
    columns: Columns


class Sample(Table):
    layer_id: UUID


def excerpt_kind(value):
    if isinstance(value, Kwic):
        return "kwic"
    if isinstance(value, Sample):
        return "sample"
    if not isinstance(value, dict):
        return getattr(value, "kind", None)
    kind = value.get("kind")
    if kind == "table":
        if "layer_id" in value:
            return "sample"
        if "search" in value or "hit_ids" in value:
            return "kwic"
    return kind


ExcerptInput = Annotated[
    Annotated[Example, Tag("example")]
    | Annotated[Text, Tag("text")]
    | Annotated[StatTable, Tag("table")]
    | Annotated[Kwic, Tag("kwic")]
    | Annotated[Sample, Tag("sample")],
    Body(discriminator=Discriminator(excerpt_kind)),
]


class Edit(StrictInput):
    title: Title | None = None
    note: str | None = Field(None, max_length=5000)


class StatRowKey(StrictInput):
    stat_id: UUID
    row_key: str = Field(max_length=2000)


class LookupInput(StrictInput):
    hit_ids: list[Annotated[str, Field(max_length=200)]] = Field(
        default=[], max_length=1000
    )
    stat_rows: list[StatRowKey] = Field(default=[], max_length=1000)


HIT_ID = re.compile(
    r"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})"
    r":(\d+)-(\d+)"
)


class ExportInput(StrictInput):
    mine: bool = False
    excerpt_ids: list[UUID] | None = None
    format: Literal["csv", "xlsx", "docx"]


def _flat(s: str) -> str:
    """Whitespace runs → one space (edge spaces kept, so the pieces around the match join correctly)."""
    return re.sub(r"\s+", " ", s)


def sentence_example(db, doc, ref):
    """An excerpted hit is kept as its own sentence (parallel corpora: its sentence pair), never the KWIC window,
    which can run into unrelated neighbouring sentences. Returns (text, source, content) or None:
    text = the sentence with the match in **bold** plus one `XX：…` line per aligned translation;
    content gets sentence_index, sentence (plain), match [start, end) code points in it, aligned, document_title.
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
        "corpus_name": corpus.name,
        "sentence": sentence,
        "match": [len(before), len(before) + len(match)],
        "aligned": aligned,
        "document_title": doc.title,
    }
    return "\n".join(lines), source, fields


@router.post("/projects/{project_id}/excerpts/lookup")
def lookup_excerpts(project_id: UUID, body: LookupInput, user: CurrentUser, db: Db):
    """Basket items for the given hits (same document + match offsets, or same hit_id) and stat rows, so pin
    buttons show the right state for items beyond the loaded excerpt pages."""
    role = require_project(db, project_id, user)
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
            select(Excerpt).where(
                Excerpt.project_id == project_id,
                Excerpt.kind == "example",
                Excerpt.ref["document_id"].astext.in_(docs),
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
            select(Excerpt).where(
                Excerpt.project_id == project_id,
                Excerpt.kind == "table",
                Excerpt.ref["stat_id"].astext.in_(stats),
            )
        ):
            r = e.ref or {}
            if (str(r.get("stat_id")), r.get("row_key")) in rows:
                out.append(e)
    return {"items": views(db, user, role, out)}


def invalid(message):
    return ApiError(422, "VALIDATION_ERROR", message)


def document(db, project_id, key):
    doc = db.get(Document, key)
    if not doc:
        raise not_found("文档")
    project_corpus(db, project_id, doc.corpus_id)
    return doc


def example(db, user, project_id, ref):
    if ref.hit_id:
        m = HIT_ID.fullmatch(ref.hit_id)
        if not m:
            raise invalid("命中编号无效")
        place = (UUID(m[1]), int(m[2]), int(m[3]))
        if any(
            a is not None and a != b
            for a, b in zip((ref.document_id, ref.start_cp, ref.end_cp), place)
        ):
            raise invalid("命中位置不一致")
        ref = ref.model_copy(
            update=dict(zip(("document_id", "start_cp", "end_cp"), place))
        )
    if (
        not ref.document_id
        or ref.end_cp is None
        or ref.start_cp is None
        or ref.end_cp <= ref.start_cp
    ):
        raise invalid("请选择检索命中")
    doc = document(db, project_id, ref.document_id)
    built = sentence_example(db, doc, ref)
    if not built:
        raise invalid("命中位置不在句内")
    text, source, content = built
    stored = {
        "schema": SEARCH_SCHEMA,
        "document_id": str(doc.id),
        "start_cp": ref.start_cp,
        "end_cp": ref.end_cp,
        "hit_id": f"{doc.id}:{ref.start_cp}-{ref.end_cp}",
    }
    if ref.search:
        corpus, _, _, record = search_hits(db, user, ref.search, project_id)
        if doc.corpus_id != corpus.id:
            raise not_found("文档")
        stored.update(search=record, search_query=record["definition"]["query"])
    return stored, content, text, source


@router.post("/projects/{project_id}/excerpts/preview")
def preview_example(project_id: UUID, body: ExampleRef, user: CurrentUser, db: Db):
    """Read the same sentence the user will add, without creating an excerpt."""
    require_project(db, project_id, user, ADD)
    _, content, _, _ = example(db, user, project_id, body)
    return {"sentence": content["sentence"]}


def text_ref(db, project_id, ref):
    stored = ref.model_dump(mode="json", exclude_none=True)
    if ref.document_id:
        document(db, project_id, ref.document_id)
    if ref.layer_id:
        layer = db.get(AnnotationLayer, ref.layer_id)
        if not layer or layer.project_id != project_id:
            raise not_found("标注层")
    kb = ref.kb_document_id
    if ref.chunk_id is not None:
        chunk = db.get(KbChunk, ref.chunk_id)
        if not chunk or (kb and kb != chunk.document_id):
            raise not_found("资料片段")
        kb = chunk.document_id
    if kb:
        doc = db.get(KbDocument, kb)
        if not doc or doc.project_id != project_id:
            raise not_found("资料")
        stored["kb_document_id"] = str(kb)
    return stored


def stat_scope_text(db, stat):
    """Freeze the complete scope while the selected documents still exist."""
    p = stat.params

    def describe(scope, name):
        return search.scope_text(db, search.Scope.model_validate(scope), name)

    if stat.method == "compare":
        scopes = (
            describe(item["search"]["definition"]["scope"], name)
            for item, name in zip(p["items"], p["item_scopes"], strict=True)
        )
        return "、".join(dict.fromkeys(scopes))
    if stat.method == "keywords":
        ref = p["reference"]
        target = describe(p["target"], stat.scope["name"])
        name = ref["name"]
        if not ref.get("wordlist"):
            scope = (
                {"subcorpus_id": ref["subcorpus_id"]}
                if ref.get("subcorpus_id")
                else {"corpus_id": ref["corpus_id"], "filter": ref.get("filter")}
            )
            name = describe({**scope, "document_id": ref.get("document_id")}, name)
        return f"{target}（{stat.totals['target_tokens']:,} 词）；参照：{name}（{stat.totals['ref_tokens']:,} 词）"
    scope = p["search"]["definition"]["scope"] if "search" in p else p["scope"]
    return describe(scope, stat.scope["name"])


def stat_ref(db, project_id, key):
    stat = db.get(StatResult, key)
    if not stat or stat.project_id != project_id:
        raise not_found("统计结果")
    stats.check_current(stat)
    snap = stat.params.get("snapshot") or {}
    versions = {stat.scope["corpus_id"]: stat.index_version}
    for one in [snap.get("reference"), *snap.get("items", [])]:
        if one and one.get("corpus_id"):
            versions[one["corpus_id"]] = one["index_version"]
    ref = {
        "stat_id": str(key),
        "method": stat.method,
        "params": stat.params,
        "scope": stat.scope,
        "scope_text": stat_scope_text(db, stat),
        "totals": stat.totals,
        "index_versions": versions,
        "computed_at": stat.created_at.isoformat(),
        "stat_columns": stat.columns,
        "schema": SCHEMA,
    }
    return stat, ref


def selected_rows(stat, keys):
    wanted = set(keys)
    if len(wanted) != len(keys):
        raise invalid("请选择不同的行")
    found = {}
    try:
        with open(stat.rows_path, encoding="utf8") as src:
            rows = (
                map(json.loads, src)
                if stat.method in stats.PAGED
                else json.load(src)["rows"]
            )
            for row in rows:
                if row["key"] in wanted:
                    found[row["key"]] = row
                    if len(found) == len(wanted):
                        break
    except FileNotFoundError:
        raise not_found("统计结果文件") from None
    if found.keys() != wanted:
        raise not_found("统计行")
    return [found[k] for k in keys]


def content(labels, keys, rows, required, types):
    if not keys:
        keys = list(labels)
    if (
        len(keys) != len(set(keys))
        or not set(keys) <= labels.keys()
        or required not in keys
    ):
        raise invalid("请保留首列并选择有效的列")
    return {
        "columns": [{"key": k, "label": labels[k], "type": types[k]} for k in keys],
        "rows": [[row.get(k) for k in keys] for row in rows],
    }


def stat_source(ref):
    p = ref["params"]
    parts = [em.METHODS[ref["method"]]]
    if ref["method"] == "collocations":
        parts.extend(
            [
                f"左 {p['window_left']} 右 {p['window_right']}",
                f"LL、{em.METRICS[p['effect']][0]}",
            ]
        )
    parts.append(ref["scope_text"])
    if (tokens := ref["totals"].get("tokens")) is not None:
        parts.append(f"总词数 {tokens:,}")
    return " · ".join(parts)


def column_label(method, key, label, params, totals):
    """Freeze the header displayed by StatTable.columnLabel."""
    if key == "likelihood":
        return "LL"
    if key == "effect":
        effect = (
            totals.get("effect")
            or params.get("effect")
            or ("mi" if method == "collocations" else "dice")
        )
        return EFFECTS.get(effect, effect)
    if key == {
        "text_metrics": "group",
        "compare": "value",
        "vocab_profile": "item",
    }.get(method):
        return em.FIELD_LABELS.get(label, label)
    return label


def stat_table(db, project_id, body):
    stat, ref = stat_ref(db, project_id, body.stat_id)
    if bool(body.row_key) == bool(body.row_keys):
        raise invalid("请选择 1 至 50 行")
    rows = selected_rows(stat, [body.row_key] if body.row_key else body.row_keys)
    if body.row_key:
        ref.update(
            row_key=body.row_key, search=stats.expand_row(stat, rows[0]).get("search")
        )
    labels = {
        c["key"]: column_label(
            stat.method, c["key"], c["label"], stat.params, stat.totals
        )
        for c in stat.columns
    }
    first = next((c["key"] for c in stat.columns if c["key"] != "rank"), None)
    return (
        ref,
        content(
            labels,
            body.columns,
            [r["values"] for r in rows],
            first,
            {c["key"]: c["type"] for c in stat.columns},
        ),
        stat_source(ref),
    )


def indexed_table(db, user, project_id, body):
    ref = body.search
    sc = ref.definition.scope
    if sc.subcorpus_id:
        sub = db.get(Subcorpus, sc.subcorpus_id)
        if not sub or sub.project_id != project_id:
            raise not_found("子库")
        corpus = project_corpus(db, project_id, sub.corpus_id)
    else:
        corpus = project_corpus(db, project_id, sc.corpus_id)
    search.check_version(ref.index_version, corpus.index_version)
    req = search.SearchInput(
        **ref.definition.model_dump(),
        **ref.model_dump(exclude={"definition", "index_version"}),
    )
    page = search.search(req, user, db)
    with search.searches.lock:
        entry = search.searches.entries.get(page["search_id"])
        if not entry:
            raise search.expired()
        record = dict(entry["record"])
    hits = {
        h["hit_id"]: (n, h)
        for n, h in enumerate(page["items"], 1 + (req.page - 1) * req.page_size)
    }
    if (
        len(set(body.hit_ids)) != len(body.hit_ids)
        or not set(body.hit_ids) <= hits.keys()
    ):
        raise search.expired()
    rows = []
    docs = []
    for key in body.hit_ids:
        n, h = hits[key]
        docs.append(h["document_id"])
        rows.append(
            {
                **h,
                "n": n,
                "source": f"{h['document_title']} · 句 {h['sentence_index'] + 1}",
                "aligned": "\n".join(a["text"] for a in h.get("aligned", [])),
            }
        )
    labels = {
        "n": "序号",
        "left": "左文",
        "match": "命中",
        "right": "右文",
        "source": "出处",
        "aligned": "译文",
    }
    scope_name = search.scope_text(
        db, search.Scope.model_validate(record["definition"]["scope"])
    )
    return (
        {
            "search": record,
            "document_ids": list(dict.fromkeys(docs)),
            "scope_text": scope_name,
        },
        content(
            labels,
            body.columns,
            rows,
            "match",
            {k: "number" if k == "n" else "string" for k in labels},
        ),
        "检索 · " + scope_name,
    )


def sample_source(ref):
    s = ref["sample"]
    base = f"共 {s['valid']:,} 条"
    if s["reviewed"] < s["sampled"]:
        base += f"，基于已审阅 {s['reviewed']:,} / {s['sampled']:,} 条"
    return f"抽样编码 · {ref['layer']['name']} · 占有效例句（{base}）"


def sample_table(db, user, project_id, body):
    layer, _sample = samples._sample_layer(db, body.layer_id, user)
    if layer.project_id != project_id:
        raise not_found("标注层")
    snapshot = methods._layer_view(db, layer, user, methods._Corpora(db))
    summary = snapshot["sample_summary"]
    if summary["outdated"]:
        raise ApiError(409, "RESULT_OUTDATED", em.OUTDATED_SAMPLE)
    labels = {"name": "标签", "count": "条数", "sample_pct": "占有效例句"}
    if summary["sampled"] and summary["sampled"] == summary["reviewed"]:
        if summary["exhaustive"]:
            labels["estimate"] = "全库条数"
        else:
            labels.update(
                ci_low="占比 95% 区间下限",
                ci_high="占比 95% 区间上限",
                estimate="估计全库条数",
                estimate_low="条数 95% 区间下限",
                estimate_high="条数 95% 区间上限",
            )
    rows = [{**r, "sample_pct": r["pct"]} for r in summary["labels"]]
    ref = {
        "layer_id": str(layer.id),
        "sample": summary,
        "layer": snapshot,
        "corpus_name": db.get(Corpus, layer.corpus_id).name,
    }
    return (
        ref,
        content(
            labels,
            None,
            rows,
            "name",
            {k: "string" if k == "name" else "number" for k in labels},
        ),
        sample_source(ref),
    )


def details(db, ref):
    if "sample" in ref:
        s = ref["sample"]
        sample = ref["layer"]["sample"]
        return [
            f"样本 {s['sampled']} 条，已编码 {s['valid']} 条，排除 {s['rejected']} 条",
            f"随机种子：{s['seed']}，抽样时间：{em.local_time(sample.get('created_at'))}",
            *details(db, sample),
        ]
    if ref.get("index_versions"):
        method, p = ref["method"], ref["params"]
        lines = [
            "统计：" + em.METHODS[method],
            "范围：" + (ref.get("scope_text") or ref["scope"]["name"]),
        ]
        for item in p["items"] if method == "compare" else [p]:
            if item.get("search"):
                d = item["search"]["definition"]
                lines.extend(
                    [
                        item.get("label", "查询式") + "：" + d["query"],
                        search.condition_text(
                            db,
                            d,
                            collocations=method == "collocations",
                            scope_name=ref.get("scope_text")
                            if method != "compare"
                            else None,
                            sample=item["search"].get("sample"),
                            counts=item["search"].get("counts"),
                        ),
                    ]
                )
        if params := em._params(method, p):
            lines.append("参数：" + "；".join(params))
        if stop := p.get("stoplist"):
            lines.append(
                f"停用词表：{stop['name']}，隐藏 {ref['totals'].get('hidden', 0):,} 项"
            )
        lines.append("规模：" + em._totals(ref["totals"]))
        snap = p.get("snapshot") or {}
        for side in snap.get("items") or [
            snap.get("target", ref["scope"]),
            snap.get("reference"),
        ]:
            if side and side.get("corpus_id") in ref["index_versions"]:
                line = f"{side['name']} 数据版本：{ref['index_versions'][side['corpus_id']]}"
                if line not in lines:
                    lines.append(line)
        lines.append("计算时间：" + em.local_time(ref["computed_at"]))
        return lines
    if (record := ref.get("search")) and record.get("definition"):
        d = record["definition"]
        return [
            "查询式：" + d["query"],
            search.condition_text(
                db,
                d,
                sample=record.get("sample"),
                counts=record.get("counts"),
                scope_name=ref.get("scope_text"),
            ),
            "数据版本：" + record["index_version"],
            "检索时间：" + em.local_time(record["searched_at"]),
        ]
    return []


def state(db, e, user, summaries):
    ref = e.ref

    def missing(model, key):
        return key and db.get(model, UUID(key)) is None

    if (
        missing(Document, ref.get("document_id"))
        or missing(AnnotationLayer, ref.get("layer_id"))
        or missing(KbDocument, ref.get("kb_document_id"))
    ):
        return "deleted"
    if ref.get("chunk_id") and not db.get(KbChunk, ref["chunk_id"]):
        return "deleted"
    if "sample" in ref:
        lid = ref["layer_id"]
        if lid not in summaries:
            summaries[lid] = samples.sample_summary(UUID(lid), user, db)
        return "current" if summaries[lid] == ref["sample"] else "changed"
    if not ref.get("index_versions"):
        if any(missing(Document, d) for d in ref.get("document_ids", [])):
            return "deleted"
        if ref.get("legacy_row") and missing(StatResult, ref.get("stat_id")):
            return "deleted"
        return None
    changed = False
    for key, version in ref["index_versions"].items():
        corpus = db.get(Corpus, UUID(key))
        if not corpus:
            return "deleted"
        changed |= corpus.index_version != version
    p = ref["params"]
    for item in p["items"] if ref["method"] == "compare" else [p]:
        d = item["search"]["definition"] if "search" in item else item
        for scope in (d.get("scope"), d.get("target"), d.get("reference")):
            if scope and (
                missing(Subcorpus, scope.get("subcorpus_id"))
                or missing(Document, scope.get("document_id"))
            ):
                return "deleted"
        if any(missing(AnnotationLayer, k) for k in (d.get("layers") or {}).values()):
            return "deleted"
    return "changed" if changed else "current"


def views(db, user, role, rows):
    summaries = {}
    out = []
    for e in rows:
        actions = []
        if not user.is_demo and not token_project(user):
            if e.created_by == user.id:
                actions.append("edit")
            if e.created_by == user.id or role in WRITE:
                actions.append("delete")
        data, text = e.content, e.text
        if e.kind == "table" and any("type" not in col for col in data["columns"]):
            columns = [
                {**col, "type": column_type(col, e.ref)} for col in data["columns"]
            ]
            data = {**data, "columns": columns}
        if e.kind == "table":
            text = table_text(e.title, data, e.ref)
        out.append(
            {
                "id": e.id,
                "project_id": e.project_id,
                "kind": e.kind,
                "title": e.title,
                "content": data,
                "text": text,
                "ref": e.ref,
                "source": sample_source(e.ref) if "sample" in e.ref else e.source,
                "note": e.note,
                "created_at": e.created_at,
                "updated_at": e.updated_at,
                "created_by": e.created_by,
                "created_by_name": db.get(User, e.created_by).display_name,
                "state": state(db, e, user, summaries),
                "detail": details(db, e.ref),
                "actions": actions,
                "outdated": excerpt_outdated(e),
            }
        )
    return out


def selected(project_id, user_id, *, mine=False, excerpt_ids=None):
    stmt = select(Excerpt).where(Excerpt.project_id == project_id)
    if mine:
        stmt = stmt.where(Excerpt.created_by == user_id)
    if excerpt_ids is not None:
        stmt = stmt.where(Excerpt.id.in_(excerpt_ids))
    return stmt


@router.get("/projects/{project_id}/excerpts")
def list_excerpts(
    project_id: UUID, user: CurrentUser, db: Db, paging: Paging, mine: bool = False
):
    role = require_project(db, project_id, user)
    stmt = selected(project_id, user.id, mine=mine).order_by(
        Excerpt.created_at.desc(), Excerpt.id.desc()
    )
    page = paging.run(db, stmt, lambda e: e)
    page["items"] = views(db, user, role, page["items"])
    return page


def table_text(title, data, ref):
    header = [c["label"] for c in data["columns"]]
    rows = [
        "\t".join(cell(c, v, ref) for c, v in zip(data["columns"], r))
        for r in data["rows"]
    ]
    return "\n".join([title, "\t".join(header), *rows])


@router.post("/projects/{project_id}/excerpts")
def create_excerpt(
    project_id: UUID,
    body: ExcerptInput,
    user: CurrentUser,
    db: Db,
):
    role = require_project(db, project_id, user, ADD)
    if isinstance(body, Example):
        ref, data, text, source = example(db, user, project_id, body.ref)
    elif isinstance(body, Text):
        ref = text_ref(db, project_id, body.ref)
        data, text, source = {}, body.text, body.source
    else:
        if isinstance(body, StatTable):
            ref, data, source = stat_table(db, project_id, body)
        elif isinstance(body, Kwic):
            ref, data, source = indexed_table(db, user, project_id, body)
        else:
            ref, data, source = sample_table(db, user, project_id, body)
        text = table_text(body.title, data, ref)
    key = db.scalar(
        insert(Excerpt)
        .values(
            project_id=project_id,
            kind=body.kind,
            created_by=user.id,
            title=getattr(body, "title", None),
            note=body.note,
            ref=ref,
            content=data,
            text=text,
            source=source,
        )
        .on_conflict_do_nothing()
        .returning(Excerpt.id)
    )
    if key is None:
        fields = (
            ("stat_id", "row_key")
            if isinstance(body, StatTable)
            else ("document_id", "start_cp", "end_cp")
        )
        item = db.scalar(
            selected(project_id, user.id).where(
                Excerpt.kind == body.kind,
                Excerpt.ref.contains({k: ref[k] for k in fields}),
            )
        )
        if item is None:
            raise ApiError(409, "EXCERPT_CONFLICT", "摘录刚有变动，请重试")
        if item.created_by == user.id and excerpt_outdated(item):
            item.text, item.source, item.content, item.ref = text, source, data, ref
            item.updated_at = datetime.now(UTC)
    else:
        item = db.get(Excerpt, key)
    db.commit()
    return views(db, user, role, [item])[0] | {"existing": key is None}


def valid_png(data, width):
    if not data.startswith(b"\x89PNG\r\n\x1a\n") or data[12:16] != b"IHDR":
        return False
    if int.from_bytes(data[16:20], "big") != width or not int.from_bytes(
        data[20:24], "big"
    ):
        return False
    i = 8
    decoder = zlib.decompressobj()
    while i + 12 <= len(data):
        end = i + 8 + int.from_bytes(data[i : i + 4], "big")
        if end + 4 > len(data) or zlib.crc32(data[i + 4 : end]) != int.from_bytes(
            data[end : end + 4], "big"
        ):
            return False
        kind = data[i + 4 : i + 8]
        if kind == b"IDAT":
            try:
                decoder.decompress(data[i + 8 : end], 128 * 1024 * 1024)
            except zlib.error:
                return False
            if decoder.unconsumed_tail:
                return False
        if kind == b"IEND":
            return decoder.eof and end + 4 == len(data)
        i = end + 4
    return False


@router.post("/projects/{project_id}/excerpts/figure")
def figure(
    project_id: UUID,
    user: CurrentUser,
    db: Db,
    file: UploadFile,
    stat_id: Annotated[UUID, Form()],
    width: Annotated[Literal["full", "half"], Form()],
    title: Annotated[Title, Form()],
    note: Annotated[str | None, Form(max_length=5000)] = None,
):
    role = require_project(db, project_id, user, ADD)
    human_only(user)
    _, ref = stat_ref(db, project_id, stat_id)
    limit = 5 * 1024 * 1024
    raw = file.file.read(limit + 1)
    if len(raw) > limit:
        raise invalid("图片不能超过 5 MB")
    if not valid_png(raw, 3543 if width == "full" else 1772):
        raise invalid("请上传与所选宽度相符的 PNG 图片")
    item = Excerpt(
        id=uuid4(),
        project_id=project_id,
        created_by=user.id,
        kind="figure",
        ref=ref,
        content={"width": width},
        title=title,
        text=title,
        source=stat_source(ref),
        note=note,
    )
    path = excerpt_path(item.id)
    path.parent.mkdir(exist_ok=True, parents=True)
    try:
        path.write_bytes(raw)
        db.add(item)
        db.commit()
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return views(db, user, role, [item])[0] | {"existing": False}


def load(db, user, key):
    item = db.get(Excerpt, key)
    if not item:
        raise not_found("摘录")
    return item, require_project(db, item.project_id, user)


@router.get("/excerpts/{item_id}/image")
def image(item_id: UUID, user: CurrentUser, db: Db):
    item, _ = load(db, user, item_id)
    path = excerpt_path(item.id)
    if item.kind != "figure" or not path.is_file():
        raise not_found("图片")
    return FileResponse(path, media_type="image/png")


@router.patch("/excerpts/{item_id}")
def edit(item_id: UUID, body: Edit, user: CurrentUser, db: Db):
    human_only(user)
    item, role = load(db, user, item_id)
    if item.created_by != user.id:
        raise forbidden()
    if "title" in body.model_fields_set:
        if item.kind not in ("table", "figure") or not body.title:
            raise invalid("请填写表题或图题")
        item.title = body.title
        item.text = (
            table_text(body.title, item.content, item.ref)
            if item.kind == "table"
            else body.title
        )
    if "note" in body.model_fields_set:
        item.note = body.note
    item.updated_at = datetime.now(UTC)
    db.commit()
    return views(db, user, role, [item])[0]


@router.delete("/excerpts/{item_id}", status_code=204)
def remove(item_id: UUID, user: CurrentUser, db: Db):
    human_only(user)
    item, role = load(db, user, item_id)
    if role not in WRITE and item.created_by != user.id:
        raise forbidden()
    db.delete(item)
    db.commit()
    if item.kind == "figure":
        excerpt_path(item_id).unlink(missing_ok=True)


@router.delete("/projects/{project_id}/excerpts")
def clear(project_id: UUID, user: CurrentUser, db: Db, mine: bool = False):
    from sqlalchemy import delete

    human_only(user)
    require_project(db, project_id, user)
    if not mine:
        raise ApiError(422, "MINE_REQUIRED", "只能清空自己加入的摘录")
    removed = db.execute(
        delete(Excerpt)
        .where(Excerpt.project_id == project_id, Excerpt.created_by == user.id)
        .returning(Excerpt.id, Excerpt.kind)
    ).all()
    db.commit()
    for key, kind in removed:
        if kind == "figure":
            excerpt_path(key).unlink(missing_ok=True)
    return {"deleted": len(removed)}


@router.post("/projects/{project_id}/excerpts/export")
def export(project_id: UUID, body: ExportInput, user: CurrentUser, db: Db):
    require_project(db, project_id, user)
    stmt = selected(project_id, user.id, mine=body.mine, excerpt_ids=body.excerpt_ids)
    if not db.scalar(stmt.exists().select()):
        raise invalid("没有可导出的摘录")
    if body.format != "docx" and not db.scalar(
        stmt.where(Excerpt.kind == "example").exists().select()
    ):
        raise invalid("没有例句可导出")
    params = {
        "source": "excerpts",
        "project_id": str(project_id),
        **body.model_dump(mode="json", exclude_none=True),
    }
    job = enqueue(db, "export", params, user.id, project_id)
    db.commit()
    return job_view(job)
