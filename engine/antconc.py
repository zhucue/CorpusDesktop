"""AntConc profile (contracts/p13.md §二, §4.1–4.7): the AntConc word sequence of a corpus, its index, and the
Word, Keyword, N-Gram, Collocate and Hit Breakdown tools computed on it. No database access.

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

import contextlib
import hashlib
import json
import math
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import unicodedata
import zlib
from array import array
from bisect import bisect_right
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from statistics import NormalDist

from engine import cwb, stats
from engine.model import Document
from engine.query import antconc as antconc_query

FORMAT = "antconc-words/2"
# CWB normalizes UTF-8 values to NFC, which would merge words that differ only there (U+F98E 年 and U+5E74 年 are
# two AntConc types). A value that NFC changes is stored as its code points after this mark, which no word holds.
ESCAPE = "#"
SUFFIX = "_ac"
ROW_LIMIT = 200_000
SCAN_BATCH_TOKENS = 500_000
NGRAM_SPILL_TYPES = 250_000
NGRAM_BUCKETS = 64
SCAN_CMD: tuple[str, ...] = ("cwb-scan-corpus",)
INDEX_UPDATING_MESSAGE = "语料索引正在更新，请稍后重试"
SOURCES = ("conllu", "tokens", "text")
SEGMENTED = ("zh", "ja")  # automatic segmentation: words inside platform tokens
LIKELIHOODS = ("ll4", "ll2")
EFFECTS = ("dice", "log_ratio")
COLLOCATION_EFFECTS = ("mi", "t", "dice", "logdice")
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
)
BREAKDOWN_BY = ("word", "left1", "right1")
ALPHAS = {"p05": 0.05, "p01": 0.01, "p001": 0.001, "p0001": 0.0001}
THRESHOLDS = ("all", *ALPHAS, *(f"{k}_bonf" for k in ALPHAS))
LIKELIHOOD_LABELS = {"ll4": "似然值（四项式）", "ll2": "似然值（二项式）"}
EFFECT_LABELS = {"dice": "效应量（Dice）", "log_ratio": "效应量（Log Ratio）"}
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
}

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
        _ensure_version_reg(final, self.key)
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
        return _shown_spelling(key, (self.forms or {}).get(key))


def _shown_spelling(key: str, counts: Counter | None) -> str:
    if not counts:
        return key
    top = max(counts.values())
    best = [w for w, n in counts.items() if n == top]
    return best[0] if len(best) == 1 else key


def _ensure_version_reg(home: Path, key: str) -> Path:
    """Self-contained CWB registry inside `home / 'reg'` pointing directly at `home / 'data'`."""
    reg = home / "reg"
    reg.mkdir(exist_ok=True)
    dest = reg / key
    want = cwb._reg_text(dest, home)
    try:
        have = dest.read_text(encoding="utf-8") if dest.exists() else None
    except FileNotFoundError:
        have = None
    if have != want:
        tmp = reg / f".{key}.tmp"
        tmp.write_text(want, encoding="utf-8")
        os.replace(tmp, dest)
    return reg


def _safe_home(index_dir: Path, key: str) -> Path | None:
    try:
        return cwb._home(index_dir, key)
    except ValueError:
        return None


def _verify_home(index_dir: Path, key: str, home: Path) -> None:
    if not (home / "info.json").is_file() or _safe_home(index_dir, key) != home:
        raise IndexChanged(key)


def _open_version(index_dir: Path, key: str) -> tuple[Path, Path, dict, list]:
    try:
        home = cwb._home(index_dir, key)
        info = json.loads((home / "info.json").read_text(encoding="utf-8"))
        docs = json.loads((home / "docs.json").read_text(encoding="utf-8"))
        reg_dir = _ensure_version_reg(home, key)
        _verify_home(index_dir, key, home)
        return home, reg_dir, info, docs
    except ValueError:
        raise NotBuilt(key) from None
    except (FileNotFoundError, OSError):
        if _safe_home(index_dir, key) is None:
            raise NotBuilt(key) from None
        raise IndexChanged(key) from None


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
    within_doc: bool = False,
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
    if within_doc:
        args += ["-w", "doc"]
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


def _read_word_list_once(index_dir: Path, key: str, doc_ids) -> WordList:
    home, reg_dir, info, docs = _open_version(index_dir, key)
    if doc_ids is not None:
        want = {str(d) for d in doc_ids}
        docs = [d for d in docs if d[0] in want]
    ranges = [(first, first + n - 1) for _, first, n in docs if n]
    types: dict[str, list[int]] = {}
    forms: dict[str, Counter] = {}
    for batch in _batch_ranges(ranges):
        for f, k, _ in _iter_scan(
            reg_dir, key, batch, ["lower", "doc_id"], index_dir=index_dir, home=home
        ):
            k = _read(k)
            t = types.get(k)
            if t is None:
                t = types[k] = [0, 0]
            t[0] += int(f)
            t[1] += 1
    for batch in _batch_ranges(ranges):
        for f, form in _iter_scan(
            reg_dir, key, batch, ["word"], index_dir=index_dir, home=home
        ):
            form = _read(form)
            forms.setdefault(form.lower(), Counter())[form] += int(f)
    _verify_home(index_dir, key, home)
    tokens = sum(n for _, _, n in docs)
    return WordList(types, tokens, len(docs), forms, info.get("version"))


def word_list(index_dir: Path, corpus_key: str, doc_ids=None) -> WordList:
    """Word list of the given documents (None: all) from one AntConc index version. Raises IndexChanged if a new
    version is published mid-read."""
    return _read_word_list_once(Path(index_dir), index_key(corpus_key), doc_ids)


class WordSequence:
    """Per-document AntConc word sequence of a scope, backed either by in-memory words (from_words) or by the
    built CWB AntConc index (word_sequence)."""

    version: str | None = None
    tokens: int = 0
    docs: int = 0

    @classmethod
    def from_words(cls, documents, version: str | None = None) -> "MemoryWordSequence":
        items = documents.items() if isinstance(documents, dict) else documents
        return MemoryWordSequence([(str(d), list(ws)) for d, ws in items], version)

    def word_list(self) -> WordList:
        raise NotImplementedError

    def ngram_tokens_count(self, n: int) -> int:
        raise NotImplementedError

    def iter_ngram_doc_counts(self, n: int):
        raise NotImplementedError

    def collect_ngram_forms(self, n: int, wanted: set[str]) -> dict[str, Counter]:
        raise NotImplementedError

    def word_freqs_and_forms(self, wanted: set[str]) -> tuple[dict[str, int], dict[str, Counter]]:
        raise NotImplementedError

    def window_counts(
        self, query: antconc_query.AntConcQuery, window_left: int, window_right: int
    ) -> tuple[int, Counter, Counter, Counter]:
        raise NotImplementedError

    def breakdown_counts(
        self,
        query: antconc_query.AntConcQuery,
        kind: str,
        doc_meta: dict | None = None,
        field: str | None = None,
    ) -> tuple[int, Counter, Counter, dict]:
        raise NotImplementedError


class MemoryWordSequence(WordSequence):
    def __init__(self, documents: list[tuple[str, list[str]]], version: str | None = None):
        self.documents = documents
        self.version = version
        self.docs = len(documents)
        self.tokens = sum(len(ws) for _, ws in documents)
        self._wl: WordList | None = None

    def word_list(self) -> WordList:
        if self._wl is None:
            self._wl = WordList.from_words(self.documents, self.version)
        return self._wl

    def ngram_tokens_count(self, n: int) -> int:
        return sum(max(0, len(ws) - n + 1) for _, ws in self.documents)

    def iter_ngram_doc_counts(self, n: int):
        for _, ws in stats._checked(self.documents):
            m = len(ws)
            if m < n:
                continue
            lowers = [w.lower() for w in ws]
            doc_counts = Counter(" ".join(lowers[i : i + n]) for i in range(m - n + 1))
            yield from doc_counts.items()

    def collect_ngram_forms(self, n: int, wanted: set[str]) -> dict[str, Counter]:
        forms: dict[str, Counter] = {}
        if not wanted:
            return forms
        for _, ws in stats._checked(self.documents):
            m = len(ws)
            if m < n:
                continue
            lowers = [w.lower() for w in ws]
            for i in range(m - n + 1):
                k = " ".join(lowers[i : i + n])
                if k in wanted:
                    sp = " ".join(ws[i : i + n])
                    c = forms.get(k)
                    if c is None:
                        c = forms[k] = Counter()
                    c[sp] += 1
        return forms

    def word_freqs_and_forms(self, wanted: set[str]) -> tuple[dict[str, int], dict[str, Counter]]:
        if not wanted:
            return {}, {}
        if self._wl is not None:
            freqs = {k: self._wl.types[k][0] for k in wanted if k in self._wl.types}
            forms = {
                k: self._wl.forms[k]
                for k in wanted
                if self._wl.forms and k in self._wl.forms
            }
            return freqs, forms
        freqs: dict[str, int] = Counter()
        forms: dict[str, Counter] = {}
        for _, ws in stats._checked(self.documents):
            for w in ws:
                k = w.lower()
                if k in wanted:
                    freqs[k] += 1
                    c = forms.get(k)
                    if c is None:
                        c = forms[k] = Counter()
                    c[w] += 1
        return freqs, forms

    def window_counts(
        self, query: antconc_query.AntConcQuery, window_left: int, window_right: int
    ) -> tuple[int, Counter, Counter, Counter]:
        node_hits = 0
        freq_l: Counter = Counter()
        freq_r: Counter = Counter()
        cooc_range: Counter = Counter()
        seen: set[str] = set()
        for _, ws in stats._checked(self.documents):
            if not ws:
                continue
            lowers = [w.lower() for w in ws]
            hits = query.match_words(lowers)
            if not hits:
                continue
            node_hits += len(hits)
            m = len(lowers)
            seen.clear()
            for a, b in hits:
                if window_left:
                    for p in range(max(0, a - window_left), a):
                        w = lowers[p]
                        freq_l[w] += 1
                        seen.add(w)
                if window_right:
                    for p in range(b + 1, min(m, b + 1 + window_right)):
                        w = lowers[p]
                        freq_r[w] += 1
                        seen.add(w)
            for w in seen:
                cooc_range[w] += 1
        seen.clear()
        return node_hits, freq_l, freq_r, cooc_range

    def breakdown_counts(
        self,
        query: antconc_query.AntConcQuery,
        kind: str,
        doc_meta: dict | None = None,
        field: str | None = None,
    ) -> tuple[int, Counter, Counter, dict]:
        total_hits = 0
        freq: Counter = Counter()
        doc_range: Counter = Counter()
        raw_meta: dict = {}
        seen: set[str] = set()
        for doc_id, ws in stats._checked(self.documents):
            if not ws:
                continue
            lowers = [w.lower() for w in ws]
            hits = query.match_words(lowers)
            if not hits:
                continue
            total_hits += len(hits)
            m = len(lowers)
            if kind == "meta":
                k, raw = _meta_item(doc_meta, doc_id, field)
                if k is not None:
                    raw_meta[k] = raw
                freq[k] += len(hits)
                doc_range[k] += 1
                continue
            seen.clear()
            for a, b in hits:
                if kind == "word":
                    k = " ".join(lowers[a : b + 1])
                elif kind == "left1":
                    if a == 0:
                        continue
                    k = lowers[a - 1]
                else:
                    if b >= m - 1:
                        continue
                    k = lowers[b + 1]
                freq[k] += 1
                if k not in seen:
                    seen.add(k)
                    doc_range[k] += 1
        seen.clear()
        return total_hits, freq, doc_range, raw_meta


class CwbWordSequence(WordSequence):
    def __init__(
        self,
        index_dir: Path,
        key: str,
        home: Path,
        reg_dir: Path,
        doc_entries: list[list],
        doc_ids: set[str] | None,
        version: str | None,
    ):
        self.index_dir = Path(index_dir)
        self.key = key
        self._doc_ids = doc_ids
        self._bind(home, reg_dir, doc_entries, version)

    def _bind(
        self,
        home: Path,
        reg_dir: Path,
        doc_entries: list[list],
        version: str | None,
    ) -> None:
        self.home = home
        self.reg_dir = reg_dir
        self.doc_entries = doc_entries  # [[doc_id, first, count], ...] in corpus order
        self.filtered = self._doc_ids is not None
        self.version = version
        self.docs = len(doc_entries)
        self.tokens = sum(cnt for _, _, cnt in doc_entries)
        self.ranges = [(first, first + cnt - 1) for _, first, cnt in doc_entries if cnt]
        self._nonempty = [(d, first, cnt) for d, first, cnt in doc_entries if cnt]
        self._starts = [first for _, first, _ in self._nonempty]
        self._wl: WordList | None = None

    def verify_unchanged(self) -> None:
        _verify_home(self.index_dir, self.key, self.home)

    def word_list(self) -> WordList:
        if self._wl is None:
            types: dict[str, list[int]] = {}
            forms: dict[str, Counter] = {}
            for batch in _batch_ranges(self.ranges):
                for f, k, _ in _iter_scan(
                    self.reg_dir,
                    self.key,
                    batch,
                    ["lower", "doc_id"],
                    index_dir=self.index_dir,
                    home=self.home,
                ):
                    k = _read(k)
                    t = types.get(k)
                    if t is None:
                        t = types[k] = [0, 0]
                    t[0] += int(f)
                    t[1] += 1
            for batch in _batch_ranges(self.ranges):
                for f, form in _iter_scan(
                    self.reg_dir,
                    self.key,
                    batch,
                    ["word"],
                    index_dir=self.index_dir,
                    home=self.home,
                ):
                    form = _read(form)
                    forms.setdefault(form.lower(), Counter())[form] += int(f)
            self.verify_unchanged()
            self._wl = WordList(types, self.tokens, self.docs, forms, self.version)
        return self._wl

    def word_freqs_and_forms(self, wanted: set[str]) -> tuple[dict[str, int], dict[str, Counter]]:
        freqs: dict[str, int] = Counter()
        forms: dict[str, Counter] = {}
        if not wanted or not self.ranges:
            return freqs, forms
        for batch in _batch_ranges(self.ranges):
            for f_str, raw_form in _iter_scan(
                self.reg_dir,
                self.key,
                batch,
                ["word"],
                index_dir=self.index_dir,
                home=self.home,
            ):
                form = _read(raw_form)
                k = form.lower()
                if k in wanted:
                    f = int(f_str)
                    freqs[k] += f
                    c = forms.get(k)
                    if c is None:
                        c = forms[k] = Counter()
                    c[form] += f
        return freqs, forms

    def _escaped_lower(self) -> list[tuple[str, str]]:
        lex_path = self.home / "data" / "lower.lexicon"
        try:
            raw_bytes = lex_path.read_bytes()
        except (FileNotFoundError, OSError):
            self.verify_unchanged()
            return []
        out: list[tuple[str, str]] = []
        for raw in raw_bytes.split(b"\0"):
            if raw.startswith(b"#"):
                s = raw.decode("utf-8")
                out.append((_read(s), s))
        return out

    def _iter_hits(self, query: antconc_query.AntConcQuery):
        """Stream (match, matchend) corpus positions in ascending order directly from CQP stdout."""
        if not self.ranges:
            return
        cqp_expr = query.compile_cqp(self._escaped_lower())
        cmds = [
            f"A = {cqp_expr} within doc;",
            ".EOL.;",
            "tabulate A match, matchend;",
            ".EOL.;",
        ]
        rng_path: Path | None = None
        if self.filtered:
            with tempfile.NamedTemporaryFile(
                "w", encoding="utf-8", newline="\n", suffix=".rng", delete=False
            ) as f:
                f.write(f"{len(self.ranges)}\n")
                for a, b in self.ranges:
                    f.write(f"{a}\t{b}\n")
                rng_path = Path(f.name)
            full_cmds = [f'undump Sub < "{rng_path}";', "Sub;", *cmds]
        else:
            full_cmds = cmds
        try:
            in_hits = False
            for fields in cwb._cqp_lines(
                self.index_dir,
                self.key,
                full_cmds,
                stats.TIMEOUT,
                stats.cancel_event(),
                reg_dir=self.reg_dir,
            ):
                if fields is None:
                    in_hits = not in_hits
                elif in_hits:
                    yield int(fields[0]), int(fields[1])
        except (FileNotFoundError, OSError, cwb.CQPError):
            self.verify_unchanged()
            raise
        finally:
            if rng_path is not None:
                rng_path.unlink(missing_ok=True)

    def ngram_tokens_count(self, n: int) -> int:
        return sum(max(0, cnt - n + 1) for _, _, cnt in self.doc_entries)

    def iter_ngram_doc_counts(self, n: int):
        ranges = [(first, first + cnt - 1) for _, first, cnt in self.doc_entries if cnt >= n]
        if not ranges:
            return
        lower_keys = ["lower" if i == 0 else f"lower+{i}" for i in range(n)]
        for batch in _batch_ranges(ranges):
            for row in _iter_scan(
                self.reg_dir,
                self.key,
                batch,
                [*lower_keys, "doc_id"],
                within_doc=True,
                index_dir=self.index_dir,
                home=self.home,
            ):
                yield " ".join(_read(v) for v in row[1 : 1 + n]), int(row[0])

    def collect_ngram_forms(self, n: int, wanted: set[str]) -> dict[str, Counter]:
        forms: dict[str, Counter] = {}
        if not wanted:
            return forms
        ranges = [(first, first + cnt - 1) for _, first, cnt in self.doc_entries if cnt >= n]
        if not ranges:
            return forms
        word_keys = ["word" if i == 0 else f"word+{i}" for i in range(n)]
        for batch in _batch_ranges(ranges):
            for row in _iter_scan(
                self.reg_dir,
                self.key,
                batch,
                word_keys,
                within_doc=True,
                index_dir=self.index_dir,
                home=self.home,
            ):
                sp = " ".join(_read(v) for v in row[1 : 1 + n])
                k = sp.lower()
                if k in wanted:
                    c = forms.get(k)
                    if c is None:
                        c = forms[k] = Counter()
                    c[sp] += int(row[0])
        return forms

    @contextlib.contextmanager
    def _open_lower_attr(self):
        try:
            with stats._Attr(self.home / "data", "lower") as att:
                yield att
        except (FileNotFoundError, OSError):
            self.verify_unchanged()
            raise

    def window_counts(
        self, query: antconc_query.AntConcQuery, window_left: int, window_right: int
    ) -> tuple[int, Counter, Counter, Counter]:
        freq_l: Counter = Counter()
        freq_r: Counter = Counter()
        cooc_range: Counter = Counter()
        if not self.ranges:
            return 0, freq_l, freq_r, cooc_range
        node_hits = 0
        seen_in_doc: set[str] = set()
        cur_idx = -1
        cur_first = -1
        cur_end = -1
        with self._open_lower_attr() as att:
            decoded: dict[str, str] = {}

            def at(pos: int) -> str:
                raw = att(pos)
                val = decoded.get(raw)
                if val is None:
                    val = decoded[raw] = _read(raw)
                return val

            for m, me in self._iter_hits(query):
                node_hits += 1
                if not (cur_first <= m <= cur_end):
                    idx = bisect_right(self._starts, m) - 1
                    if idx != cur_idx:
                        seen_in_doc.clear()
                        cur_idx = idx
                        _, cur_first, cnt = self._nonempty[idx]
                        cur_end = cur_first + cnt - 1
                if window_left:
                    for p in range(max(cur_first, m - window_left), m):
                        w = at(p)
                        freq_l[w] += 1
                        if w not in seen_in_doc:
                            seen_in_doc.add(w)
                            cooc_range[w] += 1
                if window_right:
                    for p in range(me + 1, min(cur_end + 1, me + 1 + window_right)):
                        w = at(p)
                        freq_r[w] += 1
                        if w not in seen_in_doc:
                            seen_in_doc.add(w)
                            cooc_range[w] += 1
        seen_in_doc.clear()
        return node_hits, freq_l, freq_r, cooc_range

    def breakdown_counts(
        self,
        query: antconc_query.AntConcQuery,
        kind: str,
        doc_meta: dict | None = None,
        field: str | None = None,
    ) -> tuple[int, Counter, Counter, dict]:
        freq: Counter = Counter()
        doc_range: Counter = Counter()
        raw_meta: dict = {}
        if not self.ranges:
            return 0, freq, doc_range, raw_meta
        total_hits = 0
        seen_in_doc: set[str | None] = set()
        cur_idx = -1
        cur_doc_id = ""
        cur_first = -1
        cur_end = -1
        if kind == "meta":
            for m, _ in self._iter_hits(query):
                total_hits += 1
                if not (cur_first <= m <= cur_end):
                    idx = bisect_right(self._starts, m) - 1
                    if idx != cur_idx:
                        seen_in_doc.clear()
                        cur_idx = idx
                        cur_doc_id, cur_first, cnt = self._nonempty[idx]
                        cur_end = cur_first + cnt - 1
                k, raw = _meta_item(doc_meta, cur_doc_id, field)
                if k is not None:
                    raw_meta[k] = raw
                freq[k] += 1
                if k not in seen_in_doc:
                    seen_in_doc.add(k)
                    doc_range[k] += 1
            seen_in_doc.clear()
            return total_hits, freq, doc_range, raw_meta
        with self._open_lower_attr() as att:
            decoded: dict[str, str] = {}

            def at(pos: int) -> str:
                raw = att(pos)
                val = decoded.get(raw)
                if val is None:
                    val = decoded[raw] = _read(raw)
                return val

            for m, me in self._iter_hits(query):
                total_hits += 1
                if not (cur_first <= m <= cur_end):
                    idx = bisect_right(self._starts, m) - 1
                    if idx != cur_idx:
                        seen_in_doc.clear()
                        cur_idx = idx
                        cur_doc_id, cur_first, cnt = self._nonempty[idx]
                        cur_end = cur_first + cnt - 1
                if kind == "word":
                    k = " ".join(at(p) for p in range(m, me + 1))
                elif kind == "left1":
                    if m <= cur_first:
                        continue
                    k = at(m - 1)
                else:
                    if me >= cur_end:
                        continue
                    k = at(me + 1)
                freq[k] += 1
                if k not in seen_in_doc:
                    seen_in_doc.add(k)
                    doc_range[k] += 1
        seen_in_doc.clear()
        return total_hits, freq, doc_range, raw_meta


def _meta_item(doc_meta: dict | None, doc_id: str, field: str | None) -> tuple[str | None, object]:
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
    """Word sequence of the given documents (None: all) from the AntConc CWB index. Raises NotBuilt or IndexChanged."""
    key = index_key(corpus_key)
    pdir = Path(index_dir)
    home, reg_dir, info, docs = _open_version(pdir, key)
    want = {str(d) for d in doc_ids} if doc_ids is not None else None
    if want is not None:
        docs = [d for d in docs if d[0] in want]
    return CwbWordSequence(pdir, key, home, reg_dir, docs, want, info.get("version"))


def _check_seq(seq: WordSequence, fn):
    """Ensure every read of a CWB-backed statistic comes from one version; raise IndexChanged on switch."""
    if not isinstance(seq, CwbWordSequence):
        return fn()
    seq.verify_unchanged()
    out = fn()
    seq.verify_unchanged()
    return out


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
    if kind == "drf":
        return o11 / r1 - o21 / r2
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


def _aggregate_ngrams(
    seq: WordSequence,
    n: int,
    min_freq: int,
    min_range: int,
    want: str | None,
    stop: set[str],
) -> tuple[int, int, int, list[tuple[str, int, int]]]:
    """Aggregate lowercase n-gram (freq, range) across the scope, spilling to 64 hash buckets + a bounded SQLite
    top-K table once distinct types exceed NGRAM_SPILL_TYPES so worker memory stays bounded."""
    limit = ROW_LIMIT
    spill_at = NGRAM_SPILL_TYPES
    mem: dict[str, list[int]] = {}
    tdir_obj: tempfile.TemporaryDirectory | None = None
    bucket_files = []
    mask = NGRAM_BUCKETS - 1
    try:
        spilled = False
        checked = 0
        cancel = stats.cancel_event()
        for k, df in seq.iter_ngram_doc_counts(n):
            checked += 1
            if (checked & 4095) == 0 and cancel is not None and cancel.is_set():
                raise cwb.Cancelled("检索已取消")
            if not spilled:
                t = mem.get(k)
                if t is None:
                    if len(mem) >= spill_at:
                        tdir_obj = tempfile.TemporaryDirectory(prefix="ac_ng_")
                        tpath = Path(tdir_obj.name)
                        bucket_files = [
                            (tpath / f"b{b:02d}.tsv").open("w", encoding="utf-8", buffering=65536)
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
            hidden = (
                sum(1 for k in keys if any(w in stop for w in k.split(" ")))
                if stop
                else 0
            )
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
                    if stop and any(w in stop for w in k.split(" ")):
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
            try:
                bf.close()
            except Exception:  # noqa: BLE001
                pass
        if tdir_obj is not None:
            tdir_obj.cleanup()


def ngrams(
    seq: WordSequence,
    n: int = 2,
    min_freq: int = 1,
    min_range: int = 1,
    contains: str | None = None,
    stopwords=None,
) -> stats.Table:
    """N-Gram tool rows (contracts/p13.md §4.4): continuous across sentences and punctuation within each document;
    NormFreq denominator = ngram_tokens = Σ max(0, doc_words − n + 1); stop words hide any n-gram containing a stop
    word in any slot without changing totals or ranks."""
    if not 2 <= n <= 4:
        raise ValueError("n 须为 2 至 4")
    if min_freq < 1 or min_range < 1:
        raise ValueError("最低频次与最低文档数须不小于 1")
    want = (contains or "").strip().lower() or None
    stop = set(stopwords or ())

    def _compute() -> stats.Table:
        ngram_tokens = seq.ngram_tokens_count(n)
        total_types, rows_total, hidden, top_items = _aggregate_ngrams(
            seq, n, min_freq, min_range, want, stop
        )
        forms = seq.collect_ngram_forms(n, {k for k, _, _ in top_items})
        rows, rank, prev = [], 0, None
        for i, (k, f, r) in enumerate(top_items):
            if f != prev:
                rank, prev = i + 1, f
            is_hidden = bool(stop) and any(w in stop for w in k.split(" "))
            values = {
                "rank": rank,
                "ngram": _shown_spelling(k, forms.get(k)),
                "freq": f,
                "range": r,
                "per_million": f / ngram_tokens * 1e6 if ngram_tokens else 0.0,
                "norm_range": r / seq.docs if seq.docs else 0.0,
            }
            rows.append(_row(k, values, i + 1, is_hidden))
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
) -> stats.Table:
    """Collocate tool rows (contracts/p13.md §4.5): windows open within each document (overlapping windows counted
    separately, the node itself may be a collocate); contingency table scaled by S = window_left + window_right;
    rows with negative cells or zero denominators are excluded and counted in totals.excluded; both positive and
    negative associations with LL ≥ critical are kept."""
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
    if min_freq < 1 or min_range < 1:
        raise ValueError("最低频次与最低文档数须不小于 1")
    parsed = antconc_query.parse(node)
    scale = window_left + window_right
    stop = set(stopwords or ())

    def _compute() -> stats.Table:
        node_hits, freq_l, freq_r, cooc_range = seq.window_counts(
            parsed, window_left, window_right
        )
        qualifying = {
            k
            for k in (set(freq_l) | set(freq_r))
            if (freq_l[k] + freq_r[k]) >= min_freq and cooc_range[k] >= min_range
        }
        corpus_freqs, forms = seq.word_freqs_and_forms(qualifying)
        n = seq.tokens * scale
        r1 = node_hits * scale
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
            is_hidden = k in stop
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
            row = _row(k, values, i + 1, is_hidden)
            row["search_query"] = parsed.text
            row["search_collocate"] = {
                "word": k,
                "window_left": window_left,
                "window_right": window_right,
            }
            rows.append(row)
        totals = {
            "tokens": seq.tokens,
            "node_hits": node_hits,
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
) -> stats.Table:
    """Hit Breakdown rows (contracts/p13.md §4.6, covering AntConc Cluster and Word / N-Gram with a search query):
    by is word | left1 | right1 | meta:<field>; hits at a document boundary without a left/right neighbour do not
    form rows; word-based rows display lower-cased."""
    if by in BREAKDOWN_BY:
        kind, field = by, None
    elif by.startswith("meta:") and by[5:]:
        kind, field = "meta", by[5:]
    else:
        raise ValueError(f"未知分解方式：{by}")
    if min_freq < 1 or min_range < 1:
        raise ValueError("最低频次与最低文档数须不小于 1")
    parsed = antconc_query.parse(query_text)

    def label(k):
        if kind != "meta":
            return k
        if k is None:
            return stats.NO_VALUE
        return str(stats._number(k)) if numeric else str(k)

    def _compute() -> stats.Table:
        total_hits, freq, doc_range, raw_meta = seq.breakdown_counts(
            parsed, kind, doc_meta, field
        )
        keys = [k for k, f in freq.items() if f >= min_freq and doc_range[k] >= min_range]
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
                "per_million": f / seq.tokens * 1e6 if seq.tokens else 0.0,
                "pct": f / total_hits * 100 if total_hits else 0.0,
            }
            if kind == "meta":
                row_key = shown
                sq = None if k is None else parsed.text
            elif kind == "word":
                row_key, sq = k, k
            elif kind == "left1":
                row_key, sq = k, f"{k} {parsed.text}"
            else:
                row_key, sq = k, f"{parsed.text} {k}"
            row = _row(row_key, values, i + 1, False)
            row["search_query"] = sq
            if kind == "meta" and k is not None:
                row["bin_value"] = stats._number(k) if numeric else raw_meta[k]
            rows.append(row)
        totals = {
            "tokens": seq.tokens,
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
