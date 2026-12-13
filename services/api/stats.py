"""Statistics (contracts/p15.md §六): requests are checked here and computed by the worker as `stats` jobs.

Every query of a statistic has the hits search finds for it with its default conditions. A whole query of one `[标签]`
counts spans: the distribution, the comparison and tidy data take it."""

import json
import os
import re
import struct
import sys
from array import array
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select

from engine import query
from engine.methods import OUTDATED
from engine.metrics import lang_code
from services.api import effective, reference_wordlists, stoplists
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
from services.api.metadata import field_types
from services.api.models import Document, StatResult, Subcorpus
from services.api.search import (
    AlignedInput,
    LayersInput,
    Scope,
    SearchDefinition,
    SearchLayers,
    StrictInput,
    check_pos,
    check_version,
    corpus_tagset,
    pinned_layers,
    plan_request,
    resolve_scope,
)
from services.api.views import SCHEMA, is_outdated, job_view, stat_view

router = APIRouter(prefix="/api")

# every row is kept and read a page at a time; the other methods keep the first `top` rows
PAGED = ("frequency", "keywords", "ngrams", "collocations", "breakdown")
LABEL_UNITS = ("span_label", "relation_label")
Unit = Literal["word", "lemma"]
Likelihood = Literal["ll4", "ll2"]
Threshold = Literal[
    "all",
    "p05",
    "p01",
    "p001",
    "p0001",
    "p05_bonf",
    "p01_bonf",
    "p001_bonf",
    "p0001_bonf",
]
_PARTS = re.compile(r"^(document|segments|field:.+)$")
_BY = re.compile(r"^(word|lemma|pos|left1|right1|meta:.+)$")


class StatsInput(StrictInput):
    project_id: UUID | None = None  # needed only for a built-in corpus scope


class TopInput(StatsInput):
    top: int = Field(default=200, ge=1, le=2000)


class PagedInput(StatsInput):
    min_freq: int = Field(default=1, ge=1)
    min_range: int = Field(default=1, ge=1)
    # words and lemmas: case variants merge (The / the) unless case_sensitive
    case_sensitive: bool = False


class ListInput(PagedInput):
    stoplist_id: UUID | None = None  # its words are hidden; counts stay (p13 §5.2)


class WordlistRef(BaseModel):
    """A built-in reference word list (contracts/p13.md §六): keyword reference only."""

    wordlist: Literal["be06"]


def _one_word(value, name):
    """A listed item is one word; anything else would silently count 0."""
    if not value.strip().isalpha():
        raise ValueError(f"{name}须为一个词，只含字母或汉字：{value}")


class FrequencyInput(ListInput):
    """pos and deprel are those of the index, or the effective ones of layers.pos / layers.dep; span_label /
    relation_label count effective spans of layers.span / relations of layers.relation (default: the corpus's most
    recently updated layer of that kind)."""

    scope: Scope
    unit: Literal["word", "lemma", "pos", "deprel", "span_label", "relation_label"] = (
        "word"
    )
    pos: str | None = Field(default=None, max_length=20)
    layers: LayersInput | None = None
    # dispersion over parts (contracts/p8.md §二): document | segments | field:<字段>
    dispersion: bool = False
    parts: str = Field(default="document", max_length=210, pattern=_PARTS.pattern)

    @model_validator(mode="after")
    def options_fit(self):
        if self.unit not in ("word", "lemma"):
            if self.case_sensitive:
                raise ValueError("区分大小写只用于词形和词元")
            if self.stoplist_id:
                raise ValueError("停用词表只用于词形和词元")
        if self.pos and self.unit in LABEL_UNITS:
            raise ValueError("标签的频次不能加词性条件")
        if self.parts != "document" and not self.dispersion:
            raise ValueError("parts 只用于离散度，须同时 dispersion=true")
        return self


class NgramsInput(ListInput):
    scope: Scope
    n: int = Field(default=2, ge=2, le=4)
    unit: Unit = "word"
    pos_pattern: list[str | None] | None = None
    contains: str | None = Field(default=None, max_length=200)  # in some slot

    @model_validator(mode="after")
    def options_fit(self):
        if self.pos_pattern is not None and len(self.pos_pattern) != self.n:
            raise ValueError("pos_pattern 长度须等于 n")
        self.contains = (self.contains or "").strip() or None
        if self.contains:
            _one_word(self.contains, "包含的词")
        return self


class CollocationsInput(ListInput):
    scope: Scope
    node: str = Field(min_length=1, max_length=1000)
    window_left: int = Field(default=5, ge=0, le=10)
    window_right: int = Field(default=5, ge=0, le=10)
    # what the collocates are, in the windows and in the scope alike
    unit: Unit = "word"
    pos: str | None = Field(default=None, max_length=20)
    likelihood: Likelihood = "ll4"
    threshold: Threshold = "p05_bonf"
    effect: Literal[
        "mi", "mi3", "t", "z", "dice", "logdice", "delta_p_node", "delta_p_coll"
    ] = "mi"

    @model_validator(mode="after")
    def windows_open(self):
        if self.window_left == 0 and self.window_right == 0:
            raise ValueError("左右窗口不能都为 0")
        return self


class KeywordsInput(ListInput):
    target: Scope
    reference: Scope | WordlistRef  # a scope, or {"wordlist": "be06"}
    unit: Unit = "word"
    likelihood: Likelihood = "ll4"
    threshold: Threshold = "p05_bonf"
    effect: Literal["dice", "log_ratio", "pct_diff", "odds_ratio"] = "dice"
    show_negative: bool = False
    # only these words, whatever the threshold, the minimums and the sign
    items: list[Annotated[str, Field(min_length=1, max_length=200)]] | None = Field(
        default=None, min_length=1, max_length=50
    )

    @model_validator(mode="before")
    @classmethod
    def wordlist_reference(cls, data):
        """{"wordlist": …} is a word list, not a scope (Scope refuses word lists everywhere else)."""
        if isinstance(data, dict) and isinstance(data.get("reference"), dict):
            ref = data["reference"]
            if "wordlist" in ref:
                data = {**data, "reference": WordlistRef.model_validate(ref)}
        return data

    @model_validator(mode="after")
    def options_fit(self):
        if self.items:
            self.items = [x.strip() for x in self.items]
            for item in self.items:
                _one_word(item, "指定词")
        if isinstance(self.reference, WordlistRef) and (
            self.unit != "word" or self.case_sensitive
        ):
            raise ValueError("BE06 只有词形，不能按词元统计或区分大小写")
        return self


class BreakdownInput(PagedInput):
    index_version: str | None = None
    scope: Scope
    query: str = Field(min_length=1, max_length=1000)
    by: str = Field(default="word", max_length=210, pattern=_BY.pattern)
    layers: SearchLayers | None = None


class DistributionInput(TopInput):
    index_version: str | None = None
    scope: Scope
    query: str | None = Field(default=None, max_length=1000)
    field: str = Field(min_length=1, max_length=200)
    bins: int = Field(default=10, ge=1, le=100)
    layers: SearchLayers | None = None
    aligned: AlignedInput | None = None  # translation condition (contracts/p8.md §四)


class TranslationsInput(TopInput):
    index_version: str | None = None
    scope: Scope
    query: str = Field(min_length=1, max_length=1000)
    unit: Unit = "word"
    case_sensitive: bool = False
    target_language: str | None = Field(default=None, min_length=1, max_length=20)
    measure: Literal["dice", "ll"] = "dice"
    top: int = Field(default=100, ge=1, le=2000)
    min_freq: int = Field(default=2, ge=1)
    layers: SearchLayers | None = None


class ExportInput(BaseModel):
    format: Literal["csv", "xlsx", "docx"]


def _check_pos(corpus, *tags):
    for tag in tags:
        if tag:
            check_pos(corpus_tagset(corpus), tag)


def _hit_query(db, user, scope, text, *, field="query", **conditions):
    """(corpus, plan) of the query of a statistic that counts words of the hits."""
    corpus, plan = plan_request(
        db,
        user,
        SearchDefinition(scope=scope, query=text, **conditions),
        field=field,
        position=False,
    )
    if query.pure_span(plan.ast):
        raise ApiError(
            422, "QUERY_INVALID", "该统计不支持单独的 […] 查询，请加上词或词性"
        )
    return corpus, plan


def _check_field(db, corpus, field):
    if field not in field_types(db, corpus.id):
        raise ApiError(422, "INVALID_FIELD", f"未知元数据字段：{field}")


def _project_for(db, user, scope, project_id=None, others=(), message=None):
    """The project a statistic of a scope belongs to (a built-in corpus needs project_id). others: the other
    scopes of the statistic (reference, compared items); each that is not a built-in corpus (a named subcorpus
    counts as its project's) must belong to that project, so the result shows nothing of another project."""
    project = _scope_project_for(db, user, scope, project_id)
    _in_project(db, user, others, project, message)
    return project


def _in_project(db, user, scopes, project, message):
    """Each scope that is not a built-in corpus belongs to the result's project (a named subcorpus counts as its
    project's): a result shows nothing of another project (contracts/p13.md §4.1)."""
    for scope in scopes:
        p = _scope_project(db, user, scope)
        if p is not None and p != project:
            raise ApiError(422, "VALIDATION_ERROR", message)


def _scope_project_for(db, user, scope, project_id):
    corpus = resolve_scope(db, scope, user)
    if scope.subcorpus_id:
        return db.get(Subcorpus, scope.subcorpus_id).project_id
    if corpus.project_id:
        return corpus.project_id
    project_id = project_id or token_project(user)
    if project_id is None:
        raise ApiError(422, "PROJECT_REQUIRED", "内置语料的统计须指定 project_id")
    require_project(db, project_id, user)
    return project_id


def _submit(
    db, user, method, body, scope, extra=None, exclude=(), others=(), message=None
):
    """Queue a stats job; a stoplist_id becomes the snapshot params.stoplist (contracts/p13.md §5.2)."""
    project_id = _project_for(db, user, scope, body.project_id, others, message)
    if getattr(body, "index_version", None) is not None:
        check_version(body.index_version, resolve_scope(db, scope, user).index_version)
    dump = body.model_dump(mode="json", exclude={"project_id", "stoplist_id", *exclude})
    params = {"schema": SCHEMA, "method": method, **dump}
    if isinstance(body, ListInput):
        params["stoplist"] = body.stoplist_id and stoplists.snapshot(
            db, body.stoplist_id, project_id, user
        )
    params.update(extra or {})
    job = enqueue(db, "stats", params, user.id, project_id)
    db.commit()
    return job_view(job)


def _same_scope(a, b) -> bool:
    """Target and reference are the same input (an empty filter restricts nothing)."""
    return (a.corpus_id, a.subcorpus_id, a.filter or None) == (
        b.corpus_id,
        b.subcorpus_id,
        b.filter or None,
    )


NO_DEPENDENCIES = "该语料没有依存标注，请先在标注页建依存层"


@router.post("/stats/frequency")
def frequency(body: FrequencyInput, user: CurrentUser, db: Db):
    corpus = resolve_scope(db, body.scope, user)
    _check_pos(corpus, body.pos)
    if body.parts.startswith("field:"):
        _check_field(db, corpus, body.parts[6:])
    layers = effective.check_layers(db, body.layers, corpus, user)
    if body.unit in LABEL_UNITS:
        kind = body.unit.split("_")[0]
        layer = layers[kind] or effective.default_layer(db, corpus, user, kind)
        if layer is None:
            raise ApiError(422, "INVALID_LAYER", f"该语料库没有 {kind} 标注层")
        chosen = (body.layers or LayersInput()).model_copy(update={kind: layer.id})
        body = body.model_copy(update={"layers": chosen})
    if body.unit == "deprel" and not (layers["dep"] or _indexed(corpus, "deprel")):
        raise ApiError(422, "NO_DEPENDENCIES", NO_DEPENDENCIES)
    return _submit(db, user, "frequency", body, body.scope)


@router.post("/stats/ngrams")
def ngrams(body: NgramsInput, user: CurrentUser, db: Db):
    corpus = resolve_scope(db, body.scope, user)
    _check_pos(corpus, *(body.pos_pattern or []))
    return _submit(db, user, "ngrams", body, body.scope)


@router.post("/stats/collocations")
def collocations(body: CollocationsInput, user: CurrentUser, db: Db):
    corpus, plan = _hit_query(
        db,
        user,
        body.scope,
        body.node,
        field="node",
        case_sensitive=body.case_sensitive,
    )
    _check_pos(corpus, body.pos)
    extra = {"layers": _plan_layers(plan)}
    return _submit(db, user, "collocations", body, body.scope, extra)


def _scope_project(db, user, scope):
    """Project of a scope (after access checks); None for a built-in corpus."""
    corpus = resolve_scope(db, scope, user)
    if scope.subcorpus_id:
        return db.get(Subcorpus, scope.subcorpus_id).project_id
    return corpus.project_id


@router.post("/stats/keywords")
def keywords(body: KeywordsInput, user: CurrentUser, db: Db):
    resolve_scope(db, body.target, user)
    others = []
    if isinstance(body.reference, WordlistRef):
        reference_wordlists.ready_list(db, body.reference.wordlist)
    else:
        resolve_scope(db, body.reference, user)
        if _same_scope(body.reference, body.target):
            raise ApiError(422, "VALIDATION_ERROR", "参照与目标相同，请选择另一个参照")
        others = [body.reference]
    message = "目标与参照范围须在同一项目内"
    return _submit(
        db, user, "keywords", body, body.target, others=others, message=message
    )


@router.post("/stats/breakdown")
def breakdown(body: BreakdownInput, user: CurrentUser, db: Db):
    corpus, plan = _hit_query(
        db,
        user,
        body.scope,
        body.query,
        layers=body.layers,
        case_sensitive=body.case_sensitive,
    )
    if body.by.startswith("meta:"):
        _check_field(db, corpus, body.by[5:])
    return _submit(db, user, "breakdown", _pinned(body, plan), body.scope)


@router.post("/stats/translations")
def translations(body: TranslationsInput, user: CurrentUser, db: Db):
    corpus = resolve_scope(db, body.scope, user)
    if not corpus.parallel:
        raise ApiError(422, "NOT_PARALLEL", "译法统计只能用于平行语料")
    corpus, plan = _hit_query(
        db,
        user,
        body.scope,
        body.query,
        layers=body.layers,
        case_sensitive=body.case_sensitive,
    )
    if body.target_language is not None:
        languages = db.scalars(
            select(Document.language).where(Document.corpus_id == corpus.id).distinct()
        ).all()
        if body.target_language not in languages:
            raise ApiError(
                422,
                "VALIDATION_ERROR",
                f"该平行语料没有 {body.target_language} 一侧（现有：{'、'.join(sorted(languages))}）",
            )
    return _submit(db, user, "translations", _pinned(body, plan), body.scope)


@router.post("/stats/distribution")
def distribution(body: DistributionInput, user: CurrentUser, db: Db):
    if body.query:
        conditions = {"aligned": body.aligned, "layers": body.layers}
        _, plan = plan_request(
            db,
            user,
            SearchDefinition(scope=body.scope, query=body.query, **conditions),
            position=False,
        )
        body = _pinned(body, plan)
    elif body.aligned:
        raise ApiError(422, "VALIDATION_ERROR", "译文条件须与查询式一起使用")
    if body.field != "position":
        corpus = resolve_scope(db, body.scope, user)
        _check_field(db, corpus, body.field)
    return _submit(db, user, "distribution", body, body.scope)


# ---------------------------------------------------------------- P10 (contracts/p10.md §一~§五)

TextMetric = Literal[
    "words",
    "sentences",
    "ttr",
    "sttr",
    "mtld",
    "lexical_density",
    "mean_sentence_length",
    "mean_dependency_distance",
    "flesch_reading_ease",
    "flesch_kincaid_grade",
]
FieldName = Annotated[str, Field(min_length=1, max_length=200)]
HitQuery = Annotated[str, Field(min_length=1, max_length=1000)]


class TextMetricsInput(TopInput):
    scope: Scope
    metrics: list[TextMetric] | None = Field(default=None, min_length=1)
    group_by: FieldName | None = None
    sttr_window: int = Field(default=1000, ge=10, le=100_000)
    top: int = Field(default=2000, ge=1, le=100_000)  # documents shown


class VocabProfileInput(TopInput):
    scope: Scope
    list_id: UUID
    by: FieldName = "corpus"  # corpus | document | <metadata field>
    top: int = Field(default=2000, ge=1, le=100_000)


class TidyExportInput(StrictInput):
    index_version: str | None = None
    project_id: UUID | None = None  # built-in corpus scope
    scope: Scope
    queries: list[HitQuery] = Field(default=[], max_length=10)
    metrics: bool = False
    format: Literal["csv", "xlsx"] = "csv"


class CompareItem(StrictInput):
    label: Annotated[str, Field(min_length=1, max_length=100)]
    scope: Scope
    query: HitQuery


class CompareInput(TopInput):
    items: list[CompareItem] = Field(min_length=2, max_length=10)
    by: FieldName | None = None
    test: Literal["none", "mann_whitney", "spearman"] = "none"

    @model_validator(mode="after")
    def test_fits(self):
        if self.test == "mann_whitney" and len(self.items) != 2:
            raise ValueError("Mann-Whitney 检验需要恰好两项")
        if self.test == "spearman" and not self.by:
            raise ValueError("Spearman 检验需要 by（数值字段）")
        return self


class SketchInput(TopInput):
    scope: Scope
    pos: str | None = Field(default=None, max_length=20)
    layers: LayersInput | None = None  # layers.dep: the dependency layer
    min_freq: int = Field(default=2, ge=1)
    top: int = Field(default=25, ge=1, le=500)  # per relation column

    @model_validator(mode="after")
    def only_dependencies(self):
        if self.layers and self.layers.model_dump(exclude={"dep"}, exclude_none=True):
            raise ValueError("词汇画像和近义词对比只能指定依存层")
        return self


class WordSketchInput(SketchInput):
    lemma: FieldName


class SketchDiffInput(SketchInput):
    lemma_a: FieldName
    lemma_b: FieldName

    @model_validator(mode="after")
    def different(self):
        if self.lemma_a.strip().lower() == self.lemma_b.strip().lower():
            raise ValueError("两个词元相同")
        return self


def _pinned(body, plan):
    """body with the span layer its query uses, so the job reads that one."""
    return body.model_copy(update={"layers": pinned_layers(plan, body.layers)})


def _plan_layers(plan) -> dict | None:
    """The layers a query reads, for a job whose request names none."""
    layers = pinned_layers(plan, None)
    return layers and layers.model_dump(mode="json", exclude_none=True)


def _query_layers(db, user, scope, text, field):
    """Check the query of a tidy export or comparison; the layers its job reads, or None."""
    _, plan = plan_request(
        db, user, SearchDefinition(scope=scope, query=text), field=field, position=False
    )
    return _plan_layers(plan)


@router.post("/stats/text_metrics")
def text_metrics(body: TextMetricsInput, user: CurrentUser, db: Db):
    corpus = resolve_scope(db, body.scope, user)
    if body.group_by:
        _check_field(db, corpus, body.group_by)
    return _submit(db, user, "text_metrics", body, body.scope)


def _corpus_languages(corpus) -> set:
    """Language codes of a corpus: the index profile's languages, else its declared language."""
    langs = (corpus.meta or {}).get("languages") or [corpus.language]
    return {lang_code(x) for x in langs if x}


@router.post("/stats/vocab_profile")
def vocab_profile(body: VocabProfileInput, user: CurrentUser, db: Db):
    from services.api.vocab import load_list

    corpus = resolve_scope(db, body.scope, user)
    if body.by not in ("corpus", "document"):
        _check_field(db, corpus, body.by)
    project_id = _project_for(db, user, body.scope, body.project_id)
    v = load_list(db, body.list_id, user, project_id)
    if v.language and lang_code(v.language) not in _corpus_languages(corpus):
        raise ApiError(422, "VALIDATION_ERROR", "词表语言与语料不一致")
    db.commit()  # the built-in list, inserted on first use
    return _submit(db, user, "vocab_profile", body, body.scope)


@router.post("/stats/tidy_export")
def tidy_export(body: TidyExportInput, user: CurrentUser, db: Db):
    if body.index_version is not None:
        check_version(
            body.index_version, resolve_scope(db, body.scope, user).index_version
        )
    project_id = _project_for(db, user, body.scope, body.project_id)
    layers = [
        _query_layers(db, user, body.scope, q, f"queries.{i}")
        for i, q in enumerate(body.queries)
    ]
    params = {
        "source": "tidy",
        **body.model_dump(mode="json", exclude={"project_id", "format"}),
        "query_layers": layers,
        # csv: the table and its codebook in one zip
        "format": "zip" if body.format == "csv" else "xlsx",
        "table_format": body.format,
    }
    job = enqueue(db, "export", params, user.id, project_id)
    db.commit()
    return job_view(job)


@router.post("/stats/compare")
def compare(body: CompareInput, user: CurrentUser, db: Db):
    layers = []
    for i, item in enumerate(body.items):
        corpus = resolve_scope(db, item.scope, user)
        layers.append(
            _query_layers(db, user, item.scope, item.query, f"items.{i}.query")
        )
        if body.by:
            types = field_types(db, corpus.id)
            if body.by not in types:
                raise ApiError(
                    422, "INVALID_FIELD", f"{item.label}：未知元数据字段 {body.by}"
                )
            if body.test == "spearman" and types[body.by] != "number":
                raise ApiError(
                    422, "VALIDATION_ERROR", f"Spearman 检验需要数值字段：{body.by}"
                )
    first = body.items[0].scope
    extra = {"scope": first.model_dump(mode="json"), "query_layers": layers}
    kw = {
        "others": [i.scope for i in body.items[1:]],
        "message": "对比的范围须在同一项目内",
    }
    return _submit(db, user, "compare", body, first, extra, **kw)


def _ready_dep_layer(db, corpus, user):
    """The corpus's most recently updated finished (status ready) dependency layer in the user's projects."""
    from services.api.models import AnnotationLayer, Project, ProjectMember

    stmt = (
        select(AnnotationLayer)
        .join(
            ProjectMember,
            (ProjectMember.project_id == AnnotationLayer.project_id)
            & (ProjectMember.user_id == user.id),
        )
        .join(Project, Project.id == AnnotationLayer.project_id)
        .where(
            AnnotationLayer.kind == "dep",
            AnnotationLayer.corpus_id == corpus.id,
            AnnotationLayer.status == "ready",
            Project.deleted_at.is_(None),
        )
        .order_by(AnnotationLayer.updated_at.desc(), AnnotationLayer.id)
        .limit(1)
    )
    if token_project(user) is not None:
        stmt = stmt.where(AnnotationLayer.project_id == token_project(user))
    return db.scalar(stmt)


def _indexed(corpus, attribute) -> bool:
    """Whether some word of the index has a value of an attribute."""
    from engine import cwb
    from services.api.storage import corpus_key, index_dir

    return cwb.has_values(index_dir(corpus.id), corpus_key(corpus.id), attribute)


def _dependencies(db, user, body):
    """Where the dependencies come from: layers.dep, else the index, else the corpus's latest finished dependency
    layer; none → 422 NO_DEPENDENCIES. Returns the body with layers.dep set when a layer is used."""
    corpus = resolve_scope(db, body.scope, user)
    _check_pos(corpus, body.pos)
    layers = effective.check_layers(db, body.layers, corpus, user)
    if layers["dep"] is not None or _indexed(corpus, "deprel"):
        return body
    layer = _ready_dep_layer(db, corpus, user)
    if layer is None:
        raise ApiError(422, "NO_DEPENDENCIES", NO_DEPENDENCIES)
    chosen = (body.layers or LayersInput()).model_copy(update={"dep": layer.id})
    return body.model_copy(update={"layers": chosen})


@router.post("/stats/word_sketch")
def word_sketch(body: WordSketchInput, user: CurrentUser, db: Db):
    body = _dependencies(db, user, body)
    return _submit(db, user, "word_sketch", body, body.scope)


@router.post("/stats/sketch_diff")
def sketch_diff(body: SketchDiffInput, user: CurrentUser, db: Db):
    body = _dependencies(db, user, body)
    return _submit(db, user, "sketch_diff", body, body.scope)


def check_current(stat) -> None:
    """409 for a result counted before SCHEMA (contracts/p15.md §7.2)."""
    if is_outdated(stat.params):
        raise ApiError(409, "RESULT_OUTDATED", OUTDATED)


def _load(db, stat_id, user, write=False) -> StatResult:
    stat = db.get(StatResult, stat_id)
    if not stat:
        raise not_found("统计结果")
    role = require_project(db, stat.project_id, user)
    if write and role not in WRITE and stat.created_by != user.id:
        raise forbidden()
    return stat


_IDX_MAGIC = b"ACIX"


def _idx_path(path: Path) -> Path:
    return path.with_suffix(".idx")


def write_rows(path: Path, rows: list[dict]) -> None:
    """Store the rows of a paged result as UTF-8 JSON Lines, with a binary index (.idx) of the offsets of all rows
    and the numbers of the visible ones, so that reading a page decodes only its lines."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_rows = path.with_name(f".{path.name}.tmp")
    idx_path = _idx_path(path)
    tmp_idx = path.with_name(f".{idx_path.name}.tmp")
    all_off = array("Q")
    vis_idx = array("I")
    pos = 0
    try:
        with open(tmp_rows, "wb") as f:
            for i, r in enumerate(rows):
                all_off.append(pos)
                if not r.get("hidden"):
                    vis_idx.append(i)
                raw = (json.dumps(r, ensure_ascii=False) + "\n").encode("utf-8")
                f.write(raw)
                pos += len(raw)
            all_off.append(pos)
        n_all, n_vis = len(rows), len(vis_idx)
        if sys.byteorder != "little":
            all_off.byteswap()
            vis_idx.byteswap()
        with open(tmp_idx, "wb") as f:
            f.write(struct.pack("<4sII", _IDX_MAGIC, n_all, n_vis))
            all_off.tofile(f)
            vis_idx.tofile(f)
        os.replace(tmp_rows, path)
        os.replace(tmp_idx, idx_path)
    except BaseException:
        tmp_rows.unlink(missing_ok=True)
        tmp_idx.unlink(missing_ok=True)
        raise


def unlink_rows(path: Path) -> None:
    path.unlink(missing_ok=True)
    _idx_path(path).unlink(missing_ok=True)


def iter_visible_rows(path: Path):
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            row = json.loads(line)
            if not row.get("hidden"):
                yield row


def read_page(
    path: Path, page: int, page_size: int, show_hidden: bool
) -> tuple[list[dict], int]:
    """(rows of a page, rows there are to page through: the visible ones, or all with show_hidden)."""
    idx_path = _idx_path(path)
    with open(idx_path, "rb") as fi:
        head = fi.read(12)
        if len(head) != 12:
            raise ValueError("统计结果索引损坏")
        magic, n_all, n_vis = struct.unpack("<4sII", head)
        if magic != _IDX_MAGIC:
            raise ValueError("统计结果索引格式不匹配")
        total = n_all if show_hidden else n_vis
        start = (page - 1) * page_size
        end = min(total, start + page_size)
        if start >= end:
            return [], total
        count = end - start
        if show_hidden:
            fi.seek(12 + start * 8)
            offs = array("Q")
            offs.frombytes(fi.read((count + 1) * 8))
            if sys.byteorder != "little":
                offs.byteswap()
            with open(path, "rb") as fr:
                fr.seek(offs[0])
                chunk = fr.read(offs[count] - offs[0])
            base = offs[0]
            return [
                json.loads(chunk[offs[i] - base : offs[i + 1] - base])
                for i in range(count)
            ], total

        fi.seek(12 + (n_all + 1) * 8 + start * 4)
        vids = array("I")
        vids.frombytes(fi.read(count * 4))
        if sys.byteorder != "little":
            vids.byteswap()
        first_vid, last_vid = vids[0], vids[-1]
        span = last_vid - first_vid + 1
        if span <= 8192:
            fi.seek(12 + first_vid * 8)
            offs = array("Q")
            offs.frombytes(fi.read((span + 1) * 8))
            if sys.byteorder != "little":
                offs.byteswap()
            spans = [(offs[v - first_vid], offs[v - first_vid + 1]) for v in vids]
        else:
            spans = []
            for v in vids:
                fi.seek(12 + v * 8)
                pair = array("Q")
                pair.frombytes(fi.read(16))
                if sys.byteorder != "little":
                    pair.byteswap()
                spans.append((pair[0], pair[1]))

    out: list[dict] = []
    with open(path, "rb") as fr:
        b_start, b_end = spans[0][0], spans[-1][1]
        if b_end - b_start <= 4 * 1024 * 1024:
            fr.seek(b_start)
            chunk = fr.read(b_end - b_start)
            out = [json.loads(chunk[a - b_start : b - b_start]) for a, b in spans]
        else:
            for a, b in spans:
                fr.seek(a)
                out.append(json.loads(fr.read(b - a)))
    return out, total


@router.get("/stats/{stat_id}")
def get_stat(
    stat_id: UUID,
    user: CurrentUser,
    db: Db,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=1000)] = 100,
    show_hidden: bool = False,
):
    """The methods of PAGED come a page at a time (contracts/p13.md §4.1): visible rows, or every stored row with
    show_hidden; totals and parameters are those of the whole result. The others: every stored row, page parameters
    unused. An outdated result gives no rows."""
    stat = _load(db, stat_id, user)
    if is_outdated(stat.params):
        return stat_view(stat, [])
    path = Path(stat.rows_path)
    try:
        if stat.method not in PAGED:
            return stat_view(stat, json.loads(path.read_text(encoding="utf-8"))["rows"])
        rows, total = read_page(path, page, page_size, show_hidden)
    except FileNotFoundError:
        raise not_found("统计结果文件") from None
    view = stat_view(stat, rows)
    view["paging"] = {
        "page": page,
        "page_size": page_size,
        "total": total,
        "show_hidden": show_hidden,
    }
    return view


@router.get("/projects/{project_id}/stats")
def list_stats(project_id: UUID, user: CurrentUser, db: Db, paging: Paging):
    require_project(db, project_id, user)
    stmt = (
        select(StatResult)
        .where(StatResult.project_id == project_id)
        .order_by(StatResult.created_at.desc(), StatResult.id)
    )
    return paging.run(db, stmt, stat_view)


@router.post("/stats/{stat_id}/export")
def export_stat(stat_id: UUID, body: ExportInput, user: CurrentUser, db: Db):
    stat = _load(db, stat_id, user)
    check_current(stat)
    params = {"source": "stats", "stat_id": str(stat.id), "format": body.format}
    job = enqueue(db, "export", params, user.id, stat.project_id)
    db.commit()
    return job_view(job)


@router.delete("/stats/{stat_id}", status_code=204)
def delete_stat(stat_id: UUID, user: CurrentUser, db: Db):
    human_only(user)
    stat = _load(db, stat_id, user, write=True)
    path = Path(stat.rows_path)
    db.delete(stat)
    db.commit()
    unlink_rows(path)
