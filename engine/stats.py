"""What the statistics over a word sequence (engine.antconc.word_sequence) share: result tables, cancellation,
dispersion, distribution of hits, and the words of the documents with their annotations. The tools that list words,
n-grams, collocates and hit items are in engine.antconc.

N = words of the scope (contracts/p15.md §1.3); per_million = f / N × 10⁶.

Dispersion (contracts/p8.md §二) over parts: document | segments (the words of the scope in corpus order in 10 equal
parts) | field:<name> (one part per value of a metadata field; documents without it are left out, and f, the part
sizes and their total then count only the documents in some part). Parts without words are left out.
  sᵢ = part words / Σ part words, vᵢ = fᵢ / f, DP = ½ Σ|vᵢ − sᵢ| (Gries 2008), DPnorm = DP / (1 − min sᵢ)
  (Lijffijt & Gries 2012); Juilland D = 1 − CV/√(n − 1), CV = population SD / mean of pᵢ = fᵢ / part words;
  part_range = parts with fᵢ > 0. Fewer than 2 parts: these values are null.

Cancellation: inside `with cancellable(event)` (the worker's job cancel flag) CWB tools and CQP are killed within
  about 0.2 s of the event being set, and loops over scans and hits check it every CHECK_EVERY items; both raise
  cwb.Cancelled.
"""

import contextlib
import contextvars
import math
import mmap
import struct
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import NamedTuple

from engine import cwb, query

TIMEOUT = 3600
MISSING = "_"
SIGNIFICANCE = ((10.827566, "***"), (6.634897, "**"), (3.841459, "*"))
Z95 = 1.959963984540054
SEGMENTS = 10
DISPERSION = {
    "part_range": "分布部分数",
    "part_range_pct": "分布部分 %",
    "dp": "DP",
    "dp_norm": "DPnorm",
    "juilland_d": "Juilland D",
}
NO_VALUE = "（无）"
CHECK_EVERY = 10_000
_CANCEL = contextvars.ContextVar("stats_cancel", default=None)


@contextlib.contextmanager
def cancellable(cancel):
    """Statistics computed inside the block stop with cwb.Cancelled once `cancel` (threading.Event) is set."""
    token = _CANCEL.set(cancel)
    try:
        yield
    finally:
        _CANCEL.reset(token)


def cancel_event():
    """The cancel event of the enclosing cancellable block (None outside one)."""
    return _CANCEL.get()


def _checked(items):
    """items, raising cwb.Cancelled (checked every CHECK_EVERY items) once the block's cancel event is set."""
    cancel = _CANCEL.get()
    if cancel is None:
        yield from items
        return
    for i, x in enumerate(items):
        if i % CHECK_EVERY == 0 and cancel.is_set():
            raise cwb.Cancelled("统计已取消")
        yield x


@dataclass
class Table:
    columns: list[dict]
    # {key, values, search_query[, bin_value | bin_index | search_collocate | order | hidden …]}
    rows: list[dict]
    row_count: int  # rows before the cut to top or antconc.ROW_LIMIT
    totals: dict


def _col(key, label, type="number"):
    return {"key": key, "label": label, "type": type}


def _rank(v):
    return round(v, 10)


class _Attr:
    """Values of a positional attribute by corpus position, None for "_", read from the CWB data files: <att>.corpus
    holds int32 big-endian lexicon ids (cwb-makeall leaves it uncompressed), <att>.lexicon.idx int32 big-endian byte
    offsets into <att>.lexicon (NUL-terminated strings). Use as a context manager."""

    def __init__(self, data: Path, att: str):
        self._paths = [
            data / f"{att}{ext}" for ext in (".corpus", ".lexicon.idx", ".lexicon")
        ]
        self._escaped = att in query.STORED
        self._cache = {}

    def __enter__(self):
        self._stack = contextlib.ExitStack()
        self._maps = []
        for path in self._paths:
            f = self._stack.enter_context(open(path, "rb"))
            m = mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ)
            self._maps.append(self._stack.enter_context(m))
        return self

    def __exit__(self, *exc):
        self._stack.close()

    def __call__(self, cpos: int) -> str | None:
        ids, idx, lex = self._maps
        i = struct.unpack_from(">i", ids, 4 * cpos)[0]
        if i not in self._cache:
            off = struct.unpack_from(">i", idx, 4 * i)[0]
            v = lex[off : lex.find(b"\0", off)].decode("utf-8")
            if v == MISSING:
                v = None
            self._cache[i] = query.restored(v) if v and self._escaped else v
        return self._cache[i]


def _row(key, values, search_query, **extra):
    return {"key": key, "values": values, "search_query": search_query, **extra}


def totals(seq) -> dict:
    return {"tokens": seq.tokens, "sentences": seq.sentences, "documents": seq.docs}


# ---------------------------------------------------------------- dispersion


def dispersion_measures(freqs: dict, sizes: dict) -> dict:
    """The DISPERSION values of one item; freqs {part: f}, sizes {part: words} (all parts, sizes > 0). Fewer than 2
    parts: all None; f = 0 in the parts: part_range 0 and the measures None."""
    n = len(sizes)
    if n < 2:
        return dict.fromkeys(DISPERSION)
    occ = {p: f for p, f in freqs.items() if f and p in sizes}
    f, total, r = sum(occ.values()), sum(sizes.values()), len(occ)
    out = {"part_range": r, "part_range_pct": r / n * 100}
    if not f:
        return {**dict.fromkeys(DISPERSION), **out}
    s = {p: sizes[p] / total for p in occ}
    dp = 0.5 * (sum(abs(occ[p] / f - s[p]) for p in occ) + 1 - sum(s.values()))
    out["dp"] = dp
    out["dp_norm"] = dp / (1 - min(sizes.values()) / total)
    rel = [occ[p] / sizes[p] for p in occ]
    mean = sum(rel) / n
    var = (sum((x - mean) ** 2 for x in rel) + (n - r) * mean**2) / n
    out["juilland_d"] = 1 - math.sqrt(var) / mean / math.sqrt(n - 1)
    return out


def segments(ranges, total, k=SEGMENTS) -> list[list[tuple[int, int]]]:
    """The scope's tokens in corpus order cut into k parts of ⌈i·total/k⌉ boundaries, as corpus ranges."""
    bounds = [-(-i * total // k) for i in range(k + 1)]
    out, offset = [[] for _ in range(k)], 0
    for a, b in ranges:
        n = b - a + 1
        for s in range(k):
            lo, hi = max(bounds[s], offset), min(bounds[s + 1], offset + n)
            if lo < hi:
                out[s].append((a + lo - offset, a + hi - 1 - offset))
        offset += n
    return out


def part_counts(items, parts: str, wanted, values: dict | None = None):
    """({part: words}, {item: {part: occurrences}}) of the wanted items of an engine.antconc.Items. values: {document
    id: value} of the field of field:<name>."""
    seq, counts = items.seq, {k: Counter() for k in wanted}
    sizes = Counter()
    if parts == "segments":
        for k, ranges in enumerate(segments(seq.ranges, seq.tokens)):
            sizes[k] = sum(b - a + 1 for a, b in ranges)
        found = items.segments()
    else:
        if parts == "document":
            part = {d: d for d, _, _ in seq.entries}
        elif parts.startswith("field:"):
            part = {d: str(v) for d, v in values.items() if v not in (None, "")}
        else:
            raise ValueError(f"未知部分划分：{parts}")
        for d, _, n in seq.entries:
            if d in part:
                sizes[part[d]] += n
        found = ((item, part[d], f) for item, d, f in items.documents() if d in part)
    for item, p, f in _checked(found):
        if item in counts:
            counts[item][p] += f
    return {p: n for p, n in sizes.items() if n}, counts


# ---------------------------------------------------------------- measures


def _ll2x2(o11, r1, c1, n):
    obs = (o11, r1 - o11, c1 - o11, n - r1 - c1 + o11)
    exp = (r1 * c1 / n, r1 * (n - c1) / n, (n - r1) * c1 / n, (n - r1) * (n - c1) / n)
    return 2 * sum(o * math.log(o / e) for o, e in zip(obs, exp) if o > 0)


def significance(ll):
    return next((mark for crit, mark in SIGNIFICANCE if ll >= crit), "")


def _number(s):
    try:
        return int(s)
    except ValueError:
        try:
            return float(s)
        except ValueError:
            return s


def _pct(x):
    return f"{x:g}"


def part_size(n, part):
    """Words whose zero-based document position falls in the selected bin."""
    if part is None:
        return n
    k, bins = part
    return -(-(k + 1) * n // bins) - -(-k * n // bins)


def position_label(k, bins):
    """Label of document-position part k of `bins`, e.g. 10–20%."""
    return f"{_pct(100 * k / bins)}–{_pct(100 * (k + 1) / bins)}%"


def plot_rate(hits, tokens):
    return hits / tokens * 1e6 if tokens else 0.0


def plot(seq, hits, query_text, titles):
    """Plot segments count from 1. The final word contributes to f but not to a segment."""
    counts = Counter()
    segments = defaultdict(lambda: [0] * 10)
    marks = defaultdict(set)
    for r in _checked(hits):
        doc = r.doc_id
        d = seq.number(doc)
        n = seq.entries[d][2]
        counts[doc] += 1
        if n:
            q = seq.word_index(r.match, r.matchend, d) + 1
            if q < n:
                segments[doc][q * 10 // n] += 1
            marks[doc].add((q - 1) * 200 // n)
    rows = []
    for doc, _, n in seq.entries:
        f = counts[doc]
        if not f:
            continue
        mu = f / 10
        sigma = math.sqrt(sum((x - mu) ** 2 for x in segments[doc]) / 10)
        values = {
            "document": titles[doc],
            "hits": f,
            "tokens": n,
            "per_million": round(f / n * 1e6, 3) if n else None,
            "dispersion": round(1 - sigma / mu / 3, 3) if n else None,
            "segments": segments[doc],
        }
        rows.append(_row(doc, values, query_text, plot=sorted(marks[doc])))
    rows.sort(
        key=lambda row: (
            row["values"]["dispersion"] is None,
            -(row["values"]["dispersion"] or 0),
        )
    )
    columns = [
        _col("document", "文档", "string"),
        _col("hits", "命中"),
        _col("tokens", "词数"),
        _col("per_million", "每百万词"),
        _col("dispersion", "离散度"),
    ]
    total = sum(counts.values())
    return Table(
        columns,
        rows,
        len(rows),
        {
            "tokens": seq.tokens,
            "documents": seq.docs,
            "hits": total,
            "per_million": plot_rate(total, seq.tokens),
            "documents_hit": len(rows),
        },
    )


def distribution(
    seq,
    hits,
    query_text: str,
    field="position",
    bins=10,
    values: dict | None = None,
    numeric=False,
) -> Table:
    """Hits, words and hits per million per bin; bins are relative document position or values of a metadata field:
    values {document id: value}, documents without one are left out. hits: the rows of a search of query_text in the
    sequence. A hit counts at its first word, a span without words
    at the word before it."""
    words, counts, labels, bin_values = Counter(), Counter(), {}, {}
    sizes = {d: n for d, _, n in seq.entries}
    if values is None and field == "position":
        if not 1 <= bins <= 100:
            raise ValueError("区间数须为 1 至 100")
        for n in sizes.values():
            for k in range(bins):
                words[k] += part_size(n, (k, bins))
        for r in _checked(hits or ()):
            at = seq.word_index(r.match, r.matchend, seq.number(r.doc_id))
            counts[at * bins // max(sizes[r.doc_id], 1)] += 1
        order = list(range(bins))
        for k in order:
            labels[k] = position_label(k, bins)
    else:
        doc_bin = {}
        for d, n in sizes.items():
            raw = (values or {}).get(d)
            if raw in (None, ""):
                continue
            k = doc_bin[d] = str(raw)
            bin_values[k] = _number(k) if numeric else raw
            labels[k] = str(bin_values[k])
            words[k] += n
        for r in _checked(hits or ()):
            if r.doc_id in doc_bin:
                counts[doc_bin[r.doc_id]] += 1
        order = sorted(
            bin_values,
            key=lambda k: (isinstance(bin_values[k], str), bin_values[k]),
        )
    rows = []
    for k in order:
        h = counts[k]
        per_million = h / words[k] * 1e6 if words[k] else 0.0
        row = {
            "bin": labels[k],
            "hits": h,
            "tokens": words[k],
            "per_million": per_million,
        }
        # the caller turns these into the row's search scope (a field value, or a document-position part)
        extra = (
            {"bin_index": k}
            if values is None and field == "position"
            else {"bin_value": bin_values[k]}
        )
        rows.append(_row(labels[k], row, query_text, **extra))
    columns = [
        _col("bin", "区间或字段值", "string"),
        _col("hits", "命中数"),
        _col("tokens", "词数"),
        _col("per_million", "每百万"),
    ]
    return Table(columns, rows, len(rows), {**totals(seq), "hits": len(hits)})


class Word(NamedTuple):
    """A word of a sentence of an index, None for a missing annotation."""

    form: str
    pos: str | None = None
    lemma: str | None = None
    head: int | None = None  # number of the word in the sentence, from 1; 0 = root
    deprel: str | None = None
    punct: bool = False  # punctuation stands between it and the word before it
    token: int = 0  # number of its token in the sentence, from 1; 0 = none


def sentences(seq, wanted: dict | None = None):
    """(document id, {number of a sentence from 0: its words}) of a sequence's documents in corpus order; wanted:
    {document id: the sentences to read}, None = all. Sentences without words are empty lists. Stops with
    cwb.Cancelled inside a cancelled block."""
    cancel = _CANCEL.get()
    names = ("word", "pos", "lemma", "head", "deprel", "punct")
    with seq.attributes(*names) as attributes:
        for d, (doc_id, first, _) in enumerate(seq.entries):
            if cancel is not None and cancel.is_set():
                raise cwb.Cancelled("统计已取消")
            if wanted is not None and doc_id not in wanted:
                continue
            begins, tokens = seq.sentence_words(d), seq.token_numbers(d)
            numbers = range(len(begins) - 1) if wanted is None else wanted[doc_id]
            found = {}
            for n in sorted(numbers):
                words = found[n] = []
                for k in range(begins[n], begins[n + 1]):
                    form, pos, lemma, head, dep, punct = (
                        at(first + k) for at in attributes
                    )
                    head = None if head is None else int(head)
                    words.append(
                        Word(form, pos, lemma, head, dep, punct == "1", tokens[k])
                    )
            yield doc_id, found


def relinked(sentence: list[Word], dependencies: dict) -> list[Word]:
    """The words of a sentence with other dependencies, {token number: (number of the head token or 0, deprel)}, carried
    over to the words as engine.words does: the head is the first word of the head token, and a dependency on a token
    without words is dropped."""
    first = {}
    for n, word in enumerate(sentence, 1):
        first.setdefault(word.token, n)
    out = []
    for word in sentence:
        head, deprel = dependencies.get(word.token, (None, None))
        if head and (head := first.get(head)) is None:
            deprel = None
        out.append(word._replace(head=head, deprel=deprel))
    return out


def documents(seq):
    """(document id, the words of each of its sentences) of a sequence's documents, see sentences()."""
    for doc_id, found in sentences(seq):
        yield doc_id, list(found.values())
