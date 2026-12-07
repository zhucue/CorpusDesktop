"""AntConc profile (contracts/p13.md §二, §4.1–4.3): the AntConc word sequence of a corpus, its index, and the
Word and Keyword tools computed on it. No database access.

Words (2.3)
  A word is a maximal run of Unicode letters (str.isalpha, i.e. \\p{L}); digits, punctuation, symbols, spaces and
  combining marks (\\p{M}) separate words. Types merge by str.lower(); the text is not Unicode-normalised. The
  text a document's words come from (word_source):
    conllu  CoNLL-U imports: the FORM of each word-level token. A FORM that is not the text at the token's span
            (multiword-token parts, e.g. à + le of "au") gives its words the token's whole span.
    tokens  automatically segmented Chinese and Japanese: the text inside each platform token, so word breaks
            follow the platform segmentation.
    text    everything else: the document text.

Index (2.3)
  A second CWB corpus next to the platform index: registry/<key>_ac → <key>_ac/<version>/ with
    data/         cwb-encode output: positional attributes word (as written) and lower, structural doc (id)
    docs.json     [document id, first corpus position, words] of every document, also those without words
    offsets.bin   int32 (start, end) code points per corpus position, relative to the document text
                  (multiword-token parts share their token's span); switched in with the version directory
    info.json     {format, version, tokens, documents}
  version = sha256 of the word sequence (document ids, forms, offsets), 16 hex digits. It is independent of the
  platform index version: building or backfilling the word sequence leaves the platform index as it is. CWB
  normalizes UTF-8 values to NFC; values NFC would change (CJK compatibility ideographs, decomposed Hangul) are
  stored escaped (ESCAPE), so every count stays that of the text as stored.

Word tool (4.2), over the documents of a scope
  freq = occurrences of a type, range = documents with it, N = words in the scope, NormFreq = freq / N × 10⁶,
  NormRange = range / documents in the scope. types = all lower-cased types of the scope; ttr = types / N
  (None when N = 0). Rows: freq ≥ min_freq and range ≥ min_range, sorted by freq desc then type code points;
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
    dice = 2·O11 / (R1 + C1); log_ratio = log2((O11/R1) / (O21/R2)), O21 = 0 counted as 0.5
  Rows sort by the likelihood desc, then type code points; rank = row number.

Stop words (5.2): rows whose lower-cased type is in the list get hidden = true; ranks, totals, m and the
statistics stay as they are. Results keep at most ROW_LIMIT rows in display order (4.1); totals.rows_total counts
all rows, totals.truncated marks a cut and totals.truncated_at holds the sort key of the last kept row.
"""

import hashlib
import json
import math
import re
import shutil
import tempfile
import unicodedata
from array import array
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from statistics import NormalDist

from engine import cwb, stats
from engine.model import Document

FORMAT = "antconc-words/2"
# CWB normalizes UTF-8 values to NFC, which would merge words that differ only there (U+F98E 年 and U+5E74 年 are
# two AntConc types). A value that NFC changes is stored as its code points after this mark, which no word holds.
ESCAPE = "#"
SUFFIX = "_ac"
ROW_LIMIT = 200_000
SOURCES = ("conllu", "tokens", "text")
SEGMENTED = ("zh", "ja")  # automatic segmentation: words inside platform tokens
LIKELIHOODS = ("ll4", "ll2")
EFFECTS = ("dice", "log_ratio")
ALPHAS = {"p05": 0.05, "p01": 0.01, "p001": 0.001, "p0001": 0.0001}
THRESHOLDS = ("all", *ALPHAS, *(f"{k}_bonf" for k in ALPHAS))
LIKELIHOOD_LABELS = {"ll4": "似然值（四项式）", "ll2": "似然值（二项式）"}
EFFECT_LABELS = {"dice": "效应量（Dice）", "log_ratio": "效应量（Log Ratio）"}

# letters, plus the other alphanumerics (², Ⅳ) that are split off below; marks, digits and "_" are \W or excluded
_CANDIDATE = re.compile(r"[^\W\d_]+")


class NotBuilt(RuntimeError):
    """The corpus has no AntConc index yet."""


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


@dataclass
class Info:
    version: str
    tokens: int
    documents: int


def _stored(value: str) -> str:
    """Index value of a word or its lower case: as is, or escaped when NFC would change it (ESCAPE)."""
    if unicodedata.is_normalized("NFC", value):
        return cwb._xml(value)
    return ESCAPE + ".".join(f"{ord(c):x}" for c in value)


def _read(value: str) -> str:
    if value.startswith(ESCAPE):
        return "".join(chr(int(h, 16)) for h in value[1:].split("."))
    return value


def index_key(corpus_key: str) -> str:
    return cwb._key(corpus_key) + SUFFIX


class Builder:
    """Writes the AntConc index of a corpus document by document; finish() switches the registry to it and
    removes older versions. Use build() unless the documents arrive inside another loop."""

    def __init__(self, index_dir: Path, corpus_key: str):
        self.index_dir = Path(index_dir)
        self.key = index_key(corpus_key)
        self.root = self.index_dir / self.key
        self.root.mkdir(parents=True, exist_ok=True)
        self.tmp = Path(tempfile.mkdtemp(prefix=".build-", dir=self.root))
        # open across add() calls; closed by encode() or abort()
        self._vrt = open(self.tmp / "corpus.vrt", "w", encoding="utf-8", newline="\n")  # noqa: SIM115
        self._offsets = open(self.tmp / "offsets.bin", "wb")  # noqa: SIM115
        self.docs: list[list] = []
        self.tokens = 0
        self._digest = hashlib.sha256(f"{FORMAT}\n".encode())

    def add(self, doc_id, items: list[tuple[str, int, int]]) -> None:
        doc_id = str(doc_id)
        self.docs.append([doc_id, self.tokens, len(items)])
        self._digest.update(f"\x1d{doc_id}\x1e".encode())
        if not items:
            return
        self._digest.update(
            "\x1e".join(f"{f}\x1f{a}\x1f{b}" for f, a, b in items).encode()
        )
        lines = [f'<doc id="{cwb._xml(doc_id)}">']
        lines += [f"{_stored(f)}\t{_stored(f.lower())}" for f, _, _ in items]
        lines.append("</doc>\n")
        self._vrt.write("\n".join(lines))
        self._offsets.write(array("i", [x for _, a, b in items for x in (a, b)]))
        self.tokens += len(items)

    def encode(self) -> Info:
        """Encode the words added so far (cwb-encode, cwb-makeall) without touching the registry."""
        self._vrt.close()
        self._offsets.close()
        self.info = Info(self._digest.hexdigest()[:16], self.tokens, len(self.docs))
        (self.tmp / "docs.json").write_text(json.dumps(self.docs), encoding="utf-8")
        if self.tokens:
            (self.tmp / "data").mkdir()
            (self.tmp / "reg").mkdir()
            args = ["-f", str(self.tmp / "corpus.vrt"), "-d", str(self.tmp / "data")]
            args += ["-R", str(self.tmp / "reg" / self.key), "-c", "utf8", "-x", "-s"]
            args += ["-P", "lower", "-S", "doc:0+id"]
            cwb._run(["cwb-encode", *args])
            cwb._run(
                ["cwb-makeall", "-r", str(self.tmp / "reg"), "-V", self.key.upper()]
            )
        (self.tmp / "corpus.vrt").unlink()
        (self.tmp / "info.json").write_text(
            json.dumps({"format": FORMAT, **self.info.__dict__}), encoding="utf-8"
        )
        return self.info

    def switch(self) -> Info:
        """Point the registry at the encoded index and remove older versions."""
        final = self.root / self.info.version
        if final.exists():  # the same word sequence is built already
            shutil.rmtree(self.tmp)
        else:
            self.tmp.rename(final)
        cwb._write_registry(self.index_dir, self.key, final)
        for p in self.root.iterdir():
            if p != final and not p.name.startswith(".build-"):
                shutil.rmtree(p, ignore_errors=True)
        return self.info

    def finish(self) -> Info:
        self.encode()
        return self.switch()

    def abort(self) -> None:
        for f in (self._vrt, self._offsets):
            f.close()
        shutil.rmtree(self.tmp, ignore_errors=True)


def build(index_dir: Path, corpus_key: str, documents) -> Info:
    """documents: (document id, [(form, start, end)]) in corpus order."""
    builder = Builder(index_dir, corpus_key)
    try:
        for doc_id, items in documents:
            builder.add(doc_id, items)
        return builder.finish()
    except BaseException:
        builder.abort()
        raise


def current(index_dir: Path, corpus_key: str) -> dict | None:
    """{format, version, tokens, documents} of the AntConc index the registry points at; None when there is
    none."""
    try:
        home = cwb._home(Path(index_dir), index_key(corpus_key))
        return json.loads((home / "info.json").read_text(encoding="utf-8"))
    except (ValueError, FileNotFoundError):
        return None


# ---------------------------------------------------------------- word lists


@dataclass
class WordList:
    """Lower-cased types of a scope: types {type: [freq, range]}, tokens (N), docs (documents in the scope),
    forms {type: Counter{spelling: freq}} (None for an imported word list such as BE06), version of the source."""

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
        c = (self.forms or {}).get(key)
        if not c:
            return key
        top = max(c.values())
        best = [w for w, n in c.items() if n == top]
        return best[0] if len(best) == 1 else key


def _scan(index_dir: Path, key: str, ranges, keys) -> list[list[str]]:
    out = cwb._run(
        ["cwb-scan-corpus", "-q", "-r", str(Path(index_dir) / "registry")]
        + ["-R", "/dev/stdin", key.upper(), *keys],
        input="".join(f"{a}\t{b}\n" for a, b in ranges),
        cancel=stats.cancel_event(),
    )
    return [line.split("\t") for line in stats._checked(out.split("\n")) if line]


def word_list(index_dir: Path, corpus_key: str, doc_ids=None) -> WordList:
    """Word list of the given documents (None: all) from the AntConc index. Documents the index does not hold
    (imported after the last build, or deleted) are left out of every count, docs included. Raises NotBuilt."""
    key = index_key(corpus_key)
    try:
        home = cwb._home(Path(index_dir), key)
        info = json.loads((home / "info.json").read_text(encoding="utf-8"))
        docs = json.loads((home / "docs.json").read_text(encoding="utf-8"))
    except (ValueError, FileNotFoundError):
        raise NotBuilt(key) from None
    if doc_ids is not None:
        want = {str(d) for d in doc_ids}
        docs = [d for d in docs if d[0] in want]
    ranges = [(first, first + n - 1) for _, first, n in docs if n]
    types, forms = {}, {}
    if ranges:
        for f, k, _ in _scan(index_dir, key, ranges, ["lower", "doc_id"]):
            k = _read(k)
            t = types.get(k)
            if t is None:
                t = types[k] = [0, 0]
            t[0] += int(f)
            t[1] += 1
        for f, form in _scan(index_dir, key, ranges, ["word"]):
            form = _read(form)
            forms.setdefault(form.lower(), Counter())[form] += int(f)
    tokens = sum(n for _, _, n in docs)
    return WordList(types, tokens, len(docs), forms, info.get("version"))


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


def effect_size(o11, o21, r1, r2, kind="dice") -> float:
    if kind == "dice":
        return 2 * o11 / (r1 + o11 + o21)
    if kind == "log_ratio":
        return math.log2((o11 / r1) / ((o21 or 0.5) / r2))
    raise ValueError(f"未知效应量：{kind}")


# ---------------------------------------------------------------- tools


def _col(key, label, type="number"):
    return {"key": key, "label": label, "type": type}


def _row(key, values, order, hidden):
    return {
        "key": key,
        "values": values,
        "search_query": key,
        "search_profile": "antconc",
        "order": order,
        "hidden": hidden,
    }


def _cut(totals, count, last_key):
    totals["truncated"] = count > ROW_LIMIT
    if totals["truncated"]:
        totals["truncated_at"] = last_key


def frequency(wl: WordList, min_freq=1, min_range=1, stopwords=None) -> stats.Table:
    """Word tool rows (module docstring)."""
    types = wl.types
    keys = [k for k, (f, r) in types.items() if f >= min_freq and r >= min_range]
    keys.sort(key=lambda k: (-types[k][0], k))
    stop = set(stopwords or ())
    rows, hidden, rank, prev = [], 0, 0, None
    for i, k in stats._checked(enumerate(keys)):
        f, r = types[k]
        if f != prev:
            rank, prev = i + 1, f
        is_hidden = k in stop
        hidden += is_hidden
        if i < ROW_LIMIT:
            values = {
                "rank": rank,
                "item": wl.shown(k),
                "freq": f,
                "range": r,
                "per_million": f / wl.tokens * 1e6,
                "norm_range": r / wl.docs,
            }
            rows.append(_row(k, values, i + 1, is_hidden))
    totals = {
        "tokens": wl.tokens,
        "types": len(types),
        "ttr": len(types) / wl.tokens if wl.tokens else None,
        "docs": wl.docs,
        "rows_total": len(keys),
        "hidden": hidden,
        "rows_visible": len(keys) - hidden,
    }
    last = keys[ROW_LIMIT - 1] if len(keys) > ROW_LIMIT else None
    _cut(totals, len(keys), last and {"freq": types[last][0], "key": last})
    columns = [
        _col("rank", "名次"),
        _col("item", "词", "string"),
        _col("freq", "频次"),
        _col("range", "文档数"),
        _col("per_million", "每百万"),
        _col("norm_range", "NormRange"),
    ]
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
) -> stats.Table:
    """Keyword tool rows (module docstring). Raises EmptyWords when a side has no words."""
    if likelihood not in LIKELIHOODS:
        raise ValueError(f"未知似然公式：{likelihood}")
    if effect not in EFFECTS:
        raise ValueError(f"未知效应量：{effect}")
    if not target.tokens:
        raise EmptyWords("target")
    if not reference.tokens:
        raise EmptyWords("reference")
    r1, r2 = target.tokens, reference.tokens
    ref = {
        k: v
        for k, v in reference.types.items()
        if v[0] >= min_freq and v[1] >= min_range
    }
    candidates = []
    for k, (a, ra) in stats._checked(target.types.items()):
        if a < min_freq or ra < min_range:
            continue
        b, rb = ref.get(k, (0, 0))
        side = a * r2 - b * r1  # sign of O11/R1 − O21/R2, exact
        if (side < 0) if show_negative else (side > 0):
            candidates.append((k, a, ra, b, rb))
    m = len(candidates)
    crit = critical(threshold, m)
    kept = []
    for k, a, ra, b, rb in stats._checked(candidates):
        ll = log_likelihood(a, b, r1, r2, likelihood)
        if crit is None or ll >= crit:
            kept.append((ll, k, a, ra, b, rb))
    kept.sort(key=lambda x: (-x[0], x[1]))
    stop = set(stopwords or ())
    rows, hidden = [], 0
    for i, (ll, k, a, ra, b, rb) in enumerate(kept):
        is_hidden = k in stop
        hidden += is_hidden
        if i >= ROW_LIMIT:
            continue
        values = {
            "rank": i + 1,
            "word": target.shown(k),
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
        rows.append(_row(k, values, i + 1, is_hidden))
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
        _col("word", "词", "string"),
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
    return stats.Table(columns, rows, len(kept), totals)
