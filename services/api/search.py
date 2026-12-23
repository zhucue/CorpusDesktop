import contextlib
import hashlib
import json
import logging
import os
import random
import re
import secrets
import shutil
import subprocess
import time
from collections import OrderedDict, deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field, replace
from datetime import UTC, datetime
from operator import attrgetter
from threading import Event, Lock
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from sqlalchemy import (
    Integer,
    Text,
    and_,
    bindparam,
    cast,
    func,
    or_,
    select,
    tuple_,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import aliased

from engine import antconc, cwb, query, stats
from engine.methods import filter_text
from engine.model import Context
from engine.nlp import lang_code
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
from services.api.jobs import check_ready, enqueue, index_missing
from services.api.metadata import field_types, validate_filter
from services.api.models import (
    AnnotationLayer,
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
from services.api.views import SCHEMA, document_view, job_view, saved_query_view

router = APIRouter(prefix="/api")

COUNT_TIMEOUT = float(os.environ.get("SEARCH_COUNT_TIMEOUT") or 20)  # seconds
# background full count after COUNT_TIMEOUT (contracts/p7.md §1)
FULL_TIMEOUT = float(os.environ.get("SEARCH_FULL_TIMEOUT") or 300)
LAYER_PREFIX_TIMEOUT = 5  # for a first page read through annotation layers
# more hits of the main query fail the count; total size of the stored result sets
MAX_HITS = int(os.environ.get("SEARCH_MAX_HITS") or 2_000_000)
CACHE_MAX_BYTES = int(os.environ.get("SEARCH_CACHE_MAX_BYTES") or 2 * 1024**3)
DEMO = "demo"  # count_owner of demo visitor sessions

log = logging.getLogger(__name__)


class StrictInput(BaseModel):
    """A request body in which an unknown field is an error (contracts/p15.md §5.2)."""

    model_config = ConfigDict(extra="forbid")


class PositionInput(StrictInput):
    """Part `bin` (from 0) of `bins` equal parts of each document's words: the hits a 文档位置 distribution row
    counts (engine.stats.distribution)."""

    bin: int = Field(ge=0, le=99)
    bins: int = Field(ge=1, le=100)

    @model_validator(mode="after")
    def bin_in_range(self):
        if self.bin >= self.bins:
            raise ValueError("所选文档位置超出分段范围")
        return self


class Scope(StrictInput):
    """{corpus_id} | {subcorpus_id} | {corpus_id, filter}: filter is a temporary subcorpus filter, not saved.
    position: hits in one document-position part (回到例句 of a distribution row); search and export only."""

    corpus_id: UUID | None = None
    subcorpus_id: UUID | None = None
    filter: dict | None = None
    document_id: UUID | None = None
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
            raise ValueError("请选择一个语料库或子库")
        if self.filter is not None and self.corpus_id is None:
            raise ValueError("临时筛选只能用于整个语料库")
        return self


class SearchLayers(StrictInput):
    """Annotation layers whose effective values answer `{pos=}` / `{dep=}` (omitted = the index) and `[标签]`
    (span; omitted = the corpus's most recently updated non-sample span layer in the user's projects)."""

    pos: UUID | None = None
    dep: UUID | None = None
    span: UUID | None = None

    @model_validator(mode="before")
    @classmethod
    def drop_unused_relation(cls, data):
        """Earlier statistics serialized the unused relation layer as null."""
        if isinstance(data, dict) and "relation" in data and data["relation"] is None:
            return {k: v for k, v in data.items() if k != "relation"}
        return data


class LayersInput(SearchLayers):
    relation: UUID | None = None


class ContextInput(StrictInput):
    unit: Literal["word", "char", "sentence", "paragraph"] = "char"
    size: int | None = Field(default=None, ge=1, le=500)  # word, char

    @model_validator(mode="after")
    def default_size_by_unit(self):
        if self.size is None:
            self.size = antconc.WORD_CONTEXT_SIZE if self.unit == "word" else 40
        return self


class CollocateInput(StrictInput):
    """Only hits with this word in a window around them (contracts/p13.md §4.5 "回到例句"). unit: what `word` is; pos:
    the POS it has there, as in a query."""

    word: str = Field(min_length=1, max_length=200)
    window_left: int = Field(ge=0, le=10)
    window_right: int = Field(ge=0, le=10)
    unit: Literal["word", "lemma"] = "word"
    pos: str | None = Field(default=None, max_length=20)

    @model_validator(mode="after")
    def validate_collocate(self):
        w = self.word.strip()
        if not w:
            raise ValueError("搭配词不能为空")
        if self.window_left == 0 and self.window_right == 0:
            raise ValueError("左右窗口不能都为 0")
        self.word = w
        return self


class AlignedInput(StrictInput):
    """Translation condition (contracts/p8.md §四): keep hits whose aligned sentences (either direction) contain
    (`+`) or do not contain (`-`) a hit of `query`, written in the same query language."""

    op: Literal["+", "-"]
    query: str = Field(min_length=1, max_length=1000)


class SearchDefinition(StrictInput):
    """What a search and a saved query share (contracts/p15.md §5.2)."""

    scope: Scope
    query: str = Field(min_length=1, max_length=1000)
    match: Literal["word", "substring"] = "word"
    no_cross: bool | None = None  # None: engine.query.default_no_cross
    script_variants: bool = (
        False  # 简繁通查: Han words also match their other spellings
    )
    collocate: CollocateInput | None = None
    case_sensitive: bool = False
    aligned: AlignedInput | None = None
    layers: SearchLayers | None = None

    @model_validator(mode="after")
    def spelling(self):
        if self.collocate and not self.case_sensitive:
            self.collocate = self.collocate.model_copy(
                update={"word": self.collocate.word.lower()}
            )
        return self


class SearchRef(StrictInput):
    definition: SearchDefinition
    search_id: str | None = Field(default=None, max_length=64)
    index_version: str | None = None


class Sample(StrictInput):
    size: int = Field(ge=1, le=500)
    seed: int | None = Field(default=None, ge=0, lt=2**31)

    @model_validator(mode="after")
    def fix_seed(self):
        if self.seed is None:
            self.seed = secrets.randbelow(2**31)
        return self


def sample_rows(rows, sample: Sample, *, draw_order=False):
    """Draw from corpus order for both coding and display. Display keeps the
    original row order (including pattern frequencies from all hits)."""
    hits = list(rows)
    order = attrgetter("match", "matchend", "start", "end", "doc_id")
    positions = sorted(range(len(hits)), key=lambda i: order(hits[i]))
    picked = random.Random(sample.seed).sample(positions, min(sample.size, len(hits)))
    if not draw_order:
        picked.sort()
    return [hits[i] for i in picked]


class Order(StrictInput):
    sample: Sample | None = None
    sort: Literal["right3", "left3", "position", "random"] = "right3"
    sort_mode: Literal["freq", "alpha"] = "freq"  # right3, left3
    seed: int | None = None  # random


class HitsInput(SearchDefinition, Order):
    """What a search and the export of its hits share."""

    search_id: str | None = Field(default=None, max_length=64)


class SearchInput(HitsInput):
    context: ContextInput | None = None  # None: search_context
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=50, ge=1, le=200)
    include_tokens: bool = False  # attach_tokens


class ExportInput(HitsInput):
    """Every hit, in the context of search_context."""

    format: Literal["csv", "xlsx"]
    project_id: UUID | None = None


class ParseInput(StrictInput):
    """scope: resolve POS against that corpus's tagset and check the annotation layers the query needs."""

    query: str = Field(max_length=1000)
    scope: Scope | None = None
    match: Literal["word", "substring"] = "word"
    aligned: AlignedInput | None = None


ResultName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
SearchId = Annotated[str, Field(min_length=1, max_length=64)]


class SavedQueryInput(Order):
    definition: SearchDefinition
    name: ResultName
    search_id: SearchId | None = None


class QueryUpdate(StrictInput):
    name: ResultName | None = None
    search_id: SearchId | None = None

    @model_validator(mode="after")
    def one_change(self):
        if (self.name is None) == (self.search_id is None):
            raise ValueError("请选择改名或更新检索计数")
        return self


# ---- a checked query and its hits (API and worker) ----


def query_error(e: query.QueryError, field="query") -> ApiError:
    """422 of a query that does not parse; details point at the request field it came from."""
    if e.code == "VALIDATION_ERROR":
        return ApiError(422, e.code, e.message, {"field": field})
    side = "译文条件" if field == "aligned.query" else ""
    return ApiError(
        422,
        e.code,
        f"{side}第 {e.position + 1} 个字符：{e.message}",
        {"field": field, "position": e.position, "suggestion": e.suggestion},
    )


def corpus_tagset(corpus) -> str:
    """POS tag set of the corpus index (upos | jieba | mixed); queries and POS filters resolve against it."""
    return cwb.tagset(index_dir(corpus.id), corpus_key(corpus.id))


def only_conllu(corpus) -> bool:
    """Every document's words come from CoNLL-U tokens, where n't is a token of its own."""
    return set((corpus.stats or {}).get("word_sources") or ()) == {"conllu"}


def parse_query(corpus, text, match="word", field="query") -> query.QueryAST:
    """A query as typed, read for a corpus; 422 when it is not valid."""
    try:
        return query.parse(
            text, corpus_tagset(corpus), match=match, conllu=only_conllu(corpus)
        )
    except query.QueryError as e:
        raise query_error(e, field) from None


def document_signature(ids):
    return hashlib.sha256("\n".join(sorted(ids)).encode()).hexdigest()


@dataclass
class HitPlan:
    """A checked query with everything that decides its hits (contracts/p15.md §十): the search, its export,
    sampling and the statistics on hits all run one of these."""

    corpus_id: UUID
    corpus_name: str
    doc_ids: list[str]  # the documents of the scope
    text: str  # the query searched, 简繁通查 applied
    ast: query.QueryAST
    no_cross: bool
    request: SearchDefinition
    original: query.QueryAST | None = None
    case_sensitive: bool = False
    match: str = "word"
    by_character: bool = False  # the query as typed could be matched by character
    layers: dict = field(default_factory=dict)  # effective.check_layers
    aligned: tuple[str, "HitPlan"] | None = None  # (op, the translation condition)
    collocate: antconc.CollocateFilter | None = None
    part: tuple[int, int] | None = None  # scope.position: (bin, bins)
    spaced: frozenset[str] = frozenset()  # documents imported 保留原分词
    chinese: bool = False  # the scope has Chinese documents

    @property
    def used_layers(self) -> dict:
        """The layers the query reads."""
        atoms = [a for slot in self.ast.anchor.slots for a in slot]
        kinds = {k for a in atoms for k in a.attrs if k != "lemma"}
        kinds |= {"span" for a in atoms if a.span}
        return {k: v for k, v in self.layers.items() if v is not None and k in kinds}

    @property
    def reads_annotations(self) -> bool:
        """A layer id identifies the layer, not a revision of its annotations."""
        return bool(self.used_layers or (self.aligned and self.aligned[1].used_layers))

    @property
    def doc_sig(self) -> str:
        return document_signature(self.doc_ids)

    def definition(self) -> dict:
        """Freeze defaults and only the layers actually read, retaining the user's query."""
        used = dict(self.used_layers)
        if self.aligned:
            used.update(self.aligned[1].used_layers)
        body = self.request
        definition = body.model_dump(
            mode="json", include=set(SearchDefinition.model_fields), exclude_none=True
        )
        definition["no_cross"] = self.no_cross
        definition.pop("layers", None)
        if used:
            definition["layers"] = {name: str(layer.id) for name, layer in used.items()}
        return definition

    def record(self, version):
        return {
            "definition": self.definition(),
            "index_version": version,
            "doc_sig": self.doc_sig,
            "key": self.key(version),
            "searched_at": datetime.now(UTC).isoformat(),
            "counts": {
                "hits": None,
                "sentences": None,
                "documents": None,
                "complete": False,
            },
        }

    def key(self, version: str) -> str:
        """Names the set of hits in one index version, whatever its order."""
        data = [
            self.definition(),
            str(self.corpus_id),
            version,
            self.doc_sig,
            self.aligned and self.aligned[1].doc_sig,
        ]
        if self.collocate:
            data.append("complete-window-sides")
        return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()

    def words(self) -> antconc.CwbWordSequence:
        """The words of the scope in the current index version. Raises antconc.IndexChanged."""
        try:
            return antconc.word_sequence(
                index_dir(self.corpus_id), corpus_key(self.corpus_id), self.doc_ids
            )
        except antconc.NotBuilt:
            raise index_missing(self.corpus_name) from None

    def criteria(self, db, keep=None) -> dict:
        """The engine.antconc.Criteria fields of the plan; keep: aligned_keep of its translation condition."""
        if self.aligned is not None and keep is None:
            raise ValueError("缺少译文条件的句子")
        used = self.used_layers
        return {
            "match": self.match,
            "case_sensitive": self.case_sensitive,
            "no_cross": self.no_cross,
            "collocate": self.collocate,
            "keep": keep,
            "part": self.part,
            "layers": effective.QueryLayers(db, used, self.doc_ids) if used else None,
            "spaced": self.spaced,
        }

    def with_variants(self, tagset) -> "HitPlan":
        """The same search with 简繁通查."""
        text, ast = _spellings(tagset, self.text, self.ast, True)
        op, other = self.aligned or (None, None)
        aligned = other and (op, other.with_variants(tagset))
        return replace(self, text=text, ast=ast, aligned=aligned)

    def limit(self, db, seconds):
        """Context manager: what the layers read from PostgreSQL stops after `seconds`, as the engine does."""
        if not self.used_layers:
            return contextlib.nullcontext()
        return effective.statement_timeout(db, seconds)

    def rows(
        self,
        db,
        seq,
        keep=None,
        *,
        timeout,
        sort="position",
        **options,
    ) -> cwb.RowSet:
        """Every hit; options of WordSequence.search_rows, max_hits MAX_HITS unless given. Raises
        subprocess.TimeoutExpired, cwb.Cancelled, cwb.TooManyHits, antconc.IndexChanged."""
        options = {"max_hits": MAX_HITS, **options, **self.criteria(db, keep)}
        with self.limit(db, timeout):
            return seq.search_rows(self.ast, sort=sort, timeout=timeout, **options)

    def first_rows(self, db, seq, keep, need) -> list[cwb.Row]:
        """The first `need` hits in corpus order, for pages shown before the count is done."""
        seconds = max(COUNT_TIMEOUT, 60)
        if self.used_layers:
            seconds = min(LAYER_PREFIX_TIMEOUT, COUNT_TIMEOUT)
        criteria = self.criteria(db, keep)
        try:
            with self.limit(db, seconds):
                return seq.prefix_rows(
                    self.ast, need, timeout=seconds, max_hits=MAX_HITS, **criteria
                )
        except subprocess.TimeoutExpired:
            return []

    def counted(self, db, seq, req: HitsInput, keep, timeout, cancel=None):
        """(rows in the order req asks for, counts). counts.substring_hits: without hits, how many matching by
        character has (contracts/p13.md §4.7); None for queries it does not apply to. counts.other_script: what
        简繁通查 would add (contracts/p15.md §5.2)."""
        deadline = time.monotonic() + timeout
        rows = self.rows(
            db,
            seq,
            keep,
            sort=req.sort,
            sort_mode=req.sort_mode,
            seed=req.seed,
            timeout=timeout,
            cancel=cancel,
        )
        counts = {**asdict(cwb.count_rows(rows)), "substring_hits": None}
        if not rows and self.match == "word" and self.by_character:
            left = deadline - time.monotonic()
            if left <= 0:
                raise subprocess.TimeoutExpired("search", timeout)
            criteria = {**self.criteria(db, keep), "match": "substring"}
            counts["substring_hits"] = seq.substring_hits(
                self.ast, timeout=left, cancel=cancel, **criteria
            )
        counts["other_script"] = None
        if self.chinese and not req.script_variants:
            more = self._other_script(db, seq, len(rows), deadline, cancel)
            counts["other_script"] = more
        return rows, counts

    def _other_script(self, db, seq, hits, deadline, cancel) -> dict | None:
        """{query: each Han word in its other spellings, hits: how many more 简繁通查 finds}; None when there are no
        more or the time is up."""
        text = query.script_variants(self.text, seq.tagset, replace=True)
        if text == self.text:
            return None
        plan = self.with_variants(seq.tagset)
        try:
            left = deadline - time.monotonic()
            keep = aligned_keep(db, plan, max(left, 0), cancel)
            left = max(deadline - time.monotonic(), 0)
            with plan.limit(db, left):
                more = seq.count_hits(
                    plan.ast, timeout=left, cancel=cancel, **plan.criteria(db, keep)
                )
        except (subprocess.TimeoutExpired, cwb.TooManyHits):
            return None
        return {"query": text, "hits": more - hits} if more > hits else None


def check_pos(tagset, tag) -> tuple[str, ...]:
    """The tags of the tagset a POS condition stands for; 422 for one it does not have or that no word has."""
    try:
        tags = query.resolve_pos(tag, tagset)
    except query.QueryError as e:
        raise ApiError(422, "VALIDATION_ERROR", e.message) from None
    if set(tags) <= query.PUNCT_TAGS:
        raise ApiError(422, "VALIDATION_ERROR", query.NOT_WORD)
    return tags


def _collocate_filter(corpus, c: CollocateInput) -> antconc.CollocateFilter:
    tags = check_pos(corpus_tagset(corpus), c.pos) if c.pos else ()
    return antconc.CollocateFilter(c.word, c.window_left, c.window_right, c.unit, tags)


def scope_where(db, corpus, scope: Scope):
    """Apply the document selection as well as any saved or temporary filter."""
    filt = scope_filter(db, scope)
    fields = field_types(db, corpus.id) if filt else {}
    where = effective.scope_clauses(corpus, filt, fields)
    if scope.document_id:
        where.append(Document.id == scope.document_id)
    return where


def scope_documents(
    db, corpus, scope: Scope, indexed
) -> tuple[list[str], frozenset[str], set[str]]:
    """(ids of the documents of a scope in corpus order, those imported 保留原分词, their languages)."""
    where = scope_where(db, corpus, scope)
    result = _documents(db, where, indexed)
    if scope.document_id and not result[0]:
        raise ApiError(
            422,
            "VALIDATION_ERROR",
            "这篇文档不在所选范围内",
            {"field": "scope.document_id"},
        )
    return result


def scope_changed(db, record):
    """Compare stored scope membership without executing the search or requiring its layers."""
    scope = Scope.model_validate(record["definition"]["scope"])
    if scope.subcorpus_id:
        sub = db.get(Subcorpus, scope.subcorpus_id)
        if sub is None:
            return True
        cid = sub.corpus_id
    else:
        cid = scope.corpus_id
    corpus = db.get(Corpus, cid)
    if not corpus or corpus.index_version != record["index_version"]:
        return True
    try:
        indexed = cwb.document_ids(index_dir(cid), corpus_key(cid))
        docs, *_ = scope_documents(db, corpus, scope, indexed)
    except (ValueError, FileNotFoundError, ApiError):
        return True
    return document_signature(docs) != record["doc_sig"]


def _documents(db, where, indexed) -> tuple[list[str], frozenset[str], set[str]]:
    segmentation = Document.import_settings["segmentation"].astext
    rows = db.execute(
        select(Document.id, segmentation, Document.language)
        .where(*where)
        .order_by(Document.created_at, Document.id)
    )
    rows = [row for row in rows if str(row[0]) in indexed]
    return (
        [str(d) for d, _, _ in rows],
        frozenset(str(d) for d, seg, _ in rows if seg == "whitespace"),
        {lang_code(lang) for _, _, lang in rows},
    )


def plan_request(
    db, user, body: SearchDefinition, *, field="query", position=True
) -> tuple[Corpus, HitPlan]:
    """(corpus, plan) of a query in a scope, after the access checks; 422 for what cannot be searched, with the
    place in the request field `field`. position: the caller counts scope.position (see resolve_scope)."""
    scope = body.scope
    corpus = resolve_scope(db, scope, user, position=position)
    ast = parse_query(corpus, body.query, body.match, field)
    original = ast
    by_character = query.suits_substring(ast)
    searched, ast = _spellings(
        corpus_tagset(corpus), body.query, ast, body.script_variants
    )
    chosen = effective.check_layers(db, body.layers, corpus, user)
    chosen = _with_needed_layers(db, corpus, user, ast, chosen)
    try:
        indexed = cwb.document_ids(index_dir(corpus.id), corpus_key(corpus.id))
    except (FileNotFoundError, ValueError):
        raise index_missing(corpus.name) from None
    doc_ids, spaced, languages = scope_documents(db, corpus, scope, indexed)
    part = scope.position
    plan = HitPlan(
        corpus_id=corpus.id,
        corpus_name=corpus.name,
        doc_ids=doc_ids,
        text=searched,
        ast=ast,
        request=body,
        original=original,
        no_cross=query.default_no_cross(ast, body.aligned is not None)
        if body.no_cross is None
        else body.no_cross,
        match=body.match,
        case_sensitive=body.case_sensitive,
        by_character=by_character,
        layers=chosen,
        collocate=body.collocate and _collocate_filter(corpus, body.collocate),
        part=part and (part.bin, part.bins),
        spaced=spaced,
        chinese="zh" in languages,
    )
    if body.aligned:
        plan.aligned = (
            body.aligned.op,
            _plan_aligned(db, corpus, user, body, chosen, indexed),
        )
    return corpus, plan


def _spellings(tagset, text, ast, script_variants):
    """(query searched, its syntax tree): with 简繁通查 each Han word followed by its other spellings."""
    if not script_variants:
        return text, ast
    searched = query.script_variants(text, tagset)
    return searched, query.parse(searched, tagset)


def _plan_aligned(db, corpus, user, body: SearchDefinition, layers, indexed) -> HitPlan:
    """The translation condition as a plan of its own, over the documents in the languages outside the scope (the
    whole corpus when the scope has every language). Its phrases never cross punctuation."""
    if not corpus.parallel:
        raise ApiError(422, "NOT_PARALLEL", "译文条件只能用于平行语料")
    aligned = body.aligned
    ast = parse_query(corpus, aligned.query, field="aligned.query")
    tagset = corpus_tagset(corpus)
    searched, ast = _spellings(tagset, aligned.query, ast, body.script_variants)
    own = _with_needed_layers(db, corpus, user, ast, layers, "译文条件")
    where = [Document.corpus_id == corpus.id]
    if languages := target_languages(db, corpus, body.scope, indexed):
        where.append(func.coalesce(Document.language, "").in_(languages))
    doc_ids, *_ = _documents(db, where, indexed)
    found = corpus.id, corpus.name, doc_ids
    return HitPlan(
        *found,
        searched,
        ast,
        no_cross=True,
        request=body,
        layers=own,
        case_sensitive=body.case_sensitive and aligned.op == "+",
    )


TAGSET_NAMES = {
    "upos": "UD 通用词性",
    "jieba": "北大词性",
    "mixed": "UD 通用词性、北大词性",
}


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


def _with_needed_layers(db, corpus, user, ast, layers, side="") -> dict:
    """layers with the default span layer when the query has a `[标签]` and none was chosen; 422 INVALID_LAYER when
    an annotation it needs is missing. side: 译文条件 for messages about that query."""
    layers = dict(layers)
    if layers.get("span") is None and any(t.kind == "span" for t in ast.tokens):
        layers["span"] = effective.default_layer(db, corpus, user, "span")
    if problem := layer_problem(db, corpus, user, ast, layers):
        raise ApiError(
            422,
            "INVALID_LAYER",
            f"{side}第 {problem[0] + 1} 个字符：{problem[1]}",
            {"field": "aligned.query" if side else "query"},
        )
    return layers


def scope_filter(db, scope: Scope):
    """The metadata filter a scope applies ({} for a whole corpus)."""
    if scope.subcorpus_id:
        return db.get(Subcorpus, scope.subcorpus_id).filter
    return scope.filter or {}


def resolve_scope(db, scope: Scope, user, position=False):
    """The corpus of a scope after access checks; it must have an index. position: the caller applies scope.position
    (search, export or a statistic); other callers answer 422 rather than ignore it."""
    if scope.position is not None and not position:
        raise ApiError(
            422, "VALIDATION_ERROR", "文档位置区间只用于检索例句，请先清除临时筛选"
        )
    if scope.subcorpus_id:
        sub = load_subcorpus(db, scope.subcorpus_id, user)
        corpus = db.get(Corpus, sub.corpus_id)
        try:
            validate_filter(sub.filter, field_types(db, corpus.id))
        except ApiError as e:
            raise ApiError(409, e.code, f"子库筛选条件已失效：{e.message}") from None
    else:
        corpus = load_corpus(db, scope.corpus_id, user)
        if scope.filter is not None:
            try:
                validate_filter(scope.filter, field_types(db, corpus.id))
            except ApiError as e:
                if e.status == 422:
                    e.details = {"field": "scope.filter", **(e.details or {})}
                raise
    check_ready(db, corpus)
    if scope.document_id and not db.scalar(
        select(Document.id).where(*scope_where(db, corpus, scope))
    ):
        raise ApiError(
            422,
            "VALIDATION_ERROR",
            "这篇文档不在所选范围内",
            {"field": "scope.document_id"},
        )
    return corpus


def window_text(c: CollocateInput) -> str:
    sides = "、".join(
        f"{side} 1–{size}"
        for side, size in (("左", c.window_left), ("右", c.window_right))
        if size
    )
    unit = "词元" if c.unit == "lemma" else ""
    pos = f"/{c.pos}" if c.pos else ""
    return f"{sides} 含{unit} {c.word}{pos}"


def scope_text(db, sc: Scope, name=None):
    """Display one scope, including the document and position if selected."""
    if sc.subcorpus_id:
        sub = db.get(Subcorpus, sc.subcorpus_id)
        name = name or (sub.name if sub else "（子库已删除）")
    else:
        corpus = db.get(Corpus, sc.corpus_id)
        name = name or (corpus.name if corpus else "（语料库已删除）")
    if sc.filter:
        name += f"（临时筛选：{filter_text(sc.filter)}）"
    if sc.document_id:
        doc = db.get(Document, sc.document_id)
        title = (
            doc.title
            if doc
            and (sub.corpus_id if sc.subcorpus_id and sub else sc.corpus_id)
            == doc.corpus_id
            else "（文档已删除）"
        )
        name += f"（文档 {title}）"
    if sc.position:
        name += (
            f"（文档位置 {stats.position_label(sc.position.bin, sc.position.bins)}）"
        )
    return name


def sample_size_text(size: int, hits: int | None) -> str:
    text = f"{size} 条"
    if hits is not None and hits < size:
        text += f"（命中不足，实得 {hits} 条）"
    return text


def condition_text(
    db,
    definition: dict,
    searched=None,
    *,
    collocations=False,
    sample=None,
    counts=None,
    scope_name=None,
):
    """The same conditions in exported results, excerpts and method appendices."""
    req = SearchDefinition.model_validate(definition)
    name = scope_name or scope_text(db, req.scope)
    parts = [
        f"匹配方式：{'按字符' if req.match == 'substring' else '整词'}",
        f"区分大小写：{'是' if req.case_sensitive else '否'}",
        ("检索：不跨句、不跨标点" if req.no_cross else "检索：允许跨句、跨标点")
        if collocations
        else f"不跨句、不跨标点：{'是' if req.no_cross else '否'}",
    ]
    variants = "是" if req.script_variants else "否"
    if searched and searched != req.query:
        variants += f"（{searched}）"
    parts.extend([f"简繁通查：{variants}", f"范围：{name}"])
    if req.aligned:
        parts.append(
            f"译文条件：{'含' if req.aligned.op == '+' else '不含'} {req.aligned.query}"
        )
    if req.layers:
        names = []
        for kind, lid in req.layers.model_dump(exclude_none=True).items():
            layer = db.get(AnnotationLayer, lid)
            names.append(
                f"{effective.LAYER_NAMES[kind]} {layer.name if layer else '（标注层已删除）'}"
            )
        parts.append(f"标注层：{'、'.join(names)}")
    if c := req.collocate:
        parts.append(f"左右窗口：{window_text(c)}")
    if sample:
        hits = counts["hits"] if counts and counts.get("complete") else None
        size = sample_size_text(sample["size"], hits)
        parts.append(f"抽样 {size} · 种子 {sample['seed']}")
    return "；".join(parts)


def search_context(corpus, context: ContextInput | None) -> Context:
    """The context asked for; by default 10 words, in parallel corpora the sentence: neighbouring sentences there
    are unrelated pairs, which no character or paragraph context runs into either."""
    if context is None:
        context = ContextInput(unit="sentence" if corpus.parallel else "word")
    return Context(
        unit=context.unit,
        size=context.size,
        sentence_only=corpus.parallel and context.unit != "word",
    )


# ---- translation condition (contracts/p8.md §四) ----


def target_languages(db, corpus, scope, indexed):
    """Languages of the corpus documents outside the scope's languages (the translation side); None when
    the scope covers every language of the corpus."""

    def langs(*where):
        return {
            lang or ""
            for doc, lang in db.execute(
                select(Document.id, Document.language).where(*where)
            )
            if str(doc) in indexed
        }

    every = langs(Document.corpus_id == corpus.id)
    filt = scope_filter(db, scope)
    fields = field_types(db, corpus.id) if filt else {}
    where = effective.scope_clauses(corpus, filt, fields)
    if scope.document_id:
        where.append(Document.id == scope.document_id)
    other = every - langs(*where)
    return sorted(other) if other else None


class AlignedTooManyHits(cwb.TooManyHits):
    """The condition query of a translation condition has more than MAX_HITS hits."""


def too_many_text(e):
    if isinstance(e, AlignedTooManyHits):
        return "译文条件命中过多，请加条件"
    return too_many_message()


def aligned_keep(db, plan: HitPlan, timeout, cancel=None, words=None):
    """(op, {(document id str, sentence index)}): the sentences aligned (either direction) to those in which a
    hit of the plan's translation condition begins; None without one. words: the opened words of the condition's
    side. Raises as HitPlan.rows."""
    if plan.aligned is None:
        return None
    op, other = plan.aligned
    try:
        rows = other.rows(db, words or other.words(), timeout=timeout, cancel=cancel)
    except cwb.TooManyHits as e:
        raise AlignedTooManyHits(e.limit) from e
    return op, aligned_sentences(db, {(r.doc_id, r.sentence) for r in rows})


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


UPDATED = "语料已更新，请重新检索"


def check_version(expected, current):
    if expected is not None and expected != current:
        raise ApiError(409, "SEARCH_EXPIRED", UPDATED)


def expired() -> ApiError:
    return ApiError(409, "SEARCH_EXPIRED", "检索结果已失效，请重新检索")


def row_order(req: Order) -> list:
    """What orders the rows of a search, its seed apart."""
    mode = req.sort_mode if req.sort in ("right3", "left3") else None
    return [req.sort, mode]


class SearchCache:
    """search_id → seed, counts and the result set, so paging and count re-checks reuse the first search.

    The complete hit rows (contracts/p7.md §1), filtered and sorted, are computed once and
    stored under DATA_DIR/search-cache/<search_id>; pages are slices of it. When the first run exceeds
    COUNT_TIMEOUT, one background full count per search_id runs (at most WORKERS at a time; one per owner, where
    a new one cancels the previous unfinished count: a user and sign-in kind — browser session or agent token —
    or, for the demo visitor, one login session; demo counts together use at most one worker and queue).
    Until it finishes pages come from a corpus-order prefix (`partial`, the first `cut` rows). More than
    MAX_HITS hits of the main query fail the count. Entry state: None (not run) | running | done | failed.

    key: HitPlan.key, the same for every order of the same hits; order: row_order.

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

    def done_entry(self, key, req: Order | None = None):
        """The finished entry of these hits in the order req asks for (any search_id; with sort random and a seed
        given, that seed), or None."""
        with self.lock:
            for entry in reversed(self.entries.values()):
                if (
                    entry["state"] == "done"
                    and entry["key"] == key
                    and (req is None or self._same(entry, key, req))
                ):
                    return entry
        return None

    @staticmethod
    def _same(entry, key, req: Order) -> bool:
        seeded = req.sort == "random" and req.seed is not None
        return (
            entry["key"] == key
            and entry["order"] == row_order(req)
            and (not seeded or entry["seed"] == req.seed)
        )

    def find(self, search_id, key, req: Order, record):
        """The entry of a search_id; 409 when it is gone or belongs to other conditions or another index
        version."""
        with self.lock:
            entry = self.entries.get(search_id)
            if entry is not None:
                for field in ("index_version", "doc_sig"):
                    check_version(entry["record"][field], record[field])
            if entry is None or not self._same(entry, key, req):
                raise expired()
            self.entries.move_to_end(search_id)
            return entry

    def open(self, key, req: HitsInput, record=None):
        """The entry of req.search_id, or a new one."""
        if req.search_id:
            return self.find(req.search_id, key, req, record)
        seed = None
        if req.sort == "random":
            seed = req.seed if req.seed is not None else secrets.randbelow(2**31)
        if record is not None:
            record.update(
                sort=req.sort,
                sort_mode=req.sort_mode,
                seed=seed,
                sample=req.sample.model_dump() if req.sample else None,
            )
        entry = {
            "sid": secrets.token_hex(8),
            "key": key,
            "record": record,
            "order": row_order(req),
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
        with self.lock:
            self.entries[entry["sid"]] = entry
            while len(self.entries) > self.LIMIT:
                self._drop(self.entries.popitem(last=False)[1])
        return entry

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

    def finish(self, entry, rows, counts):
        """Write the complete rows as the entry's result set and record the counts; then delete the least
        recently used result sets while the stored total exceeds CACHE_MAX_BYTES."""
        path = self.root() / entry["sid"]
        size = cwb.write_rows(path, rows)
        with self.lock:
            if self.entries.get(entry["sid"]) is not entry:  # evicted meanwhile
                shutil.rmtree(path, ignore_errors=True)
                return
            entry.update(
                state="done", dir=path, bytes=size, counts=counts, partial=None
            )
            if entry["record"]:
                entry["record"]["counts"] = {
                    k: counts[k] for k in entry["record"]["counts"]
                }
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
        """Run job(cancel) → (complete rows, counts) in the background; owner = count_owner(user)."""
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
            rows, counts = job(entry["cancel"])
            if entry["cancel"].is_set():
                raise cwb.Cancelled()
            self.finish(entry, rows, counts)
        except subprocess.TimeoutExpired:
            self.fail(entry, timeout_message(FULL_TIMEOUT))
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
        counts = dict.fromkeys(("hits", "sentences", "documents"))
        counts.update(complete=False, substring_hits=None, other_script=None)
        with self.lock:
            if entry["state"] == "failed":
                counts.update(failed=True, message=entry["message"])
        return counts


searches = SearchCache()


def search_hits(db, user, ref: SearchRef, project_id, *, require_complete=False):
    """Read a referenced result without imposing a page order. None rows mean an incomplete count."""

    def incomplete(snapshot, message):
        if require_complete:
            raise ApiError(409, "SEARCH_INCOMPLETE", message)
        return corpus, seq, None, snapshot

    body = ref.definition
    if body.scope.subcorpus_id:
        sub = db.get(Subcorpus, body.scope.subcorpus_id)
        if sub is None or sub.project_id != project_id:
            raise not_found("子库")
    else:
        project_corpus(db, project_id, body.scope.corpus_id)
    corpus, plan = plan_request(db, user, body)
    try:
        seq = plan.words()
        check_version(ref.index_version, seq.version)
        record = plan.record(seq.version)
        with searches.lock:
            entry = searches.entries.get(ref.search_id)
            if entry:
                check_version(entry["key"], record["key"])
                if entry["state"] != "done":
                    return incomplete(
                        dict(entry["record"]),
                        entry.get("message") or "检索计数未完成，请在计数完成后再抽样",
                    )
        # Layer ids are stable across edits. Only an explicit search id pins their old hits.
        if not entry and not plan.reads_annotations:
            entry = searches.done_entry(record["key"])
        if entry:
            with contextlib.suppress(FileNotFoundError):
                rows = cwb.read_row_set(entry["dir"])
                snapshot = entry["record"]
                # A cache hit on the definition alone reuses all hits, not another search's sample.
                if entry["sid"] != ref.search_id and snapshot.get("sample"):
                    snapshot = {**snapshot, "sample": None}
                return corpus, seq, rows, snapshot
        deadline = time.monotonic() + COUNT_TIMEOUT
        keep = aligned_keep(db, plan, COUNT_TIMEOUT)
        rows = plan.rows(db, seq, keep, timeout=max(0, deadline - time.monotonic()))
        record["counts"] = asdict(cwb.count_rows(rows))
        return corpus, seq, rows, record
    except subprocess.TimeoutExpired:
        return incomplete(record, timeout_message(COUNT_TIMEOUT))
    except cwb.TooManyHits as e:
        return incomplete(record, too_many_text(e))
    except antconc.IndexChanged:
        raise ApiError(409, "SEARCH_EXPIRED", UPDATED) from None


def count_owner(user):
    """Background counts of one owner cancel each other (SearchCache): a user per sign-in kind; each demo
    visitor session on its own, so visitors do not cancel one another."""
    if user.is_demo:
        return (DEMO, getattr(user, "session_hash", None))
    return (user.id, "token" if token_project(user) else "session")


def timeout_message(seconds):
    return f"计数超时（{seconds:g} 秒），请缩小范围或加条件"


def too_many_message():
    n = MAX_HITS
    shown = f"{n // 10000} 万" if n >= 10000 and n % 10000 == 0 else f"{n}"
    return f"命中超过 {shown}，请缩小范围或加条件"


def page_hits(db, user, entry, corpus, plan: HitPlan, seq, req: SearchInput):
    """(engine hits, counts, sort_applied) of one page of a search, from the search_id's result set
    (contracts/p7.md §1, contracts/p11.md §一).

    First request: the complete rows with COUNT_TIMEOUT; on timeout a background count with FULL_TIMEOUT
    starts and pages come from a corpus-order prefix (sort not applied) until it is done. More than MAX_HITS
    hits fail the count at once; pages still come from the prefix. The sentences of a translation condition are
    computed once per search_id (entry["keep"]); until then prefix pages are empty."""
    ctx = search_context(corpus, req.context)
    lo, hi = (req.page - 1) * req.page_size, req.page * req.page_size
    if entry["state"] is None:  # only the request that created the search_id gets here
        try:
            entry["keep"] = aligned_keep(db, plan, COUNT_TIMEOUT)
            rows, counts = plan.counted(db, seq, req, entry["keep"], COUNT_TIMEOUT)
        except subprocess.TimeoutExpired:
            searches.start(
                entry, count_owner(user), full_count(plan, seq.version, req, entry)
            )
        except cwb.TooManyHits as e:
            searches.fail(entry, too_many_text(e))
        else:
            shown = sample_rows(rows, req.sample) if req.sample else rows
            hits = seq.hits(shown[lo:hi], None, ctx)
            searches.finish(entry, rows, counts)
            return hits, counts, True
    with searches.lock:
        state, path, counts = entry["state"], entry["dir"], entry["counts"]
        partial, cut = entry["partial"], entry["cut"]
    if state == "done":
        try:
            rows = (
                sample_rows(cwb.read_row_set(path), req.sample)[lo:hi]
                if req.sample
                else cwb.read_rows(path, lo, hi)
            )
        except FileNotFoundError:
            raise expired() from None
        return seq.hits(rows, None, ctx), counts, True
    if cut < hi and (plan.aligned is None or entry["keep"] is not None):
        partial = plan.first_rows(db, seq, entry["keep"], hi)
        with searches.lock:
            if entry["state"] != "done" and entry["cut"] < hi:
                entry.update(partial=partial, cut=hi)
    hits = seq.hits(partial[lo:hi], None, ctx)
    return hits, searches.counts(entry), req.sort == "position"


def full_count(plan: HitPlan, version, req: SearchInput, entry):
    """Background job: the complete rows with FULL_TIMEOUT and MAX_HITS, in its own database session
    (with a translation condition, its sentences first when the first request did not get them)."""

    def job(cancel):
        with session() as db:
            if entry["keep"] is None:
                entry["keep"] = aligned_keep(db, plan, FULL_TIMEOUT, cancel)
            seq = plan.words()
            if seq.version != version:
                raise antconc.IndexChanged(str(plan.corpus_id))
            return plan.counted(db, seq, req, entry["keep"], FULL_TIMEOUT, cancel)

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


CROSS_SENTENCE_TEXT = "命中跨句，术语例句和摘录只收单句"


def crosses_sentence(start_cp: int, end_cp: int, s_start: int, s_end: int) -> bool:
    """The hit [start_cp, end_cp) runs outside its sentence [s_start, s_end)."""
    return start_cp < s_start or end_cp > s_end


def reject_cross_sentence(db, document_id, start_cp, end_cp, sentence_index=None):
    """422 HIT_CROSSES_SENTENCE when a hit given by document code points runs past the sentence holding it (by
    sentence_index, else the one containing start_cp): term examples and the excerpts basket keep one sentence.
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


def _sentence_ranges(places):
    names = ("item", "doc", "first", "last", "start", "end")
    kinds = (Integer, PG_UUID, Integer, Integer, Integer, Integer)
    return select(
        *(
            func.unnest(cast(bindparam(None, list(v), ARRAY(Text)), ARRAY(kind))).label(
                k
            )
            for k, kind, v in zip(names, kinds, zip(*(map(str, p) for p in places)))
        )
    ).subquery()


def hit_sentences(db, spans, *, with_text=False):
    """Ordered sentences and translations per (document, first sentence, start cp, end cp)."""
    if not spans:
        return []
    # A hit spans at most one sentence per character. Bound the join on (document_id, idx).
    shown = _sentence_ranges(
        [
            (i, doc, first, first + end - start, start, end)
            for i, (doc, first, start, end) in enumerate(spans)
        ]
    )
    columns = [Sentence.id, Sentence.idx, Sentence.start_cp, Sentence.end_cp]
    if with_text:
        columns.append(Sentence.text)
    rows = db.execute(
        select(shown.c.item, *columns)
        .join(
            Sentence,
            and_(
                Sentence.document_id == shown.c.doc,
                Sentence.idx.between(shown.c.first, shown.c.last),
                Sentence.start_cp < shown.c.end,
                Sentence.end_cp > shown.c.start,
            ),
        )
        .order_by(shown.c.item, Sentence.idx)
    )
    groups = [[] for _ in spans]
    for row in rows:
        groups[row.item].append(row)
    aligned = aligned_texts(db, {s.id for group in groups for s in group})
    return [
        (
            group,
            {
                "sentence_end_index": group[-1].idx if group else first,
                "aligned": [a for s in group for a in aligned.get(s.id, [])],
            },
        )
        for group, (_, first, _, _) in zip(groups, spans)
    ]


def enrich(db, hits):
    """Engine hits → HTTP hits with document title, metadata, aligned sentences and cross_sentence (the hit runs
    past its sentence, judged by the sentences' code point spans: one query per page)."""
    doc_ids = {UUID(h.doc_id) for h in hits}
    docs = {
        d.id: d for d in db.scalars(select(Document).where(Document.id.in_(doc_ids)))
    }
    contexts = hit_sentences(
        db, [(h.doc_id, h.sentence_index, h.start_cp, h.end_cp) for h in hits]
    )
    items = []
    for h, (found, details) in zip(hits, contexts):
        doc = docs.get(UUID(h.doc_id))
        sent = found[0] if found else None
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
            **details,
            "cross_sentence": bool(
                sent
                and crosses_sentence(h.start_cp, h.end_cp, sent.start_cp, sent.end_cp)
            ),
            "kpf": h.kpf,
            "word_index": h.word_index,
            "text_map": h.text_map,
        }
        items.append(item)
    return items


def attach_tokens(db, seq, items) -> None:
    """Hit.tokens: every token that lies inside the displayed context, punctuation and numbers included."""
    places = []  # (item, document, first and last sentence of the context, its code points)
    for i, item in enumerate(items):
        item["tokens"] = []
        (_, start), (at, cp) = item["text_map"][0], item["text_map"][-1]
        shown = sum(len(item[k]) for k in ("left", "match", "right"))
        end = cp + shown - at
        sentences = seq.sentences_of(item["document_id"], start, end)
        places.append((i, item["document_id"], *sentences, start, end))
    if not places:
        return
    shown = _sentence_ranges(places)
    rows = db.execute(
        select(shown.c.item, Token.start_cp, Token.end_cp, Token.form, Token.pos)
        .join(
            Sentence,
            and_(
                Sentence.document_id == shown.c.doc,
                Sentence.idx.between(shown.c.first, shown.c.last),
            ),
        )
        .join(Token, Token.sentence_id == Sentence.id)
        .where(Token.start_cp >= shown.c.start, Token.end_cp <= shown.c.end)
        .order_by(shown.c.item, Sentence.idx, Token.idx)
    )
    for i, start, end, form, pos in rows:
        token = {"start_cp": start, "end_cp": end, "form": form, "pos": pos}
        items[i]["tokens"].append(token)


# ---- routes ----


def parse_view(corpus, body: ParseInput):
    """The parse line: the query's parts, or where it or its translation condition fails."""
    view = {"ok": False, "anchor": "", "conditions": [], "tokens": [], "error": None}
    view["no_cross_default"] = None
    read = {"tagset": "mixed"}
    if corpus is not None:
        read = {"tagset": corpus_tagset(corpus), "conllu": only_conllu(corpus)}
    try:
        ast = query.parse(body.query, match=body.match, **read)
    except query.QueryError as e:
        view["error"] = _parse_error(e, e.message)
        return view, None
    if body.aligned is not None:
        try:
            query.parse(body.aligned.query, **read)
        except query.QueryError as e:
            message = query_error(e, "aligned.query").message
            view["error"] = _parse_error(e, message, "aligned.query")
            return view, None
    view.update(
        ok=True,
        anchor=ast.anchor.text,
        conditions=[{"op": c.op, "text": c.query.text} for c in ast.conditions],
        tokens=[{"kind": t.kind, "text": t.text} for t in ast.tokens],
        no_cross_default=query.default_no_cross(ast, body.aligned is not None),
    )
    return view, ast


def _parse_error(e: query.QueryError, message, field="query") -> dict:
    return {
        "field": field,
        "code": e.code,
        "position": e.position,
        "message": message,
        "suggestion": e.suggestion,
    }


@router.post("/search/parse")
def parse(body: ParseInput, user: CurrentUser, db: Db):
    if body.scope is None:
        return parse_view(None, body)[0]
    corpus = resolve_scope(db, body.scope, user, position=True)
    view, ast = parse_view(corpus, body)
    view["corpus"] = corpus_info(db, corpus, user, corpus_tagset(corpus))
    if ast is not None and (problem := layer_problem(db, corpus, user, ast)):
        error = query.QueryError(*problem, code="INVALID_LAYER")
        view.update(ok=False, error=_parse_error(error, error.message))
    return view


@router.post("/search")
def search(body: SearchInput, user: CurrentUser, db: Db):
    corpus, plan = plan_request(db, user, body)
    for attempt in range(2):
        entry = None
        try:
            seq = plan.words()
            record = plan.record(seq.version)
            entry = searches.open(record["key"], body, record)
            req = body.model_copy(update={"seed": entry["seed"]})
            hits, counts, sort_applied = page_hits(
                db, user, entry, corpus, plan, seq, req
            )
            items = enrich(db, hits)
            if body.include_tokens:
                attach_tokens(db, seq, items)
            break
        except antconc.IndexChanged:
            if body.search_id:
                raise ApiError(409, "SEARCH_EXPIRED", UPDATED) from None
            if entry is not None:
                searches.drop_sid(entry["sid"])
            if attempt:
                raise ApiError(
                    409, "INDEX_UPDATING", antconc.INDEX_UPDATING_MESSAGE
                ) from None
            db.expire_all()  # the documents may have changed with the index
            corpus, plan = plan_request(db, user, body)
    counts = dict(counts)
    other_script = counts.pop("other_script")
    return {
        "search_id": entry["sid"],
        "definition": record["definition"],
        "index_version": seq.version,
        "doc_sig": record["doc_sig"],
        "parse": parse_view(
            corpus, ParseInput(query=body.query, match=body.match, aligned=body.aligned)
        )[0],
        "searched_query": plan.text,
        "script_variants": body.script_variants,
        "no_cross": plan.no_cross,
        "seed": entry["seed"],
        "counts": counts,
        "other_script": other_script,
        "sample": body.sample,
        "sampled": min(body.sample.size, counts["hits"])
        if body.sample and counts["complete"]
        else None,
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
    window = Sentence.idx.between(sentence_index - before, sentence_index + after)
    if start_cp is not None and end_cp is not None and start_cp < end_cp:
        window = or_(
            window,
            and_(
                Sentence.idx.between(
                    sentence_index, sentence_index + end_cp - start_cp
                ),
                Sentence.start_cp < end_cp,
                Sentence.end_cp > start_cp,
            ),
        )
    rows = db.scalars(
        select(Sentence)
        .where(Sentence.document_id == document_id, window)
        .order_by(Sentence.idx)
    ).all()
    if not any(s.idx == sentence_index for s in rows):
        raise not_found("句子")
    sentences = []
    for s in rows:
        highlight = None
        if start_cp is not None and end_cp is not None:
            a = max(start_cp, s.start_cp)
            b = min(end_cp, s.end_cp, s.start_cp + len(s.text))
            if a < b:
                highlight = [a - s.start_cp, b - s.start_cp]
        sentences.append({"index": s.idx, "text": s.text, "highlight": highlight})
    return {"document": document_view(doc), "sentences": sentences}


class SentenceRef(StrictInput):
    document_id: UUID
    sentence_index: int = Field(ge=0)


class SpanMarksInput(StrictInput):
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
    """Export job of a search. params.request is the request with everything fixed that could change until the job
    runs (seed, no_cross, span layer). With a search_id, the job exports that search's hits or fails once the
    index or the documents changed; without one it takes a finished result set of the same search, or counts."""
    corpus, plan = plan_request(db, user, body)
    try:
        version = plan.words().version
    except antconc.IndexChanged:
        raise ApiError(409, "INDEX_UPDATING", antconc.INDEX_UPDATING_MESSAGE) from None
    key = plan.key(version)
    if body.search_id:
        found = searches.find(body.search_id, key, body, plan.record(version))
    elif plan.reads_annotations:
        found = None
    else:
        found = searches.done_entry(key, body)
    seed = body.seed if found is None else found["seed"]
    if body.sort == "random" and seed is None:
        seed = secrets.randbelow(2**31)
    params = {
        "format": body.format,
        "request": {
            **plan.definition(),
            "sort": body.sort,
            "sort_mode": body.sort_mode,
            "search_id": body.search_id,
            "seed": seed,
            **({"sample": body.sample.model_dump()} if body.sample else {}),
            "format": body.format,
        },
    }
    if found is not None:
        params.update(rows_index_version=version, rows_doc_sig=plan.doc_sig)
        if found["state"] == "done":
            params["rows_dir"] = str(found["dir"])
    job = enqueue(
        db, "export", params, user.id, _export_project_id(db, user, corpus, body)
    )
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
    scope = body.definition.scope
    if scope.subcorpus_id:
        sub = load_subcorpus(db, scope.subcorpus_id, user)
        if sub.project_id != project_id:
            raise not_found("子库")
    else:
        project_corpus(db, project_id, scope.corpus_id)
    try:
        record = None
        if body.search_id:
            ref = SearchRef(definition=body.definition, search_id=body.search_id)
            record = search_hits(db, user, ref, project_id)[3]
            definition = record["definition"]
        else:
            _, plan = plan_request(db, user, body.definition)
            definition = plan.definition()
    except ApiError as e:
        if e.status == 422:
            details = e.details or {}
            e.details = {
                **details,
                "field": "definition." + details.get("field", "query"),
            }
        raise
    saved = SavedQuery(
        project_id=project_id,
        name=body.name.strip(),
        query=definition["query"],
        scope=definition["scope"],
        params={
            "schema": SCHEMA,
            **({"record": record} if record else {}),
            "definition": definition,
            "sort": body.sort,
            "sort_mode": body.sort_mode,
            "seed": body.seed,
            **({"sample": body.sample.model_dump()} if body.sample else {}),
        },
        created_by=user.id,
    )
    db.add(saved)
    db.commit()
    return saved_query_view(saved)


def _editable_query(db, query_id, user):
    human_only(user)
    saved = db.get(SavedQuery, query_id)
    if not saved:
        raise not_found("查询")
    require_project(db, saved.project_id, user, WRITE)
    return saved


@router.patch("/queries/{query_id}")
def update_query(query_id: UUID, body: QueryUpdate, user: CurrentUser, db: Db):
    saved = _editable_query(db, query_id, user)
    if body.name is not None:
        saved.name = body.name
    else:
        definition = saved_query_view(saved)["definition"]
        ref = SearchRef(definition=definition, search_id=body.search_id)
        record = search_hits(db, user, ref, saved.project_id)[3]
        if record["counts"]["complete"] or not saved.params.get("record"):
            saved.params = {
                **saved.params,
                "schema": SCHEMA,
                "definition": record["definition"],
                "record": record,
            }
    db.commit()
    return saved_query_view(saved)


@router.delete("/queries/{query_id}", status_code=204)
def delete_query(query_id: UUID, user: CurrentUser, db: Db):
    saved = _editable_query(db, query_id, user)
    db.delete(saved)
    db.commit()
