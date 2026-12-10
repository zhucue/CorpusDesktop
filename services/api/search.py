import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import time
from collections import OrderedDict, deque
from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock
from typing import Annotated, ClassVar, Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import Integer, and_, bindparam, func, or_, select, tuple_
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import aliased

from engine import antconc, cwb, query
from engine.metrics import lang_code
from engine.model import Context
from engine.query import antconc as antconc_query
from services.api import effective
from services.api.access import (
    READ,
    WRITE,
    Paging,
    human_only,
    load_corpus,
    load_subcorpus,
    require_project,
    token_project,
)
from services.api.auth import CurrentUser, Db
from services.api.db import data_dir, session
from services.api.errors import ApiError, not_found
from services.api.jobs import enqueue
from services.api.metadata import field_types, validate_filter
from services.api.models import (
    Corpus,
    Document,
    SavedQuery,
    Sentence,
    SentenceAlignment,
    Subcorpus,
    Token,
)
from services.api.storage import corpus_key, index_dir
from services.api.subcorpora import project_corpus
from services.api.views import document_view, job_view, saved_query_view

router = APIRouter(prefix="/api")

COUNT_TIMEOUT = float(os.environ.get("SEARCH_COUNT_TIMEOUT") or 20)  # seconds
# background full count after COUNT_TIMEOUT (contracts/p7.md §1)
FULL_TIMEOUT = float(os.environ.get("SEARCH_FULL_TIMEOUT") or 300)
# more anchor hits fail the count; total size of the stored result sets
MAX_HITS = int(os.environ.get("SEARCH_MAX_HITS") or 2_000_000)
CACHE_MAX_BYTES = int(os.environ.get("SEARCH_CACHE_MAX_BYTES") or 2 * 1024**3)
DEMO = "demo"  # count_owner of demo visitor sessions

log = logging.getLogger(__name__)


class PositionInput(BaseModel):
    """Part `bin` (from 0) of `bins` equal parts of each document's tokens: the hits a 文档位置 distribution row
    counts (engine.stats.distribution)."""

    bin: int = Field(ge=0, le=99)
    bins: int = Field(ge=1, le=100)

    @model_validator(mode="after")
    def bin_in_range(self):
        if self.bin >= self.bins:
            raise ValueError("bin 须小于 bins")
        return self


class Scope(BaseModel):
    """{corpus_id} | {subcorpus_id} | {corpus_id, filter}: filter is a temporary subcorpus filter, not saved.
    position: hits in one document-position part (回到例句 of a distribution row); search and export only."""

    corpus_id: UUID | None = None
    subcorpus_id: UUID | None = None
    filter: dict | None = None
    position: PositionInput | None = None

    @model_validator(mode="before")
    @classmethod
    def no_wordlist(cls, data):
        """A built-in reference word list (BE06) is no scope: keywords take it as `reference` only
        (contracts/p13.md §6.3)."""
        if isinstance(data, dict) and "wordlist" in data:
            raise ApiError(422, "WORDLIST_REFERENCE_ONLY", "BE06 只能作关键词的参照")
        return data

    @model_validator(mode="after")
    def one_target(self):
        if (self.corpus_id is None) == (self.subcorpus_id is None):
            raise ValueError("scope 须且只能包含 corpus_id 或 subcorpus_id")
        if self.filter is not None and self.corpus_id is None:
            raise ValueError("filter 只能与 corpus_id 一起使用")
        return self


class LayersInput(BaseModel):
    """Annotation layers whose effective values answer `{pos=}` / `{dep=}` (omitted = system values) and `[标签]`
    (span; omitted = the corpus's most recently updated span layer in the user's projects); relation: the
    relation layer of `unit=relation_label` statistics."""

    pos: UUID | None = None
    dep: UUID | None = None
    span: UUID | None = None
    relation: UUID | None = None


class ContextInput(BaseModel):
    unit: Literal["word", "char", "sentence", "paragraph"] = "char"
    size: int | None = Field(default=None, ge=1, le=500)

    @model_validator(mode="after")
    def default_size_by_unit(self):
        if self.size is None:
            self.size = antconc.WORD_CONTEXT_SIZE if self.unit == "word" else 40
        return self


class CollocateInput(BaseModel):
    """Structured collocate drill-down condition (contracts/p13.md §4.5 "回到例句")."""

    word: str = Field(min_length=1, max_length=200)
    window_left: int = Field(ge=0, le=10)
    window_right: int = Field(ge=0, le=10)

    @model_validator(mode="after")
    def validate_collocate(self):
        w = self.word.strip().lower()
        if not w:
            raise ValueError("搭配词不能为空")
        if self.window_left == 0 and self.window_right == 0:
            raise ValueError("左右窗口不能都为 0")
        self.word = w
        return self


class AlignedInput(BaseModel):
    """Translation condition (contracts/p8.md §四): keep hits whose aligned sentences (either direction) contain
    (`+`) or do not contain (`-`) a hit of `query`, written in the same query language."""

    op: Literal["+", "-"]
    query: str = Field(min_length=1, max_length=1000)


# contracts/p13.md §2.4: raw-input profile resolution for search, parse, export and saved queries
SEARCH_ANTCONC_IGNORED = ("layers", "script_variants", "exclude_punct", "top")
SEARCH_ANTCONC_REFUSED = {
    "case_sensitive": (False, "AntConc 口径不区分大小写"),
    "unit": ("word", "AntConc 口径只按词形统计"),
    "pos": (None, "AntConc 口径不支持词性条件"),
    "pos_pattern": (None, "AntConc 口径不支持词性条件"),
    "dispersion": (False, "离散度只在平台口径提供"),
    "parts": ("document", "离散度只在平台口径提供"),
    "items": (None, "AntConc 口径不提供指定词对比"),
    "measure": (None, "AntConc 口径用似然值与效应量，不用平台的关键词指标"),
    "measures": (None, "AntConc 口径用似然值与效应量，不用平台的搭配指标"),
    "direction": (None, "AntConc 口径用“显示负关键词”切换正负关键词"),
}


def _resolve_search_profile_raw(data, allowed_antconc_fields: frozenset[str]):
    """Resolve profile on raw input before Pydantic validates or drops fields (contracts/p13.md §2.4)."""
    if not isinstance(data, dict):
        return data
    raw_profile = data.get("profile")
    if raw_profile not in (None, "platform", "antconc"):
        return data
    eff_profile = raw_profile or "platform"
    if eff_profile == "platform":
        if data.get("match") == "substring":
            raise ApiError(422, "PROFILE_UNSUPPORTED", "按字符匹配只在 AntConc 口径提供")
        if data.get("sort") in ("right3", "left3"):
            raise ApiError(422, "PROFILE_UNSUPPORTED", "该排序方式只在 AntConc 口径提供")
        if data.get("sort_mode") not in (None, ""):
            raise ApiError(422, "PROFILE_UNSUPPORTED", "排序模式只在 AntConc 口径提供")
        if data.get("collocate") not in (None, "", [], {}):
            raise ApiError(422, "PROFILE_UNSUPPORTED", "搭配条件只在 AntConc 口径提供")
        raw_ctx = data.get("context")
        if isinstance(raw_ctx, dict) and raw_ctx.get("unit") == "word":
            raise ApiError(422, "PROFILE_UNSUPPORTED", "按词数语境只在 AntConc 口径提供")
        return data

    out = {}
    for key, value in data.items():
        if key in SEARCH_ANTCONC_IGNORED:
            continue
        if key in allowed_antconc_fields:
            out[key] = value
            continue
        if key == "aligned":
            if value not in (None, "", [], {}):
                raise ApiError(
                    422, "ANTCONC_QUERY_UNSUPPORTED", antconc_query.UNSUPPORTED_MESSAGE
                )
            continue
        if (
            key == "pos_pattern"
            and isinstance(value, list)
            and all(x in (None, "") for x in value)
        ):
            continue
        neutral, message = SEARCH_ANTCONC_REFUSED.get(
            key, (None, f"AntConc 口径不支持参数 {key}")
        )
        is_neutral = value in (None, "", [], {}) or (
            value is neutral if isinstance(neutral, bool) else value == neutral
        )
        if not is_neutral:
            raise ApiError(422, "PROFILE_UNSUPPORTED", message)
    return out


def _validate_profile_params(
    *,
    profile: str | None,
    match: str | None,
    sort: str | None,
    sort_mode: str | None,
    collocate: CollocateInput | None,
    scope: Scope | None = None,
    aligned: AlignedInput | None = None,
    context: ContextInput | None = None,
) -> tuple[str, str, str, str | None, ContextInput]:
    eff_profile = profile or "platform"
    if eff_profile == "platform":
        if match == "substring":
            raise ApiError(422, "PROFILE_UNSUPPORTED", "按字符匹配只在 AntConc 口径提供")
        if sort in ("right3", "left3"):
            raise ApiError(422, "PROFILE_UNSUPPORTED", "该排序方式只在 AntConc 口径提供")
        if sort_mode is not None:
            raise ApiError(422, "PROFILE_UNSUPPORTED", "排序模式只在 AntConc 口径提供")
        if collocate is not None:
            raise ApiError(422, "PROFILE_UNSUPPORTED", "搭配条件只在 AntConc 口径提供")
        if context is not None and context.unit == "word":
            raise ApiError(422, "PROFILE_UNSUPPORTED", "按词数语境只在 AntConc 口径提供")
        eff_ctx = context if context is not None else ContextInput()
        return eff_profile, match or "word", sort or "position", None, eff_ctx

    if aligned is not None:
        raise ApiError(
            422, "ANTCONC_QUERY_UNSUPPORTED", antconc_query.UNSUPPORTED_MESSAGE
        )
    if sort in ("left", "right"):
        raise ApiError(
            422, "PROFILE_UNSUPPORTED", "AntConc 口径请用 right3 或 left3 排序"
        )
    if scope is not None and scope.position is not None:
        raise ApiError(
            422, "PROFILE_UNSUPPORTED", "文档位置区间只在平台口径提供"
        )
    eff_match = match or "word"
    eff_sort = sort or "right3"
    eff_mode = (
        (sort_mode or "freq") if eff_sort in ("right3", "left3") else None
    )
    if context is None or context.unit == "word":
        eff_ctx = ContextInput(unit="word", size=antconc.WORD_CONTEXT_SIZE)
    else:
        eff_ctx = context
    return eff_profile, eff_match, eff_sort, eff_mode, eff_ctx


class SearchInput(BaseModel):
    ANTCONC_FIELDS: ClassVar[frozenset[str]] = frozenset(
        (
            "profile",
            "scope",
            "query",
            "match",
            "context",
            "sort",
            "sort_mode",
            "seed",
            "collocate",
            "page",
            "page_size",
            "search_id",
            "include_tokens",
        )
    )

    @model_validator(mode="before")
    @classmethod
    def profile_first(cls, data):
        return _resolve_search_profile_raw(data, cls.ANTCONC_FIELDS)

    profile: Literal["antconc", "platform"] | None = None
    scope: Scope
    query: str = Field(min_length=1, max_length=1000)
    match: Literal["word", "substring"] | None = None
    aligned: AlignedInput | None = None
    context: ContextInput | None = None
    sort: Literal["position", "left", "right", "right3", "left3", "random"] | None = (
        None
    )
    sort_mode: Literal["freq", "alpha"] | None = None
    seed: int | None = None
    collocate: CollocateInput | None = None
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=50, ge=1, le=200)
    search_id: str | None = Field(default=None, max_length=64)
    include_tokens: bool = (
        False  # add Hit.tokens (sentence tokens with POS) to each item
    )
    layers: LayersInput | None = None
    # 简繁通查: Han strings also match their other script (None: on for corpora with Chinese)
    script_variants: bool | None = None

    @model_validator(mode="after")
    def apply_profile_defaults(self):
        _, eff_match, eff_sort, eff_mode, eff_ctx = _validate_profile_params(
            profile=self.profile,
            match=self.match,
            sort=self.sort,
            sort_mode=self.sort_mode,
            collocate=self.collocate,
            scope=self.scope,
            aligned=self.aligned,
            context=self.context,
        )
        self.match = eff_match
        self.sort = eff_sort
        self.sort_mode = eff_mode
        self.context = eff_ctx
        if self.profile == "antconc":
            # contracts/p13.md §2.4, §4.7: AntConc search ignores layers and script_variants
            self.layers = None
            self.script_variants = False
        return self


class ExportInput(SearchInput):
    ANTCONC_FIELDS: ClassVar[frozenset[str]] = SearchInput.ANTCONC_FIELDS | frozenset(
        (
            "format",
            "project_id",
            "source",
            "rows_dir",
            "rows_index_version",
            "rows_antconc_version",
            "rows_doc_sig",
        )
    )

    format: Literal["csv", "xlsx"]
    project_id: UUID | None = None


class ParseInput(BaseModel):
    """scope: resolve POS against that corpus's tagset and check the annotation layers the query needs."""

    ANTCONC_FIELDS: ClassVar[frozenset[str]] = frozenset(
        ("profile", "query", "match", "scope")
    )

    @model_validator(mode="before")
    @classmethod
    def profile_first(cls, data):
        return _resolve_search_profile_raw(data, cls.ANTCONC_FIELDS)

    profile: Literal["antconc", "platform"] | None = None
    query: str = Field(max_length=1000)
    match: Literal["word", "substring"] | None = None
    scope: Scope | None = None

    @model_validator(mode="after")
    def check_parse_scope(self):
        if (
            self.profile == "antconc"
            and self.scope is not None
            and self.scope.position is not None
        ):
            raise ApiError(
                422, "PROFILE_UNSUPPORTED", "文档位置区间只在平台口径提供"
            )
        return self


class SavedQueryInput(BaseModel):
    ANTCONC_FIELDS: ClassVar[frozenset[str]] = frozenset(
        (
            "name",
            "query",
            "scope",
            "profile",
            "match",
            "sort",
            "sort_mode",
            "seed",
            "collocate",
        )
    )

    @model_validator(mode="before")
    @classmethod
    def profile_first(cls, data):
        return _resolve_search_profile_raw(data, cls.ANTCONC_FIELDS)

    name: str = Field(min_length=1, max_length=200)
    query: str = Field(min_length=1, max_length=1000)
    scope: Scope
    profile: Literal["antconc", "platform"] | None = None
    match: Literal["word", "substring"] | None = None
    sort: Literal["position", "left", "right", "right3", "left3", "random"] | None = (
        None
    )
    sort_mode: Literal["freq", "alpha"] | None = None
    seed: int | None = None
    collocate: CollocateInput | None = None

    @model_validator(mode="after")
    def check_saved_params(self):
        eff_profile, eff_match, eff_sort, eff_mode, _ = _validate_profile_params(
            profile=self.profile,
            match=self.match,
            sort=self.sort,
            sort_mode=self.sort_mode,
            collocate=self.collocate,
            scope=self.scope,
        )
        if eff_profile == "antconc":
            plan_antconc_query(self.query, eff_match)
        self.profile = eff_profile
        self.match = eff_match
        self.sort = eff_sort
        self.sort_mode = eff_mode
        return self


# ---- shared search steps (API and export worker) ----


def parse_view(text, tagset="mixed"):
    try:
        ast = query.parse(text, tagset)
    except query.QueryError as e:
        return {
            "ok": False,
            "anchor": "",
            "conditions": [],
            "tokens": [],
            "error": {"position": e.position, "message": e.message},
        }
    return {
        "ok": True,
        "anchor": ast.anchor.text,
        "conditions": [{"op": c.op, "text": c.query.text} for c in ast.conditions],
        "tokens": [{"kind": t.kind, "text": t.text} for t in ast.tokens],
        "error": None,
    }


def antconc_parse_view(text: str, match: str = "word") -> dict:
    try:
        ast = antconc_query.parse(text)
    except antconc_query.AntConcQueryUnsupported as e:
        return {
            "ok": False,
            "anchor": "",
            "conditions": [],
            "tokens": [],
            "error": {
                "position": e.position,
                "message": e.message,
                "code": "ANTCONC_QUERY_UNSUPPORTED",
            },
        }
    except query.QueryError as e:
        return {
            "ok": False,
            "anchor": "",
            "conditions": [],
            "tokens": [],
            "error": {
                "position": e.position,
                "message": e.message,
                "code": "QUERY_INVALID",
            },
        }
    if match == "substring" and not ast.can_substring:
        return {
            "ok": False,
            "anchor": "",
            "conditions": [],
            "tokens": [],
            "error": {
                "position": 0,
                "message": antconc.SUBSTRING_MESSAGE,
                "code": "VALIDATION_ERROR",
            },
        }
    return {
        "ok": True,
        "anchor": ast.text,
        "conditions": [],
        "tokens": [{"kind": t.kind, "text": t.text} for t in ast.tokens],
        "error": None,
    }


def plan_antconc_query(
    text: str, match: str = "word"
) -> antconc_query.AntConcQuery:
    try:
        ast = antconc_query.parse(text)
    except antconc_query.AntConcQueryUnsupported as e:
        raise ApiError(422, "ANTCONC_QUERY_UNSUPPORTED", e.message) from None
    except query.QueryError as e:
        raise ApiError(
            422, "QUERY_INVALID", f"第 {e.position + 1} 个字符：{e.message}"
        ) from None
    if match == "substring" and not ast.can_substring:
        raise ApiError(422, "VALIDATION_ERROR", antconc.SUBSTRING_MESSAGE)
    return ast


def antconc_collocate(collocate: CollocateInput | None) -> antconc.CollocateFilter | None:
    if collocate is None:
        return None
    return antconc.CollocateFilter(
        word=collocate.word,
        window_left=collocate.window_left,
        window_right=collocate.window_right,
    )


def antconc_scope_doc_ids(db, corpus, scope: Scope) -> list[str]:
    filt = scope_filter(db, scope)
    fields = field_types(db, corpus.id) if filt else {}
    clauses = effective.scope_clauses(corpus, filt, fields)
    return [
        str(did)
        for did in db.scalars(
            select(Document.id)
            .where(*clauses)
            .order_by(Document.created_at, Document.id)
        )
    ]


def antconc_doc_sig(doc_ids: list[str]) -> str:
    return hashlib.sha256("\n".join(sorted(doc_ids)).encode()).hexdigest()


def antconc_scope_key(db, scope: Scope, doc_ids: list[str]) -> str:
    filt = json.dumps(scope_filter(db, scope) or {}, sort_keys=True)
    return f"{filt}\n#docs {antconc_doc_sig(doc_ids)}"


def _check_antconc_ready(db, corpus) -> None:
    from services.api.stats import check_antconc_index

    check_antconc_index(db, corpus)


def corpus_tagset(corpus) -> str:
    """POS tag set of the corpus index (upos | jieba | mixed); queries and POS filters resolve against it."""
    return cwb.tagset(index_dir(corpus.id), corpus_key(corpus.id))


def plan_query(text, tagset="mixed"):
    """(ast, compiled engine string); 422 QUERY_INVALID on syntax errors."""
    try:
        ast = query.parse(text, tagset)
        return ast, query.compile(ast)
    except query.QueryError as e:
        raise ApiError(422, "QUERY_INVALID", f"第 {e.position + 1} 个字符：{e.message}")


def compile_query(text, tagset="mixed"):
    return plan_query(text, tagset)[1]


def zh_corpus(corpus) -> bool:
    """The corpus has Chinese text (index profile languages, else its declared language)."""
    langs = (corpus.meta or {}).get("languages") or [corpus.language]
    return any(lang_code(x) == "zh" for x in langs if x)


def variants_on(corpus, body) -> bool:
    """Whether a search expands Han strings into simplified and traditional spellings (简繁通查)."""
    flag = getattr(body, "script_variants", None)
    return zh_corpus(corpus) if flag is None else flag


def plan_search(corpus, body, tagset):
    """(query text searched, ast, compiled) of a search request: the request's query, with 简繁通查 its Han
    strings followed by their other spellings (engine.query.script_variants). Syntax errors point into the
    query as typed."""
    plan_query(body.query, tagset)
    text = body.query
    if variants_on(corpus, body):
        text = query.script_variants(body.query, tagset)
    ast, cqp = plan_query(text, tagset)
    return text, ast, cqp


TAGSET_NAMES = {"upos": "UPOS", "jieba": "jieba（北大标注）", "mixed": "UPOS + jieba"}


def corpus_info(db, corpus, user, tagset):
    """What the parse line shows about the searched corpus: POS tagset and the tags in its index, script
    (Corpus.meta.script when import recorded it), and whether dependency / span layers exist."""
    key, ix = corpus_key(corpus.id), index_dir(corpus.id)
    dep = cwb.has_values(ix, key, "deprel") or bool(
        effective.default_layer(db, corpus, user, "dep")
    )
    return {
        "tagset": tagset,
        "tagset_name": TAGSET_NAMES.get(tagset, tagset),
        "pos_tags": sorted(cwb.lexicon(ix, key, "pos")),
        "script": (corpus.meta or {}).get("script"),
        "parallel": corpus.parallel,
        "layers": {
            "dep": dep,
            "span": effective.default_layer(db, corpus, user, "span") is not None,
        },
    }


_ATTR_KEY = re.compile(r"(?:^\{|,)\s*(\w+)\s*=")


def layer_problem(db, corpus, user, ast, layers=None):
    """(position, message) when the query needs an annotation the corpus lacks, else None: `{dep=}` without
    system dependencies or a dependency layer, `{lemma=}` without lemmas, `[标签]` without a span layer.
    layers None (parse line): any of the user's layers on the corpus counts; otherwise the chosen ones."""
    key, ix = corpus_key(corpus.id), index_dir(corpus.id)

    def has_layer(kind):
        if layers is not None:
            return layers.get(kind) is not None
        return effective.default_layer(db, corpus, user, kind) is not None

    for tok in ast.tokens:
        if tok.kind == "attr":
            keys = {k.lower() for k in _ATTR_KEY.findall(tok.text)}
            if (
                "dep" in keys
                and cwb.has_values(ix, key, "deprel") is False
                and not has_layer("dep")
            ):
                return tok.position, "该语料无依存层，{dep=} 无法检索"
            if "lemma" in keys and cwb.has_values(ix, key, "lemma") is False:
                return tok.position, "该语料无词元标注，{lemma=} 无法检索"
        elif tok.kind == "span" and not has_layer("span"):
            return tok.position, "该语料无片段标注层，[标签] 无法检索"
    return None


def check_layer_problem(db, corpus, user, ast, layers):
    if problem := layer_problem(db, corpus, user, ast, layers):
        raise ApiError(
            422, "INVALID_LAYER", f"第 {problem[0] + 1} 个字符：{problem[1]}"
        )


def pure_attr(ast) -> bool:
    """One `{…}` slot (optionally with `/pos`), no word and no +/- condition: answered from PostgreSQL."""
    items = ast.anchor.items
    return (
        not ast.conditions
        and len(items) == 1
        and len(items[0]) == 1
        and items[0][0].kind == "any"
        and bool(items[0][0].attrs)
    )


def cache_key(cqp, layers):
    """Search cache key text: attribute and span queries also depend on the layers they read."""
    if not (query.attrs(cqp) or query.spans(cqp)) or not any(layers.values()):
        return cqp
    return f"{cqp}\n#layers {layers['pos']} {layers['dep']} {layers.get('span')}"


def with_span_layer(db, cqp, layers, corpus, user):
    """Span queries need a span layer: the requested one or the default (422 INVALID_LAYER when none)."""
    if query.spans(cqp) and not layers.get("span"):
        layers["span"] = effective.default_layer(db, corpus, user, "span")
        if layers["span"] is None:
            raise ApiError(
                422, "INVALID_LAYER", "该语料库没有片段标注层，[标签] 查询需要片段层"
            )
    return layers


def scope_filter(db, scope: Scope):
    """The metadata filter a scope applies ({} for a whole corpus)."""
    if scope.subcorpus_id:
        return db.get(Subcorpus, scope.subcorpus_id).filter
    return scope.filter or {}


def resolve_scope(db, scope: Scope, user, position=False):
    """Return (corpus, restrict) after access checks; corpus must have an index. position: the caller applies
    scope.position (search, export); other callers answer 422 rather than ignore it."""
    if scope.position is not None and not position:
        raise ApiError(
            422, "VALIDATION_ERROR", "文档位置区间只用于检索例句，请先清除临时筛选"
        )
    restrict = None
    if scope.subcorpus_id:
        sub = load_subcorpus(db, scope.subcorpus_id, user)
        corpus = db.get(Corpus, sub.corpus_id)
        try:
            restrict = (
                query.compile_filter(sub.filter, field_types(db, corpus.id)) or None
            )
        except ValueError as e:
            raise ApiError(409, "INVALID_FILTER", f"子库筛选条件已失效：{e}")
    else:
        corpus = load_corpus(db, scope.corpus_id, user)
        if scope.filter is not None:
            fields = field_types(db, corpus.id)
            validate_filter(scope.filter, fields)
            restrict = query.compile_filter(scope.filter, fields) or None
    if corpus.status not in ("ready", "stale") or not corpus.index_version:
        raise ApiError(409, "CORPUS_NOT_READY", "语料库尚未完成索引")
    return corpus, restrict


def position_rows(corpus, scope: Scope, rows, source):
    """Rows of complete_rows kept by scope.position (all rows without one). source: "cwb" (cwb.query_rows)
    or "pg" (PostgreSQL rows in code points)."""
    p = scope.position
    if p is None:
        return rows
    return cwb.position_rows(
        index_dir(corpus.id), corpus_key(corpus.id), rows, p.bin, p.bins, source
    )


def search_key(cqp, layers, aligned, scope: Scope):
    """Search cache key text: the query, its layers, translation condition and document-position part."""
    key = aligned_cache_key(cache_key(cqp, layers), aligned)
    if scope.position is not None:
        key += f"\n#position {scope.position.bin}/{scope.position.bins}"
    return key


def search_context(corpus, req: SearchInput) -> Context:
    if req.context.unit == "word":
        return antconc.WORD_CONTEXT
    # parallel corpora: neighbouring sentences are unrelated pairs, so context stays in the hit's sentence
    return Context(
        unit=req.context.unit, size=req.context.size, sentence_only=corpus.parallel
    )


def pg_answered(ast, cqp) -> bool:
    """Pure span and pure attribute queries are answered from PostgreSQL (services.api.effective)."""
    return bool(query.spans(cqp) and query.pure_span(ast)) or bool(
        query.attrs(cqp) and pure_attr(ast)
    )


def attr_filter_for(db, cqp, layers):
    """attr_filter for cwb: keep hits whose attribute / span slot tokens satisfy the constraints; None
    without such slots."""
    constraints = query.attrs(cqp)
    span_constraints = query.spans(cqp)
    if not constraints and not span_constraints:
        return None

    def attr_filter(slot, keys):
        if slot in constraints:
            keys = effective.filter_tokens(db, layers, constraints[slot], keys)
        if slot in span_constraints:
            keys = effective.filter_span_tokens(
                db, layers["span"], span_constraints[slot], keys
            )
        return keys

    return attr_filter


def _pg_args(db, corpus, req):
    filt = scope_filter(db, req.scope)
    return filt, field_types(db, corpus.id) if filt else {}


def complete_rows(
    db, corpus, restrict, ast, cqp, layers, req, keep, timeout, cancel=None
):
    """The complete hit rows of a search, filtered (keep: sentences of a translation condition, aligned_keep)
    and ordered by req.sort / req.seed. CWB queries give cwb rows (match, matchend, doc id, sentence); queries
    answered from PostgreSQL (pg_answered: pure attribute and pure span queries, services.api.effective) give
    rows (start_cp, end_cp, doc id, sentence) in document code points; both are stored and sliced alike.
    Raises subprocess.TimeoutExpired past `timeout` seconds (PostgreSQL statement_timeout), cwb.Cancelled once
    `cancel` is set (CWB) and cwb.TooManyHits past MAX_HITS."""
    if pg_answered(ast, cqp):
        filt, fields = _pg_args(db, corpus, req)
        with effective.statement_timeout(db, timeout):
            if query.spans(cqp) and query.pure_span(ast):
                rows = effective.span_hit_rows(
                    db,
                    corpus,
                    filt,
                    fields,
                    layers["span"],
                    query.spans(cqp)[0],
                    req.sort,
                    req.seed,
                    keep,
                )
                if len(rows) > MAX_HITS:
                    raise cwb.TooManyHits(MAX_HITS)
                return position_rows(corpus, req.scope, rows, "pg")
            rows = effective.pg_hit_rows(
                db,
                corpus,
                filt,
                fields,
                ast.anchor.items[0][0],
                query.attrs(cqp)[0],
                layers,
                req.sort,
                req.seed,
                keep,
                max_hits=MAX_HITS,
            )
            return position_rows(corpus, req.scope, rows, "pg")
    rows = cwb.query_rows(
        index_dir(corpus.id),
        corpus_key(corpus.id),
        cqp,
        restrict=restrict,
        sort=req.sort,
        seed=req.seed,
        timeout=timeout,
        attr_filter=attr_filter_for(db, cqp, layers),
        cancel=cancel,
        max_hits=MAX_HITS,
        **({"aligned": keep} if keep is not None else {}),
    )
    return position_rows(corpus, req.scope, rows, "cwb")


PG_PREFIX_TIMEOUT = 5  # seconds for the corpus-order first page of a PostgreSQL query still being counted


def prefix_rows(db, corpus, restrict, ast, cqp, layers, req, keep, need):
    """The first `need` rows in corpus order while the complete rows are counted in the background: CWB through
    cwb.prefix_rows; pure attribute queries through a limited PostgreSQL query ([] past PG_PREFIX_TIMEOUT);
    pure span queries and searches with scope.position have none (their page waits for the count: a corpus-order
    prefix cut before the part filter would leave pages short)."""
    if req.scope.position is not None:
        return []
    if pg_answered(ast, cqp):
        if query.spans(cqp):
            return []
        filt, fields = _pg_args(db, corpus, req)
        try:
            with effective.statement_timeout(db, min(PG_PREFIX_TIMEOUT, COUNT_TIMEOUT)):
                return effective.pg_hit_rows(
                    db,
                    corpus,
                    filt,
                    fields,
                    ast.anchor.items[0][0],
                    query.attrs(cqp)[0],
                    layers,
                    keep=keep,
                    limit=need,
                )
        except subprocess.TimeoutExpired:
            return []
    return cwb.prefix_rows(
        index_dir(corpus.id),
        corpus_key(corpus.id),
        cqp,
        need,
        restrict=restrict,
        timeout=max(COUNT_TIMEOUT, 60),
        attr_filter=attr_filter_for(db, cqp, layers),
        max_hits=MAX_HITS,
        **({"aligned": keep} if keep is not None else {}),
    )


def rows_hits(db, corpus, ast, cqp, rows, ctx):
    """Engine hits (text and context) of rows from complete_rows / prefix_rows."""
    if pg_answered(ast, cqp):
        return effective.cp_hits(db, corpus, rows, ctx)
    return cwb.hits(index_dir(corpus.id), corpus_key(corpus.id), cqp, rows, ctx)


# ---- translation condition (contracts/p8.md §四) ----


def plan_aligned(
    db, corpus, user, aligned: AlignedInput | None, layers, scope=None, variants=False
):
    """Checked translation condition {op, text, ast, cqp, layers, languages} or None. languages: the corpus
    languages outside `scope`, where the condition query runs (None: the whole corpus). 422 NOT_PARALLEL outside parallel
    corpora; QUERY_INVALID / INVALID_LAYER messages start with 译文条件 so the page points at that input."""
    if aligned is None:
        return None
    if not corpus.parallel:
        raise ApiError(422, "NOT_PARALLEL", "译文条件只能用于平行语料")
    try:
        tagset = corpus_tagset(corpus)
        ast = query.parse(aligned.query, tagset)
        if variants:
            ast = query.parse(query.script_variants(aligned.query, tagset), tagset)
        cqp = query.compile(ast)
    except query.QueryError as e:
        raise ApiError(
            422, "QUERY_INVALID", f"译文条件第 {e.position + 1} 个字符：{e.message}"
        )
    own = dict(layers)
    if query.spans(cqp) and not own.get("span"):
        own["span"] = effective.default_layer(db, corpus, user, "span")
    if problem := layer_problem(db, corpus, user, ast, own):
        raise ApiError(
            422, "INVALID_LAYER", f"译文条件第 {problem[0] + 1} 个字符：{problem[1]}"
        )
    return {
        "op": aligned.op,
        "text": aligned.query,
        "ast": ast,
        "cqp": cqp,
        "layers": own,
        "languages": target_languages(db, corpus, scope) if scope else None,
    }


def target_languages(db, corpus, scope):
    """Languages of the corpus documents outside the scope's languages (the translation side); None when
    the scope covers every language of the corpus."""

    def langs(*where):
        return {
            lang or ""
            for lang in db.scalars(select(Document.language).where(*where).distinct())
        }

    every = langs(Document.corpus_id == corpus.id)
    filt = scope_filter(db, scope)
    fields = field_types(db, corpus.id) if filt else {}
    other = every - langs(*effective.scope_clauses(corpus, filt, fields))
    return sorted(other) if other else None


class AlignedTooManyHits(cwb.TooManyHits):
    """The condition query of a translation condition has more than MAX_HITS hits."""


def too_many_text(e):
    if isinstance(e, AlignedTooManyHits):
        return "译文条件命中过多，请加条件"
    return too_many_message()


def aligned_cache_key(key, plan):
    """Cache key text of a search with a translation condition."""
    if plan is None:
        return key
    return f"{key}\n#aligned {plan['op']} {cache_key(plan['cqp'], plan['layers'])}"


def aligned_keep(db, corpus, plan, timeout, cancel=None):
    """(op, {(document id str, sentence index)}): the sentences aligned (either direction) to the sentences
    holding a hit of the condition query anywhere in the corpus. Raises subprocess.TimeoutExpired,
    cwb.Cancelled and cwb.TooManyHits like cwb.query_rows."""
    ast, cqp, layers = plan["ast"], plan["cqp"], plan["layers"]
    languages = plan.get("languages")
    if query.spans(cqp) and query.pure_span(ast):
        spans = effective.scope_spans(
            db, corpus, {}, {}, layers["span"], query.spans(cqp)[0]
        )
        found = {(str(s["document_id"]), s["sentence_index"]) for s in spans}
    elif query.attrs(cqp) and pure_attr(ast):
        rows = effective.pg_rows(
            db,
            corpus,
            {},
            {},
            ast.anchor.items[0][0],
            query.attrs(cqp)[0],
            layers,
            languages=languages,
            limit=MAX_HITS + 1,
        )
        if len(rows) > MAX_HITS:
            raise AlignedTooManyHits(MAX_HITS)
        found = {(str(r[0]), r[1]) for r in rows}
    else:
        restrict = None
        if languages:
            restrict = " | ".join(
                f'match.doc_lang = "{query.cqp_literal(lang)}"' for lang in languages
            )
        try:
            rows = cwb.query_rows(
                index_dir(corpus.id),
                corpus_key(corpus.id),
                cqp,
                restrict=f"({restrict})" if restrict else None,
                timeout=timeout,
                attr_filter=attr_filter_for(db, cqp, layers),
                cancel=cancel,
                max_hits=MAX_HITS,
            )
        except cwb.TooManyHits as e:
            raise AlignedTooManyHits(e.limit) from e
        found = {(r[2], r[3]) for r in rows}
    return plan["op"], aligned_sentences(db, found)


def aligned_sentences(db, sentences) -> set:
    """{(document id str, sentence index)} aligned to any of `sentences` in sentence_alignments."""
    if not sentences:
        return set()
    pairs = list(sentences)
    given = select(
        func.unnest(
            bindparam(
                "docs", [UUID(d) for d, _ in pairs], type_=ARRAY(PG_UUID(as_uuid=True))
            )
        ).label("d"),
        func.unnest(
            bindparam("idxs", [i for _, i in pairs], type_=ARRAY(Integer))
        ).label("i"),
    ).subquery()
    mine, other = aliased(Sentence), aliased(Sentence)
    out = set()
    for a, b in (
        (SentenceAlignment.src_sentence_id, SentenceAlignment.tgt_sentence_id),
        (SentenceAlignment.tgt_sentence_id, SentenceAlignment.src_sentence_id),
    ):
        rows = db.execute(
            select(other.document_id, other.idx)
            .select_from(given)
            .join(mine, and_(mine.document_id == given.c.d, mine.idx == given.c.i))
            .join(SentenceAlignment, a == mine.id)
            .join(other, other.id == b)
        )
        out.update((str(d), i) for d, i in rows)
    return out


class SearchCache:
    """search_id → seed, counts and the result set, so paging and count re-checks reuse the first search.

    CWB searches (contracts/p7.md §1): the complete hit rows (filtered and sorted) are computed once and
    stored under DATA_DIR/search-cache/<search_id>; pages are slices of it. When the first run exceeds
    COUNT_TIMEOUT, one background full count per search_id runs (at most WORKERS at a time; one per owner, where
    a new one cancels the previous unfinished count: a user and sign-in kind — browser session or agent token —
    or, for the demo visitor, one login session; demo counts together use at most one worker and queue).
    Until it finishes pages come from a corpus-order prefix (`partial`, the first `cut` rows). More than
    MAX_HITS anchor hits fail the count. Entry state: None (not run) | running | done | failed.

    Held in the single API process; after a restart an old search_id gets 409 and the page re-runs the
    search. Result sets are deleted with their entries (LRU by count, LIMIT, and by size, CACHE_MAX_BYTES);
    the API empties the directory at startup (clear_dir).
    """

    LIMIT = 2000
    WORKERS = 2

    def __init__(self):
        self.entries = OrderedDict()
        self.lock = Lock()
        self.pool = None
        self.running = {}  # count_owner → entry whose background count has not finished
        self.bytes = 0  # size of the stored result sets
        self.demo_busy = False  # a demo count is in the pool (queued there or running)
        self.demo_waiting = deque()  # demo counts waiting for it

    @staticmethod
    def root():
        return data_dir() / "search-cache"

    def clear_dir(self):
        """Delete all stored result sets (API startup)."""
        shutil.rmtree(self.root(), ignore_errors=True)

    def clear(self):
        """Forget every entry and delete its files (tests)."""
        with self.lock:
            while self.entries:
                self._drop(self.entries.popitem(last=False)[1])
            self.bytes = 0

    @staticmethod
    def key(
        corpus,
        restrict,
        cqp,
        sort,
        *,
        profile: str = "platform",
        antconc_version: str | None = None,
        match: str = "word",
        sort_mode: str | None = None,
        collocate: dict | None = None,
    ):
        return hashlib.sha256(
            json.dumps(
                [
                    profile,
                    str(corpus.id),
                    corpus.index_version,
                    antconc_version,
                    restrict,
                    cqp,
                    match,
                    sort,
                    sort_mode,
                    collocate,
                ],
                sort_keys=True,
            ).encode()
        ).hexdigest()

    def done_rows(
        self,
        corpus,
        restrict,
        cqp,
        sort="position",
        *,
        profile: str = "platform",
        antconc_version: str | None = None,
        match: str = "word",
        sort_mode: str | None = None,
        collocate: dict | None = None,
    ):
        """Directory of a finished result set with this key (any search_id), or None."""
        key = self.key(
            corpus,
            restrict,
            cqp,
            sort,
            profile=profile,
            antconc_version=antconc_version,
            match=match,
            sort_mode=sort_mode,
            collocate=collocate,
        )
        with self.lock:
            for entry in reversed(self.entries.values()):
                if entry["key"] == key and entry["state"] == "done" and entry["dir"]:
                    return entry["dir"]
        return None

    def done_entry(
        self,
        corpus,
        restrict,
        cqp,
        sort="position",
        seed=None,
        *,
        profile: str = "platform",
        antconc_version: str | None = None,
        match: str = "word",
        sort_mode: str | None = None,
        collocate: dict | None = None,
    ):
        """{"dir", "seed", "counts"} of a finished result set with this key (any search_id; with sort random
        and a seed given, that seed), or None."""
        key = self.key(
            corpus,
            restrict,
            cqp,
            sort,
            profile=profile,
            antconc_version=antconc_version,
            match=match,
            sort_mode=sort_mode,
            collocate=collocate,
        )
        with self.lock:
            for entry in reversed(self.entries.values()):
                if entry["key"] != key or entry["state"] != "done" or not entry["dir"]:
                    continue
                if sort == "random" and seed is not None and entry["seed"] != seed:
                    continue
                return {k: entry[k] for k in ("dir", "seed", "counts")}
        return None

    def entry_for_export(
        self,
        search_id: str,
        corpus,
        restrict,
        cqp,
        sort="position",
        seed=None,
        *,
        profile: str = "platform",
        antconc_version: str | None = None,
        match: str = "word",
        sort_mode: str | None = None,
        collocate: dict | None = None,
    ):
        """Validate `search_id` against the export's profile, criteria and version, returning its pinned seed and
        (when finished) stored rows directory; 409 SEARCH_EXPIRED on mismatch or eviction."""
        key = self.key(
            corpus,
            restrict,
            cqp,
            sort,
            profile=profile,
            antconc_version=antconc_version,
            match=match,
            sort_mode=sort_mode,
            collocate=collocate,
        )
        with self.lock:
            entry = self.entries.get(search_id)
            if not entry or entry["key"] != key:
                raise ApiError(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索")
            if sort == "random" and seed is not None and entry["seed"] != seed:
                raise ApiError(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索")
            return {
                "dir": entry["dir"] if entry["state"] == "done" else None,
                "seed": entry["seed"],
                "counts": entry["counts"],
            }

    def open(
        self,
        corpus,
        restrict,
        cqp,
        req: SearchInput,
        *,
        antconc_version: str | None = None,
    ):
        """Return (search_id, entry); entry = {"key", "seed", "counts", "state", ...}."""
        eff_profile = req.profile or "platform"
        eff_match = req.match or "word"
        eff_sort = req.sort or ("right3" if eff_profile == "antconc" else "position")
        eff_mode = (
            (req.sort_mode or "freq")
            if eff_profile == "antconc" and eff_sort in ("right3", "left3")
            else None
        )
        eff_collocate = (
            req.collocate.model_dump(mode="json") if req.collocate is not None else None
        )
        key = self.key(
            corpus,
            restrict,
            cqp,
            eff_sort,
            profile=eff_profile,
            antconc_version=antconc_version,
            match=eff_match,
            sort_mode=eff_mode,
            collocate=eff_collocate,
        )
        with self.lock:
            if req.search_id:
                entry = self.entries.get(req.search_id)
                if not entry or entry["key"] != key:
                    raise ApiError(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索")
                if (
                    eff_sort == "random"
                    and req.seed is not None
                    and entry["seed"] != req.seed
                ):
                    raise ApiError(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索")
                self.entries.move_to_end(req.search_id)
                return req.search_id, entry
            seed = req.seed
            if eff_sort == "random" and seed is None:
                seed = secrets.randbelow(2**31)
            sid = secrets.token_hex(8)
            entry = {
                "sid": sid,
                "key": key,
                "profile": eff_profile,
                "antconc_version": antconc_version,
                "seed": seed,
                "counts": None,
                "state": None,
                "dir": None,
                "bytes": 0,
                "partial": [],
                "cut": 0,
                "message": None,
                "cancel": Event(),
                "keep": None,  # sentences of a translation condition, once computed
            }
            self.entries[sid] = entry
            while len(self.entries) > self.LIMIT:
                self._drop(self.entries.popitem(last=False)[1])
            return sid, entry

    def _drop(self, entry):
        """(under the lock) an entry left the cache: stop its count, delete its files."""
        entry["cancel"].set()
        if entry["dir"]:
            shutil.rmtree(entry["dir"], ignore_errors=True)
            self.bytes -= entry["bytes"]

    def drop_sid(self, sid: str) -> None:
        with self.lock:
            entry = self.entries.pop(sid, None)
            if entry is not None:
                self._drop(entry)

    def finish(self, entry, rows, counts=None):
        """Write the complete rows as the entry's result set and record the counts; then delete the least
        recently used result sets while the stored total exceeds CACHE_MAX_BYTES."""
        path = self.root() / entry["sid"]
        size = cwb.write_rows(path, rows)
        if counts is None:
            if entry.get("profile") == "antconc":
                counts = antconc.count_rows(rows)
            else:
                counts = counts_view(cwb.count_rows(rows))
        with self.lock:
            if self.entries.get(entry["sid"]) is not entry:  # evicted meanwhile
                shutil.rmtree(path, ignore_errors=True)
                return
            entry.update(
                state="done", dir=path, bytes=size, counts=counts, partial=None
            )
            self.bytes += size
            for sid in list(self.entries):
                if self.bytes <= CACHE_MAX_BYTES:
                    break
                old = self.entries[sid]
                if old is not entry and old["dir"]:
                    del self.entries[sid]
                    self._drop(old)

    def fail(self, entry, message):
        with self.lock:
            if entry["state"] != "done":
                entry.update(state="failed", message=message)

    def start(self, entry, owner, job):
        """Run job(cancel) → complete rows in the background; owner = count_owner(user)."""
        with self.lock:
            prev = self.running.get(owner)
            if prev is not None and prev is not entry:
                prev["cancel"].set()
            self.running[owner] = entry
            entry["state"] = "running"
            if self.pool is None:
                self.pool = ThreadPoolExecutor(
                    self.WORKERS, thread_name_prefix="search-count"
                )
            if (
                owner[0] == DEMO
            ):  # one demo count in the pool at a time; real users keep a worker
                if self.demo_busy:
                    self.demo_waiting.append((entry, owner, job))
                    return
                self.demo_busy = True
            self.pool.submit(self._run, entry, owner, job)

    def _run(self, entry, owner, job):
        try:
            if entry["cancel"].is_set():
                raise cwb.Cancelled()
            res = job(entry["cancel"])
            if entry["cancel"].is_set():
                raise cwb.Cancelled()
            if isinstance(res, tuple) and len(res) == 2 and isinstance(res[1], dict):
                rows, counts = res
                self.finish(entry, rows, counts=counts)
            else:
                self.finish(entry, res)
        except subprocess.TimeoutExpired:
            self.fail(entry, timeout_message())
        except cwb.TooManyHits as e:
            self.fail(entry, too_many_text(e))
        except cwb.Cancelled:
            self.fail(entry, "计数已取消：已开始新的检索")
        except antconc.IndexChanged:
            self.fail(entry, antconc.INDEX_UPDATING_MESSAGE)
        except Exception:
            log.exception("background search count failed")
            self.fail(entry, "计数失败，请重试")
        finally:
            with self.lock:
                if self.running.get(owner) is entry:
                    del self.running[owner]
                if owner[0] == DEMO:
                    if self.demo_waiting:
                        self.pool.submit(self._run, *self.demo_waiting.popleft())
                    else:
                        self.demo_busy = False

    def counts(self, entry):
        """Counts of an unfinished entry: unknown, or failed with the reason."""
        if entry.get("profile") == "antconc":
            counts = {"hits": None, "documents": None, "complete": False}
        else:
            counts = {
                "hits": None,
                "sentences": None,
                "documents": None,
                "complete": False,
            }
        with self.lock:
            if entry["state"] == "failed":
                counts.update(failed=True, message=entry["message"])
        return counts


searches = SearchCache()


def count_owner(user):
    """Background counts of one owner cancel each other (SearchCache): a user per sign-in kind; each demo
    visitor session on its own, so visitors do not cancel one another."""
    if user.is_demo:
        return (DEMO, getattr(user, "session_hash", None))
    return (user.id, "token" if token_project(user) else "session")


def timeout_message():
    return f"计数超时（{FULL_TIMEOUT:g} 秒），请缩小范围或加条件"


def too_many_message():
    n = MAX_HITS
    shown = f"{n // 10000} 万" if n >= 10000 and n % 10000 == 0 else f"{n}"
    return f"命中超过 {shown}，请缩小范围或加条件"


def counts_view(c):
    return {
        "hits": c.hits,
        "sentences": c.sentences,
        "documents": c.documents,
        "complete": c.complete,
    }


def page_hits(
    db, user, entry, corpus, restrict, ast, cqp, layers, req: SearchInput, aligned=None
):
    """(engine hits, counts, sort_applied) of one page of a search, from the search_id's result set: CWB and
    PostgreSQL queries alike (contracts/p7.md §1, contracts/p11.md §一).

    First request: the complete rows with COUNT_TIMEOUT; on timeout a background count with FULL_TIMEOUT
    starts and pages come from a corpus-order prefix (sort not applied) until it is done. More than MAX_HITS
    hits fail the count at once; pages still come from the prefix. aligned: a plan_aligned result; its
    sentences are computed once per search_id (entry["keep"]); until then prefix pages are empty."""
    ctx = search_context(corpus, req)
    lo, hi = (req.page - 1) * req.page_size, req.page * req.page_size
    if entry["state"] is None:  # only the request that created the search_id gets here
        try:
            if aligned is not None:
                entry["keep"] = aligned_keep(db, corpus, aligned, COUNT_TIMEOUT)
            rows = complete_rows(
                db,
                corpus,
                restrict,
                ast,
                cqp,
                layers,
                req,
                entry["keep"],
                COUNT_TIMEOUT,
            )
        except subprocess.TimeoutExpired:
            job = full_count(corpus.id, restrict, ast, cqp, layers, req, aligned, entry)
            searches.start(entry, count_owner(user), job)
        except cwb.TooManyHits as e:
            searches.fail(entry, too_many_text(e))
        else:
            searches.finish(entry, rows)
            hits = rows_hits(db, corpus, ast, cqp, rows[lo:hi], ctx)
            return hits, entry["counts"], True
    with searches.lock:
        state, path, counts = entry["state"], entry["dir"], entry["counts"]
        partial, cut = entry["partial"], entry["cut"]
    if state == "done":
        try:
            rows = cwb.read_rows(path, lo, hi)
        except FileNotFoundError:
            raise ApiError(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索")
        return rows_hits(db, corpus, ast, cqp, rows, ctx), counts, True
    if cut < hi and (aligned is None or entry["keep"] is not None):
        partial = prefix_rows(
            db, corpus, restrict, ast, cqp, layers, req, entry["keep"], hi
        )
        with searches.lock:
            if entry["state"] != "done" and entry["cut"] < hi:
                entry.update(partial=partial, cut=hi)
    hits = rows_hits(db, corpus, ast, cqp, partial[lo:hi], ctx)
    return hits, searches.counts(entry), req.sort == "position"


def full_count(
    corpus_id, restrict, ast, cqp, layers, req: SearchInput, aligned=None, entry=None
):
    """Background job: the complete rows with FULL_TIMEOUT and MAX_HITS, in its own database session
    (with a translation condition, its sentences first when the first request did not get them)."""

    def job(cancel):
        with session() as db:
            corpus = db.get(Corpus, corpus_id)
            keep = None
            if aligned is not None:
                if entry["keep"] is None:
                    entry["keep"] = aligned_keep(
                        db, corpus, aligned, FULL_TIMEOUT, cancel
                    )
                keep = entry["keep"]
            return complete_rows(
                db, corpus, restrict, ast, cqp, layers, req, keep, FULL_TIMEOUT, cancel
            )

    return job


def aligned_texts(db, sentence_ids):
    """{sentence id: [{"language", "text"}]}: sentences aligned to each id, in either direction."""
    aligned = {}
    if sentence_ids:
        ids = list(sentence_ids)
        for mine, other in (
            (SentenceAlignment.src_sentence_id, SentenceAlignment.tgt_sentence_id),
            (SentenceAlignment.tgt_sentence_id, SentenceAlignment.src_sentence_id),
        ):
            rows = db.execute(
                select(mine, Document.language, Sentence.text)
                .join(Sentence, Sentence.id == other)
                .join(Document, Document.id == Sentence.document_id)
                .where(mine.in_(ids))
                .order_by(Document.language, Sentence.document_id, Sentence.idx)
            )
            for sid, language, text in rows:
                aligned.setdefault(sid, []).append({"language": language, "text": text})
    return aligned


def _open_antconc_seq_once(corpus, doc_ids, *, for_existing: bool = False):
    try:
        return antconc.word_sequence(
            index_dir(corpus.id), corpus_key(corpus.id), doc_ids
        )
    except antconc.NotBuilt:
        if for_existing:
            raise ApiError(
                409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索"
            ) from None
        raise ApiError(
            409, "ANTCONC_INDEX_PENDING", "该语料的 AntConc 口径索引尚未生成"
        ) from None
    except antconc.IndexChanged:
        if for_existing:
            raise ApiError(
                409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索"
            ) from None
        raise


def _antconc_counts_with_hint(
    seq: antconc.WordSequence,
    rows,
    ast: antconc_query.AntConcQuery,
    req: SearchInput,
    coll: antconc.CollocateFilter | None,
    *,
    timeout: float,
    cancel=None,
) -> dict:
    counts = antconc.count_rows(rows)
    if counts["hits"] == 0 and req.match == "word" and ast.can_substring:
        counts["substring_hits"] = seq.substring_hits(
            ast, collocate=coll, timeout=timeout, cancel=cancel
        )
    return counts


def antconc_full_count(
    corpus_id,
    doc_ids,
    pinned_version: str | None,
    ast: antconc_query.AntConcQuery,
    req: SearchInput,
    coll: antconc.CollocateFilter | None,
):
    def job(cancel):
        deadline = time.monotonic() + FULL_TIMEOUT
        try:
            seq = antconc.word_sequence(
                index_dir(corpus_id), corpus_key(corpus_id), doc_ids
            )
        except antconc.NotBuilt:
            raise antconc.IndexChanged(str(corpus_id)) from None
        if seq.version != pinned_version:
            raise antconc.IndexChanged(str(corpus_id))
        rem = deadline - time.monotonic()
        if rem <= 0:
            raise subprocess.TimeoutExpired("antconc-search", FULL_TIMEOUT)
        rows = seq.search_rows(
            ast,
            match=req.match or "word",
            sort=req.sort or "right3",
            sort_mode=req.sort_mode or "freq",
            seed=req.seed,
            collocate=coll,
            timeout=rem,
            cancel=cancel,
            max_hits=MAX_HITS,
        )
        rem = deadline - time.monotonic()
        if rem <= 0:
            raise subprocess.TimeoutExpired("antconc-search", FULL_TIMEOUT)
        counts = _antconc_counts_with_hint(
            seq,
            rows,
            ast,
            req,
            coll,
            timeout=rem,
            cancel=cancel,
        )
        return rows, counts

    return job


def antconc_page_hits(
    db,
    user,
    entry,
    corpus,
    doc_ids,
    seq: antconc.WordSequence,
    ast: antconc_query.AntConcQuery,
    req: SearchInput,
):
    ctx = search_context(corpus, req)
    coll = antconc_collocate(req.collocate)
    lo, hi = (req.page - 1) * req.page_size, req.page * req.page_size
    texts = effective.doc_text(db, corpus)
    if entry["state"] is None:
        deadline = time.monotonic() + COUNT_TIMEOUT
        try:
            rows = seq.search_rows(
                ast,
                match=req.match or "word",
                sort=req.sort or "right3",
                sort_mode=req.sort_mode or "freq",
                seed=req.seed,
                collocate=coll,
                timeout=COUNT_TIMEOUT,
                max_hits=MAX_HITS,
            )
            rem = deadline - time.monotonic()
            if rem <= 0:
                raise subprocess.TimeoutExpired("antconc-search", COUNT_TIMEOUT)
            counts = _antconc_counts_with_hint(
                seq, rows, ast, req, coll, timeout=rem
            )
            hits = seq.hits(rows[lo:hi], texts, ctx)
        except subprocess.TimeoutExpired:
            job = antconc_full_count(
                corpus.id, doc_ids, seq.version, ast, req, coll
            )
            searches.start(entry, count_owner(user), job)
        except cwb.TooManyHits as e:
            searches.fail(entry, too_many_text(e))
        else:
            searches.finish(entry, rows, counts=counts)
            return hits, entry["counts"], True

    with searches.lock:
        state, path, counts = entry["state"], entry["dir"], entry["counts"]
        partial, cut = entry["partial"], entry["cut"]
    if state == "done":
        try:
            rows = cwb.read_rows(path, lo, hi)
            return seq.hits(rows, texts, ctx), counts, True
        except (FileNotFoundError, antconc.IndexChanged):
            raise ApiError(
                409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索"
            ) from None
    try:
        if cut < hi:
            partial = seq.prefix_rows(
                ast,
                hi,
                match=req.match or "word",
                collocate=coll,
                timeout=max(COUNT_TIMEOUT, 60),
                max_hits=MAX_HITS,
            )
            with searches.lock:
                if entry["state"] != "done" and entry["cut"] < hi:
                    entry.update(partial=partial, cut=hi)
        hits = seq.hits(partial[lo:hi], texts, ctx)
    except antconc.IndexChanged:
        if req.search_id:
            raise ApiError(
                409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索"
            ) from None
        raise
    return hits, searches.counts(entry), req.sort == "position"


CROSS_SENTENCE_TEXT = "命中跨句，术语例句和证据篮只收单句"


def crosses_sentence(start_cp: int, end_cp: int, s_start: int, s_end: int) -> bool:
    """The hit [start_cp, end_cp) runs outside its sentence [s_start, s_end): AntConc hits may span a sentence
    end, with or without punctuation (contracts/p13.md §4.7)."""
    return start_cp < s_start or end_cp > s_end


def reject_cross_sentence(db, document_id, start_cp, end_cp, sentence_index=None):
    """422 HIT_CROSSES_SENTENCE when a hit given by document code points runs past the sentence holding it (by
    sentence_index, else the one containing start_cp): term examples and the evidence basket keep one sentence.
    Returns that sentence (None when the document has none there)."""
    where = (
        [Sentence.idx == sentence_index]
        if sentence_index is not None
        else [Sentence.start_cp <= start_cp, Sentence.end_cp > start_cp]
    )
    s = db.scalar(
        select(Sentence)
        .where(Sentence.document_id == document_id, *where)
        .order_by(Sentence.idx)
        .limit(1)
    )
    if (
        s is not None
        and s.start_cp <= start_cp < s.end_cp
        and crosses_sentence(start_cp, end_cp, s.start_cp, s.end_cp)
    ):
        raise ApiError(422, "HIT_CROSSES_SENTENCE", CROSS_SENTENCE_TEXT)
    return s


def enrich(db, hits, *, profile: str = "platform"):
    """Engine hits → HTTP hits with document title, metadata, aligned sentences and cross_sentence (the hit runs
    past its sentence, judged by the sentences' code point spans: one query per page)."""
    doc_ids = {UUID(h.doc_id) for h in hits}
    docs = {
        d.id: d for d in db.scalars(select(Document).where(Document.id.in_(doc_ids)))
    }
    keys = {(UUID(h.doc_id), h.sentence_index) for h in hits}
    sentences = {}
    if keys:
        rows = db.execute(
            select(
                Sentence.id,
                Sentence.document_id,
                Sentence.idx,
                Sentence.start_cp,
                Sentence.end_cp,
            ).where(tuple_(Sentence.document_id, Sentence.idx).in_(keys))
        )
        sentences = {(doc, idx): (sid, a, b) for sid, doc, idx, a, b in rows}
    aligned = aligned_texts(db, [s[0] for s in sentences.values()])
    items = []
    for h in hits:
        doc = docs.get(UUID(h.doc_id))
        sent = sentences.get((UUID(h.doc_id), h.sentence_index))
        sid = sent[0] if sent else None
        item = {
            "hit_id": h.hit_id,
            "document_id": h.doc_id,
            "document_title": doc.title if doc else "",
            "sentence_index": h.sentence_index,
            "left": h.left,
            "match": h.match,
            "right": h.right,
            "start_cp": h.start_cp,
            "end_cp": h.end_cp,
            "metadata": doc.meta if doc else {},
            "aligned": aligned.get(sid, []),
            "cross_sentence": bool(
                sent and crosses_sentence(h.start_cp, h.end_cp, sent[1], sent[2])
            ),
        }
        if profile == "antconc":
            item["kpf"] = h.kpf
            item["word_index"] = h.word_index
        items.append(item)
    return items


def attach_tokens(db, items):
    """Hit.tokens: the hit sentence's tokens in order, part left/match/right by document code points."""
    keys = {(UUID(i["document_id"]), i["sentence_index"]) for i in items}
    by_sentence = {}
    if keys:
        rows = db.execute(
            select(
                Sentence.document_id,
                Sentence.idx,
                Token.start_cp,
                Token.end_cp,
                Token.form,
                Token.pos,
            )
            .join(Token, Token.sentence_id == Sentence.id)
            .where(tuple_(Sentence.document_id, Sentence.idx).in_(keys))
            .order_by(Sentence.document_id, Sentence.idx, Token.idx)
        )
        for doc, idx, start, end, form, pos in rows:
            by_sentence.setdefault((doc, idx), []).append((start, end, form, pos))
    for item in items:
        a, b = item["start_cp"], item["end_cp"]
        toks = by_sentence.get((UUID(item["document_id"]), item["sentence_index"]), [])
        item["tokens"] = [
            {
                "part": "left" if end <= a else "right" if start >= b else "match",
                "form": form,
                "pos": pos,
            }
            for start, end, form, pos in toks
        ]
    return items


# ---- routes ----


@router.post("/search/parse")
def parse(body: ParseInput, user: CurrentUser, db: Db):
    if body.profile == "antconc":
        view = antconc_parse_view(body.query, body.match or "word")
        if body.scope is not None:
            corpus, _ = resolve_scope(db, body.scope, user, position=True)
            tagset = corpus_tagset(corpus)
            view["corpus"] = corpus_info(db, corpus, user, tagset)
        return view
    if body.match == "substring":
        raise ApiError(422, "PROFILE_UNSUPPORTED", "按字符匹配只在 AntConc 口径提供")
    if body.scope is None:
        return parse_view(body.query)
    corpus, _ = resolve_scope(db, body.scope, user, position=True)
    tagset = corpus_tagset(corpus)
    view = parse_view(body.query, tagset)
    view["corpus"] = corpus_info(db, corpus, user, tagset)
    if view["ok"]:
        problem = layer_problem(db, corpus, user, query.parse(body.query, tagset))
        if problem:
            view["ok"] = False
            view["error"] = {"position": problem[0], "message": problem[1]}
    return view


@router.post("/search")
def search(body: SearchInput, user: CurrentUser, db: Db):
    if body.profile == "antconc":
        ast = plan_antconc_query(body.query, body.match or "word")
        if body.search_id:
            corpus, _ = resolve_scope(db, body.scope, user, position=False)
            _check_antconc_ready(db, corpus)
            doc_ids = antconc_scope_doc_ids(db, corpus, body.scope)
            scope_key = antconc_scope_key(db, body.scope, doc_ids)
            seq = _open_antconc_seq_once(corpus, doc_ids, for_existing=True)
            sid, entry = searches.open(
                corpus,
                scope_key,
                body.query,
                body,
                antconc_version=seq.version,
            )
            req = body.model_copy(update={"seed": entry["seed"]})
            hits, counts, sort_applied = antconc_page_hits(
                db, user, entry, corpus, doc_ids, seq, ast, req
            )
        else:
            sid = ""
            entry = {}
            hits, counts, sort_applied = [], {}, False
            for attempt in range(2):
                if attempt:
                    db.expire_all()
                corpus, _ = resolve_scope(db, body.scope, user, position=False)
                _check_antconc_ready(db, corpus)
                doc_ids = antconc_scope_doc_ids(db, corpus, body.scope)
                scope_key = antconc_scope_key(db, body.scope, doc_ids)
                sid_opened: str | None = None
                try:
                    seq = _open_antconc_seq_once(corpus, doc_ids, for_existing=False)
                    sid, entry = searches.open(
                        corpus,
                        scope_key,
                        body.query,
                        body,
                        antconc_version=seq.version,
                    )
                    sid_opened = sid
                    req = body.model_copy(update={"seed": entry["seed"]})
                    hits, counts, sort_applied = antconc_page_hits(
                        db, user, entry, corpus, doc_ids, seq, ast, req
                    )
                    break
                except antconc.IndexChanged:
                    if sid_opened is not None:
                        searches.drop_sid(sid_opened)
                    if attempt == 1:
                        raise ApiError(
                            409,
                            "ANTCONC_INDEX_UPDATING",
                            antconc.INDEX_UPDATING_MESSAGE,
                        ) from None
        items = enrich(db, hits, profile="antconc")
        if body.include_tokens:
            attach_tokens(db, items)
        return {
            "search_id": sid,
            "profile": "antconc",
            "parse": antconc_parse_view(body.query, body.match or "word"),
            "script_variants": False,
            "searched_query": body.query,
            "counts": counts,
            "sort_applied": sort_applied,
            "items": items,
            "page": body.page,
            "page_size": body.page_size,
            **({"seed": entry["seed"]} if entry.get("seed") is not None else {}),
        }

    corpus, restrict = resolve_scope(db, body.scope, user, position=True)
    tagset = corpus_tagset(corpus)
    text, ast, cqp = plan_search(corpus, body, tagset)
    variants = variants_on(corpus, body)
    layers = effective.check_layers(db, body.layers, corpus, user)
    with_span_layer(db, cqp, layers, corpus, user)
    check_layer_problem(db, corpus, user, ast, layers)
    aligned = plan_aligned(db, corpus, user, body.aligned, layers, body.scope, variants)
    sid, entry = searches.open(
        corpus, restrict, search_key(cqp, layers, aligned, body.scope), body
    )
    req = body.model_copy(update={"seed": entry["seed"]})
    hits, counts, sort_applied = page_hits(
        db, user, entry, corpus, restrict, ast, cqp, layers, req, aligned
    )
    items = enrich(db, hits)
    if body.include_tokens:
        attach_tokens(db, items)
    return {
        "search_id": sid,
        "parse": parse_view(text, tagset),
        "script_variants": variants,
        "searched_query": text,
        "counts": counts,
        "sort_applied": sort_applied,
        "items": items,
        "page": body.page,
        "page_size": body.page_size,
    }


@router.get("/search/context")
def context(
    user: CurrentUser,
    db: Db,
    document_id: UUID,
    sentence_index: Annotated[int, Query(ge=0)],
    before: Annotated[int, Query(ge=0, le=20)] = 1,
    after: Annotated[int, Query(ge=0, le=20)] = 1,
    start_cp: Annotated[int | None, Query(ge=0)] = None,
    end_cp: Annotated[int | None, Query(ge=0)] = None,
):
    doc = db.get(Document, document_id)
    if not doc:
        raise not_found("文档")
    load_corpus(db, doc.corpus_id, user)
    rows = db.scalars(
        select(Sentence)
        .where(
            Sentence.document_id == document_id,
            Sentence.idx.between(sentence_index - before, sentence_index + after),
        )
        .order_by(Sentence.idx)
    ).all()
    if not any(s.idx == sentence_index for s in rows):
        raise not_found("句子")
    sentences = []
    for s in rows:
        highlight = None
        if s.idx == sentence_index and start_cp is not None and end_cp is not None:
            # Hit code points are document-relative; highlight is the intersection with this sentence's span.
            s_end = min(s.end_cp, s.start_cp + len(s.text))
            hl_a = min(max(start_cp, s.start_cp), s_end) - s.start_cp
            hl_b = max(hl_a, min(end_cp, s_end) - s.start_cp)
            highlight = [hl_a, hl_b]
        sentences.append({"index": s.idx, "text": s.text, "highlight": highlight})
    return {"document": document_view(doc), "sentences": sentences}


class SentenceRef(BaseModel):
    document_id: UUID
    sentence_index: int = Field(ge=0)


class SpanMarksInput(BaseModel):
    layer_id: UUID
    sentences: list[SentenceRef] = Field(min_length=1, max_length=200)


@router.post("/search/span-marks")
def span_marks(body: SpanMarksInput, user: CurrentUser, db: Db):
    """Spans of a span (or relation) layer in the sentences of a KWIC page, for highlighting: one request per
    page. Spans the user sees in the annotation editor (their own in a multi-annotator layer), all statuses."""
    from services.api.annotations import load_layer
    from services.api.annotators import visible
    from services.api.models import SpanAnnotation
    from services.api.spans import span_layer_of

    base = span_layer_of(db, load_layer(db, body.layer_id, user))
    who = visible(db, base, user)
    keys = {(s.document_id, s.sentence_index) for s in body.sentences}
    sentences = db.execute(
        select(Sentence.document_id, Sentence.idx, Sentence.start_cp, Sentence.end_cp)
        .join(Document, Document.id == Sentence.document_id)
        .where(
            Document.corpus_id == base.corpus_id,
            tuple_(Sentence.document_id, Sentence.idx).in_(keys),
        )
    ).all()
    found = {}
    if sentences:
        stmt = select(SpanAnnotation).where(
            SpanAnnotation.layer_id == base.id,
            or_(
                *(
                    and_(
                        SpanAnnotation.document_id == d,
                        SpanAnnotation.start_cp < b,
                        SpanAnnotation.end_cp > a,
                    )
                    for d, _, a, b in sentences
                )
            ),
        )
        if who is not None:
            stmt = stmt.where(SpanAnnotation.annotator_id.in_(who))
        spans = db.scalars(
            stmt.order_by(
                SpanAnnotation.start_cp, SpanAnnotation.end_cp, SpanAnnotation.id
            )
        ).all()
        for d, idx, a, b in sentences:
            found[(d, idx)] = [
                {
                    "id": x.id,
                    "start_cp": x.start_cp,
                    "end_cp": x.end_cp,
                    "label": x.label,
                    "status": x.status,
                }
                for x in spans
                if x.document_id == d and x.start_cp < b and x.end_cp > a
            ]
    return {
        "items": [
            {"document_id": d, "sentence_index": i, "spans": found[(d, i)]}
            for d, i in sorted(found, key=lambda k: (str(k[0]), k[1]))
        ]
    }


def _export_project_id(db, user, corpus, body: ExportInput):
    if body.scope.subcorpus_id:
        return db.get(Subcorpus, body.scope.subcorpus_id).project_id
    project_id = corpus.project_id or body.project_id or token_project(user)
    if body.project_id and corpus.project_id is None:
        require_project(db, body.project_id, user, READ)
    return project_id


@router.post("/search/export")
def export(body: ExportInput, user: CurrentUser, db: Db):
    """Export job of a search. When `search_id` is given, validate it against profile, criteria and version first,
    pin its seed, and record its `search_id`, document-set signature and index version in job params so the worker
    re-validates them; otherwise match by complete criteria and recompute on the live scope if changed."""
    pinned_sid = body.search_id
    if body.profile == "antconc":
        corpus, _ = resolve_scope(db, body.scope, user, position=False)
        plan_antconc_query(body.query, body.match or "word")
        _check_antconc_ready(db, corpus)
        ac_info = antconc.current(index_dir(corpus.id), corpus_key(corpus.id))
        if ac_info is None:
            if pinned_sid:
                raise ApiError(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索")
            raise ApiError(
                409, "ANTCONC_INDEX_PENDING", "该语料的 AntConc 口径索引尚未生成"
            )
        ac_ver = ac_info.get("version")
        doc_ids = antconc_scope_doc_ids(db, corpus, body.scope)
        doc_sig = antconc_doc_sig(doc_ids)
        scope_key = antconc_scope_key(db, body.scope, doc_ids)
        coll_json = (
            body.collocate.model_dump(mode="json")
            if body.collocate is not None
            else None
        )
        if pinned_sid:
            done = searches.entry_for_export(
                pinned_sid,
                corpus,
                scope_key,
                body.query,
                body.sort,
                body.seed,
                profile="antconc",
                antconc_version=ac_ver,
                match=body.match or "word",
                sort_mode=body.sort_mode,
                collocate=coll_json,
            )
        else:
            done = searches.done_entry(
                corpus,
                scope_key,
                body.query,
                body.sort,
                body.seed,
                profile="antconc",
                antconc_version=ac_ver,
                match=body.match or "word",
                sort_mode=body.sort_mode,
                collocate=coll_json,
            )
        seed = body.seed
        if done is not None:
            seed = done["seed"]
        elif body.sort == "random" and seed is None:
            seed = secrets.randbelow(2**31)
        # contracts/p13.md §4.7: export always uses word context (10 words, shared definition)
        body = body.model_copy(
            update={
                "seed": seed,
                "search_id": pinned_sid,
                "script_variants": False,
                "context": ContextInput(unit="word", size=antconc.WORD_CONTEXT_SIZE),
            }
        )
        project_id = _export_project_id(db, user, corpus, body)
        params = body.model_dump(mode="json", exclude={"project_id"})
        has_rows = done is not None and done["dir"] is not None
        if pinned_sid or has_rows:
            params["rows_index_version"] = corpus.index_version
            params["rows_antconc_version"] = ac_ver
            params["rows_doc_sig"] = doc_sig
        if has_rows:
            params["rows_dir"] = str(done["dir"])
        job = enqueue(db, "export", params, user.id, project_id)
        db.commit()
        return job_view(job)

    corpus, restrict = resolve_scope(db, body.scope, user, position=True)
    _, ast, cqp = plan_search(corpus, body, corpus_tagset(corpus))
    variants = variants_on(corpus, body)
    layers = effective.check_layers(db, body.layers, corpus, user)
    with_span_layer(db, cqp, layers, corpus, user)
    check_layer_problem(db, corpus, user, ast, layers)
    aligned = plan_aligned(db, corpus, user, body.aligned, layers, body.scope, variants)
    if layers.get("span"):
        body = body.model_copy(
            update={
                "layers": (body.layers or LayersInput()).model_copy(
                    update={"span": layers["span"].id}
                )
            }
        )
    skey = search_key(cqp, layers, aligned, body.scope)
    if pinned_sid:
        done = searches.entry_for_export(
            pinned_sid,
            corpus,
            restrict,
            skey,
            body.sort,
            body.seed,
        )
    else:
        done = searches.done_entry(
            corpus,
            restrict,
            skey,
            body.sort,
            body.seed,
        )
    seed = body.seed
    if done is not None:
        seed = done["seed"]
    elif body.sort == "random" and seed is None:
        seed = secrets.randbelow(2**31)
    body = body.model_copy(
        update={"seed": seed, "search_id": pinned_sid, "script_variants": variants}
    )
    project_id = _export_project_id(db, user, corpus, body)
    params = body.model_dump(mode="json", exclude={"project_id"})
    has_rows = done is not None and done["dir"] is not None
    if pinned_sid or has_rows:
        params["rows_index_version"] = corpus.index_version
    if has_rows:  # the worker reads it while the index version is unchanged
        params["rows_dir"] = str(done["dir"])
    job = enqueue(db, "export", params, user.id, project_id)
    db.commit()
    return job_view(job)


@router.get("/projects/{project_id}/queries")
def list_queries(project_id: UUID, user: CurrentUser, db: Db, paging: Paging):
    require_project(db, project_id, user)
    stmt = (
        select(SavedQuery)
        .where(SavedQuery.project_id == project_id)
        .order_by(SavedQuery.created_at.desc(), SavedQuery.id)
    )
    return paging.run(db, stmt, saved_query_view)


@router.post("/projects/{project_id}/queries")
def create_query(project_id: UUID, body: SavedQueryInput, user: CurrentUser, db: Db):
    require_project(db, project_id, user, WRITE)
    if body.scope.subcorpus_id:
        sub = load_subcorpus(db, body.scope.subcorpus_id, user)
        if sub.project_id != project_id:
            raise not_found("子库")
    else:
        project_corpus(db, project_id, body.scope.corpus_id)
    saved_params = {
        "profile": body.profile or "platform",
        "match": body.match or "word",
        "sort": body.sort or "position",
    }
    if body.sort_mode is not None:
        saved_params["sort_mode"] = body.sort_mode
    if body.seed is not None and body.sort == "random":
        saved_params["seed"] = body.seed
    if body.collocate is not None:
        saved_params["collocate"] = body.collocate.model_dump(mode="json")
    saved = SavedQuery(
        project_id=project_id,
        name=body.name.strip(),
        query=body.query,
        scope=body.scope.model_dump(mode="json", exclude_none=True),
        params=saved_params,
        created_by=user.id,
    )
    db.add(saved)
    db.commit()
    return saved_query_view(saved)


@router.delete("/queries/{query_id}", status_code=204)
def delete_query(query_id: UUID, user: CurrentUser, db: Db):
    human_only(user)
    saved = db.get(SavedQuery, query_id)
    if not saved:
        raise not_found("查询")
    require_project(db, saved.project_id, user, WRITE)
    db.delete(saved)
    db.commit()
