"""The word tools computed as AntConc does (contracts/p13.md §二, §4.1–4.7; contracts/p15.md): the search, Word,
Keyword, N-Gram, Collocate and Hit Breakdown on the words of a corpus index (engine.cwb). No database access.

Words (2.3)
  A word is a maximal run of Unicode letters (str.isalpha, i.e. \\p{L}); digits, punctuation, symbols, spaces and
  combining marks (\\p{M}) separate words. Types merge by str.lower(); the text is not Unicode-normalised. The
  text a document's words come from (word_source):
    conllu  CoNLL-U imports: the FORM of each word-level token. A FORM that is not the text at the token's span
            (multiword-token parts, e.g. à + le of "au") gives its words the token's whole span.
    tokens  automatically segmented Chinese and Japanese: the text inside each platform token, so word breaks
            follow the platform segmentation.
    text    everything else: the document text.

Search
  WordSequence runs every search: one hit per first word, the shortest; conditions test the sentence of the hit's
  first word; annotation layers say which words satisfy a POS, dependency or span label.

Word tool (4.2), over the documents of a scope
  freq = occurrences of a type, range = documents with it, N = words in the scope, NormFreq = freq / N × 10⁶,
  NormRange = range / documents in the scope. types = all lower-cased types of the scope; ttr = types / N
  (None when N = 0). Lemmas, POS tags and dependency relations are listed the same way (p15 §6.2): N stays all
  words, words without a value form no row, ttr is None. Rows: freq ≥ min_freq and range ≥ min_range, sorted by freq desc then type code points;
  competition rank (1, 1, 3). A row shows the type's most frequent spelling in the scope; when several spellings
  are the most frequent, the lower-cased type.

Keyword tool (4.3)
  Each side's source list keeps types with freq ≥ min_freq and range ≥ min_range (its own range). Candidates
  are the target source list's types; a type missing from the reference source list counts O21 = 0, range 0.
  R1, R2 = all words of each side. Positive candidates O11/R1 > O21/R2, negative O11/R1 < O21/R2 (equal: none).
  show_negative lists the negative candidates, else the positive ones; m = their number.
  Threshold: χ²(1 d.f.) critical value at α (p05 … p0001), or at α / m (…_bonf); LL ≥ critical is listed; m = 0
  lists nothing. Contingency table (Evert 2004): O12 = R1 − O11, O22 = R2 − O21, C1 = O11 + O21, N = R1 + R2,
  Eij = Ri·Cj / N;
    ll4 = 2 Σ Oij ln(Oij / Eij) over the four cells, ll2 = 2 [O11 ln(O11/E11) + O21 ln(O21/E21)]; Oij = 0 → 0
    dice = 2·O11 / (R1 + C1)
  Further effect sizes (p8 §三; a, b = O11, O21, a zero counted as 0.5; R1, R2 the words of each side):
    log_ratio = log2((a/R1) / (b/R2)) (Hardie 2014), 95% interval ± 1.959964 · √(1/a + 1/b) / ln 2
    pct_diff = (O11/R1 − b/R2) / (b/R2) · 100 (Gabrielatos & Marchi 2012)
    odds_ratio = (a/(R1 − a)) / (b/(R2 − b))
  Rows sort by the likelihood desc, then type code points; rank = row number.

Collocate tool (4.5), p15 §6.2: the table of a collocate scaled by S = window_left + window_right, R1 = the number
  of word positions on complete sides of each hit's window (counting overlaps),
  C1 = its occurrences in the scope · S, N·S; mi3 = log2(O11³/E11) (Oakes 1998), z = (O11 − E11)/√E11,
    delta_p_coll = O11/R1 − O21/R2 (the node predicts the collocate), delta_p_node = O11/C1 − O12/C2 (the collocate
    predicts the node) (Gries 2013)

Stop words (5.2): rows whose lower-cased type is in the list get hidden = true; ranks, totals, m and the
statistics stay as they are. Results keep at most ROW_LIMIT rows in display order (4.1); totals.rows_total counts
all rows, totals.truncated marks a cut and totals.truncated_at holds the sort key of the last kept row.
"""

import contextlib
import functools
import heapq
import itertools
import json
import math
import mmap
import random
import re
import sqlite3
import struct
import subprocess
import tempfile
import threading
import time
import zlib
from array import array
from bisect import bisect_left, bisect_right
from collections import Counter
from dataclasses import dataclass
from operator import itemgetter
from pathlib import Path
from statistics import NormalDist
from typing import Protocol

from engine import cwb, query, stats
from engine.model import Context, Document, Hit

ROW_LIMIT = 200_000
SCAN_BATCH_TOKENS = 500_000
NGRAM_SPILL_TYPES = 250_000
NGRAM_BUCKETS = 64
SEARCH_SORTS = ("right3", "left3", "position", "random")
SEARCH_SORT_MODES = ("freq", "alpha")
SEARCH_SPILL_HITS = 16_384
SEARCH_BUCKETS = 64
WORD_CONTEXT_SIZE = 10
SCAN_CMD: tuple[str, ...] = ("cwb-scan-corpus",)
INDEX_UPDATING_MESSAGE = "语料索引正在更新，请稍后重试"
SOURCES = ("conllu", "tokens", "text")
SEGMENTED = ("zh", "ja")  # automatic segmentation: words inside platform tokens
LIKELIHOODS = ("ll4", "ll2")
EFFECTS = ("dice", "log_ratio", "pct_diff", "odds_ratio")
ALL_COLLOCATION_EFFECTS = (
    "mi",
    "mi2",
    "mi3",
    "z",
    "t",
    "dice",
    "logdice",
    "log_ratio",
    "ms",
    "mu",
    "rrf",
    "drf",
    "delta_p_node",
    "delta_p_coll",
)
BREAKDOWN_BY = ("word", "lemma", "pos", "left1", "right1")
ALPHAS = {"p05": 0.05, "p01": 0.01, "p001": 0.001, "p0001": 0.0001}
THRESHOLDS = ("all", *ALPHAS, *(f"{k}_bonf" for k in ALPHAS))
LIKELIHOOD_LABELS = {"ll4": "似然值（四项式）", "ll2": "似然值（二项式）"}
EFFECT_LABELS = {
    "dice": "效应量（Dice）",
    "log_ratio": "效应量（Log Ratio）",
    "pct_diff": "效应量（%DIFF）",
    "odds_ratio": "效应量（Odds Ratio）",
}
COLLOCATION_EFFECT_LABELS = {
    "mi": "效应量（MI）",
    "mi2": "效应量（MI2）",
    "mi3": "效应量（MI3）",
    "z": "效应量（Z）",
    "t": "效应量（T）",
    "dice": "效应量（Dice）",
    "logdice": "效应量（LogDice）",
    "log_ratio": "效应量（Log Ratio）",
    "ms": "效应量（MS）",
    "mu": "效应量（Mu）",
    "rrf": "效应量（RRF）",
    "drf": "效应量（DRF）",
    "delta_p_node": "效应量（ΔP 搭配词→节点）",
    "delta_p_coll": "效应量（ΔP 节点→搭配词）",
}
ITEM_LABELS = {"word": "词", "lemma": "词元", "pos": "词性", "deprel": "依存关系"}

# letters, plus the other alphanumerics (², Ⅳ) that are split off below; marks, digits and "_" are \W or excluded
_CANDIDATE = re.compile(r"[^\W\d_]+")


class NotBuilt(RuntimeError):
    """The corpus has no AntConc index yet."""


class IndexChanged(RuntimeError):
    """The pinned AntConc index version switched or disappeared while reading."""


class EmptyWords(ValueError):
    """A keyword side without countable words; side is "target" or "reference"."""

    def __init__(self, side: str):
        super().__init__(side)
        self.side = side


# ---------------------------------------------------------------- words


def letter_runs(text: str, start: int = 0, end: int | None = None):
    """(start, end) code-point spans of the words in text[start:end]."""
    end = len(text) if end is None else end
    out = []
    for m in _CANDIDATE.finditer(text, start, end):
        a, b = m.span()
        if m.group().isalpha():
            out.append((a, b))
            continue
        i = a
        while i < b:
            while i < b and not text[i].isalpha():
                i += 1
            j = i
            while j < b and text[j].isalpha():
                j += 1
            if j > i:
                out.append((i, j))
            i = j
    return out


def words(text: str) -> list[str]:
    """The words of a text, in order."""
    return [text[a:b] for a, b in letter_runs(text)]


def word_source(language: str | None, settings: dict | None, lang_code=None) -> str:
    """conllu | tokens | text for a document (module docstring). settings: the document's protected import
    settings ({format: "conllu"}, {segmentation: "whitespace"}); lang_code normalises the language code."""
    settings = settings or {}
    if settings.get("format") == "conllu":
        return "conllu"
    if settings.get("segmentation") == "whitespace":
        return "text"
    code = (lang_code or _code)(language)
    return "tokens" if code in SEGMENTED else "text"


def _code(language):
    return (language or "").lower().replace("_", "-").split("-")[0]


def document_words(doc: Document, source: str) -> list[tuple[str, int, int]]:
    """(form, start, end) of every word of a document, in order; source from word_source."""
    if source not in SOURCES:
        raise ValueError(f"unknown word source {source}")
    text = doc.text
    if source == "text":
        return [(text[a:b], a, b) for a, b in letter_runs(text)]
    out = []
    for s in doc.sentences:
        for t in s.tokens:
            if source == "tokens" or text[t.start : t.end] == t.form:
                out.extend(
                    (text[a:b], a, b) for a, b in letter_runs(text, t.start, t.end)
                )
            else:  # a multiword-token part: its own FORM, the shared surface span
                form = t.form or ""
                out.extend((form[a:b], t.start, t.end) for a, b in letter_runs(form))
    return out


# ---------------------------------------------------------------- index


# ---------------------------------------------------------------- what words are counted by

# index attribute with the items of a unit, and the one with their spellings when case variants are merged
UNIT_ATTRS = {
    "word": ("lower", "word"),
    "lemma": ("lemma_lower", "lemma"),
    "pos": ("pos", None),
    "deprel": ("deprel", None),
}


@dataclass(frozen=True)
class Unit:
    """What a statistic counts words by: their form or lemma, lower-cased unless case_sensitive, their POS tag or
    their dependency relation. pos: only words of this POS, as written in a query; tags: the tags it stands for.
    layered: the attributes (pos, dep) read from annotation layers instead of the index."""

    name: str = "word"
    pos: str | None = None
    tags: tuple[str, ...] = ()
    case_sensitive: bool = False
    layered: frozenset[str] = frozenset()

    @classmethod
    def of(cls, name, pos, tagset, case_sensitive=False, layered=()) -> "Unit":
        """Raises query.QueryError for a POS the tagset does not have."""
        if name not in UNIT_ATTRS:
            raise ValueError(f"未知统计单位：{name}")
        tags = query.resolve_pos(pos, tagset) if pos else ()
        return cls(name, pos or None, tags, case_sensitive, frozenset(layered))

    @property
    def attr(self) -> str:
        merged, spelled = UNIT_ATTRS[self.name]
        return spelled if self.case_sensitive and spelled else merged

    @property
    def spelled(self) -> str | None:
        """The attribute with the spellings counted under one item, None when there is only one."""
        return None if self.case_sensitive else UNIT_ATTRS[self.name][1]

    def limits(self, place: int = 0) -> list[str]:
        """cwb-scan-corpus keys that leave only the words of these tags at a place of the pattern."""
        return _tag_limit(self.tags, place)

    def slot(self, item: str, tagset: str) -> str | None:
        """The query slot that finds exactly the words counted under an item, None when none does (a tag that is
        punctuation tag)."""
        if self.name in ("pos", "deprel"):
            key = "pos" if self.name == "pos" else "dep"
            if key == "pos":
                text = (
                    f'{{pos="{item}"}}'
                    if "pos" in self.layered
                    else query.pos_slot(item, tagset)
                )
            else:
                text = f"{{dep={item}{f',pos={self.pos}' if self.pos else ''}}}"
            return text if _slot_value(text, tagset, key) == (item,) else None
        if self.name == "lemma":
            text = f"{{lemma={item}{f',pos={self.pos}' if self.pos else ''}}}"
            found = item.isalpha() or _slot_value(text, tagset, "lemma") == (item,)
            return text if found else None
        if not item.isalpha() and _slot_value(item, tagset, None) != item:
            return None
        if not self.pos:
            return item
        return (
            f"{item}{{pos={self.pos}}}"
            if "pos" in self.layered
            else f"{item}/{self.pos}"
        )


WORDS = Unit()


def _tag_limit(tags, place) -> list[str]:
    if not tags:
        return []
    return [f"?pos{f'+{place}' if place else ''}=/({'|'.join(tags)})/"]


def _slot_value(text, tagset, key):
    """What the one slot of a query asks of an attribute (pos, dep, lemma) or, key None, the word; None when the
    text is no such query."""
    try:
        items = query.parse(text, tagset).anchor.items
    except query.QueryError:
        return None
    if len(items) != 1 or len(items[0]) != 1:
        return None
    atom = items[0][0]
    if key is None:
        return atom.text if atom.plain else None
    return atom.attrs.get(key) or (atom.pos if key == "pos" else None)


@dataclass(frozen=True)
class Grams:
    """n-grams of items. tags: the tags the word at each place must have (() any). inside: they stay in one sentence
    and have no punctuation between their words; else they run across both, within the document."""

    n: int = 2
    unit: Unit = WORDS
    tags: tuple[tuple[str, ...], ...] = ()
    inside: bool = False

    @property
    def within(self) -> str:
        return "s" if self.inside else "doc"

    @property
    def unbroken(self) -> list[str]:
        """cwb-scan-corpus keys against punctuation between the words."""
        return [f"?punct+{i}=/0/" for i in range(1, self.n)] if self.inside else []

    @property
    def limits(self) -> list[str]:
        found = [key for i, t in enumerate(self.tags) for key in _tag_limit(t, i)]
        return [*found, *self.unbroken]


# ---------------------------------------------------------------- word lists


@dataclass
class WordList:
    """Items of a scope: types {item: [freq, range]}, tokens (N, all words of the scope), docs (documents in it),
    forms {item: Counter{spelling: freq}} (None when an item has one spelling, and for an imported word list such as
    BE06), version of the source."""

    types: dict
    tokens: int
    docs: int
    forms: dict | None = None
    version: str | None = None

    @classmethod
    def from_words(cls, documents, version=None) -> "WordList":
        """documents: {document id: [form, …]} (or (id, forms) pairs)."""
        items = documents.items() if isinstance(documents, dict) else documents
        types, forms, tokens, n = {}, {}, 0, 0
        for _, ws in items:
            n += 1
            seen = set()
            for w in ws:
                k = w.lower()
                t = types.get(k)
                if t is None:
                    t = types[k] = [0, 0]
                    forms[k] = Counter()
                t[0] += 1
                forms[k][w] += 1
                if k not in seen:
                    seen.add(k)
                    t[1] += 1
            tokens += len(ws)
        return cls(types, tokens, n, forms, version)

    def shown(self, key: str) -> str:
        """The most frequent spelling of a type; when several spellings are the most frequent, the lower-cased
        type (2.3 同频取小写, whether or not that spelling occurs)."""
        return _shown_spelling(key, (self.forms or {}).get(key))


def _shown_spelling(key: str, counts: Counter | None) -> str:
    if not counts:
        return key
    top = max(counts.values())
    best = [w for w, n in counts.items() if n == top]
    return best[0] if len(best) == 1 else key


def _safe_home(index_dir: Path, key: str) -> Path | None:
    try:
        return cwb._home(index_dir, key)
    except ValueError:
        return None


def _verify_home(index_dir: Path, key: str, home: Path) -> None:
    if not (home / "info.json").is_file() or _safe_home(index_dir, key) != home:
        raise IndexChanged(key)


def _open_version(index_dir: Path, key: str) -> Path:
    """Directory of the current index version of a corpus."""
    home = _safe_home(index_dir, key)
    if home is None:
        raise NotBuilt(key)
    _verify_home(index_dir, key, home)
    return home


def _batch_ranges(ranges: list[tuple[int, int]], max_tokens: int = SCAN_BATCH_TOKENS):
    batch: list[tuple[int, int]] = []
    tokens = 0
    for a, b in ranges:
        span = b - a + 1
        if batch and tokens + span > max_tokens:
            yield batch
            batch, tokens = [], 0
        batch.append((a, b))
        tokens += span
    if batch:
        yield batch


def _iter_scan(
    reg_dir: Path,
    key: str,
    ranges: list[tuple[int, int]],
    keys: list[str],
    *,
    within: str | None = None,
    index_dir: Path | None = None,
    home: Path | None = None,
):
    """Stream `cwb-scan-corpus` lines from a version-pinned registry directory without buffering the whole output."""
    if not ranges:
        return
    cancel = stats.cancel_event()
    if cancel is not None and cancel.is_set():
        raise cwb.Cancelled("检索已取消")
    with tempfile.NamedTemporaryFile(
        "w", encoding="utf-8", newline="\n", suffix=".rng", delete=False
    ) as rf:
        for a, b in ranges:
            rf.write(f"{a}\t{b}\n")
        rng_path = Path(rf.name)
    args = [*SCAN_CMD, "-q", "-r", str(reg_dir), "-R", str(rng_path)]
    if within:
        args += ["-w", within]
    args += [key.upper(), *keys]
    with tempfile.TemporaryFile() as err_f:
        try:
            p = subprocess.Popen(
                args,
                stdout=subprocess.PIPE,
                stderr=err_f,
                text=True,
                encoding="utf-8",
            )
        except (FileNotFoundError, OSError):
            rng_path.unlink(missing_ok=True)
            if home is not None and index_dir is not None:
                _verify_home(index_dir, key, home)
            raise
        stopped: list[str] = []
        done = threading.Event()
        if cancel is not None:

            def watch():
                while not done.wait(0.1):
                    if cancel.is_set():
                        stopped.append("cancel")
                        p.kill()
                        return

            threading.Thread(target=watch, daemon=True).start()
        normal_eof = False
        try:
            assert p.stdout is not None
            for line in p.stdout:
                if stopped or (cancel is not None and cancel.is_set()):
                    break
                line = line.rstrip("\n")
                if line:
                    yield line.split("\t")
            p.wait()
            normal_eof = True
        finally:
            done.set()
            if p.stdout is not None:
                p.stdout.close()
            if p.poll() is None:
                p.kill()
            p.wait()
            rng_path.unlink(missing_ok=True)
        if stopped or (cancel is not None and cancel.is_set()):
            raise cwb.Cancelled("检索已取消")
        if normal_eof:
            if home is not None and index_dir is not None:
                _verify_home(index_dir, key, home)
            if p.returncode != 0:
                err_f.seek(0)
                err = err_f.read().decode("utf-8", "replace").strip()
                raise cwb.CQPError(err or f"cwb-scan-corpus exited with {p.returncode}")


class _Run:
    """Time limit and cancel event of one search, and what its main query matched."""

    def __init__(self, timeout: float, cancel: threading.Event | None = None):
        self.timeout = timeout
        self.deadline = time.monotonic() + timeout
        self.cancel = cancel if cancel is not None else stats.cancel_event()
        self.cut = False  # the main query was stopped at `cut` matches

    def check(self) -> None:
        if self.cancel is not None and self.cancel.is_set():
            raise cwb.Cancelled("检索已取消")
        if time.monotonic() >= self.deadline:
            raise subprocess.TimeoutExpired("search", self.timeout)

    def left(self) -> float:
        self.check()
        return max(0.001, self.deadline - time.monotonic())


@dataclass(frozen=True)
class CollocateFilter:
    """Keeps the hits with a word in a window around them (contracts/p13.md §4.5 "回到例句"). unit: word or lemma;
    tags: the POS tags that word may have (() any)."""

    word: str
    window_left: int
    window_right: int
    unit: str = "word"
    tags: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        w = (self.word or "").strip()
        if not w:
            raise ValueError("搭配词不能为空")
        if not (0 <= self.window_left <= 10 and 0 <= self.window_right <= 10):
            raise ValueError("左右窗口须为 0–10")
        if self.window_left == 0 and self.window_right == 0:
            raise ValueError("左右窗口不能都为 0")
        object.__setattr__(self, "word", w)


class LayerSource(Protocol):
    """Annotation layers a query reads, documents by id (implemented in services.api.effective)."""

    attrs: frozenset[
        str
    ]  # the {…} keys answered here instead of by the index: pos, dep

    def tokens(self, atom: query.Atom, keys: set | None = None):
        """(document, sentence, token number from 1, head or None, None) of the tokens whose effective values satisfy
        these attributes of atom, among keys (document, sentence, token number) or, None, in the whole scope; a
        document's tokens together. head: token number of the effective head (0 = root) when atom asks for the
        dependency."""

    def values(self, kind: str | None, wanted: dict, keys: set | None = None):
        """Like tokens, for tokens whose effective values satisfy wanted ({key: values}), with the effective value
        of kind (pos or dep) last; tokens without one are left out."""

    def spans(self, atom: query.Atom):
        """(document, start, end, sentence of the start) of the effective spans atom names; documents outside the
        scope are dropped by the caller."""


@dataclass(frozen=True)
class Criteria:
    """What a search counts in the documents of a word sequence (contracts/p15.md §5.3–§5.6)."""

    ast: query.QueryAST
    match: str = "word"  # word | substring
    case_sensitive: bool = False
    no_cross: bool = False  # the main query stays in a sentence and between punctuation
    collocate: CollocateFilter | None = None
    # translation condition: (op, {(document id, sentence)}) keeps hits beginning in (+) / outside (-) those
    keep: tuple[str, set] | None = None
    part: tuple[int, int] | None = None  # (k, n): hits in part k of n equal parts
    layers: LayerSource | None = None
    # documents imported 保留原分词: matching by character skips the spaces in them
    spaced: frozenset[str] = frozenset()

    def __post_init__(self) -> None:
        if self.match not in query.MATCHES:
            raise ValueError(f"未知匹配方式：{self.match}")
        if self.match == "substring" and not self.ast.can_substring:
            raise ValueError(query.SUBSTRING_MESSAGE)
        if self.layers is None and any(a.span for a in self.atoms):
            raise ValueError("[标签] 需要片段标注层")

    @property
    def atoms(self) -> list[query.Atom]:
        return [a for slot in self.ast.anchor.slots for a in slot]

    def layered(self) -> dict[int, query.Atom]:
        """The slots of the main query a layer takes part in; they have no alternatives."""
        attrs = self.layers.attrs if self.layers else frozenset()
        return {
            n: slot[0]
            for n, slot in enumerate(self.ast.anchor.slots)
            if slot[0].span or attrs & set(slot[0].attrs)
        }


_NEWLINES = re.compile(r"[\r\n]+")
_BLANKS = r"[^\S\r\n]*"
_RAW_REC = struct.Struct("<3I6i")  # ranks of the three sort words; a hit
_SORT_REC = struct.Struct(">6I7i")  # sort key; a row (cwb.Row)
_ROW_REC = struct.Struct(">7i")
_BE_I32 = struct.Struct(">i")
_NATIVE_I32_PAIR = struct.Struct("=ii")


def _flat_newlines(text: str, at: int) -> tuple[str, list[list[int]]]:
    """(text with each run of line breaks as one space, [its place, code point] of what follows each of them); at: the
    code point text begins at."""
    if "\n" not in text and "\r" not in text:
        return text, []
    places, longer = [], 0
    for m in _NEWLINES.finditer(text):
        longer += m.end() - m.start() - 1
        places.append([m.end() - longer, at + m.end()])
    return _NEWLINES.sub(" ", text), places


def _shuffle_rows(arr: array, seed: int | None) -> None:
    """Fisher–Yates on packed rows, the order random.Random(seed).shuffle gives a list of them."""
    w = cwb.WIDTH
    randbelow = random.Random(seed or 0)._randbelow
    for i in range(len(arr) // w - 1, 0, -1):
        j = randbelow(i + 1)
        a, b = slice(i * w, i * w + w), slice(j * w, j * w + w)
        arr[a], arr[b] = arr[b], arr[a]


def _iter_fixed_records(f, rec_size: int):
    while buf := f.read(rec_size * 1024):
        for off in range(0, len(buf), rec_size):
            yield buf[off : off + rec_size]


class _HitCollector:
    """Sorts hits by three neighbouring words (right3, left3). Once more than SEARCH_SPILL_HITS hits are kept they go
    to SEARCH_BUCKETS temporary files by the first sort word, so that the pattern counts S1, S2, S3 and KPF stay
    exact within bounded memory."""

    def __init__(self, sort_mode: str, run: _Run):
        self.sort_mode = sort_mode
        self.run = run
        self.buf: list[tuple] = []
        self.tdir: tempfile.TemporaryDirectory | None = None
        self.bfiles: list = []
        self.added = 0

    def __enter__(self):
        return self

    def __exit__(self, *exc) -> None:
        self._close_bfiles()
        if self.tdir is not None:
            self.tdir.cleanup()

    def _close_bfiles(self) -> None:
        for bf in self.bfiles:
            bf.close()
        self.bfiles = []

    def add(self, rec: tuple) -> None:
        """rec: (r1, r2, r3, match, matchend, document number, sentence, start, end)."""
        self.added += 1
        if (self.added & 4095) == 0:
            self.run.check()
        if self.tdir is None:
            self.buf.append(rec)
            if len(self.buf) <= SEARCH_SPILL_HITS:
                return
            self.tdir = tempfile.TemporaryDirectory(prefix="kwic_")
            self.bfiles = [
                open(Path(self.tdir.name) / f"b{b}", "wb")  # noqa: SIM115 (closed by _close_bfiles)
                for b in range(SEARCH_BUCKETS)
            ]
            recs, self.buf = self.buf, []
        else:
            recs = [rec]
        for r in recs:
            self.bfiles[r[0] % SEARCH_BUCKETS].write(_RAW_REC.pack(*r))

    def _packed(self, recs) -> list[bytes]:
        """Sorted _SORT_REC records of the hits recs() iterates over."""
        freq = self.sort_mode == "freq"
        c1, c2, c3 = Counter(), Counter(), Counter()
        if freq:
            for r1, r2, r3, *_ in recs():
                c1[r1] += 1
                c2[(r1, r2)] += 1
                c3[(r1, r2, r3)] += 1
        out = []
        for r1, r2, r3, m, me, doc, sent, start, end in recs():
            key, kpf = (0, 0, 0), -1
            if freq:
                sums = c1[r1], c2[(r1, r2)], c3[(r1, r2, r3)]
                key, kpf = [0xFFFFFFFF - x for x in sums], sum(sums)
            row = (m, me, doc, sent, kpf, start, end)
            out.append(_SORT_REC.pack(*key, r1, r2, r3, *row))
        out.sort()
        return out

    def finish(self, docs: list[str]) -> cwb.RowSet:
        out = array("i")
        if self.tdir is None:
            for rec in self._packed(lambda: iter(self.buf)):
                out.extend(_ROW_REC.unpack_from(rec, 24))
            return cwb.RowSet(out, docs)
        self._close_bfiles()
        paths = [Path(self.tdir.name) / f"b{b}" for b in range(SEARCH_BUCKETS)]
        for path in paths:

            def recs(path=path):
                with path.open("rb") as f:
                    while chunk := f.read(_RAW_REC.size * 4096):
                        self.run.check()
                        yield from _RAW_REC.iter_unpack(chunk)

            path.write_bytes(b"".join(self._packed(recs)))
        with contextlib.ExitStack() as stack:
            streams = [
                _iter_fixed_records(stack.enter_context(p.open("rb")), _SORT_REC.size)
                for p in paths
            ]
            for i, rec in enumerate(heapq.merge(*streams)):
                if (i & 4095) == 0:
                    self.run.check()
                out.extend(_ROW_REC.unpack_from(rec, 24))
        return cwb.RowSet(out, docs)


# match, matchend, document number in WordSequence.entries, sentence, start, end (see cwb.Row)
_Found = tuple[int, int, int, int, int, int]


class WordSequence:
    """The words of the documents of a scope, read from the index of a corpus (word_sequence) or, to check the tools
    without CWB, from memory (from_words, from_documents). A word has a position; `entries` lists the documents
    in order: (document id, position of the first word, number of words).

    Searches take an engine.query AST and the fields of Criteria as keywords. A hit begins at its first word; per
    first word there is one, the shortest."""

    version: str | None = None
    tagset: str = "mixed"
    entries: list[tuple[str, int, int]]

    def _bind(self, entries) -> None:
        self.entries = entries
        self.docs = len(entries)
        self.tokens = sum(n for _, _, n in entries)
        self._starts = [first for _, first, _ in entries]
        self._number = {d: i for i, (d, _, _) in enumerate(entries)}

    @classmethod
    def from_words(
        cls,
        documents,
        version: str | None = None,
        *,
        spans: dict[str, list[tuple[int, int]]] | None = None,
        texts: dict[str, str] | None = None,
    ) -> "MemoryWordSequence":
        items = documents.items() if isinstance(documents, dict) else documents
        return MemoryWordSequence(
            [(str(d), list(ws)) for d, ws in items],
            version,
            spans=spans,
            texts=texts,
        )

    @classmethod
    def from_documents(
        cls,
        documents,
        version: str | None = None,
        *,
        texts: dict[str, str] | None = None,
    ) -> "MemoryWordSequence":
        """documents: (doc_id, [(form, start_cp, end_cp), ...]) or {doc_id: [(form, start_cp, end_cp), ...]}."""
        items = documents.items() if isinstance(documents, dict) else documents
        words_list: list[tuple[str, list[str]]] = []
        spans_map: dict[str, list[tuple[int, int]]] = {}
        for d, toks in items:
            did = str(d)
            words_list.append((did, [f for f, _, _ in toks]))
            spans_map[did] = [(a, b) for _, a, b in toks]
        return MemoryWordSequence(words_list, version, spans=spans_map, texts=texts)

    # -------------------------------------------------- what the two kinds read their own way

    def word_list(self, unit: Unit = WORDS) -> WordList:
        raise NotImplementedError

    def iter_ngram_doc_counts(self, grams: Grams):
        """(n-gram, its occurrences in a document) document by document, the items joined by spaces."""
        raise NotImplementedError

    def collect_ngram_forms(self, grams: Grams, wanted: set[str]) -> dict[str, Counter]:
        raise NotImplementedError

    def freqs_and_forms(
        self, wanted: set[str], unit: Unit = WORDS
    ) -> tuple[dict[str, int], dict[str, Counter]]:
        raise NotImplementedError

    def _word_hits(self, c: Criteria, run: _Run, cut, max_hits):
        """_Found of the main query matched word by word, in order, the conditions not applied; the first `cut`."""
        raise NotImplementedError

    def _word_sentences(self, conditions: list[query.Sequence], run: _Run) -> list[set]:
        """Per condition {(document number, sentence)} with a match, matched word by word."""
        raise NotImplementedError

    def _items(self, unit: Unit):
        """Context manager: position → the item its word counts under, None for none."""
        raise NotImplementedError

    def _crossings(self):
        """Context manager: (document number, position) → whether a sentence boundary or punctuation stands between
        its word and the word before."""
        raise NotImplementedError

    def _lower_ids(self):
        """Context manager: (position → id, [lower-cased word by id])."""
        raise NotImplementedError

    def _offsets(self):
        """Context manager: position → (start, end) code points."""
        raise NotImplementedError

    def _word_starts(self, d: int) -> array:
        """Start code points of the words of document number d."""
        raise NotImplementedError

    def _sentence_starts(self, d: int) -> array:
        raise NotImplementedError

    def _text(self, d: int) -> str:
        raise NotImplementedError

    def _doc_text(self) -> cwb.DocText:
        raise NotImplementedError

    def verify_unchanged(self) -> None:
        """Raises IndexChanged once the index read is no longer the current one."""

    # -------------------------------------------------- hits

    def _hits(self, c: Criteria, run: _Run, cut=None, max_hits=None):
        """_Found of everything c counts, in corpus order. cut: stop after that many matches of the main query; more
        than max_hits of them raise cwb.TooManyHits."""
        if query.pure_span(c.ast):
            hits = self._span_hits(c, run, max_hits)
        elif c.match == "substring":
            hits = self._character_hits(c, run, max_hits)
        else:
            hits = self._word_hits(c, run, cut, max_hits)
        if c.ast.conditions:
            found = self._condition_sentences(c, run)
            tests = [(x.op == "+", at) for x, at in zip(c.ast.conditions, found)]
            hits = (
                h for h in hits if all(((h[2], h[3]) in at) == yes for yes, at in tests)
            )
        if c.keep is not None:
            op, sents = c.keep
            ids = [d for d, _, _ in self.entries]
            hits = (h for h in hits if ((ids[h[2]], h[3]) in sents) == (op == "+"))
        if c.part is not None:
            hits = (h for h in hits if self._in_part(h, *c.part))
        return (
            hits
            if c.collocate is None
            else self._with_collocate(c.collocate, hits, c.case_sensitive)
        )

    def number(self, doc: str) -> int:
        """Number of a document of the sequence."""
        return self._number[doc]

    def word_index(self, m: int, me: int, d: int) -> int:
        """Number in the document (from 0) of the word a hit counts at: its first; for a span without words the one
        before it, else the first of the document."""
        return max(min(m, me) - self.entries[d][1], 0)

    def _in_part(self, hit: _Found, k: int, parts: int) -> bool:
        m, me, d, *_ = hit
        return self.word_index(m, me, d) * parts // max(self.entries[d][2], 1) == k

    def _collocate_windows(self, m, me, d, left, right) -> tuple[range, range]:
        """Each side must fit in the hit's document, independently of the other side."""
        _, first, n = self.entries[d]
        return (
            range(m - left, m) if m - left >= first else range(0),
            range(me + 1, me + 1 + right) if me + right < first + n else range(0),
        )

    def _with_collocate(self, near: CollocateFilter, hits, case_sensitive):
        word = near.word if case_sensitive else near.word.lower()
        with self._items(
            Unit(near.unit, tags=near.tags, case_sensitive=case_sensitive)
        ) as at:
            for hit in hits:
                m, me, d, *_ = hit
                windows = self._collocate_windows(
                    m, me, d, near.window_left, near.window_right
                )
                if any(at(p) == word for side in windows for p in side):
                    yield hit

    def _condition_sentences(self, c: Criteria, run: _Run) -> list[set]:
        """Per condition {(document number, sentence)} holding a match of it."""
        found: list[set | None] = []
        for x in c.ast.conditions:
            atoms = x.query.items[0]
            by_character = c.match == "substring" and query.has_han(atoms[0].text)
            found.append(
                {
                    (d, self._sentence_at(d, start))
                    for d, start, _ in self._characters(atoms, c.spaced, run)
                }
                if by_character
                else None
            )
        rest = [x.query for x, at in zip(c.ast.conditions, found) if at is None]
        by_word = iter(self._word_sentences(rest, run) if rest else [])
        return [next(by_word) if at is None else at for at in found]

    def _sentence_at(self, d: int, cp: int) -> int:
        return max(bisect_right(self._sentence_starts(d), cp) - 1, 0)

    def _characters(
        self, atoms: list[query.Atom], spaced, run: _Run, case_sensitive=False
    ):
        """(document number, start, end) wherever a text has one of the words as a string, from left to right
        without overlaps."""

        def spelling(text):
            return text if case_sensitive else text.replace("İ", "i").lower()

        def pattern(gap):
            # İ is the one letter whose lower case is longer; positions stay those of the text
            words = [spelling(a.text) for a in atoms]
            return re.compile("|".join(gap.join(map(re.escape, w)) for w in words))

        plain, blanks = pattern(""), pattern(_BLANKS)
        for d, (doc_id, _, n) in enumerate(self.entries):
            run.check()
            if n:
                text = spelling(self._text(d))
                for m in (blanks if doc_id in spaced else plain).finditer(text):
                    yield d, m.start(), m.end()

    def _character_hits(self, c: Criteria, run: _Run, max_hits):
        found = self._characters(c.ast.anchor.items[0], c.spaced, run, c.case_sensitive)
        for i, (d, start, end) in enumerate(found):
            if i == max_hits:
                raise cwb.TooManyHits(max_hits)
            sentence = self._sentence_at(d, start)
            if c.no_cross and self._sentence_at(d, end - 1) != sentence:
                continue
            first, starts = self.entries[d][1], self._word_starts(d)
            m, me = (max(bisect_right(starts, cp) - 1, 0) for cp in (start, end - 1))
            yield first + m, first + me, d, sentence, start, end

    def _span_hits(self, c: Criteria, run: _Run, max_hits):
        """The spans themselves: from the first to the last word that begins in one; without any, between the words
        around it (matchend = match - 1)."""
        spans = [
            (self._number[doc], start, end, sentence)
            for doc, start, end, sentence in c.layers.spans(c.atoms[0])
            if doc in self._number
        ]
        if max_hits is not None and len(spans) > max_hits:
            raise cwb.TooManyHits(max_hits)
        for d, start, end, sentence in sorted(spans):
            run.check()
            first, starts = self.entries[d][1], self._word_starts(d)
            m, after = bisect_left(starts, start), bisect_left(starts, end)
            yield first + m, first + after - 1, d, sentence, start, end

    def search_rows(
        self,
        ast: query.QueryAST,
        *,
        sort: str = "right3",
        sort_mode: str = "freq",
        seed: int | None = None,
        timeout: float = 300.0,
        cancel: threading.Event | None = None,
        max_hits: int | None = None,
        **criteria,
    ) -> cwb.RowSet:
        """Every hit. right3 / left3: by the three words after / before its first word (after it: words of the hit
        itself when it has several), the most frequent pattern first (sort_mode freq, with its KPF) or in alphabetical
        order (alpha); position: corpus order; random: shuffled with seed. Raises subprocess.TimeoutExpired past
        timeout seconds, cwb.Cancelled, cwb.TooManyHits when the main query alone has more than max_hits hits,
        IndexChanged."""
        c = Criteria(ast, **criteria)
        if sort not in SEARCH_SORTS:
            raise ValueError(f"未知排序：{sort}")
        if sort_mode not in SEARCH_SORT_MODES:
            raise ValueError(f"未知排序方式：{sort_mode}")
        run = _Run(timeout, cancel)
        run.check()
        self.verify_unchanged()
        hits = self._hits(c, run, max_hits=max_hits)
        docs: list[str] = []
        numbers: dict[int, int] = {}

        def number(d: int) -> int:
            if d not in numbers:
                numbers[d] = len(docs)
                docs.append(self.entries[d][0])
            return numbers[d]

        if sort in ("right3", "left3"):
            rows = self._sorted_rows(hits, sort, sort_mode, run, docs, number)
        else:
            arr = array("i")
            for i, (m, me, d, sentence, start, end) in enumerate(hits):
                if (i & 4095) == 0:
                    run.check()
                arr.extend((m, me, number(d), sentence, -1, start, end))
            if sort == "random":
                _shuffle_rows(arr, seed)
            rows = cwb.RowSet(arr, docs)
        self.verify_unchanged()
        return rows

    def _sorted_rows(self, hits, sort, sort_mode, run, docs, number) -> cwb.RowSet:
        step = 1 if sort == "right3" else -1
        with (
            self._lower_ids() as (ids, values),
            _HitCollector(sort_mode, run) as collector,
        ):
            rank = array("I", bytes(4 * len(values)))
            for r, i in enumerate(sorted(range(len(values)), key=values.__getitem__)):
                rank[i] = r + 1  # 0: no word there
            for m, me, d, sentence, start, end in hits:
                _, first, n = self.entries[d]
                at = min(m, me) if step > 0 else m  # counted from the first word
                near = (at + step, at + 2 * step, at + 3 * step)
                ranks = [rank[ids(p)] if first <= p < first + n else 0 for p in near]
                collector.add((*ranks, m, me, number(d), sentence, start, end))
            return collector.finish(docs)

    def prefix_rows(
        self,
        ast: query.QueryAST,
        need: int,
        *,
        timeout: float = 60.0,
        max_hits: int | None = None,
        **criteria,
    ) -> list[cwb.Row]:
        """The first `need` hits in corpus order, fewer when there are fewer or time runs out. The main query is cut
        at `need` hits, twice as many each time the conditions leave too few."""
        c = Criteria(ast, **criteria)
        run = _Run(timeout)
        self.verify_unchanged()
        cut = min(need, max_hits or need)
        rows: list[cwb.Row] = []
        more = True
        while more:
            run.cut, found = False, []
            try:
                for m, me, d, sentence, start, end in self._hits(c, run, cut):
                    doc_id = self.entries[d][0]
                    found.append(cwb.Row(m, me, doc_id, sentence, -1, start, end))
                    if len(found) == need:
                        break
                more = run.cut and len(found) < need and cut != max_hits
            except subprocess.TimeoutExpired:
                more = False
            rows = max(rows, found, key=len)
            cut = min(cut * 2, max_hits or cut * 2)
        self.verify_unchanged()
        return rows

    def substring_hits(self, ast: query.QueryAST, **criteria) -> int:
        """Number of hits the same search has when matching by character."""
        return self.count_hits(ast, **{**criteria, "match": "substring"})

    def count_hits(
        self,
        ast: query.QueryAST,
        *,
        timeout: float = 20.0,
        cancel: threading.Event | None = None,
        **criteria,
    ) -> int:
        c = Criteria(ast, **criteria)
        self.verify_unchanged()
        total = sum(1 for _ in self._hits(c, _Run(timeout, cancel)))
        self.verify_unchanged()
        return total

    def hits(self, rows, doc_text: cwb.DocText | None, context: Context) -> list[Hit]:
        """Hits (text and context) of rows from search_rows or prefix_rows."""
        self.verify_unchanged()
        texts = doc_text if doc_text is not None else self._doc_text()
        out = []
        with self._offsets() as offset_at:
            for row in rows:
                if row.doc_id not in self._number:
                    raise ValueError(f"索引中没有文档：{row.doc_id}")
                out.append(self._hit(row, offset_at, texts, context))
        self.verify_unchanged()
        return out

    def _hit(
        self, row: cwb.Row, offset_at, texts: cwb.DocText, context: Context
    ) -> Hit:
        d = self._number[row.doc_id]
        doc_id, first, n = self.entries[d]
        last = first + n - 1
        exact = (
            row.start >= 0
        )  # characters or a span: shown as they are, not up to the next word
        start, end = (
            (row.start, row.end)
            if exact
            else (offset_at(row.match)[0], offset_at(row.matchend)[1])
        )
        if context.unit != "word":
            hit = texts.hit(doc_id, row.sentence, start, end, context)
        else:
            length = texts.length(doc_id)

            def next_start(p: int, at_least: int) -> int:
                """Start of the first word after p that does not begin before at_least."""
                for q in range(p + 1, last + 1):
                    if (cp := offset_at(q)[0]) >= at_least:
                        return cp
                return length

            left, right = start, length
            if n:
                before = max(first, row.match - context.size)
                left = min(start, offset_at(before)[0])
            shown = end if exact else next_start(row.matchend, end)
            more = context.size - (row.matchend - row.match + 1)
            if more <= 0:
                right = shown
            elif row.matchend < last:
                after = min(last, row.matchend + more)
                right = max(shown, next_start(after, offset_at(after)[1]))
            text = texts.text(doc_id, left, right)
            columns, places, width = [], [[0, left]], 0
            for a, b in itertools.pairwise((0, start - left, shown - left, None)):
                column, found = _flat_newlines(text[a:b], left + a)
                places += [[width + i, cp] for i, cp in found]
                columns.append(column)
                width += len(column)
            hit = Hit(
                f"{doc_id}:{start}-{end}", doc_id, row.sentence, start, end, *columns
            )
            hit.text_map = places
        hit.kpf = row.kpf if row.kpf >= 0 else None
        hit.word_index = self.word_index(row.match, row.matchend, d)
        return hit

    # -------------------------------------------------- counts around hits

    def ngram_tokens_count(self, grams: Grams) -> int:
        """All n-grams of the scope, whatever their items and tags."""
        return sum(max(0, cnt - grams.n + 1) for _, _, cnt in self.entries)

    def _positions(self, hits):
        for row in stats._checked(hits):
            yield row.match, row.matchend, self._number[row.doc_id]

    def window_counts(self, hits, window_left, window_right, unit):
        """Hits, complete window positions before filtering by unit, and per-item left, right and document counts."""
        total, left, right, documents = 0, Counter(), Counter(), Counter()
        r1 = 0
        seen: set[str] = set()
        current = None
        with self._items(unit) as at:
            for m, me, d in self._positions(hits):
                total += 1
                if d != current:
                    documents.update(seen)
                    seen.clear()
                    current = d
                windows = self._collocate_windows(m, me, d, window_left, window_right)
                for side, counts in zip(windows, (left, right)):
                    r1 += len(side)
                    for p in side:
                        if (w := at(p)) is not None:
                            counts[w] += 1
                            seen.add(w)
        documents.update(seen)
        return total, r1, left, right, documents

    def breakdown_counts(self, rows, kind, doc_meta, field, unit, *, no_cross, layers):
        """Hits, and per key the hits and the documents with them. Keys: the items of the hit's words (kind item), of
        the word before or after it (left1, right1), as tuples with None for a word without one; its document's
        metadata value (meta). A hit at the edge of its document, or with no_cross of its sentence or at punctuation,
        has no neighbour there."""
        total, freq, documents = 0, Counter(), Counter()
        raw_meta: dict = {}
        seen: set = set()
        current = None
        hits = self._positions(rows)
        if "pos" in unit.layered:
            hits = list(hits)
            positions = {p for m, me, *_ in hits for p in range(m, me + 1)}
            values = self._layer_values("pos", layers, positions)
            reading = contextlib.nullcontext(values.get)
        else:
            reading = self._items(unit)
        beside = kind in ("left1", "right1")
        crossing = (
            self._crossings()
            if beside and no_cross
            else contextlib.nullcontext(lambda d, p: False)
        )
        with reading as at, crossing as crosses:
            for m, me, d, *_ in hits:
                total += 1
                if d != current:
                    documents.update(seen)
                    seen.clear()
                    current = d
                doc_id, first, n = self.entries[d]
                if kind == "meta":
                    k, raw = _meta_item(doc_meta, doc_id, field)
                    if k is not None:
                        raw_meta[k] = raw
                elif beside:
                    p = m - 1 if kind == "left1" else me + 1
                    if not first <= p < first + n or crosses(d, max(p, m)):
                        continue
                    k = (at(p),)
                else:
                    k = tuple(at(p) for p in range(m, me + 1))
                freq[k] += 1
                seen.add(k)
        documents.update(seen)
        return total, freq, documents, raw_meta


class MemoryWordSequence(WordSequence):
    """Words in memory, without annotations: queries of words, wildcards, alternatives and gaps that may cross
    sentences."""

    def __init__(
        self,
        documents: list[tuple[str, list[str]]],
        version: str | None = None,
        *,
        spans: dict[str, list[tuple[int, int]]] | None = None,
        texts: dict[str, str] | None = None,
    ):
        self.documents = documents
        self.version = version
        self._wl: WordList | None = None
        self._texts = dict(texts or {})
        self._all_lowers = [w.lower() for _, ws in documents for w in ws]
        self._all_offsets: list[tuple[int, int]] = []
        entries = []
        for doc_id, ws in documents:
            entries.append((doc_id, len(self._all_offsets), len(ws)))
            given = (spans or {}).get(doc_id)
            if given is None:  # the words with a space between them
                ends = list(itertools.accumulate(len(w) + 1 for w in ws))
                given = [(b - len(w) - 1, b - 1) for b, w in zip(ends, ws)]
                self._texts.setdefault(doc_id, " ".join(ws))
            self._all_offsets += given
        self._bind(entries)

    @staticmethod
    def _only_words(asked, plain):
        if asked != plain:
            raise ValueError("内存中的词没有句子和标注，不支持这些条件")

    def word_list(self, unit: Unit = WORDS) -> WordList:
        self._only_words(unit, WORDS)
        if self._wl is None:
            self._wl = WordList.from_words(self.documents, self.version)
        return self._wl

    def iter_ngram_doc_counts(self, grams: Grams):
        n = grams.n
        self._only_words(grams, Grams(n))
        for _, ws in stats._checked(self.documents):
            m = len(ws)
            if m < n:
                continue
            lowers = [w.lower() for w in ws]
            doc_counts = Counter(" ".join(lowers[i : i + n]) for i in range(m - n + 1))
            yield from doc_counts.items()

    def collect_ngram_forms(self, grams: Grams, wanted: set[str]) -> dict[str, Counter]:
        n = grams.n
        forms: dict[str, Counter] = {}
        if not wanted:
            return forms
        for _, ws in stats._checked(self.documents):
            for i in range(len(ws) - n + 1):
                sp = " ".join(ws[i : i + n])
                if (k := sp.lower()) in wanted:
                    forms.setdefault(k, Counter())[sp] += 1
        return forms

    def freqs_and_forms(
        self, wanted: set[str], unit: Unit = WORDS
    ) -> tuple[dict[str, int], dict[str, Counter]]:
        wl = self.word_list(unit)
        found = wanted & wl.types.keys()
        return {k: wl.types[k][0] for k in found}, {k: wl.forms[k] for k in found}

    def _word_hits(self, c, run, cut, max_hits):
        if c.no_cross or c.layered():
            raise ValueError("内存中的词没有句子和标注，不支持这些条件")
        found = 0
        for d, (_, first, n) in enumerate(self.entries):
            run.check()
            forms = (
                self.documents[d][1]
                if c.case_sensitive
                else self._all_lowers[first : first + n]
            )
            for a, b in query.match_words(
                c.ast.anchor, forms, case_sensitive=c.case_sensitive
            ):
                found += 1
                if max_hits is not None and found > max_hits:
                    raise cwb.TooManyHits(max_hits)
                yield first + a, first + b, d, 0, -1, -1
                if found == cut:
                    run.cut = True
                    return

    def _word_sentences(self, conditions, run):
        raise ValueError("内存中的词没有句子和标注，不支持这些条件")

    def _hit(self, row, offset_at, texts, context):
        start = row.start if row.start >= 0 else offset_at(row.match)[0]
        row = row._replace(sentence=texts.sentence_at(row.doc_id, start))
        return super()._hit(row, offset_at, texts, context)

    @contextlib.contextmanager
    def _items(self, unit):
        self._only_words(unit, Unit(case_sensitive=unit.case_sensitive))
        forms = (
            [w for _, ws in self.documents for w in ws]
            if unit.case_sensitive
            else self._all_lowers
        )
        yield forms.__getitem__

    @contextlib.contextmanager
    def _lower_ids(self):
        values = sorted(set(self._all_lowers))
        ids = {w: i for i, w in enumerate(values)}
        yield (lambda p: ids[self._all_lowers[p]]), values

    @contextlib.contextmanager
    def _offsets(self):
        yield self._all_offsets.__getitem__

    def _word_starts(self, d):
        _, first, n = self.entries[d]
        return array("i", [a for a, _ in self._all_offsets[first : first + n]])

    def _sentence_starts(self, d):
        return array("i", [0])

    def _text(self, d):
        return self._texts[self.entries[d][0]]

    def _doc_text(self):
        texts = self._texts
        return cwb.DocText(
            Path("."), "mem", lambda d: (texts[d], {0: (0, len(texts[d]))})
        )


class _DocumentOf:
    """Number of the document holding a position; hits come in order, so the current and the next are tried first."""

    def __init__(self, seq: WordSequence):
        self.entries, self.starts = seq.entries, seq._starts
        self.now = 0

    def __call__(self, p: int) -> int:
        for d in (self.now, self.now + 1):
            if d < len(self.entries):
                _, first, n = self.entries[d]
                if first <= p < first + n:
                    break
        else:
            d = bisect_right(self.starts, p) - 1
        self.now = d
        return d


class CwbWordSequence(WordSequence):
    """Words of one version of a corpus index (engine.cwb); reading stops with IndexChanged when another becomes the
    current one."""

    def __init__(self, index_dir: Path, key: str, home: Path, doc_ids: set[str] | None):
        self.index_dir = Path(index_dir)
        self.key = key
        self.home = home
        self.reg_dir = home / "reg"
        with self._reading():
            self.ix = cwb._open(str(home))
            info = json.loads((home / "info.json").read_text(encoding="utf-8"))
        self.version = info["index_version"]
        self.tagset = info["tagset"]
        docs = self.ix.docs
        self._docs = docs if doc_ids is None else [x for x in docs if x[0] in doc_ids]
        self.filtered = len(self._docs) < len(docs)
        self._bind([(x[0], x[7], x[8]) for x in self._docs])
        self.ranges = [(a, a + n - 1) for _, a, n in self.entries if n]
        self._lists: dict[Unit, WordList] = {}
        # hits are read document by document, so the last ones are enough
        for name in ("_word_starts", "_sentence_starts", "_document_tokens"):
            setattr(self, name, functools.lru_cache(maxsize=2)(getattr(self, name)))

    @property
    def sentence_counts(self) -> list[int]:
        """Sentences of each document, those without words included."""
        return [x[5] for x in self._docs]

    @property
    def sentences(self) -> int:
        return sum(self.sentence_counts)

    def verify_unchanged(self) -> None:
        _verify_home(self.index_dir, self.key, self.home)

    @contextlib.contextmanager
    def _reading(self):
        """File and CQP errors while the index was replaced are IndexChanged."""
        try:
            yield
        except (OSError, cwb.CQPError):
            self.verify_unchanged()
            raise

    def _scan(self, keys, ranges=None, within=None):
        for batch in _batch_ranges(self.ranges if ranges is None else ranges):
            yield from _iter_scan(
                self.reg_dir,
                self.key,
                batch,
                keys,
                within=within,
                index_dir=self.index_dir,
                home=self.home,
            )

    def word_list(self, unit: Unit = WORDS) -> WordList:
        if unit not in self._lists:
            self._lists[unit] = IndexItems(self, unit).word_list()
            self.verify_unchanged()
        return self._lists[unit]

    def freqs_and_forms(
        self, wanted: set[str], unit: Unit = WORDS
    ) -> tuple[dict[str, int], dict[str, Counter]]:
        freqs: dict[str, int] = Counter()
        forms: dict[str, Counter] = {}
        if not wanted:
            return freqs, forms
        for f, raw in self._scan([unit.spelled or unit.attr, *unit.limits()]):
            form = query.restored(raw)
            if (k := form.lower() if unit.spelled else form) in wanted:
                freqs[k] += int(f)
                forms.setdefault(k, Counter())[form] += int(f)
        return freqs, forms

    def ngram_types(self, grams: Grams) -> int:
        """Count distinct types before the contains filter. A key packs n big-endian
        lexicon ids, without decoding spellings, counting frequencies or keeping documents."""
        if not self.ranges:
            return 0
        n = grams.n
        data = self.home / "data"
        attr = grams.unit.attr
        with (
            self._mapped(data / f"{attr}.corpus") as ids,
            contextlib.ExitStack() as stack,
        ):
            # Words may run across punctuation and sentences. Lemmas and POS
            # patterns use the same boundaries as the constrained CWB scan.
            tags = [(i, t) for i, t in enumerate(grams.tags) if t]
            if grams.inside:
                (pos, punct) = stack.enter_context(self.attributes("pos", "punct"))
                with self._reading():
                    lex = (data / f"{attr}.lexicon").read_bytes().split(b"\0")
                missing = lex.index(b"_") if b"_" in lex else None
                unpack = struct.Struct(f">{n}I").unpack_from
            seen = set()
            spill = None
            for d, (_, first, count) in enumerate(self.entries):
                bounds = self.sentence_words(d) if grams.inside else [0, count]
                for a, b in itertools.pairwise(bounds):
                    for p in stats._checked(range(first + a, first + b - n + 1)):
                        if grams.inside:
                            if any(punct(p + i) != "0" for i in range(1, n)):
                                continue
                            if any(pos(p + i) not in t for i, t in tags):
                                continue
                            if missing is not None and missing in unpack(ids, p * 4):
                                continue
                        seen.add(ids[p * 4 : (p + n) * 4])
                        if len(seen) >= 4 * NGRAM_SPILL_TYPES:
                            if spill is None:
                                spill = stack.enter_context(
                                    contextlib.closing(sqlite3.connect(""))
                                )
                                spill.execute(
                                    "CREATE TABLE types (k BLOB PRIMARY KEY) WITHOUT ROWID"
                                )
                            spill.executemany(
                                "INSERT OR IGNORE INTO types VALUES (?)",
                                ((k,) for k in seen),
                            )
                            seen.clear()
            if spill is None:
                return len(seen)
            spill.executemany(
                "INSERT OR IGNORE INTO types VALUES (?)", ((k,) for k in seen)
            )
            return spill.execute("SELECT count(*) FROM types").fetchone()[0]

    def _ngram_scan(self, grams: Grams, attr: str, *more, contains=None):
        n = grams.n
        keys = [attr if i == 0 else f"{attr}+{i}" for i in range(n)]
        ranges = [(a, a + cnt - 1) for _, a, cnt in self.entries if cnt >= n]
        keys += [*more, *grams.limits]
        # Anchor the window at each possible position of the requested item.
        # Its *first* occurrence owns the window, even for "very very".
        anchors = [[]]
        if contains:
            term = query.cqp_literal(query.stored(contains))
            anchors = []
            earlier = []
            for i in range(n):
                field = "?" + grams.unit.attr + (f"+{i}" if i else "")
                anchors.append([f"{field}=/{term}/", *earlier])
                earlier.append(f"{field}!=/{term}/")
        for anchor in anchors:
            for f, *values in self._scan(keys + anchor, ranges, within=grams.within):
                if stats.MISSING not in values[:n]:
                    yield " ".join(query.restored(v) for v in values[:n]), int(f)

    def iter_ngram_doc_counts(self, grams: Grams, contains=None):
        yield from self._ngram_scan(grams, grams.unit.attr, "doc_id", contains=contains)

    def collect_ngram_forms(
        self, grams: Grams, wanted: set[str], contains=None
    ) -> dict[str, Counter]:
        forms: dict[str, Counter] = {}
        if not wanted or not grams.unit.spelled:
            return forms
        for sp, f in self._ngram_scan(grams, grams.unit.spelled, contains=contains):
            if (k := sp.lower()) in wanted:
                forms.setdefault(k, Counter())[sp] += f
        return forms

    def ngram_tokens_count(self, grams: Grams) -> int:
        if not grams.inside:
            return super().ngram_tokens_count(grams)
        found = self._scan(["doc_id", *grams.unbroken], within=grams.within)
        return sum(int(f) for f, *_ in found)

    # -------------------------------------------------- CQP

    def _cqp(self, commands: list[str], run: _Run, words: dict | None = None):
        """Output of CQP commands on the scope's documents, see cwb._cqp_lines. words: {name: positions} of one-word
        results the commands can use as <<name>>."""
        with tempfile.TemporaryDirectory(prefix="cqp_") as tmp:
            setup = []
            given = {name: [(p, p) for p in at] for name, at in (words or {}).items()}
            if self.filtered:
                given["Sub"] = self.ranges
            for name, ranges in given.items():
                path = Path(tmp) / name
                lines = [str(len(ranges)), *(f"{a}\t{b}" for a, b in ranges)]
                path.write_text("\n".join(lines) + "\n", encoding="utf-8")
                setup.append(f'undump {name} < "{path}";')
            if self.filtered:
                setup.append("Sub;")
            lines = cwb._cqp_lines(
                self.index_dir,
                self.key,
                [*setup, *commands],
                run.left(),
                run.cancel,
                reg_dir=self.reg_dir,
            )
            with self._reading(), contextlib.closing(lines):
                yield from lines

    def _escaped(self, atoms, case_sensitive=False) -> list[tuple[str, str]]:
        """(word, stored value) of the escaped words of the lexicon, which wildcards are tried on one by one."""
        if not any(a.wild for a in atoms):
            return []
        with self._reading():
            attr = "word" if case_sensitive else "lower"
            raw = (self.home / "data" / f"{attr}.lexicon").read_bytes()
        mark = query.ESCAPE.encode()
        stored = [v.decode("utf-8") for v in raw.split(b"\0") if v.startswith(mark)]
        return [(query.restored(v), v) for v in stored]

    def _word_hits(self, c, run, cut, max_hits):
        if not self.ranges:
            return
        escaped = self._escaped(c.atoms, c.case_sensitive)
        layered = self._layer_words(c, escaped, run, max_hits)
        if not all(layered.values()):
            return
        names = {n: f"L{n}" for n in layered}
        anchor = query.sequence_cqp(
            c.ast.anchor,
            escaped=escaped,
            no_cross=c.no_cross,
            words=names,
            case_sensitive=c.case_sensitive,
        )
        stop = cut or (max_hits and max_hits + 1)
        within = "s" if c.no_cross else "doc"
        commands = [
            f"A = {anchor} within {within}{f' cut {stop}' if stop else ''};",
            "size A;",
            ".EOL.;",
            "tabulate A match, matchend, match s_n;",
        ]
        words = {names[n]: at for n, at in layered.items()}
        document, size = _DocumentOf(self), None
        for fields in self._cqp(commands, run, words):
            if size is None:
                size = int(fields[0])
                if max_hits is not None and size > max_hits:
                    raise cwb.TooManyHits(max_hits)
                run.cut = size == cut
            elif fields is not None:
                m = int(fields[0])
                yield m, int(fields[1]), document(m), int(fields[2]), -1, -1

    def _word_sentences(self, conditions, run):
        found: list[set] = [set() for _ in conditions]
        if not self.ranges:
            return found
        commands = []
        for i, seq in enumerate(conditions):
            escaped = self._escaped([a for slot in seq.slots for a in slot])
            cqp = query.sequence_cqp(seq, escaped=escaped, no_cross=True)
            commands += [
                f"C{i} = {cqp} within s;",
                f"tabulate C{i} match, match s_n;",
                ".EOL.;",
            ]
        document, i = _DocumentOf(self), 0
        for fields in self._cqp(commands, run):
            if fields is None:
                i += 1
            else:
                found[i].add((document(int(fields[0])), int(fields[1])))
        return found

    # -------------------------------------------------- annotation layers

    def _layer_words(self, c, escaped, run, max_hits) -> dict[int, list[int]]:
        """{slot: positions of its words} for the slots a layer takes part in: the words that satisfy what the index
        answers, then those whose token or first character the layers say yes to."""
        slots = c.layered()
        if not slots:
            return {}
        attrs = c.layers.attrs
        found: dict[int, list[int] | None] = dict.fromkeys(slots)
        asked, commands = [], []
        for n, atom in slots.items():
            own = query.slot_cqp(
                [atom], escaped=escaped, layered=attrs, case_sensitive=c.case_sensitive
            )
            if own != "[]":
                found[n] = []
                asked.append(found[n])
                commands += [f"T{n} = {own};", f"tabulate T{n} match;", ".EOL.;"]
        if commands:
            i = 0
            for fields in self._cqp(commands, run):
                if fields is None:
                    i += 1
                    continue
                asked[i].append(int(fields[0]))
                if max_hits is not None and len(asked[i]) > max_hits:
                    raise cwb.TooManyHits(max_hits)
        for n, atom in slots.items():
            at = found[n]
            if attrs & set(atom.attrs):
                keys = None if at is None else self._token_keys(at)
                tokens = c.layers.tokens(atom, keys)
                fit = {p for _, words, _ in self.words_of(tokens) for p in words}
                at = sorted(fit) if at is None else [p for p in at if p in fit]
            if atom.span:
                fit = self._span_words(c.layers.spans(atom))
                at = sorted(fit) if at is None else [p for p in at if p in fit]
            if n and c.no_cross and at:
                with self.attributes("punct") as (punct,):
                    at = [p for p in at if punct(p) == "0"]
            found[n] = at
            run.check()
        return found

    def _document_tokens(self, d: int) -> dict[tuple[int, int], list[int]]:
        """{(sentence, token number): positions of its words} of a document."""
        first = self.entries[d][1]
        words = zip(self.token_numbers(d), self._word_starts(d))
        out: dict[tuple[int, int], list[int]] = {}
        for p, (token, cp) in enumerate(words, first):
            if token:
                out.setdefault((self._sentence_at(d, cp), token), []).append(p)
        return out

    def _token_keys(self, positions: list[int]) -> set[tuple[str, int, int]]:
        document, out = _DocumentOf(self), set()
        by_doc: dict[int, set[int]] = {}
        for p in positions:
            by_doc.setdefault(document(p), set()).add(p)
        for d, wanted in by_doc.items():
            doc_id = self.entries[d][0]
            out |= {
                (doc_id, *key)
                for key, at in self._document_tokens(d).items()
                if not wanted.isdisjoint(at)
            }
        return out

    def words_of(self, tokens):
        """(document, positions of its words, value) of each token (document, sentence, token number, head, value)
        that has words; the tokens of a document follow one another. A token whose head has no words has lost its
        dependency and is left out."""
        for doc, found in itertools.groupby(tokens, key=itemgetter(0)):
            if doc not in self._number:
                continue
            words = self._document_tokens(self._number[doc])
            for _, sentence, token, head, value in found:
                at = words.get((sentence, token))
                if at and (not head or (sentence, head) in words):
                    yield doc, at, value

    def _layer_values(self, kind: str, layers, positions: set[int]) -> dict[int, str]:
        """{position: effective value of kind} of the words at positions."""
        tokens = layers.values(kind, {}, self._token_keys(sorted(positions)))
        return {
            p: v for _, at, v in self.words_of(tokens) for p in at if p in positions
        }

    def layer_items(self, unit: Unit, layers: LayerSource):
        """LayerItems.read of a unit that reads annotation layers (Unit.layered); words and lemmas as spelled."""
        kind = {"pos": "pos", "deprel": "dep"}.get(unit.name)
        kind = kind if kind in unit.layered else None
        by_layer = unit.tags and "pos" in unit.layered
        tokens = layers.values(kind, {"pos": unit.tags} if by_layer else {})
        with self.attributes(unit.spelled or unit.attr, "pos") as readers:
            for doc, at, value in self.words_of(tokens):
                item, tag = readers
                first = self.entries[self._number[doc]][1]
                for p in at:
                    if unit.tags and not by_layer and tag(p) not in unit.tags:
                        continue
                    found = value if kind else item(p)
                    if found is not None:
                        yield found, doc, p - first

    def word_number(self, doc: str, start: int, end: int) -> int | None:
        """Number in its document of the word the code points start..end count at (word_index); None for a document
        outside the scope."""
        if doc not in self._number:
            return None
        starts = self._word_starts(self._number[doc])
        return max(min(bisect_left(starts, start), bisect_left(starts, end) - 1), 0)

    def _span_words(self, spans) -> set[int]:
        """Positions of the words whose first character lies in a span."""
        out: set[int] = set()
        for doc, start, end, _ in spans:
            if doc in self._number:
                d = self._number[doc]
                first, starts = self.entries[d][1], self._word_starts(d)
                a, b = bisect_left(starts, start), bisect_left(starts, end)
                out.update(range(first + a, first + b))
        return out

    # -------------------------------------------------- files

    @contextlib.contextmanager
    def attributes(self, *names: str):
        """Context manager: a reader (stats._Attr) of each attribute, position → value. A corpus without words has
        none to read."""
        data = self.home / "data"
        with contextlib.ExitStack() as stack:
            stack.enter_context(self._reading())
            readers = [stats._Attr(data, name) for name in names if self.ranges]
            yield [stack.enter_context(r) for r in readers]

    def sentence_words(self, d: int) -> list[int]:
        """Numbers in document d of the words its sentences begin at, and the number of its words."""
        starts = self._word_starts(d)
        later = (bisect_left(starts, cp) for cp in self._sentence_starts(d)[1:])
        return [0, *later, len(starts)]

    def sentences_of(self, doc: str, start: int, end: int) -> tuple[int, int]:
        """Numbers of the first and the last sentence the code points start..end of a document run through."""
        d = self._number[doc]
        return self._sentence_at(d, start), self._sentence_at(d, max(start, end - 1))

    def token_numbers(self, d: int) -> array:
        """The number, within its sentence, of the token each word of document d belongs to; 0 = none."""
        _, first, n = self.entries[d]
        with self._reading():
            return self.ix.ints("tokens.bin", first, n)

    @contextlib.contextmanager
    def _items(self, unit):
        if not self.ranges:
            yield None
            return
        with self.attributes(unit.attr, "pos") as (item, tag):
            tags = unit.tags
            yield (lambda p: item(p) if tag(p) in tags else None) if tags else item

    @contextlib.contextmanager
    def _crossings(self):
        if not self.ranges:
            yield None
            return
        with self.attributes("punct") as (punct,):

            def crosses(d, p):
                if punct(p) != "0":
                    return True
                first, starts = self.entries[d][1], self._word_starts(d)
                a, b = (self._sentence_at(d, starts[x - first]) for x in (p - 1, p))
                return a != b

            yield crosses

    @contextlib.contextmanager
    def _lower_ids(self):
        if not self.ranges:
            yield None, []
            return
        data = self.home / "data"
        with self._reading():
            raw = (data / "lower.lexicon").read_bytes()
            offsets = (data / "lower.lexicon.idx").read_bytes()
        values = [
            query.restored(raw[a : raw.index(b"\0", a)].decode("utf-8"))
            for (a,) in _BE_I32.iter_unpack(offsets)
        ]
        with self._mapped(data / "lower.corpus") as mm:
            unpack = _BE_I32.unpack_from
            yield (lambda p: unpack(mm, p << 2)[0]), values

    @contextlib.contextmanager
    def _mapped(self, path: Path):
        with (
            self._reading(),
            open(path, "rb") as f,
            mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as mm,
        ):
            yield mm

    @contextlib.contextmanager
    def _offsets(self):
        if not self.ranges:
            yield None
            return
        with self._mapped(self.home / "offsets.bin") as mm:
            unpack = _NATIVE_I32_PAIR.unpack_from
            yield lambda p: unpack(mm, p << 3)

    def _word_starts(self, d):
        _, first, n = self.entries[d]
        with self._reading():
            return self.ix.ints("offsets.bin", 2 * first, 2 * n)[0::2]

    def _sentence_starts(self, d):
        x = self._docs[d]
        with self._reading():
            return self.ix.ints("sents.bin", 2 * x[4], 2 * x[5])[0::2]

    def _text(self, d):
        x = self._docs[d]
        with self._reading():
            return self.ix.text(x, 0, x[2])

    def _doc_text(self):
        return cwb.DocText(self.index_dir, self.key)


class Items:
    """The items a frequency list counts in the documents of a sequence, and where they occur."""

    def __init__(self, seq: CwbWordSequence):
        self.seq = seq

    def documents(self):
        """(item, document id, its occurrences in the document), each pair once."""
        raise NotImplementedError

    def segments(self):
        """(item, number of the segment, occurrences in it): the words of the scope in stats.SEGMENTS equal parts."""
        raise NotImplementedError

    def forms(self) -> dict[str, Counter] | None:
        return None

    def word_list(self) -> WordList:
        types: dict[str, list[int]] = {}
        for item, _, f in self.documents():
            t = types.setdefault(item, [0, 0])
            t[0] += f
            t[1] += 1
        seq = self.seq
        return WordList(types, seq.tokens, seq.docs, self.forms(), seq.version)


class IndexItems(Items):
    """Words, lemmas, POS tags or dependency relations read from the index."""

    def __init__(self, seq: CwbWordSequence, unit: Unit):
        super().__init__(seq)
        self.unit = unit

    def _scan(self, *more, ranges=None):
        for f, item, *rest in self.seq._scan(
            [self.unit.attr, *more, *self.unit.limits()], ranges
        ):
            if item != stats.MISSING:
                yield query.restored(item), *rest, int(f)

    def documents(self):
        return self._scan("doc_id")

    def segments(self):
        for k, ranges in enumerate(stats.segments(self.seq.ranges, self.seq.tokens)):
            for item, f in self._scan(ranges=ranges):
                yield item, k, f

    def forms(self):
        if not self.unit.spelled:
            return None
        forms: dict[str, Counter] = {}
        keys = [self.unit.spelled, *self.unit.limits()]
        for f, form in self.seq._scan(keys):
            if form != stats.MISSING:
                form = query.restored(form)
                forms.setdefault(form.lower(), Counter())[form] += int(f)
        return forms


class LayerItems(Items):
    """What annotation layers mark. read(): (item, document id, number in the document of its word), the items of a
    document together. merged: items that differ in case only count as one."""

    def __init__(self, seq: CwbWordSequence, read, merged: bool = False):
        super().__init__(seq)
        self.read, self.merged = read, merged

    def _key(self, item: str) -> str:
        return item.lower() if self.merged else item

    def documents(self):
        for doc, found in itertools.groupby(self.read(), key=itemgetter(1)):
            for item, f in Counter(self._key(item) for item, _, _ in found).items():
                yield item, doc, f

    def segments(self):
        seq, k = self.seq, stats.SEGMENTS
        before = [0, *itertools.accumulate(n for _, _, n in seq.entries)]
        bounds = [-(-i * seq.tokens // k) for i in range(1, k)]
        for item, doc, n in self.read():
            yield self._key(item), bisect_right(bounds, before[seq.number(doc)] + n), 1

    def forms(self):
        if not self.merged:
            return None
        forms: dict[str, Counter] = {}
        for item, _, _ in self.read():
            forms.setdefault(item.lower(), Counter())[item] += 1
        return forms


def _meta_item(
    doc_meta: dict | None, doc_id: str, field: str | None
) -> tuple[str | None, object]:
    if not doc_meta:
        return None, None
    entry = doc_meta.get(str(doc_id))
    if isinstance(entry, dict):
        val = entry.get(field) if field else None
    else:
        val = entry
    if val in (None, ""):
        return None, None
    return str(val), val


def word_sequence(index_dir: Path, corpus_key: str, doc_ids=None) -> CwbWordSequence:
    """Word sequence of the given documents (None: all) from the current index of a corpus. Raises NotBuilt or
    IndexChanged."""
    want = {str(d) for d in doc_ids} if doc_ids is not None else None
    key, index_dir = cwb._key(corpus_key), Path(index_dir)
    return CwbWordSequence(index_dir, key, _open_version(index_dir, key), want)


def _check_seq(seq: WordSequence, fn):
    """Ensure every read of a CWB-backed statistic comes from one version; raise IndexChanged on switch."""
    if not isinstance(seq, CwbWordSequence):
        return fn()
    seq.verify_unchanged()
    out = fn()
    seq.verify_unchanged()
    return out


def count_rows(rows: cwb.RowSet) -> dict:
    """{"hits", "documents", "complete": True} of complete search rows."""
    counts = cwb.count_rows(rows)
    return {"hits": counts.hits, "documents": counts.documents, "complete": True}


# ---------------------------------------------------------------- measures


def critical(threshold: str, m: int) -> float | None:
    """χ²(1 d.f.) critical value of a threshold (None for "all", and for a Bonferroni threshold with m = 0)."""
    if threshold not in THRESHOLDS:
        raise ValueError(f"未知显著性门槛：{threshold}")
    if threshold == "all":
        return None
    alpha = ALPHAS[threshold.removesuffix("_bonf")]
    if threshold.endswith("_bonf"):
        if m <= 0:
            return None
        alpha /= m
    return NormalDist().inv_cdf(alpha / 2) ** 2


def _term(o, e):
    return o * math.log(o / e) if o > 0 else 0.0


def log_likelihood(o11, o21, r1, r2, kind="ll4") -> float:
    """Keyness of a type with o11 / o21 occurrences among r1 / r2 words (module docstring)."""
    n = r1 + r2
    c1 = o11 + o21
    c2 = n - c1
    e11, e21 = r1 * c1 / n, r2 * c1 / n
    if kind == "ll2":
        return 2 * (_term(o11, e11) + _term(o21, e21))
    if kind != "ll4":
        raise ValueError(f"未知似然公式：{kind}")
    e12, e22 = r1 * c2 / n, r2 * c2 / n
    return 2 * (
        _term(o11, e11) + _term(r1 - o11, e12) + _term(o21, e21) + _term(r2 - o21, e22)
    )


def effect_size(o11, o21, r1, r2, kind="dice") -> float | None:
    """Keyword effect sizes (module docstring); None when the odds ratio has no value."""
    if kind == "dice":
        return 2 * o11 / (r1 + o11 + o21)
    a, b = o11 or 0.5, o21 or 0.5
    if kind == "log_ratio":
        return math.log2((a / r1) / (b / r2))
    if kind == "pct_diff":
        return (o11 / r1 - b / r2) / (b / r2) * 100
    if kind == "odds_ratio":
        return (a / (r1 - a)) / (b / (r2 - b)) if r1 > a and r2 > b else None
    raise ValueError(f"未知效应量：{kind}")


def log_ratio_interval(o11, o21, r1, r2) -> tuple[float, float]:
    """95% confidence interval of the Log Ratio, from the standard error of ln RR."""
    half = stats.Z95 * math.sqrt(1 / (o11 or 0.5) + 1 / (o21 or 0.5)) / math.log(2)
    middle = effect_size(o11, o21, r1, r2, "log_ratio")
    return middle - half, middle + half


def collocation_effect(o11, o21, r1, r2, c1, n, kind="mi") -> float:
    """Collocate effect sizes on the scaled contingency table (contracts/p13.md §4.5)."""
    e11 = r1 * c1 / n
    if kind == "mi":
        return math.log2(o11 / e11)
    if kind == "mi2":
        return math.log2((o11 * o11) / e11)
    if kind == "mi3":
        return math.log2((o11 * o11 * o11) / e11)
    if kind == "z":
        return (o11 - e11) / math.sqrt(e11)
    if kind == "t":
        return (o11 - e11) / math.sqrt(o11)
    if kind == "dice":
        return 2 * o11 / (r1 + c1)
    if kind == "logdice":
        return 14 + math.log2(2 * o11 / (r1 + c1))
    if kind == "log_ratio":
        return math.log2((o11 / r1) / ((o21 if o21 else 0.5) / r2))
    if kind == "ms":
        return min(o11 / r1, o11 / c1)
    if kind == "mu":
        return o11 / (e11 * e11)
    if kind == "rrf":
        return (o11 / r1) / (o21 / r2)
    if kind in ("drf", "delta_p_coll"):
        return o11 / r1 - o21 / r2
    if kind == "delta_p_node":
        return o11 / c1 - (r1 - o11) / (n - c1)
    raise ValueError(f"未知效应量：{kind}")


# ---------------------------------------------------------------- tools


def _col(key, label, type="number"):
    return {"key": key, "label": label, "type": type}


def _row(key, values, order, hidden, search_query, case_sensitive):
    row = {
        "key": key,
        "values": values,
        "search_query": search_query,
        "order": order,
        "hidden": hidden,
    }
    if case_sensitive:
        row["search_case_sensitive"] = True
    return row


def _cut(totals, count, last_key):
    totals["truncated"] = count > ROW_LIMIT
    if totals["truncated"]:
        totals["truncated_at"] = last_key


def listed_words(keys, stopwords, totals):
    """Mark hidden words without changing order. Totals include rows beyond the storage limit."""
    stop = set(stopwords or ())
    hidden = 0
    for i, key in stats._checked(enumerate(keys)):
        is_hidden = key.lower() in stop
        hidden += is_hidden
        if i < ROW_LIMIT:
            yield i, key, is_hidden
    totals.update(rows_total=len(keys), hidden=hidden, rows_visible=len(keys) - hidden)


def _itself(key):
    return key


def frequency(
    wl: WordList,
    min_freq=1,
    min_range=1,
    stopwords=None,
    *,
    unit: str = "word",
    case_sensitive: bool = False,
    ttr: bool = True,
    link=_itself,
    parts=None,
) -> stats.Table:
    """Word tool rows (module docstring). ttr: the list has every word of the scope by its form. link(item): query that
    finds the item's occurrences, or None. parts(items) → ({part: words}, {item: {part: occurrences}}) adds the
    dispersion columns (stats.part_counts)."""
    types = wl.types
    keys = [k for k, (f, r) in types.items() if f >= min_freq and r >= min_range]
    keys.sort(key=lambda k: (-types[k][0], k))
    sizes, spread = parts(keys[:ROW_LIMIT]) if parts else ({}, None)
    totals = {
        "tokens": wl.tokens,
        "types": len(types),
        "ttr": len(types) / wl.tokens if ttr and wl.tokens else None,
        "docs": wl.docs,
    }
    rows, rank, prev = [], 0, None
    for i, k, is_hidden in listed_words(keys, stopwords, totals):
        f, r = types[k]
        if f != prev:
            rank, prev = i + 1, f
        values = {
            "rank": rank,
            "item": wl.shown(k),
            "freq": f,
            "range": r,
            "per_million": f / wl.tokens * 1e6 if wl.tokens else 0.0,
            "norm_range": r / wl.docs,
        }
        if spread is not None:
            values.update(stats.dispersion_measures(spread[k], sizes))
        rows.append(_row(k, values, i + 1, is_hidden, link(k), case_sensitive))
    last = keys[ROW_LIMIT - 1] if len(keys) > ROW_LIMIT else None
    _cut(totals, len(keys), last and {"freq": types[last][0], "key": last})
    columns = [
        _col("rank", "名次"),
        _col("item", ITEM_LABELS.get(unit, "标签"), "string"),
        _col("freq", "频次"),
        _col("range", "文档数"),
        _col("per_million", "每百万"),
        _col("norm_range", "NormRange"),
    ]
    if spread is not None:
        columns += [_col(k, label) for k, label in stats.DISPERSION.items()]
        totals["parts"] = len(sizes)
    return stats.Table(columns, rows, len(keys), totals)


def keywords(
    target: WordList,
    reference: WordList,
    likelihood="ll4",
    threshold="p05_bonf",
    effect="dice",
    show_negative=False,
    min_freq=1,
    min_range=1,
    stopwords=None,
    *,
    items: list[str] | None = None,
    unit: Unit = WORDS,
    link=_itself,
) -> stats.Table:
    """Keyword tool rows (module docstring). items: only these, in this order and as written, whatever the threshold,
    the minimums and the sign. Raises EmptyWords when a side has no words."""
    if likelihood not in LIKELIHOODS:
        raise ValueError(f"未知似然公式：{likelihood}")
    if effect not in EFFECTS:
        raise ValueError(f"未知效应量：{effect}")
    if not target.tokens:
        raise EmptyWords("target")
    if not reference.tokens:
        raise EmptyWords("reference")
    r1, r2 = target.tokens, reference.tokens
    given: dict[str, str] = {}
    candidates = []
    if items is not None:
        for item in items:
            given.setdefault(item if unit.case_sensitive else item.lower(), item)
        none = (0, 0)
        for k in given:
            counts = (*target.types.get(k, none), *reference.types.get(k, none))
            candidates.append((k, *counts))
    else:
        ref = {
            k: v
            for k, v in reference.types.items()
            if v[0] >= min_freq and v[1] >= min_range
        }
        for k, (a, ra) in stats._checked(target.types.items()):
            if a < min_freq or ra < min_range:
                continue
            b, rb = ref.get(k, (0, 0))
            side = a * r2 - b * r1  # sign of O11/R1 − O21/R2, exact
            if (side < 0) if show_negative else (side > 0):
                candidates.append((k, a, ra, b, rb))
    m = len(candidates)
    crit = critical(threshold, m) if items is None else None
    kept = []
    for k, a, ra, b, rb in stats._checked(candidates):
        ll = log_likelihood(a, b, r1, r2, likelihood)
        if crit is None or ll >= crit:
            kept.append((ll, k, a, ra, b, rb))
    if items is None:
        kept.sort(key=lambda x: (-x[0], x[1]))
    stop = set(stopwords or ())
    rows, hidden = [], 0
    for i, (ll, k, a, ra, b, rb) in enumerate(kept):
        is_hidden = k.lower() in stop
        hidden += is_hidden
        if i >= ROW_LIMIT:
            continue
        values = {
            "rank": i + 1,
            "word": given[k] if k in given else target.shown(k),
            "target_freq": a,
            "ref_freq": b,
            "target_range": ra,
            "ref_range": rb,
            "target_pm": a / r1 * 1e6,
            "ref_pm": b / r2 * 1e6,
            "target_norm_range": ra / target.docs,
            "ref_norm_range": rb / reference.docs if reference.docs else 0.0,
            "likelihood": ll,
            "effect": effect_size(a, b, r1, r2, effect),
        }
        if effect == "log_ratio":
            low, high = log_ratio_interval(a, b, r1, r2)
            values.update(log_ratio_ci_low=low, log_ratio_ci_high=high)
        rows.append(_row(k, values, i + 1, is_hidden, link(k), unit.case_sensitive))
    totals = {
        "target_tokens": r1,
        "target_types": len(target.types),
        "target_docs": target.docs,
        "ref_tokens": r2,
        "ref_types": len(reference.types),
        "ref_docs": reference.docs,
        "likelihood": likelihood,
        "threshold": threshold,
        "effect": effect,
        "m": m,
        "critical": crit,
        "negative": bool(show_negative),
        "rows_total": len(kept),
        "hidden": hidden,
        "rows_visible": len(kept) - hidden,
        "excluded": 0,  # the keyword table has no negative cell or zero total once both sides have words
    }
    last = kept[ROW_LIMIT - 1] if len(kept) > ROW_LIMIT else None
    _cut(totals, len(kept), last and {"likelihood": last[0], "key": last[1]})
    columns = [
        _col("rank", "名次"),
        _col("word", ITEM_LABELS[unit.name], "string"),
        _col("target_freq", "目标频次"),
        _col("ref_freq", "参照频次"),
        _col("target_range", "目标文档数"),
        _col("ref_range", "参照文档数"),
        _col("target_pm", "目标每百万"),
        _col("ref_pm", "参照每百万"),
        _col("target_norm_range", "目标 NormRange"),
        _col("ref_norm_range", "参照 NormRange"),
        _col("likelihood", LIKELIHOOD_LABELS[likelihood]),
        _col("effect", EFFECT_LABELS[effect]),
    ]
    if effect == "log_ratio":
        columns += [
            _col("log_ratio_ci_low", "Log Ratio 95% 下限"),
            _col("log_ratio_ci_high", "Log Ratio 95% 上限"),
        ]
    return stats.Table(columns, rows, len(kept), totals)


def _has_stop_word(ngram: str, stop: set[str]) -> bool:
    return any(w.lower() in stop for w in ngram.split(" "))


def _aggregate_ngrams(
    seq: WordSequence,
    grams: Grams,
    min_freq: int,
    min_range: int,
    want: str | None,
    stop: set[str],
) -> tuple[int, int, int, list[tuple[str, int, int]]]:
    """Aggregate n-gram (freq, range) across the scope, spilling to 64 hash buckets + a bounded SQLite
    top-K table once distinct types exceed NGRAM_SPILL_TYPES so worker memory stays bounded."""
    limit = ROW_LIMIT
    spill_at = NGRAM_SPILL_TYPES
    mem: dict[str, list[int]] = {}
    tdir_obj: tempfile.TemporaryDirectory | None = None
    bucket_files = []
    mask = NGRAM_BUCKETS - 1
    try:
        spilled = False
        cancel = stats.cancel_event()
        counts = (
            seq.iter_ngram_doc_counts(grams, want)
            if want and isinstance(seq, CwbWordSequence)
            else seq.iter_ngram_doc_counts(grams)
        )
        for checked, (k, df) in enumerate(counts, 1):
            if (checked & 4095) == 0 and cancel is not None and cancel.is_set():
                raise cwb.Cancelled("检索已取消")
            if not spilled:
                t = mem.get(k)
                if t is None:
                    if len(mem) >= spill_at:
                        tdir_obj = tempfile.TemporaryDirectory(prefix="ac_ng_")
                        tpath = Path(tdir_obj.name)
                        bucket_files = [
                            (tpath / f"b{b:02d}.tsv").open(
                                "w", encoding="utf-8", buffering=65536
                            )
                            for b in range(NGRAM_BUCKETS)
                        ]
                        for mk, (mf, mr) in mem.items():
                            idx = zlib.crc32(mk.encode("utf-8")) & mask
                            bucket_files[idx].write(f"{mk}\t{mf}\t{mr}\n")
                        mem.clear()
                        spilled = True
                        idx = zlib.crc32(k.encode("utf-8")) & mask
                        bucket_files[idx].write(f"{k}\t{df}\t1\n")
                    else:
                        mem[k] = [df, 1]
                else:
                    t[0] += df
                    t[1] += 1
            else:
                idx = zlib.crc32(k.encode("utf-8")) & mask
                bucket_files[idx].write(f"{k}\t{df}\t1\n")

        if not spilled:
            total_types = len(mem)
            keys = [
                k
                for k, (f, r) in mem.items()
                if f >= min_freq
                and r >= min_range
                and (want is None or (want in k and want in k.split(" ")))
            ]
            keys.sort(key=lambda k: (-mem[k][0], k))
            rows_total = len(keys)
            hidden = sum(1 for k in keys if _has_stop_word(k, stop)) if stop else 0
            top_items = [(k, mem[k][0], mem[k][1]) for k in keys[:limit]]
            mem.clear()
            return total_types, rows_total, hidden, top_items

        for bf in bucket_files:
            bf.close()
        bucket_files.clear()
        assert tdir_obj is not None
        tpath = Path(tdir_obj.name)
        conn = sqlite3.connect(str(tpath / "kept.sqlite"))
        try:
            conn.execute("PRAGMA journal_mode=OFF")
            conn.execute("PRAGMA synchronous=OFF")
            conn.execute("PRAGMA temp_store=FILE")
            conn.execute(
                "CREATE TABLE kept (f INTEGER NOT NULL, k TEXT NOT NULL, r INTEGER NOT NULL)"
            )
            total_types = 0
            rows_total = 0
            hidden = 0
            kept_count = 0
            cutoff: tuple[int, str] | None = None
            prune_at = max(limit * 2, limit + 1024)
            for b in range(NGRAM_BUCKETS):
                if cancel is not None and cancel.is_set():
                    raise cwb.Cancelled("检索已取消")
                bpath = tpath / f"b{b:02d}.tsv"
                bdict: dict[str, list[int]] = {}
                with bpath.open("r", encoding="utf-8") as bf:
                    for line in bf:
                        k, fs, rs = line.rstrip("\n").split("\t")
                        t = bdict.get(k)
                        if t is None:
                            bdict[k] = [int(fs), int(rs)]
                        else:
                            t[0] += int(fs)
                            t[1] += int(rs)
                bpath.unlink(missing_ok=True)
                total_types += len(bdict)
                to_insert: list[tuple[int, str, int]] = []
                for k, (f, r) in bdict.items():
                    if f < min_freq or r < min_range:
                        continue
                    if want is not None and not (want in k and want in k.split(" ")):
                        continue
                    rows_total += 1
                    if stop and _has_stop_word(k, stop):
                        hidden += 1
                    if cutoff is not None and (
                        f < cutoff[0] or (f == cutoff[0] and k >= cutoff[1])
                    ):
                        continue
                    to_insert.append((f, k, r))
                bdict.clear()
                del bdict
                if to_insert:
                    with conn:
                        conn.executemany(
                            "INSERT INTO kept (f, k, r) VALUES (?, ?, ?)", to_insert
                        )
                    kept_count += len(to_insert)
                    to_insert.clear()
                    if kept_count >= prune_at:
                        row = conn.execute(
                            "SELECT f, k FROM kept ORDER BY f DESC, k ASC LIMIT 1 OFFSET ?",
                            (limit - 1,),
                        ).fetchone()
                        if row is not None:
                            cf, ck = row
                            with conn:
                                conn.execute(
                                    "DELETE FROM kept WHERE f < ? OR (f = ? AND k > ?)",
                                    (cf, cf, ck),
                                )
                            kept_count = limit
                            cutoff = (cf, ck)
            top_items = conn.execute(
                "SELECT k, f, r FROM kept ORDER BY f DESC, k ASC LIMIT ?", (limit,)
            ).fetchall()
        finally:
            conn.close()
        return total_types, rows_total, hidden, top_items
    finally:
        for bf in bucket_files:
            with contextlib.suppress(Exception):
                bf.close()
        if tdir_obj is not None:
            tdir_obj.cleanup()


def _at_least_one(min_freq, min_range):
    if min_freq < 1 or min_range < 1:
        raise ValueError("最低频次与最低文档数须不小于 1")


def ngrams(
    seq: WordSequence,
    n: int = 2,
    min_freq: int = 1,
    min_range: int = 1,
    contains: str | None = None,
    stopwords=None,
    *,
    unit: Unit = WORDS,
    pos_pattern: list[str | None] | None = None,
) -> stats.Table:
    """N-Gram tool rows (contracts/p13.md §4.4, contracts/p15.md §6.2). n-grams of words run across sentences and
    punctuation within each document; those of lemmas, and with a POS pattern (a tag or None per place), keep to one
    sentence and have no punctuation between their words. NormFreq denominator = ngram_tokens = all n-grams of that
    kind, whatever the pattern. Stop words hide any n-gram containing one without changing totals or ranks."""
    if not 2 <= n <= 4:
        raise ValueError("n 须为 2 至 4")
    _at_least_one(min_freq, min_range)
    pattern = [t or None for t in pos_pattern or ()]
    if not any(pattern):
        pattern = [None] * n
    if len(pattern) != n:
        raise ValueError("词性模式长度须等于 n")
    units = [
        Unit.of(unit.name, t, seq.tagset, unit.case_sensitive, unit.layered)
        for t in pattern
    ]
    tags = tuple(u.tags for u in units)
    grams = (
        Grams(n, unit, tags, True)
        if any(tags) or unit.name != "word"
        else Grams(n, unit)
    )
    want = (contains or "").strip() or None
    if want and not unit.case_sensitive:
        want = want.lower()
    stop = set(stopwords or ())

    def link(k):
        slots = [u.slot(w, seq.tagset) for u, w in zip(units, k.split(" "))]
        return None if None in slots else " ".join(slots)

    def _compute() -> stats.Table:
        ngram_tokens = seq.ngram_tokens_count(grams)
        total_types, rows_total, hidden, top_items = _aggregate_ngrams(
            seq, grams, min_freq, min_range, want, stop
        )
        wanted = {k for k, _, _ in top_items}
        if want and isinstance(seq, CwbWordSequence):
            total_types = seq.ngram_types(grams)
            forms = seq.collect_ngram_forms(grams, wanted, want)
        else:
            forms = seq.collect_ngram_forms(grams, wanted)
        rows, rank, prev = [], 0, None
        for i, (k, f, r) in enumerate(top_items):
            if f != prev:
                rank, prev = i + 1, f
            values = {
                "rank": rank,
                "ngram": _shown_spelling(k, forms.get(k)),
                "freq": f,
                "range": r,
                "per_million": f / ngram_tokens * 1e6 if ngram_tokens else 0.0,
                "norm_range": r / seq.docs if seq.docs else 0.0,
            }
            rows.append(
                _row(
                    k,
                    values,
                    i + 1,
                    _has_stop_word(k, stop),
                    link(k),
                    unit.case_sensitive,
                )
            )
        totals = {
            "tokens": seq.tokens,
            "ngram_tokens": ngram_tokens,
            "types": total_types,
            "docs": seq.docs,
            "rows_total": rows_total,
            "hidden": hidden,
            "rows_visible": rows_total - hidden,
        }
        last = top_items[ROW_LIMIT - 1] if rows_total > ROW_LIMIT else None
        _cut(totals, rows_total, last and {"freq": last[1], "key": last[0]})
        columns = [
            _col("rank", "名次"),
            _col("ngram", "n-gram", "string"),
            _col("freq", "频次"),
            _col("range", "文档数"),
            _col("per_million", "每百万"),
            _col("norm_range", "NormRange"),
        ]
        return stats.Table(columns, rows, rows_total, totals)

    return _check_seq(seq, _compute)


def collocations(
    seq: WordSequence,
    node: str,
    window_left: int = 5,
    window_right: int = 5,
    min_freq: int = 1,
    min_range: int = 1,
    likelihood: str = "ll4",
    threshold: str = "p05_bonf",
    effect: str = "mi",
    stopwords=None,
    *,
    hits: cwb.RowSet,
    unit: Unit = WORDS,
) -> stats.Table:
    """Collocate tool rows (contracts/p13.md §4.5): windows open within each document (overlapping windows counted
    separately, the node itself may be a collocate); contingency table scaled by S = window_left + window_right;
    rows with negative cells or zero denominators are excluded and counted in totals.excluded; both positive and
    negative associations with LL ≥ critical are kept. unit: what the collocates are counted by, in the windows and in
    the scope alike. hits: the selected node occurrences."""
    if likelihood not in LIKELIHOODS:
        raise ValueError(f"未知似然公式：{likelihood}")
    if effect not in ALL_COLLOCATION_EFFECTS:
        raise ValueError(f"未知效应量：{effect}")
    if threshold not in THRESHOLDS:
        raise ValueError(f"未知显著性门槛：{threshold}")
    if not (0 <= window_left <= 10 and 0 <= window_right <= 10):
        raise ValueError("左右窗口须为 0–10")
    if window_left == 0 and window_right == 0:
        raise ValueError("左右窗口不能都为 0")
    _at_least_one(min_freq, min_range)
    scale = window_left + window_right
    stop = set(stopwords or ())
    near = {"window_left": window_left, "window_right": window_right}
    if unit.name != "word":
        near["unit"] = unit.name
    if unit.pos:
        near["pos"] = unit.pos

    def _compute() -> stats.Table:
        node_hits, r1, freq_l, freq_r, cooc_range = seq.window_counts(
            hits, window_left, window_right, unit
        )
        qualifying = {
            k
            for k in (set(freq_l) | set(freq_r))
            if (freq_l[k] + freq_r[k]) >= min_freq and cooc_range[k] >= min_range
        }
        corpus_freqs, forms = seq.freqs_and_forms(qualifying, unit)
        n = seq.tokens * scale
        r2 = n - r1
        candidates = []
        excluded = 0
        for k in stats._checked(qualifying):
            fl, fr = freq_l[k], freq_r[k]
            o11 = fl + fr
            rng = cooc_range[k]
            c1 = corpus_freqs.get(k, 0) * scale
            o12 = r1 - o11
            o21 = c1 - o11
            o22 = n - r1 - c1 + o11
            if (
                o11 <= 0
                or o12 < 0
                or o21 < 0
                or o22 < 0
                or r1 <= 0
                or r2 <= 0
                or c1 <= 0
                or n <= 0
                or (effect == "rrf" and o21 == 0)
                or (effect == "delta_p_node" and n == c1)
            ):
                excluded += 1
                continue
            candidates.append((k, o11, fl, fr, rng, c1, o21))
        m = len(candidates)
        crit = critical(threshold, m)
        kept = []
        for k, o11, fl, fr, rng, c1, o21 in stats._checked(candidates):
            ll = log_likelihood(o11, o21, r1, r2, likelihood)
            if crit is None or ll >= crit:
                eff = collocation_effect(o11, o21, r1, r2, c1, n, effect)
                kept.append((round(ll, 3), ll, k, o11, fl, fr, rng, c1, eff))
        kept.sort(key=lambda x: (-x[0], x[2]))
        rows, hidden, rank, prev = [], 0, 0, None
        for i, (ll3, ll, k, o11, fl, fr, rng, c1, eff) in enumerate(kept):
            if ll3 != prev:
                rank, prev = i + 1, ll3
            is_hidden = k.lower() in stop
            hidden += is_hidden
            if i >= ROW_LIMIT:
                continue
            values = {
                "rank": rank,
                "collocate": _shown_spelling(k, forms.get(k)),
                "freq": o11,
                "freq_left": fl,
                "freq_right": fr,
                "range": rng,
                "freq_scaled": c1,
                "likelihood": ll,
                "effect": eff,
            }
            row = _row(k, values, i + 1, is_hidden, node.strip(), unit.case_sensitive)
            row["search_collocate"] = {"word": k, **near}
            rows.append(row)
        totals = {
            "tokens": seq.tokens,
            "node_hits": node_hits,
            "r1": r1,
            "window_left": window_left,
            "window_right": window_right,
            "scale": scale,
            "likelihood": likelihood,
            "threshold": threshold,
            "effect": effect,
            "m": m,
            "critical": crit,
            "rows_total": len(kept),
            "hidden": hidden,
            "rows_visible": len(kept) - hidden,
            "excluded": excluded,
        }
        last = kept[ROW_LIMIT - 1] if len(kept) > ROW_LIMIT else None
        # Sorting, competition rank and truncated_at share the 3-decimal rounded LL; row values keep unrounded LL
        _cut(totals, len(kept), last and {"likelihood": last[0], "key": last[2]})
        columns = [
            _col("rank", "名次"),
            _col("collocate", "搭配词", "string"),
            _col("freq", "共现"),
            _col("freq_left", "左频次"),
            _col("freq_right", "右频次"),
            _col("range", "文档数"),
            _col("freq_scaled", "Freq(Scaled)"),
            _col("likelihood", LIKELIHOOD_LABELS[likelihood]),
            _col("effect", COLLOCATION_EFFECT_LABELS[effect]),
        ]
        return stats.Table(columns, rows, len(kept), totals)

    return _check_seq(seq, _compute)


def breakdown(
    seq: WordSequence,
    query_text: str,
    by: str = "word",
    min_freq: int = 1,
    min_range: int = 1,
    doc_meta: dict | None = None,
    numeric: bool = False,
    *,
    hits: cwb.RowSet,
    parsed: query.QueryAST,
    no_cross: bool,
    tokens: int,
    case_sensitive: bool = False,
    layers: LayerSource | None = None,
    match="word",
    script_variants=False,
    aligned=False,
    collocate=False,
    position=False,
) -> stats.Table:
    """Hit Breakdown rows (contracts/p13.md §4.6, covering AntConc Cluster and Word / N-Gram with a search query):
    by is word | lemma | pos | left1 | right1 | meta:<field>; hits without a left/right neighbour do not form rows;
    words and lemmas are shown lower-cased unless case_sensitive. layers: those the query reads; with a POS layer the
    POS are its effective ones. doc_meta: {document id: {field: value}}."""
    if by in BREAKDOWN_BY:
        kind, field = by, None
    elif by.startswith("meta:") and by[5:]:
        kind, field = "meta", by[5:]
    else:
        raise ValueError(f"未知分解方式：{by}")
    _at_least_one(min_freq, min_range)
    beside = kind in ("left1", "right1")
    layered = {"pos"} & layers.attrs if layers and kind == "pos" else ()
    name = kind if kind in ("lemma", "pos") else "word"
    unit = Unit.of(name, None, seq.tagset, case_sensitive, layered)

    main = parsed.anchor.text
    rest = "".join(f" {c.op}{c.query.text}" for c in parsed.conditions)

    def label(k):
        if kind == "meta":
            if k is None:
                return stats.NO_VALUE
            return str(stats._number(k)) if numeric else str(k)
        return " ".join(stats.NO_VALUE if v is None else v for v in k)

    variable = any(
        isinstance(it, query.Gap) and it.min != it.max for it in parsed.anchor.items
    )

    def link(k):
        if kind == "meta":
            return (query_text if k is not None else None), {}
        if None in k:
            return None, {}
        if beside:
            left = kind == "left1"
            fallback = (
                match == "substring"
                or collocate
                or (left and (position or (not no_cross and (rest or aligned))))
                or (not left and variable)
            )
            if fallback:
                if no_cross or collocate:
                    return None, {}
                return query_text, {
                    "search_collocate": {
                        "word": k[0],
                        "window_left": int(left),
                        "window_right": int(not left),
                    }
                }
            word = query.literal_word(k[0], script_variants)
            return (f"{word} {main}" if left else f"{main} {word}") + rest, {}
        if match == "substring":
            term = parsed.anchor.slots[0][0]
            text = term.text if case_sensitive else term.low
            spellings = (
                query.zh_spellings(text)
                if script_variants and term.kind == "string"
                else [text]
            )
            if (
                kind != "word"
                or len(k) != 1
                or rest
                or sum(k[0].count(w) for w in spellings) != 1
                or any(w.endswith(w[:i]) for w in spellings for i in range(1, len(w)))
            ):
                return None, {}
            return query.literal_word(k[0], script_variants), {"search_match": "word"}
        merged = query.merge_items(
            parsed.anchor,
            k,
            kind,
            seq.tagset,
            case_sensitive,
            script_variants,
            bool(layered),
        )
        return (merged + rest if merged else None), {}

    def _compute() -> stats.Table:
        total_hits, freq, doc_range, raw_meta = seq.breakdown_counts(
            hits,
            kind if beside or kind == "meta" else "item",
            doc_meta,
            field,
            unit,
            no_cross=no_cross,
            layers=layers,
        )
        keys = [
            k for k, f in freq.items() if f >= min_freq and doc_range[k] >= min_range
        ]
        keys.sort(key=lambda k: (-freq[k], label(k)))
        counted = sum(freq[k] for k in keys)
        rows, rank, prev = [], 0, None
        for i, k in stats._checked(enumerate(keys)):
            f, r = freq[k], doc_range[k]
            if f != prev:
                rank, prev = i + 1, f
            if i >= ROW_LIMIT:
                continue
            shown = label(k)
            values = {
                "rank": rank,
                "item": shown,
                "freq": f,
                "range": r,
                "per_million": f / tokens * 1e6 if tokens else 0.0,
                "pct": f / total_hits * 100 if total_hits else 0.0,
            }
            text, overrides = link(k)
            row = _row(shown, values, i + 1, False, text, case_sensitive)
            row.update(search_no_cross=no_cross, **overrides)
            if kind == "meta" and k is not None:
                row["bin_value"] = stats._number(k) if numeric else raw_meta[k]
            rows.append(row)
        totals = {
            "tokens": tokens,
            "docs": seq.docs,
            "hits": total_hits,
            "counted": counted,
            "rows_total": len(keys),
            "hidden": 0,
            "rows_visible": len(keys),
        }
        last = keys[ROW_LIMIT - 1] if len(keys) > ROW_LIMIT else None
        _cut(totals, len(keys), last and {"freq": freq[last], "key": label(last)})
        columns = [
            _col("rank", "名次"),
            _col("item", "项", "string"),
            _col("freq", "频次"),
            _col("range", "文档数"),
            _col("per_million", "每百万"),
            _col("pct", "占比"),
        ]
        return stats.Table(columns, rows, len(keys), totals)

    return _check_seq(seq, _compute)
