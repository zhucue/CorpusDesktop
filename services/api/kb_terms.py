"""Terms (contracts/p4.md §四 术语): CRUD, extraction jobs, corpus examples, export jobs.

Write roles as for documents; confirming needs a cookie session. An agent token may list terms, create drafts
and start extraction; editing, confirming, deleting and adding examples are cookie-only.
"""

import re
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, model_validator
from sqlalchemy import exists, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError

from engine.kb.terms import lang_code
from services.api.access import READ, WRITE, Paging, load_corpus, require_project
from services.api.auth import CurrentUser, Db
from services.api.errors import ApiError, forbidden, not_found
from services.api.jobs import enqueue
from services.api.kb import EDIT, cookie_only, is_bearer
from services.api.metadata import (
    check_base,
    parse_filter,
    validate_filter,
    value_clause,
)
from services.api.models import Document, KbDocument, KbTerm, Subcorpus
from services.api.search import Scope, reject_cross_sentence, resolve_scope
from services.api.usage import check_quota
from services.api.views import job_view, term_view

router = APIRouter(prefix="/api")

MAX_EXAMPLES = 50
_CJK = re.compile(r"[㐀-䶿一-鿿豈-﫿]")


def now():
    return datetime.now(UTC)


def guess_language(term):
    return "zh" if _CJK.search(term) else "en"


class Translation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    language: str = Field(min_length=1, max_length=20)
    text: str = Field(min_length=1, max_length=500)


class Example(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=5000)
    source: str = Field(default="", max_length=1000)
    hit_id: str | None = Field(default=None, max_length=200)
    document_id: UUID | None = None
    start_cp: int | None = Field(default=None, ge=0)
    end_cp: int | None = Field(default=None, ge=0)


def _empty_to_none(value):
    return None if value == "" else value


OptionalText = Annotated[str | None, BeforeValidator(_empty_to_none)]


class TermFields(BaseModel):
    model_config = ConfigDict(extra="forbid")
    translations: list[Translation] | None = Field(default=None, max_length=20)
    definition: OptionalText = Field(default=None, max_length=5000)
    domain: OptionalText = Field(default=None, max_length=200)
    examples: list[Example] | None = Field(default=None, max_length=MAX_EXAMPLES)
    source: Literal["manual", "corpus", "literature", "model"] | None = None
    status: Literal["draft", "confirmed"] | None = None


class TermInput(TermFields):
    term: str = Field(min_length=1, max_length=200)
    language: str | None = Field(default=None, min_length=1, max_length=20)


class TermPatch(TermFields):
    base: dict
    term: str | None = Field(default=None, min_length=1, max_length=200)
    language: str | None = Field(default=None, min_length=1, max_length=20)


class Selection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    term_ids: list[UUID] | None = Field(default=None, min_length=1)
    filter: dict | None = None
    q: str | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def selector(self):
        if (self.term_ids is None) == (self.filter is None) or (
            self.q is not None and self.term_ids is not None
        ):
            raise ValueError("请选择术语或筛选条件")
        return self


class TermChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["confirmed", "draft"] | None = None
    domain: OptionalText = Field(default=None, max_length=200)


class Batch(Selection):
    set: TermChanges


class ExtractInput(BaseModel):
    source: Literal["corpus", "literature"]
    scope: Scope | None = None
    document_ids: list[UUID] | None = Field(default=None, min_length=1, max_length=20)
    method: Literal["pos_pattern", "model"] = "pos_pattern"
    top: int = Field(default=100, ge=1, le=500)
    min_freq: int = Field(default=2, ge=1)
    language: str | None = Field(
        default=None, max_length=20
    )  # only candidates in this language

    @model_validator(mode="after")
    def by_source(self):
        if self.source == "corpus" and self.scope is None:
            raise ValueError("从语料抽取术语时，请选择语料范围")
        if self.source == "literature" and (
            not self.document_ids or self.method != "model"
        ):
            raise ValueError("从文献抽取术语时，请选择文献并使用模型抽取")
        return self


class ExportInput(BaseModel):
    format: Literal["csv", "xlsx", "tbx"]
    status: Literal["draft", "confirmed"] | None = None


def _load(db, term_id, user, roles, *, lock=False) -> tuple[KbTerm, str]:
    term = db.get(KbTerm, term_id, with_for_update=lock)
    if not term:
        raise not_found("术语")
    return term, require_project(db, term.project_id, user, roles)


def _hit_key(e) -> tuple:
    get = e.get if isinstance(e, dict) else lambda k: getattr(e, k)
    return (str(get("document_id")), get("start_cp"), get("end_cp"))


def _check_examples(db, user, examples, stored=()):
    """Examples from the corpus: a document the user can read, and a hit inside one sentence (422
    HIT_CROSSES_SENTENCE). Examples already stored on the term (`stored`) are not judged again."""
    known = {_hit_key(x) for x in stored}
    for e in examples or []:
        if e.document_id:  # a corpus document the user can read
            doc = db.get(Document, e.document_id)
            if not doc:
                raise not_found("文档")
            load_corpus(db, doc.corpus_id, user)
            if (
                e.start_cp is not None
                and e.end_cp is not None
                and _hit_key(e) not in known
            ):
                reject_cross_sentence(db, doc.id, e.start_cp, e.end_cp)


def _apply(term, body, user, fields):
    for key in fields:
        value = getattr(body, key)
        if key in ("translations", "examples"):  # None clears to []
            value = [v.model_dump(mode="json", exclude_none=True) for v in value or []]
        elif key in ("term", "language") and value is not None:
            value = value.strip()
        setattr(term, key, value)
    if "status" in fields:
        term.confirmed_by = user.id if term.status == "confirmed" else None


def _commit(db):
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise ApiError(409, "TERM_EXISTS", "该语言下已有同名术语") from None


def _translations(key, condition):
    row = func.jsonb_array_elements(KbTerm.translations, type_=JSONB).column_valued(
        "translation"
    )
    return exists(select(1).where(value_clause(row[key].astext, condition)))


def _term_where(project_id, filters, q, *, exclude_status=False):
    fields = ("status", "language", "translation_language", "domain", "definition")
    validate_filter(filters, dict.fromkeys(fields, "string"), table=True)
    where = [KbTerm.project_id == project_id]
    if q:
        where.append(
            or_(
                KbTerm.term.icontains(q, autoescape=True),
                _translations("text", {"contains": q}),
            )
        )
    for key, cond in filters.items():
        if key == "status" and exclude_status:
            continue
        if key == "translation_language":
            clause = _translations("language", cond)
            if isinstance(cond, list) and None in cond:
                clause = or_(clause, KbTerm.translations == [])
            where.append(clause)
        else:
            where.append(value_clause(getattr(KbTerm, key), cond))
    return where


@router.get("/projects/{project_id}/kb/terms")
def list_terms(
    project_id: UUID,
    user: CurrentUser,
    db: Db,
    paging: Paging,
    q: str | None = Query(default=None, max_length=200),
    status: Literal["draft", "confirmed"] | None = None,
    language: str | None = Query(default=None, max_length=20),
    filter: str | None = None,
    sort: str | None = None,
):
    require_project(db, project_id, user)
    filters = parse_filter(filter)
    where = _term_where(project_id, filters, q, exclude_status=True)
    if language:
        where.append(KbTerm.language == lang_code(language))
    counts = {"draft": 0, "confirmed": 0}
    counts.update(
        db.execute(
            select(KbTerm.status, func.count()).where(*where).group_by(KbTerm.status)
        ).all()
    )
    if status:
        where.append(KbTerm.status == status)
    if "status" in filters:
        where.append(value_clause(KbTerm.status, filters["status"]))
    order = [KbTerm.created_at.desc(), KbTerm.term]
    if sort is not None:
        key = sort.removeprefix("-")
        if key not in ("term", "domain", "updated_at"):
            raise ApiError(422, "VALIDATION_ERROR", "排序字段无效")
        col = getattr(KbTerm, key)
        order = [(col.desc() if sort.startswith("-") else col.asc()).nulls_last()]
    stmt = select(KbTerm).where(*where).order_by(*order, KbTerm.id)
    domains = db.scalars(
        select(KbTerm.domain)
        .where(
            KbTerm.project_id == project_id,
            KbTerm.domain.is_not(None),
        )
        .distinct()
        .order_by(KbTerm.domain)
    ).all()
    return {**paging.run(db, stmt, term_view), "counts": counts, "domains": domains}


def _selected(db, project_id, body):
    where = _term_where(project_id, body.filter or {}, body.q)
    if body.term_ids:
        where.append(KbTerm.id.in_(body.term_ids))
    rows = db.scalars(
        select(KbTerm).where(*where).order_by(KbTerm.id).with_for_update()
    ).all()
    if body.term_ids and len(rows) != len(set(body.term_ids)):
        raise not_found("术语")
    return rows


@router.patch("/projects/{project_id}/kb/terms")
def patch_terms(project_id: UUID, body: Batch, user: CurrentUser, db: Db):
    require_project(db, project_id, user, EDIT)
    cookie_only(user)
    changes = body.set.model_dump(exclude_unset=True)
    if not changes or ("status" in changes and body.set.status is None):
        raise ApiError(422, "VALIDATION_ERROR", "请填写要修改的状态或领域")
    updated = 0
    for row in _selected(db, project_id, body):
        fields = [k for k, v in changes.items() if getattr(row, k) != v]
        if fields:
            _apply(row, body.set, user, fields)
            row.updated_at = now()
            updated += 1
    db.commit()
    return {"updated": updated}


@router.post("/projects/{project_id}/kb/terms/delete")
def delete_terms(project_id: UUID, body: Selection, user: CurrentUser, db: Db):
    role = require_project(db, project_id, user, EDIT)
    cookie_only(user)
    rows = _selected(db, project_id, body)
    if role not in WRITE:
        others = sum(t.created_by != user.id for t in rows)
        if others:
            raise ApiError(403, "FORBIDDEN", f"其中 {others} 条是别人建的，不能删除")
    for t in rows:
        db.delete(t)
    db.commit()
    return {"deleted": len(rows)}


@router.get("/kb/terms/{term_id}")
def get_term(term_id: UUID, user: CurrentUser, db: Db):
    return term_view(_load(db, term_id, user, READ)[0])


@router.post("/projects/{project_id}/kb/terms")
def create_term(project_id: UUID, body: TermInput, user: CurrentUser, db: Db):
    require_project(db, project_id, user, EDIT)
    if is_bearer(user) and body.status == "confirmed":
        raise forbidden()
    _check_examples(db, user, body.examples)
    term = KbTerm(
        project_id=project_id,
        term=body.term.strip(),
        language=lang_code(body.language)
        if body.language
        else guess_language(body.term),
        status=body.status or "draft",
        source=body.source or ("model" if is_bearer(user) else "manual"),
        created_by=user.id,
    )
    fields = [
        k
        for k in ("translations", "definition", "domain", "examples")
        if k in body.model_fields_set
    ]
    _apply(term, body, user, fields)
    if term.status == "confirmed":
        term.confirmed_by = user.id
    db.add(term)
    _commit(db)
    return term_view(term)


@router.patch("/kb/terms/{term_id}")
def patch_term(term_id: UUID, body: TermPatch, user: CurrentUser, db: Db):
    term, _ = _load(db, term_id, user, EDIT, lock=True)
    cookie_only(user)
    current = term_view(term)
    base = {
        k: _empty_to_none(v) if k in ("domain", "definition") else v
        for k, v in body.base.items()
    }
    check_base(base, {k: current[k] for k in body.model_fields_set - {"base"}}, current)
    _check_examples(db, user, body.examples, term.examples or [])
    fields = [
        k
        for k in body.model_fields_set - {"base"}
        if getattr(body, k) is not None or k in ("definition", "domain")
    ]
    if "language" in fields:
        body.language = lang_code(body.language)
    _apply(term, body, user, fields)
    term.updated_at = now()
    _commit(db)
    return term_view(term)


@router.delete("/kb/terms/{term_id}", status_code=204)
def delete_term(term_id: UUID, user: CurrentUser, db: Db):
    term, role = _load(db, term_id, user, READ)
    cookie_only(user)
    if role not in WRITE and term.created_by != user.id:
        raise forbidden()
    db.delete(term)
    db.commit()


@router.post("/kb/terms/{term_id}/examples")
def add_example(term_id: UUID, body: Example, user: CurrentUser, db: Db):
    term, _ = _load(db, term_id, user, EDIT, lock=True)
    cookie_only(user)
    _check_examples(db, user, [body])
    if len(term.examples) >= MAX_EXAMPLES:
        raise ApiError(422, "TOO_MANY_EXAMPLES", f"每个术语最多 {MAX_EXAMPLES} 条例句")
    term.examples = [*term.examples, body.model_dump(mode="json", exclude_none=True)]
    term.updated_at = now()
    db.commit()
    return term_view(term)


TERM_LANGUAGES = ("zh", "en")  # languages with POS patterns (engine/kb/terms.py)


def _check_term_languages(corpus, language):
    """Corpus term extraction relies on zh / en POS patterns (contracts/p10.md §八): the requested language,
    else every language of the corpus (as indexed), must be one of them."""
    langs = (
        [lang_code(language)]
        if language
        else (corpus.meta or {}).get("languages") or [lang_code(corpus.language)]
    )
    other = sorted({x for x in langs if x not in ("", "auto", *TERM_LANGUAGES)})
    if not other:
        return
    hint = (
        "；可指定语言 zh 或 en 只抽取该语言"
        if not language and set(langs) & set(TERM_LANGUAGES)
        else ""
    )
    raise ApiError(
        422,
        "LANGUAGE_UNSUPPORTED",
        f"术语抽取的词性模式只支持中文与英文，暂不支持：{'、'.join(other)}{hint}",
    )


@router.post("/projects/{project_id}/kb/terms/extract")
def extract(project_id: UUID, body: ExtractInput, user: CurrentUser, db: Db):
    require_project(db, project_id, user, EDIT)
    if body.source == "corpus":
        corpus = resolve_scope(db, body.scope, user)  # access and index checks
        if (
            body.scope.subcorpus_id
            and db.get(Subcorpus, body.scope.subcorpus_id).project_id != project_id
        ):
            raise forbidden()
        if corpus.project_id not in (None, project_id):
            raise forbidden()
        _check_term_languages(corpus, body.language)
    else:
        docs = db.scalars(
            select(KbDocument).where(KbDocument.id.in_(body.document_ids))
        ).all()
        if len(docs) != len(set(body.document_ids)) or any(
            d.project_id != project_id for d in docs
        ):
            raise not_found("文档")
        if any(not d.chunk_count for d in docs):
            raise ApiError(409, "DOCUMENT_NOT_READY", "文档尚未导入完成")
    if body.source == "literature" or body.method == "model":
        check_quota(db, user)
    params = {"project_id": str(project_id), **body.model_dump(mode="json")}
    job = enqueue(db, "kb_extract", params, user.id, project_id)
    db.commit()
    return job_view(job)


@router.post("/projects/{project_id}/kb/terms/export")
def export_terms(project_id: UUID, body: ExportInput, user: CurrentUser, db: Db):
    require_project(db, project_id, user)
    params = {"source": "kb_terms", "project_id": str(project_id), **body.model_dump()}
    job = enqueue(db, "export", params, user.id, project_id)
    db.commit()
    return job_view(job)
