"""Statistics (contracts/p2.md §三): requests are checked here and computed by the worker as `stats` jobs."""

import json
import os
import re
import struct
import sys
from array import array
from pathlib import Path
from typing import Annotated, ClassVar, Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select

from engine import query
from engine import stats as engine_stats
from engine.metrics import lang_code
from engine.query import antconc as antconc_query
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
from services.api.metadata import field_types, validate_filter
from services.api.models import Corpus, Document, StatResult, Subcorpus
from services.api.search import (
    AlignedInput,
    LayersInput,
    Scope,
    check_layer_problem,
    corpus_tagset,
    pg_answered,
    plan_aligned,
    plan_query,
    resolve_scope,
    with_span_layer,
)
from services.api.views import antconc_state, job_view, stat_view

router = APIRouter(prefix="/api")

Unit = Literal["word", "lemma"]
Measure = Literal["mi", "logdice", "t", "ll", "mi3", "delta_p", "z"]
_PARTS = re.compile(r"^(document|segments|field:.+)$")
_BY = re.compile(r"^(word|lemma|pos|left1|right1|meta:.+)$")


class StatsInput(BaseModel):
    project_id: UUID | None = None  # needed only for a built-in corpus scope
    top: int = Field(default=200, ge=1, le=2000)


class PunctInput(BaseModel):
    # word / lemma items made only of punctuation, symbols and digits are left out (engine.stats);
    # token totals and measures still count them.
    exclude_punct: bool = True


class CaseInput(BaseModel):
    # word / lemma values: case variants merge (The / the) unless case_sensitive (contracts/p11.md §一)
    case_sensitive: bool = False


Profile = Literal["antconc", "platform"]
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


# contracts/p13.md §2.4: the AntConc profile ignores these
ANTCONC_IGNORED = ("top", "exclude_punct")
# parameters the AntConc profile cannot express: refused unless the value asks for nothing (None, empty, or the
# value given here)
ANTCONC_REFUSED = {
    "unit": ("word", "AntConc 口径只按词形统计"),
    "case_sensitive": (False, "AntConc 口径不区分大小写"),
    "pos": (None, "AntConc 口径不支持词性条件"),
    "pos_pattern": (None, "AntConc 口径不支持词性条件"),
    "layers": (None, "AntConc 口径不用标注层"),
    "dispersion": (False, "离散度只在平台口径提供"),
    "parts": ("document", "离散度只在平台口径提供"),
    "items": (None, "AntConc 口径不提供指定词对比"),
    "measure": (None, "AntConc 口径用似然值与效应量，不用平台的关键词指标"),
    "measures": (None, "AntConc 口径用似然值与效应量，不用平台的搭配指标"),
    "direction": (None, "AntConc 口径用“显示负关键词”切换正负关键词"),
}


class PlatformOnlyInput(BaseModel):
    """Methods that have no AntConc profile: refuse profile='antconc' explicitly instead of ignoring it."""

    profile: Profile | None = None

    @model_validator(mode="before")
    @classmethod
    def check_profile(cls, data):
        if isinstance(data, dict) and data.get("profile") == "antconc":
            raise _unsupported("该方法没有 AntConc 口径")
        return data


CollocationEffect = Literal["mi", "t", "dice", "logdice"]


class ProfileOnlyInput(BaseModel):
    """contracts/p13.md §2.4: a request without profile runs as platform. The profile is resolved on the raw
    request, before any field is validated (resolve_profile); then that profile's fields, defaults and checks
    apply."""

    ANTCONC_FIELDS: ClassVar[frozenset] = frozenset()

    profile: Profile | None = None

    @classmethod
    def resolve_profile(cls, data):
        """AntConc: drop what the profile ignores (top, exclude_punct) and refuse, with PROFILE_UNSUPPORTED, any
        other parameter outside ANTCONC_FIELDS whose value asks for something; nothing is dropped silently."""
        if not isinstance(data, dict) or data.get("profile") != "antconc":
            return data
        out = {}
        for key, value in data.items():
            if key in ANTCONC_IGNORED:
                continue
            if key in cls.ANTCONC_FIELDS:
                out[key] = value
                continue
            if (
                key == "pos_pattern"
                and isinstance(value, list)
                and all(x in (None, "") for x in value)
            ):
                continue
            neutral, message = ANTCONC_REFUSED.get(
                key, (None, f"AntConc 口径不支持参数 {key}")
            )
            if value not in (None, "", [], {}) and value != neutral:
                raise _unsupported(message)
        return out


class ProfileInput(ProfileOnlyInput):
    stoplist_id: UUID | None = None  # both profiles (contracts/p13.md §五)


class WordlistRef(BaseModel):
    """A built-in reference word list (contracts/p13.md §六): keyword reference only."""

    wordlist: Literal["be06"]


class FrequencyInput(StatsInput, PunctInput, CaseInput, ProfileInput):
    """unit deprel, or unit pos with layers.pos, is counted in PostgreSQL over effective annotations;
    span_label / relation_label count effective spans of layers.span / relations of layers.relation (default:
    the corpus's most recently updated layer of that kind)."""

    ANTCONC_FIELDS: ClassVar[frozenset] = frozenset(
        ("profile", "stoplist_id", "project_id", "scope", "min_freq", "min_range")
    )

    @model_validator(mode="before")
    @classmethod
    def profile_first(cls, data):
        return cls.resolve_profile(data)

    scope: Scope
    unit: Literal["word", "lemma", "pos", "deprel", "span_label", "relation_label"] = (
        "word"
    )
    pos: str | None = Field(default=None, max_length=20)
    min_freq: int = Field(default=1, ge=1)
    min_range: int | None = Field(default=None, ge=1)  # AntConc profile only
    layers: LayersInput | None = None
    # dispersion over parts (contracts/p8.md §二): document | segments | field:<字段>; platform profile only
    parts: str = Field(default="document", max_length=210, pattern=_PARTS.pattern)
    dispersion: bool = True


class NgramsInput(StatsInput, PunctInput, CaseInput, ProfileInput):
    ANTCONC_FIELDS: ClassVar[frozenset] = frozenset(
        (
            *("profile", "stoplist_id", "project_id", "scope"),
            *("n", "contains", "min_freq", "min_range"),
        )
    )

    @model_validator(mode="before")
    @classmethod
    def profile_first(cls, data):
        return cls.resolve_profile(data)

    scope: Scope
    n: int = Field(default=2, ge=2, le=4)
    unit: Unit = "word"
    pos_pattern: list[str | None] | None = None
    contains: str | None = Field(
        default=None, max_length=200
    )  # word / lemma in some slot
    min_freq: int | None = Field(default=None, ge=1)  # platform 2, AntConc 1
    min_range: int | None = Field(default=None, ge=1)  # AntConc profile only

    @model_validator(mode="after")
    def pattern_length(self):
        if self.pos_pattern is not None and len(self.pos_pattern) != self.n:
            raise ValueError("pos_pattern 长度须等于 n")
        return self


class CollocationsInput(StatsInput, PunctInput, CaseInput, ProfileInput):
    ANTCONC_FIELDS: ClassVar[frozenset] = frozenset(
        (
            *("profile", "stoplist_id", "project_id", "scope", "node"),
            *("window_left", "window_right", "min_freq", "min_range"),
            *("likelihood", "threshold", "effect"),
        )
    )

    @model_validator(mode="before")
    @classmethod
    def profile_first(cls, data):
        return cls.resolve_profile(data)

    scope: Scope
    node: str = Field(min_length=1, max_length=1000)
    # platform profile: symmetric window, measures
    window: int = Field(default=5, ge=1, le=20)
    unit: Unit = "word"
    pos: str | None = Field(default=None, max_length=20)
    measures: list[Measure] = Field(
        default=["mi", "logdice", "t", "ll"], min_length=1, max_length=7
    )
    min_freq: int | None = Field(default=None, ge=1)  # platform 3, AntConc 1
    # AntConc profile (contracts/p13.md §4.5)
    window_left: int | None = Field(default=None, ge=0, le=10)
    window_right: int | None = Field(default=None, ge=0, le=10)
    min_range: int | None = Field(default=None, ge=1)
    likelihood: Literal["ll4", "ll2"] | None = None
    threshold: Threshold | None = None
    effect: CollocationEffect | None = None

    @model_validator(mode="after")
    def check_windows(self):
        if self.profile == "antconc":
            wl = 5 if self.window_left is None else self.window_left
            wr = 5 if self.window_right is None else self.window_right
            if wl == 0 and wr == 0:
                raise ValueError("左右窗口不能都为 0")
        return self


class KeywordsInput(StatsInput, PunctInput, CaseInput, ProfileInput):
    target: Scope
    # a scope, or {"wordlist": "be06"} (AntConc profile only)
    reference: Scope | WordlistRef
    unit: Unit = "word"
    # platform profile: measure, direction, items
    measure: Literal["ll", "log_ratio", "pct_diff", "odds_ratio"] = "ll"
    min_freq: int | None = Field(default=None, ge=1)  # platform 3, AntConc 1
    direction: Literal["positive", "negative", "both"] = "positive"
    # only these words, whatever min_freq and direction (single-item comparison)
    items: list[Annotated[str, Field(min_length=1, max_length=200)]] | None = Field(
        default=None, min_length=1, max_length=50
    )
    # both profiles (contracts/p13.md §4.3); defaults by profile
    likelihood: Literal["ll4", "ll2"] | None = None
    threshold: Threshold | None = None
    # AntConc profile only
    effect: Literal["dice", "log_ratio"] | None = None
    show_negative: bool | None = None
    min_range: int | None = Field(default=None, ge=1)

    ANTCONC_FIELDS: ClassVar[frozenset] = frozenset(
        (
            *("profile", "stoplist_id", "project_id", "target", "reference"),
            *("likelihood", "threshold", "effect", "show_negative"),
            *("min_freq", "min_range"),
        )
    )

    @model_validator(mode="before")
    @classmethod
    def wordlist_reference(cls, data):
        """The profile first (ProfileInput.resolve_profile); {"wordlist": …} is a word list, not a scope (Scope
        refuses word lists everywhere else)."""
        data = cls.resolve_profile(data)
        if isinstance(data, dict) and isinstance(data.get("reference"), dict):
            ref = data["reference"]
            if "wordlist" in ref:
                data = {**data, "reference": WordlistRef.model_validate(ref)}
        return data


class DistributionInput(StatsInput, PlatformOnlyInput):
    scope: Scope
    query: str | None = Field(default=None, max_length=1000)
    field: str = Field(min_length=1, max_length=200)
    bins: int = Field(default=10, ge=1, le=100)
    layers: LayersInput | None = None  # span layer of a `[标签]` query
    aligned: AlignedInput | None = None  # translation condition (contracts/p8.md §四)


class BreakdownInput(StatsInput, CaseInput, ProfileOnlyInput):
    ANTCONC_FIELDS: ClassVar[frozenset] = frozenset(
        ("profile", "project_id", "scope", "query", "by", "min_freq", "min_range")
    )

    @model_validator(mode="before")
    @classmethod
    def profile_first(cls, data):
        return cls.resolve_profile(data)

    scope: Scope
    query: str = Field(min_length=1, max_length=1000)
    by: str = Field(default="word", max_length=210, pattern=_BY.pattern)
    min_freq: int = Field(default=1, ge=1)
    min_range: int | None = Field(default=None, ge=1)  # AntConc profile only
    layers: LayersInput | None = None


class TranslationsInput(StatsInput, PunctInput, CaseInput, PlatformOnlyInput):
    scope: Scope
    query: str = Field(min_length=1, max_length=1000)
    unit: Unit = "word"
    target_language: str | None = Field(default=None, min_length=1, max_length=20)
    measure: Literal["dice", "ll"] = "dice"
    top: int = Field(default=100, ge=1, le=2000)
    min_freq: int = Field(default=2, ge=1)
    layers: LayersInput | None = None


class ExportInput(BaseModel):
    format: Literal["csv", "xlsx", "docx"]


def _tagset(db, scope, user):
    corpus, _ = resolve_scope(db, scope, user)
    return corpus_tagset(corpus)


def _check_pos(tagset, *tags):
    for tag in tags:
        if tag:
            try:
                engine_stats.pos_tags(tag, tagset)
            except query.QueryError as e:
                raise ApiError(422, "VALIDATION_ERROR", e.message)


def _plain_query(text, tagset, allow_span=False):
    """Statistics run queries in CWB; `{…}` attributes are rejected, `[标签]` only as a whole query
    (distribution, answered from PostgreSQL)."""
    ast, cqp = plan_query(text, tagset)
    if query.attrs(cqp):
        raise ApiError(422, "QUERY_INVALID", "统计中的查询式不支持 {…} 属性约束")
    if query.spans(cqp) and not (allow_span and query.pure_span(ast)):
        raise ApiError(422, "QUERY_INVALID", "统计中的片段标签只能单独使用，如 [时态]")
    return cqp


def _check_field(db, corpus, field):
    if field not in field_types(db, corpus.id):
        raise ApiError(422, "INVALID_FIELD", f"未知元数据字段：{field}")


def _hit_query(db, user, body):
    """Check the query of a breakdown / translation statistic as search does; `{…}` / `[…]` slots are
    answered from the layers (stored in the job), a whole query of one `{…}` or `[…]` is rejected (those
    hits come from PostgreSQL, not CWB). Returns (corpus, body with the span layer filled in)."""
    corpus, _ = resolve_scope(db, body.scope, user)
    ast, cqp = plan_query(body.query, corpus_tagset(corpus))
    if pg_answered(ast, cqp):
        raise ApiError(
            422, "QUERY_INVALID", "该统计不支持单独的 {…} 或 […] 查询，请加上词或词性"
        )
    layers = effective.check_layers(db, body.layers, corpus, user)
    with_span_layer(db, cqp, layers, corpus, user)
    check_layer_problem(db, corpus, user, ast, layers)
    if layers.get("span"):
        body = body.model_copy(
            update={
                "layers": (body.layers or LayersInput()).model_copy(
                    update={"span": layers["span"].id}
                )
            }
        )
    return corpus, body


def _project_for(db, user, scope, project_id=None, others=(), message=None):
    """The project a statistic of a scope belongs to (a built-in corpus needs project_id). others: the other
    scopes of the statistic (reference, compared items); each that is not a built-in corpus (a named subcorpus
    counts as its project's) must belong to that project, so the result shows nothing of another project."""
    project = _scope_project_for(db, user, scope, project_id)
    _in_project(db, user, others, project, message)
    return project


def _in_project(db, user, scopes, project, message):
    """Each scope that is not a built-in corpus belongs to the result's project (a named subcorpus counts as its
    project's): a result shows nothing of another project (contracts/p13.md §4.1). Both profiles and recompute."""
    for scope in scopes:
        p = _scope_project(db, user, scope)
        if p is not None and p != project:
            raise ApiError(422, "VALIDATION_ERROR", message)


def _scope_project_for(db, user, scope, project_id):
    corpus, _ = resolve_scope(db, scope, user)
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
    """Queue a stats job. params.profile is always recorded (platform unless the body resolved to antconc);
    a stoplist_id becomes the snapshot params.stoplist (contracts/p13.md §5.2)."""
    project_id = _project_for(db, user, scope, body.project_id, others, message)
    dump = body.model_dump(mode="json", exclude={"project_id", "stoplist_id", *exclude})
    params = {"method": method, **dump, "profile": dump.get("profile") or "platform"}
    stoplist_id = getattr(body, "stoplist_id", None)
    if stoplist_id is not None:
        params["stoplist"] = stoplists.snapshot(db, stoplist_id, project_id, user)
    params.update(extra or {})
    job = enqueue(db, "stats", params, user.id, project_id)
    db.commit()
    return job_view(job)


# ---------------------------------------------------------------- profiles (contracts/p13.md §2.4)

ANTCONC_ONLY = {
    "min_range": "平台口径没有最低文档数",
    "effect": "平台口径没有效应量选项，请选择关键词指标",
    "show_negative": "平台口径没有“显示负关键词”，请选择方向",
    "window_left": "平台口径使用对称窗口 window",
    "window_right": "平台口径使用对称窗口 window",
    "likelihood": "搭配的似然公式选项只用于 AntConc 口径",
    "threshold": "搭配的显著性门槛只用于 AntConc 口径",
}


def _antconc_query(text: str) -> antconc_query.AntConcQuery:
    try:
        return antconc_query.parse(text)
    except antconc_query.AntConcQueryUnsupported as e:
        raise ApiError(422, "ANTCONC_QUERY_UNSUPPORTED", e.message) from None
    except query.QueryError as e:
        raise ApiError(
            422, "QUERY_INVALID", f"第 {e.position + 1} 个字符：{e.message}"
        ) from None


def _unsupported(message):
    return ApiError(422, "PROFILE_UNSUPPORTED", message)


def _check_platform(body, fields):
    """Platform profile: AntConc-only parameters given explicitly are refused (not silently dropped)."""
    for field in fields:
        if field in body.model_fields_set and getattr(body, field) is not None:
            raise _unsupported(ANTCONC_ONLY[field])


def _progress_text(progress) -> str:
    p = progress or {}
    if p.get("total"):
        return f"（{p.get('done', 0)}/{p['total']} {p.get('unit') or ''}）".replace(
            " ）", "）"
        )
    return ""


def check_antconc_index(db, corpus):
    """409 when the corpus has no usable AntConc word sequence (contracts/p13.md §2.3). A corpus never built and
    with no build queued gets one (a system job, one per corpus: the corpus row is locked while checking)."""
    state = antconc_state(corpus)
    if state["state"] == "missing":
        db.refresh(corpus, with_for_update=True)
        state = antconc_state(corpus)
        if state["state"] == "missing":
            job = enqueue(
                db,
                "antconc_index",
                {"corpus_id": str(corpus.id), "backfill": True},
                None,
                corpus.project_id,
            )
            db.commit()
            state = {"state": "building", "progress": job.progress}
    if state["state"] == "failed":
        raise ApiError(
            409,
            "ANTCONC_INDEX_FAILED",
            f"该语料的 AntConc 口径索引生成失败：{state.get('error') or '原因未知'}",
        )
    if state["state"] == "building":
        raise ApiError(
            409,
            "ANTCONC_INDEX_PENDING",
            "该语料的 AntConc 口径索引尚未生成" + _progress_text(state.get("progress")),
        )


def _antconc_scope(db, user, scope):
    corpus, _ = resolve_scope(db, scope, user)
    check_antconc_index(db, corpus)
    return corpus


def _same_scope(a, b) -> bool:
    """Target and reference are the same input (an empty filter restricts nothing)."""
    return (a.corpus_id, a.subcorpus_id, a.filter or None) == (
        b.corpus_id,
        b.subcorpus_id,
        b.filter or None,
    )


SAME_PROJECT = "目标与参照范围须在同一项目内"


def frequency_params(body: FrequencyInput) -> dict:
    """Job parameters of an AntConc frequency (contracts/p13.md §4.2)."""
    return {
        "method": "frequency",
        "profile": "antconc",
        "scope": body.scope.model_dump(mode="json"),
        "min_freq": body.min_freq,
        "min_range": body.min_range or 1,
    }


def keywords_params(body: KeywordsInput) -> dict:
    """Job parameters of AntConc keywords (contracts/p13.md §4.3)."""
    return {
        "method": "keywords",
        "profile": "antconc",
        "target": body.target.model_dump(mode="json"),
        "reference": body.reference.model_dump(mode="json"),
        "likelihood": body.likelihood or "ll4",
        "threshold": body.threshold or "p05_bonf",
        "effect": body.effect or "dice",
        "show_negative": bool(body.show_negative),
        "min_freq": body.min_freq or 1,
        "min_range": body.min_range or 1,
    }


def ngrams_params(body: NgramsInput) -> dict:
    """Job parameters of AntConc n-grams (contracts/p13.md §4.4)."""
    return {
        "method": "ngrams",
        "profile": "antconc",
        "scope": body.scope.model_dump(mode="json"),
        "n": body.n,
        "contains": (body.contains or "").strip() or None,
        "min_freq": body.min_freq or 1,
        "min_range": body.min_range or 1,
    }


def collocations_params(body: CollocationsInput) -> dict:
    """Job parameters of AntConc collocations (contracts/p13.md §4.5)."""
    return {
        "method": "collocations",
        "profile": "antconc",
        "scope": body.scope.model_dump(mode="json"),
        "node": body.node,
        "window_left": 5 if body.window_left is None else body.window_left,
        "window_right": 5 if body.window_right is None else body.window_right,
        "min_freq": body.min_freq or 1,
        "min_range": body.min_range or 1,
        "likelihood": body.likelihood or "ll4",
        "threshold": body.threshold or "p05_bonf",
        "effect": body.effect or "mi",
    }


def breakdown_params(body: BreakdownInput) -> dict:
    """Job parameters of AntConc hit breakdown (contracts/p13.md §4.6)."""
    return {
        "method": "breakdown",
        "profile": "antconc",
        "scope": body.scope.model_dump(mode="json"),
        "query": body.query,
        "by": body.by,
        "min_freq": body.min_freq,
        "min_range": body.min_range or 1,
    }


def _queue_antconc(db, user, params, scope, project_id, stoplist_id, others=()):
    project_id = _project_for(db, user, scope, project_id, others, SAME_PROJECT)
    params["stoplist"] = (
        stoplists.snapshot(db, stoplist_id, project_id, user) if stoplist_id else None
    )
    job = enqueue(db, "stats", params, user.id, project_id)
    db.commit()
    return job_view(job)


@router.post("/stats/frequency")
def frequency(body: FrequencyInput, user: CurrentUser, db: Db):
    if body.profile == "antconc":
        _antconc_scope(db, user, body.scope)
        return _queue_antconc(
            db,
            user,
            frequency_params(body),
            body.scope,
            body.project_id,
            body.stoplist_id,
        )
    _check_platform(body, ("min_range",))
    _check_pos(_tagset(db, body.scope, user), body.pos)
    corpus, _ = resolve_scope(db, body.scope, user)
    if body.parts.startswith("field:"):
        _check_field(db, corpus, body.parts[6:])
    layers = effective.check_layers(db, body.layers, corpus, user)
    if body.unit in ("span_label", "relation_label"):
        kind = body.unit.split("_")[0]
        layer = layers[kind] or effective.default_layer(db, corpus, user, kind)
        if layer is None:
            raise ApiError(422, "INVALID_LAYER", f"该语料库没有 {kind} 标注层")
        body = body.model_copy(
            update={
                "layers": (body.layers or LayersInput()).model_copy(
                    update={kind: layer.id}
                )
            }
        )
    return _submit(db, user, "frequency", body, body.scope, exclude={"min_range"})


@router.post("/stats/ngrams")
def ngrams(body: NgramsInput, user: CurrentUser, db: Db):
    if body.profile == "antconc":
        _antconc_scope(db, user, body.scope)
        return _queue_antconc(
            db,
            user,
            ngrams_params(body),
            body.scope,
            body.project_id,
            body.stoplist_id,
        )
    _check_platform(body, ("min_range",))
    _check_pos(_tagset(db, body.scope, user), *(body.pos_pattern or []))
    options = {"extra": {"min_freq": body.min_freq or 2}, "exclude": {"min_range"}}
    return _submit(db, user, "ngrams", body, body.scope, **options)


@router.post("/stats/collocations")
def collocations(body: CollocationsInput, user: CurrentUser, db: Db):
    if body.profile == "antconc":
        corpus, _ = resolve_scope(db, body.scope, user)
        _antconc_query(body.node)
        check_antconc_index(db, corpus)
        return _queue_antconc(
            db,
            user,
            collocations_params(body),
            body.scope,
            body.project_id,
            body.stoplist_id,
        )
    _check_platform(
        body,
        ("window_left", "window_right", "min_range", "likelihood", "threshold", "effect"),
    )
    tagset = _tagset(db, body.scope, user)
    _plain_query(body.node, tagset)
    _check_pos(tagset, body.pos)
    options = {
        "extra": {"min_freq": body.min_freq or 3},
        "exclude": {
            "window_left",
            "window_right",
            "min_range",
            "likelihood",
            "threshold",
            "effect",
        },
    }
    return _submit(db, user, "collocations", body, body.scope, **options)


def _scope_project(db, user, scope):
    """Project of a scope (after access checks); None for a built-in corpus."""
    corpus, _ = resolve_scope(db, scope, user)
    if scope.subcorpus_id:
        return db.get(Subcorpus, scope.subcorpus_id).project_id
    return corpus.project_id


@router.post("/stats/keywords")
def keywords(body: KeywordsInput, user: CurrentUser, db: Db):
    be06 = isinstance(body.reference, WordlistRef)
    if body.profile != "antconc":
        if be06:
            raise _unsupported("BE06 只用于 AntConc 口径")
        _check_platform(body, ("effect", "show_negative", "min_range"))
        resolve_scope(db, body.reference, user)
        if _same_scope(body.reference, body.target):
            raise ApiError(422, "VALIDATION_ERROR", "参照与目标相同，请选择另一个参照")
        options = {
            "others": [body.reference],
            "message": SAME_PROJECT,
            "extra": {
                "min_freq": body.min_freq or 3,
                "likelihood": body.likelihood or "ll2",
                "threshold": body.threshold or "all",
            },
            "exclude": {"effect", "show_negative", "min_range"},
        }
        return _submit(db, user, "keywords", body, body.target, **options)
    _antconc_scope(db, user, body.target)
    if be06:
        reference_wordlists.ready_list(db, body.reference.wordlist)
    else:
        _antconc_scope(db, user, body.reference)
        if _same_scope(body.reference, body.target):
            raise ApiError(422, "VALIDATION_ERROR", "参照与目标相同，请选择另一个参照")
    return _queue_antconc(
        db,
        user,
        keywords_params(body),
        body.target,
        body.project_id,
        body.stoplist_id,
        [] if be06 else [body.reference],
    )


@router.post("/stats/breakdown")
def breakdown(body: BreakdownInput, user: CurrentUser, db: Db):
    if body.profile == "antconc":
        corpus, _ = resolve_scope(db, body.scope, user)
        if body.by in ("lemma", "pos"):
            raise _unsupported("AntConc 口径只按词形、左一词、右一词或元数据分解")
        if body.by.startswith("meta:"):
            _check_field(db, corpus, body.by[5:])
        _antconc_query(body.query)
        check_antconc_index(db, corpus)
        return _queue_antconc(
            db,
            user,
            breakdown_params(body),
            body.scope,
            body.project_id,
            None,
        )
    _check_platform(body, ("min_range",))
    corpus, body = _hit_query(db, user, body)
    if body.by.startswith("meta:"):
        _check_field(db, corpus, body.by[5:])
    return _submit(db, user, "breakdown", body, body.scope, exclude={"min_range"})


@router.post("/stats/translations")
def translations(body: TranslationsInput, user: CurrentUser, db: Db):
    corpus, _ = resolve_scope(db, body.scope, user)
    if not corpus.parallel:
        raise ApiError(422, "NOT_PARALLEL", "译法统计只能用于平行语料")
    corpus, body = _hit_query(db, user, body)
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
    return _submit(db, user, "translations", body, body.scope)


@router.post("/stats/distribution")
def distribution(body: DistributionInput, user: CurrentUser, db: Db):
    if body.query:
        cqp = _plain_query(body.query, _tagset(db, body.scope, user), allow_span=True)
        corpus, _ = resolve_scope(db, body.scope, user)
        layers = effective.check_layers(db, body.layers, corpus, user)
        with_span_layer(db, cqp, layers, corpus, user)
        plan_aligned(
            db, corpus, user, body.aligned, layers
        )  # 422 NOT_PARALLEL / QUERY_INVALID
        if layers.get("span"):
            body = body.model_copy(
                update={
                    "layers": (body.layers or LayersInput()).model_copy(
                        update={"span": layers["span"].id}
                    )
                }
            )
    elif body.aligned:
        raise ApiError(422, "VALIDATION_ERROR", "译文条件须与查询式一起使用")
    if body.field != "position":
        corpus, _ = resolve_scope(db, body.scope, user)
        if body.field not in field_types(db, corpus.id):
            raise ApiError(422, "INVALID_FIELD", f"未知元数据字段：{body.field}")
    return _submit(db, user, "distribution", body, body.scope)


# ---------------------------------------------------------------- P10 (contracts/p10.md §一~§五)

PER_RELATION = ("word_sketch", "sketch_diff")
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


class TextMetricsInput(StatsInput, PlatformOnlyInput):
    scope: Scope
    metrics: list[TextMetric] | None = Field(default=None, min_length=1)
    group_by: FieldName | None = None
    sttr_window: int = Field(default=1000, ge=10, le=100_000)
    top: int = Field(default=2000, ge=1, le=100_000)  # documents shown


class VocabProfileInput(StatsInput, PlatformOnlyInput):
    scope: Scope
    list_id: UUID
    by: FieldName = "corpus"  # corpus | document | <metadata field>
    top: int = Field(default=2000, ge=1, le=100_000)


class TidyExportInput(BaseModel):
    project_id: UUID | None = None  # built-in corpus scope
    scope: Scope
    queries: list[HitQuery] = Field(default=[], max_length=10)
    metrics: bool = False
    format: Literal["csv", "xlsx"] = "csv"


class CompareItem(BaseModel):
    label: Annotated[str, Field(min_length=1, max_length=100)]
    scope: Scope
    query: HitQuery


class CompareInput(StatsInput, PlatformOnlyInput):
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


class SketchInput(StatsInput, PlatformOnlyInput):
    scope: Scope
    pos: str | None = Field(default=None, max_length=20)
    layers: LayersInput | None = None  # layers.dep: the dependency layer
    min_freq: int = Field(default=2, ge=1)
    top: int = Field(default=25, ge=1, le=500)  # per relation column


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


def _query_layers(db, user, corpus, text):
    """Check a hit query of a tidy export / comparison as search does; {span: id} when it needs a span layer
    (the corpus default), else None. A whole query of one `{…}` or `[…]` is counted in PostgreSQL by the
    worker, as search answers it."""
    ast, cqp = plan_query(text, corpus_tagset(corpus))
    layers = effective.check_layers(db, None, corpus, user)
    with_span_layer(db, cqp, layers, corpus, user)
    check_layer_problem(db, corpus, user, ast, layers)
    return {"span": str(layers["span"].id)} if layers.get("span") else None


@router.post("/stats/text_metrics")
def text_metrics(body: TextMetricsInput, user: CurrentUser, db: Db):
    corpus, _ = resolve_scope(db, body.scope, user)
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

    corpus, _ = resolve_scope(db, body.scope, user)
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
    corpus, _ = resolve_scope(db, body.scope, user)
    project_id = _project_for(db, user, body.scope, body.project_id)
    layers = [_query_layers(db, user, corpus, q) for q in body.queries]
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
    for item in body.items:
        corpus, _ = resolve_scope(db, item.scope, user)
        layers.append(_query_layers(db, user, corpus, item.query))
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


def _dependencies(db, user, body):
    """Where the dependencies come from: layers.dep, else the index's system dependencies (Stanza at
    import), else the corpus's latest finished dependency layer; none → 422 NO_DEPENDENCIES. Returns the body
    with layers.dep set when a layer is used."""
    from engine import cwb
    from services.api.storage import corpus_key, index_dir

    corpus, _ = resolve_scope(db, body.scope, user)
    _check_pos(corpus_tagset(corpus), body.pos)
    layers = effective.check_layers(db, body.layers, corpus, user)
    if layers["dep"] is not None:
        return body
    if cwb.has_values(index_dir(corpus.id), corpus_key(corpus.id), "deprel"):
        return body
    layer = _ready_dep_layer(db, corpus, user)
    if layer is None:
        raise ApiError(
            422, "NO_DEPENDENCIES", "该语料没有依存标注，请先在标注页建依存层"
        )
    return body.model_copy(update={"layers": LayersInput(dep=layer.id)})


@router.post("/stats/word_sketch")
def word_sketch(body: WordSketchInput, user: CurrentUser, db: Db):
    body = _dependencies(db, user, body)
    return _submit(db, user, "word_sketch", body, body.scope)


@router.post("/stats/sketch_diff")
def sketch_diff(body: SketchDiffInput, user: CurrentUser, db: Db):
    body = _dependencies(db, user, body)
    return _submit(db, user, "sketch_diff", body, body.scope)


def _load(db, stat_id, user, write=False) -> StatResult:
    stat = db.get(StatResult, stat_id)
    if not stat:
        raise not_found("统计结果")
    role = require_project(db, stat.project_id, user)
    if write and role not in WRITE and stat.created_by != user.id:
        raise forbidden()
    return stat


_AC_IDX_MAGIC = b"ACIX"


def _antconc_idx_path(path: Path) -> Path:
    return path.with_suffix(".idx")


def write_antconc_rows(path: Path, rows: list[dict]) -> None:
    """Store AntConc rows as UTF-8 JSON Lines alongside a compact binary offset index (.idx) of all rows and
    visible rows so paginated reads decode only the requested page."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_rows = path.with_name(f".{path.name}.tmp")
    idx_path = _antconc_idx_path(path)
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
            f.write(struct.pack("<4sII", _AC_IDX_MAGIC, n_all, n_vis))
            all_off.tofile(f)
            vis_idx.tofile(f)
        os.replace(tmp_rows, path)
        os.replace(tmp_idx, idx_path)
    except BaseException:
        tmp_rows.unlink(missing_ok=True)
        tmp_idx.unlink(missing_ok=True)
        raise


def unlink_antconc_rows(path: Path) -> None:
    path.unlink(missing_ok=True)
    _antconc_idx_path(path).unlink(missing_ok=True)


def iter_antconc_visible_rows(path: Path):
    """Stream visible row dicts from an AntConc result file (supports both JSONL+.idx and legacy Slice 1 JSON)."""
    if _antconc_idx_path(path).is_file():
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                r = json.loads(line)
                if not r.get("hidden"):
                    yield r
        return
    for r in json.loads(path.read_text(encoding="utf-8"))["rows"]:
        if not r.get("hidden"):
            yield r


def read_antconc_page(
    path: Path, page: int, page_size: int, show_hidden: bool
) -> tuple[list[dict], int]:
    """Read one page of an AntConc result, decoding only that page's lines when `.idx` is present, and falling back
    transparently to the legacy Slice 1 `{"rows": [...]}` JSON file when `.idx` does not exist."""
    idx_path = _antconc_idx_path(path)
    if not idx_path.is_file():
        rows = json.loads(path.read_text(encoding="utf-8"))["rows"]
        shown = rows if show_hidden else [r for r in rows if not r.get("hidden")]
        start = (page - 1) * page_size
        return shown[start : start + page_size], len(shown)

    if not path.is_file():
        raise FileNotFoundError(path)
    with open(idx_path, "rb") as fi:
        head = fi.read(12)
        if len(head) != 12:
            raise ValueError("统计结果索引损坏")
        magic, n_all, n_vis = struct.unpack("<4sII", head)
        if magic != _AC_IDX_MAGIC:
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
            spans = [
                (offs[v - first_vid], offs[v - first_vid + 1]) for v in vids
            ]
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
    """AntConc results come a page at a time (contracts/p13.md §4.1): visible rows, or every stored row with
    show_hidden; totals and parameters are those of the whole result. Platform results: every stored row up to
    `top` (word sketch / sketch diff: `top` is per relation column, every stored row), page parameters unused."""
    stat = _load(db, stat_id, user)
    rpath = Path(stat.rows_path)
    if (stat.params or {}).get("profile") == "antconc":
        try:
            page_rows, total = read_antconc_page(rpath, page, page_size, show_hidden)
        except FileNotFoundError:
            raise not_found("统计结果文件") from None
        view = stat_view(stat, page_rows)
        view["paging"] = {
            "page": page,
            "page_size": page_size,
            "total": total,
            "show_hidden": show_hidden,
        }
        return view
    try:
        rows = json.loads(rpath.read_text(encoding="utf-8"))["rows"]
    except FileNotFoundError:
        raise not_found("统计结果文件") from None
    limit = None if stat.method in PER_RELATION else stat.params.get("top")
    return stat_view(stat, rows[:limit])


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
    unlink_antconc_rows(path)


# ---------------------------------------------------------------- recompute (contracts/p13.md §七)

ANTCONC_METHODS = ("frequency", "keywords", "ngrams", "collocations", "breakdown")
UNIT_NAMES = {
    "lemma": "词元",
    "pos": "词性",
    "deprel": "依存关系",
    "span_label": "片段标签",
    "relation_label": "关系标签",
}


class RecomputeInput(BaseModel):
    profile: Literal["antconc"]


def _recompute_unsupported(reason):
    return ApiError(422, "RECOMPUTE_UNSUPPORTED", reason)


def _convert(method, p) -> dict:
    """Parameters of the AntConc recompute of a result (contracts/p13.md §七 table), or RECOMPUTE_UNSUPPORTED."""
    if p.get("profile") == "antconc":  # a complete AntConc result: same parameters
        keep = ["min_freq", "min_range"]
        if method == "keywords":
            keep += ["likelihood", "threshold", "effect", "show_negative"]
        elif method == "ngrams":
            keep += ["n", "contains"]
        elif method == "collocations":
            keep += [
                "node",
                "window_left",
                "window_right",
                "likelihood",
                "threshold",
                "effect",
            ]
        elif method == "breakdown":
            keep += ["query", "by"]
        return {k: p[k] for k in keep if k in p}
    unit = p.get("unit") or "word"
    if unit != "word":
        name = UNIT_NAMES.get(unit, unit)
        raise _recompute_unsupported(f"该结果按{name}统计，AntConc 口径只按词形统计")
    if p.get("case_sensitive"):
        raise _recompute_unsupported("该结果区分大小写，AntConc 口径按小写合并")
    if p.get("pos") or any(p.get("pos_pattern") or ()):
        raise _recompute_unsupported("该结果用了词性条件")
    if any((p.get("layers") or {}).values()):
        raise _recompute_unsupported("AntConc 口径不用标注层")
    out: dict = {"min_freq": 1, "min_range": 1}
    if method == "keywords":
        if p.get("items"):
            raise _recompute_unsupported(
                "该结果为指定词对比，AntConc 口径不提供指定词对比"
            )
        direction = p.get("direction") or "positive"
        if direction == "both":
            raise _recompute_unsupported("AntConc 口径一次只列正或负关键词")
        out.update(
            likelihood="ll4",
            threshold="p05_bonf",
            effect="dice",
            show_negative=direction == "negative",
        )
    elif method == "ngrams":
        out.update(
            n=p.get("n") or 2,
            contains=(p.get("contains") or "").strip() or None,
        )
    elif method == "collocations":
        node = p.get("node") or ""
        try:
            antconc_query.parse(node)
        except query.QueryError:
            raise _recompute_unsupported(
                "节点含 AntConc 口径不支持的词性或同句等条件"
            ) from None
        window = p.get("window", 5)
        if window > 10:
            raise _recompute_unsupported("窗口超过 10 词")
        out.update(
            node=node,
            window_left=window,
            window_right=window,
            likelihood="ll4",
            threshold="p05_bonf",
            effect="mi",
        )
    elif method == "breakdown":
        by = p.get("by") or "word"
        if by in ("lemma", "pos") or not (
            by in ("word", "left1", "right1") or by.startswith("meta:")
        ):
            name = UNIT_NAMES.get(by, by)
            raise _recompute_unsupported(
                f"该结果按{name}分解，AntConc 口径只按词形、左一词、右一词或元数据分解"
            )
        q = p.get("query") or ""
        try:
            antconc_query.parse(q)
        except query.QueryError:
            raise _recompute_unsupported(
                "查询式含 AntConc 口径不支持的词性或条件"
            ) from None
        out.update(query=q, by=by)
    return out


def _restore_scope(db, user, raw, side) -> Scope:
    """The scope of an old result as it is now (corpus and named subcorpus by id, a temporary filter applied
    again), or RECOMPUTE_UNSUPPORTED naming what is gone."""
    raw = raw or {}
    if raw.get("subcorpus_id"):
        if db.get(Subcorpus, UUID(str(raw["subcorpus_id"]))) is None:
            raise _recompute_unsupported(f"{side}子库已删除")
        scope = Scope(subcorpus_id=raw["subcorpus_id"])
    else:
        corpus = (
            db.get(Corpus, UUID(str(raw["corpus_id"])))
            if raw.get("corpus_id")
            else None
        )
        if corpus is None:
            raise _recompute_unsupported(f"{side}语料已删除")
        filt = raw.get("filter")
        if filt is not None:
            try:
                validate_filter(filt, field_types(db, corpus.id))
            except (ApiError, ValueError):
                raise _recompute_unsupported("筛选条件无法还原") from None
        scope = Scope(corpus_id=corpus.id, filter=filt)
    try:
        corpus = _antconc_scope(db, user, scope)
    except ApiError as e:
        if e.code in ("INVALID_FILTER", "VALIDATION_ERROR"):
            raise _recompute_unsupported("筛选条件无法还原") from None
        raise
    return scope


def _recorded(stat, side) -> dict | None:
    """Versions an old result recorded for one side (§七 note): an AntConc result, the AntConc word sequence
    version (BE06: the imported list's version), so a platform re-index with the same words is no update; an
    older platform result, the target's platform index version; None when nothing was recorded."""
    snap = ((stat.params or {}).get("snapshot") or {}).get(side)
    if snap:
        return {k: snap[k] for k in ("antconc_version", "version") if k in snap}
    if side == "target" and stat.index_version:
        return {"index_version": stat.index_version}
    return None


@router.post("/stats/{stat_id}/recompute")
def recompute(stat_id: UUID, body: RecomputeInput, user: CurrentUser, db: Db):
    """A new AntConc-profile result from an old result: current content of its target and reference, its stop
    list snapshot; the old result is left as it is."""
    stat = _load(db, stat_id, user)
    p = stat.params or {}
    if stat.method not in ANTCONC_METHODS:
        raise _recompute_unsupported("该方法没有 AntConc 口径")
    params = {"method": stat.method, "profile": "antconc", **_convert(stat.method, p)}
    side = "target" if stat.method == "keywords" else "scope"
    raw_scope = p.get(side) or (stat.scope if side == "scope" else None)
    target = _restore_scope(db, user, raw_scope, "目标")
    if stat.method == "breakdown" and params["by"].startswith("meta:"):
        corpus, _ = resolve_scope(db, target, user)
        field = params["by"][5:]
        if field not in field_types(db, corpus.id):
            raise _recompute_unsupported(f"元数据字段 {field} 已不存在")
    params[side] = target.model_dump(mode="json")
    scopes = [target]
    if stat.method == "keywords":
        ref = p.get("reference") or {}
        if ref.get("wordlist"):
            reference_wordlists.ready_list(db, ref["wordlist"])
            params["reference"] = {"wordlist": ref["wordlist"]}
        else:
            scopes.append(_restore_scope(db, user, ref, "参照"))
            params["reference"] = scopes[-1].model_dump(mode="json")
    _in_project(
        db, user, scopes, stat.project_id, SAME_PROJECT
    )  # the old result's project
    params["stoplist"] = p.get("stoplist")
    params["recompute"] = {
        "from": str(stat.id),
        "target": _recorded(stat, "target"),
        "reference": _recorded(stat, "reference"),
    }
    job = enqueue(db, "stats", params, user.id, stat.project_id)
    db.commit()
    return job_view(job)
