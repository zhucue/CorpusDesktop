"""Document metadata fields and subcorpus filters.

A field is `number` when every non-null value in the corpus is a JSON number; that is
what engine.cwb.build zero-pads for range filters.
"""

import json
import math

from fastapi.encoders import jsonable_encoder
from sqlalchemy import Numeric, and_, cast, false, func, or_, select, text

from engine.parsers.table import ROW_INDEX
from services.api.errors import ApiError
from services.api.models import Document

VALUES_LIMIT = 100

FIELDS_SQL = text(
    """
    SELECT e.key,
           bool_and(jsonb_typeof(e.value) = 'number') AS numeric,
           count(DISTINCT e.value #>> '{}') AS distinct_values
    FROM documents d, jsonb_each(d.metadata) e
    WHERE d.corpus_id = :corpus_id AND jsonb_typeof(e.value) <> 'null'
    GROUP BY e.key
    ORDER BY e.key
    """
)

VALUES_SQL = text(
    """
    SELECT DISTINCT d.metadata ->> :key AS v
    FROM documents d
    WHERE d.corpus_id = :corpus_id AND d.metadata ->> :key IS NOT NULL
    """
)


def row_index(key):
    return key.lower() in ("idx", "index") or ROW_INDEX.fullmatch(key)


def check_base(base, current, row):
    if not current or base.keys() != current.keys():
        raise ApiError(422, "VALIDATION_ERROR", "请提供本次修改字段的原值")
    if any(
        base[k] != v or isinstance(base[k], bool) != isinstance(v, bool)
        for k, v in current.items()
    ):
        raise ApiError(
            409,
            "EDIT_CONFLICT",
            "别人刚改过，请看最新内容",
            {"current": jsonable_encoder(row)},
        )


def parse_filter(raw):
    if raw is None:
        return {}
    try:
        result = json.loads(raw)
    except ValueError:
        result = None
    if not isinstance(result, dict):
        raise ApiError(422, "INVALID_FILTER", "筛选条件须为对象")
    return result


def field_types(db, corpus_id) -> dict[str, str]:
    rows = db.execute(FIELDS_SQL, {"corpus_id": corpus_id})
    return {key: "number" if numeric else "string" for key, numeric, _ in rows}


def remember_fields(corpus, existing, added):
    """JSONB objects lose key order. Store just the column names in an ordered array."""
    meta = corpus.meta or {}
    order = list(dict.fromkeys([*meta.get("field_order", []), *existing, *added]))
    if order and order != meta.get("field_order"):
        corpus.meta = {**meta, "field_order": order}


def metadata_fields(db, corpus):
    corpus_id = corpus.id
    fields = []
    for key, numeric, distinct in db.execute(FIELDS_SQL, {"corpus_id": corpus_id}):
        if row_index(key):
            continue
        item = {"field": key, "type": "number" if numeric else "string"}
        if distinct <= VALUES_LIMIT:
            values = db.scalars(VALUES_SQL, {"corpus_id": corpus_id, "key": key}).all()
            item["values"] = (
                sorted((float(v) if "." in v else int(v)) for v in values)
                if numeric
                else sorted(values)
            )
        fields.append(item)
    order = {k: i for i, k in enumerate((corpus.meta or {}).get("field_order", []))}
    return sorted(fields, key=lambda f: order.get(f["field"], len(order)))


def _scalar_ok(value, kind):
    if kind == "number":
        return type(value) is int or isinstance(value, float) and math.isfinite(value)
    return isinstance(value, str)


def validate_filter(filter_, fields, *, table=False):
    """Raise 422 unless filter matches `{field: value | [values] | {gte, lte}}`."""
    if not isinstance(filter_, dict):
        raise ApiError(422, "INVALID_FILTER", "筛选条件须为对象")
    for field, cond in filter_.items():
        kind = fields.get(field)
        if kind is None or row_index(field):
            raise ApiError(422, "INVALID_FILTER", f"未知元数据字段：{field}")
        if isinstance(cond, list):
            ok = bool(cond) and all(
                (table and v is None) or _scalar_ok(v, kind) for v in cond
            )
        elif table and isinstance(cond, dict) and set(cond) == {"contains"}:
            ok = kind == "string" and isinstance(cond["contains"], str)
        elif isinstance(cond, dict):
            ok = (
                kind == "number"
                and bool(cond)
                and set(cond) <= {"gte", "lte"}
                and all(_scalar_ok(v, kind) for v in cond.values())
            )
        else:
            ok = _scalar_ok(cond, kind)
        if not ok:
            raise ApiError(422, "INVALID_FILTER", f"字段 {field} 的条件格式不正确")


def column(field, kind):
    raw = Document.meta[field].astext
    return cast(raw, Numeric) if kind == "number" else raw


def value_clause(col, condition):
    if isinstance(condition, list):
        clause = col.in_([v for v in condition if v is not None])
        return or_(clause, col.is_(None)) if None in condition else clause
    if not isinstance(condition, dict):
        return col == condition
    if "contains" in condition:
        return col.icontains(condition["contains"], autoescape=True)
    limits = []
    if "gte" in condition:
        limits.append(col >= condition["gte"])
    if "lte" in condition:
        limits.append(col <= condition["lte"])
    return and_(*limits)


def filter_clause(filter_, fields, *, table=False):
    # A saved condition can outlive its field or the field's type. A new
    # table request must instead report the invalid condition to its caller.
    try:
        validate_filter(filter_, fields, table=table)
    except ApiError:
        if table:
            raise
        return false()
    return and_(
        *(value_clause(column(key, fields[key]), cond) for key, cond in filter_.items())
    )


def document_stats(db, where):
    """Use the same word count as statistics, or None until every document is counted."""
    docs, sentences, counted, words = db.execute(
        select(
            func.count(),
            func.coalesce(func.sum(Document.sentence_count), 0),
            func.count(Document.word_count),
            func.coalesce(func.sum(Document.word_count), 0),
        ).where(*where)
    ).one()
    return {
        "documents": docs,
        "sentences": int(sentences),
        "tokens": int(words) if counted == docs else None,
    }


def subcorpus_stats(db, sub):
    fields = field_types(db, sub.corpus_id)
    where = [Document.corpus_id == sub.corpus_id]
    if sub.filter:
        where.append(filter_clause(sub.filter, fields))
    return document_stats(db, where)
