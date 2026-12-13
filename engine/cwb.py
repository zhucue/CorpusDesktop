"""The word index of a corpus (contracts/p15.md §5.1): CWB data plus the files that tie corpus positions to the text.

One corpus position is one word of engine.words.project; build accepts only projected documents. Punctuation,
numbers and symbols have no position. Layout under index_dir:
    registry/<key>                    CWB registry entry (HOME points at the current version)
    <key>/<index_version>/data/       cwb-encode output, see below
    <key>/<index_version>/reg/<key>   registry entry of this version alone, for readers pinned to it
    <key>/<index_version>/docs.json   [doc_id, text byte offset, chars, chunk byte offsets, first sentence,
                                       sentences, text bytes, first position, words] per document
    <key>/<index_version>/text.bin    document texts, UTF-8, concatenated
    <key>/<index_version>/offsets.bin int32 (start, end) code points per corpus position, document-relative
    <key>/<index_version>/tokens.bin  int32 per corpus position: 1-based number of the word's token in its sentence
                                      (annotations.token_index), 0 = none
    <key>/<index_version>/sents.bin   int32 (start, end) per sentence (all sentences, also those without words)
    <key>/<index_version>/info.json   format, version, totals (tokens = words), POS tagset

Positional attributes: word, lower (its lower case, what queries compare), pos, lemma, deprel, head (number of the
head word in the sentence, 0 = root), lemma_lower (what {lemma=} compares), punct (1 = punctuation between the
word before and this one); "_" = no value. Structural attributes: s with the sentence's number in the document,
doc with id, title, lang and the metadata.

CWB normalises values to NFC, so words and lemmas that NFC would change are stored escaped (engine.query.stored).
Spans never come from CWB strings: offsets.bin has the code points of every position, text.bin the text.
"""

import contextlib
import functools
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import unicodedata
from array import array
from bisect import bisect_right
from collections.abc import Iterable
from pathlib import Path
from typing import NamedTuple

from engine import query
from engine.model import Context, Counts, Document, Hit, IndexInfo

FORMAT = "engine-cwb/2"
CHUNK = 4096  # code points between byte-offset checkpoints in text.bin
PAD = 12  # zero-padded width of numeric metadata
PARA_MAX = 2000  # paragraph context cap per side
EOL = "-::-EOL-::-"
ATTRS = (
    "lower",
    "pos",
    "lemma",
    "deprel",
    "head",
    "lemma_lower",
    "punct",
)  # after word
ENCODE = ["-c", "utf8", "-x", "-s"]
ENCODE += [x for att in ATTRS for x in ("-P", att)] + ["-S", "s:0+n"]


class CQPError(RuntimeError):
    pass


def meta_attr(key: str) -> str:
    """Metadata key → s-attribute annotation name (doc_<name> in CQP). Injective: plain keys never start with '_'."""
    if re.fullmatch(r"[a-z0-9][a-z0-9_]{0,40}", key):
        return "meta_" + key
    return "meta__" + key.encode("utf-8").hex()


def meta_value(v) -> str:
    """Non-negative numbers are zero-padded to PAD integer digits so lexical order equals numeric order."""
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v < 0:
        return _clean("" if v is None else str(v))
    whole, _, frac = (
        repr(v).partition(".") if isinstance(v, float) else (str(v), "", "")
    )
    return whole.zfill(PAD) + ("." + frac if frac and frac != "0" else "")


def _clean(s: str) -> str:
    return re.sub(r"[\t\r\n]", " ", s)


def _xml(s: str) -> str:
    return (
        _clean(s)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def _key(corpus_key: str) -> str:
    key = corpus_key.lower()
    if not re.fullmatch(r"[a-z][a-z0-9_]{0,60}", key):
        raise ValueError(f"无效的语料索引名：{corpus_key}")
    return key


def _run(args: list[str], input: str | None = None, cancel=None) -> str:
    """Run a CWB tool and return its stdout. cancel (threading.Event): the tool is killed and Cancelled raised
    within about 0.2 s of it being set (long cwb-scan-corpus runs of statistics jobs)."""
    if cancel is None:
        r = subprocess.run(
            args,
            input=input,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        code, out, err = r.returncode, r.stdout, r.stderr
    else:
        if cancel.is_set():
            raise Cancelled("已取消")
        p = subprocess.Popen(
            args,
            stdin=subprocess.DEVNULL if input is None else subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
        )
        pending = input
        while True:
            try:
                out, err = p.communicate(pending, timeout=0.2)
                break
            except subprocess.TimeoutExpired:
                # the input was handed over; a retry must not send it again
                pending = None
                if cancel.is_set():
                    p.kill()
                    p.communicate()
                    raise Cancelled("已取消") from None
        code = p.returncode
    if code != 0:
        raise CQPError(f"{args[0]} 失败：{err.strip() or out.strip()}")
    return out


@functools.cache
def cwb_version() -> str:
    return _run(["cwb-config", "--version"]).strip()


# ---------------------------------------------------------------- build


def build(
    index_dir: Path,
    corpus_key: str,
    documents: Iterable[Document],
    doc_ids: Iterable[str],
) -> IndexInfo:
    """documents: output of engine.words.project."""
    key = _key(corpus_key)
    root = Path(index_dir) / key
    root.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix=".build-", dir=root))
    try:
        digest = hashlib.sha256(f"{FORMAT} cwb {cwb_version()}\n".encode())
        docs, metas, n_tokens, n_sents, tags = [], set(), 0, 0, set()
        zh_dicts, zh_segs = set(), set()
        with (
            open(tmp / "corpus.vrt", "w", encoding="utf-8", newline="\n") as vrt,
            open(tmp / "text.bin", "wb") as text_f,
            open(tmp / "offsets.bin", "wb") as off_f,
            open(tmp / "tokens.bin", "wb") as tok_f,
            open(tmp / "sents.bin", "wb") as sent_f,
        ):
            for doc, doc_id in zip(documents, doc_ids, strict=True):
                doc_id = str(doc_id)
                raw = doc.text.encode("utf-8")
                chunks, pos = [], 0
                for k in range(0, max(len(doc.text), 1), CHUNK):
                    chunks.append(pos)
                    pos += len(doc.text[k : k + CHUNK].encode("utf-8"))
                words = [t for s in doc.sentences for t in s.tokens]
                docs.append(
                    [
                        doc_id,
                        text_f.tell(),
                        len(doc.text),
                        chunks,
                        n_sents,
                        len(doc.sentences),
                        len(raw),
                        n_tokens,
                        len(words),
                    ]
                )
                n_tokens += len(words)
                offs = array("i", [x for t in words for x in (t.start, t.end)])
                toks = array("i", [t.token for t in words])
                off_f.write(offs.tobytes())
                tok_f.write(toks.tobytes())
                tags.update(t.pos for t in words)
                text_f.write(raw)
                spans = array("i", [x for s in doc.sentences for x in (s.start, s.end)])
                sent_f.write(spans.tobytes())
                n_sents += len(doc.sentences)
                lines = []
                for n, s in enumerate(doc.sentences):
                    if not s.tokens:
                        continue
                    lines.append(f'<s n="{n}">')
                    lines += [_line(t) for t in s.tokens]
                    lines.append("</s>")
                if lines:
                    attrs = {
                        "id": doc_id,
                        "title": doc.title[:500],
                        "lang": doc.language or "",
                    }
                    for k, v in (doc.metadata or {}).items():
                        attrs[meta_attr(k)] = meta_value(v)
                        metas.add(meta_attr(k))
                    head = (
                        "<doc "
                        + " ".join(f'{k}="{_xml(v)}"' for k, v in attrs.items())
                        + ">"
                    )
                    block = head + "\n" + "\n".join(lines) + "\n</doc>\n"
                    vrt.write(block)
                    digest.update(block.encode("utf-8"))
                settings = getattr(doc, "import_settings", None) or {}
                if settings.get("format") != "conllu":
                    from engine.nlp import lang_code

                    if lang_code(doc.language) == "zh":
                        # Chinese dictionary and segmentation (contracts/p13.md §3.4). Documents stored before
                        # the dictionary was recorded were cut with the simplified one; the default adds
                        # nothing, so their index version is unchanged.
                        seg = settings.get("segmentation") or "auto"
                        zdict = settings.get("zh_dict") or "hans"
                        if (seg, zdict) != ("auto", "hans"):
                            zh_segs.add(seg)
                            zh_dicts.add(zdict)
                            digest.update(f"\x1dzh:{seg}:{zdict}\n".encode())
                digest.update(raw)
                for a in (spans, offs, toks):
                    digest.update(a.tobytes())
        (tmp / "docs.json").write_text(
            json.dumps(docs, ensure_ascii=False), encoding="utf-8"
        )
        tagset = query.infer_tagset(tags)
        if (
            tagset != "upos" or zh_dicts
        ):  # jieba output depends on the release, dictionary and segmentation mode
            from engine.nlp import jieba_fingerprint

            fp = jieba_fingerprint(tuple(sorted(zh_dicts)), tuple(sorted(zh_segs)))
            digest.update(f"\n{fp}\n".encode())
        info = IndexInfo(
            tokens=n_tokens,
            sentences=n_sents,
            documents=len(docs),
            index_version="",
            tagset=tagset,
        )
        info.index_version = digest.hexdigest()[:16]
        meta = json.dumps({"format": FORMAT, **info.__dict__})
        final = root / info.index_version
        if n_tokens:
            (tmp / "data").mkdir()
            (tmp / "reg").mkdir()
            s_doc = "doc:0+id+title+lang" + "".join("+" + m for m in sorted(metas))
            args = ["-f", str(tmp / "corpus.vrt"), "-d", str(tmp / "data")]
            args += ["-R", str(tmp / "reg" / key), *ENCODE, "-S", s_doc]
            _run(["cwb-encode", *args])
            _run(["cwb-makeall", "-r", str(tmp / "reg"), "-V", key.upper()])
        (tmp / "corpus.vrt").unlink()
        (tmp / "info.json").write_text(meta, encoding="utf-8")
        if final.exists():
            (final / "info.json").write_text(meta, encoding="utf-8")
            shutil.rmtree(tmp)
        else:
            tmp.rename(final)
        _write_version_registry(final, key)
        _write_registry(Path(index_dir), key, final)
        for p in root.iterdir():
            if p != final and not p.name.startswith(".build-"):
                shutil.rmtree(p, ignore_errors=True)
        return info
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise


def _line(word) -> str:
    """The attribute values of a word (engine.words.Word), tab-separated, word first."""
    lemma = word.lemma or None
    values = (
        query.stored(word.form),
        query.stored(word.form.lower()),
        word.pos,
        lemma and query.stored(lemma),
        word.deprel,
        None if word.head is None else str(word.head),
        lemma and query.stored(lemma.lower()),
        str(word.punct),
    )
    return "\t".join(
        _xml(v) if v not in (None, "") and v.strip() else "_" for v in values
    )


def _reg_text(src: Path, home: Path) -> str:
    if src.exists():
        text = src.read_text(encoding="utf-8")
        text = re.sub(r"(?m)^HOME .*$", lambda _: f'HOME "{home / "data"}"', text)
        text = re.sub(
            r"(?m)^INFO .*$", lambda _: f'INFO "{home / "data" / ".info"}"', text
        )
        return text
    # empty corpus: no CWB data, search returns nothing
    return f'# empty\nHOME "{home / "data"}"\n'


def _write_version_registry(home: Path, key: str) -> None:
    """reg/<key> inside the version directory, pointing at its own data."""
    reg = home / "reg"
    reg.mkdir(exist_ok=True)
    text = _reg_text(reg / key, home)
    tmp = reg / f".{key}.tmp"
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, reg / key)


def _write_registry(index_dir: Path, key: str, home: Path) -> None:
    reg = index_dir / "registry"
    reg.mkdir(exist_ok=True)
    text = _reg_text(home / "reg" / key, home)
    tmp = reg / f".{key}.tmp"
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, reg / key)


def publish(
    index_dir: Path, corpus_key: str, stage: Path, version: str, committed: str | None
):
    """Install a staged build. Keep the old version and its registry until the job commits."""
    key = _key(corpus_key)
    root = index_dir / key
    root.mkdir(exist_ok=True)
    final = root / version
    if not final.exists():
        (stage / key / version).rename(final)
    _write_version_registry(final, key)
    previous = [
        p for p in root.iterdir() if p != final and not p.name.startswith(".build-")
    ]
    if committed and committed != version:
        old = root / committed / "reg" / key
        if old.is_file():
            # Restoring a pointer after a failed commit must not need new disk space.
            shutil.copyfile(old, stage / "previous")
    _write_registry(index_dir, key, final)
    return previous


def rollback_publish(
    index_dir: Path, corpus_key: str, stage: Path, version: str | None
) -> bool:
    """Undo only this job's switch. True if there was no committed version to restore."""
    key = _key(corpus_key)
    try:
        current = _home(index_dir, key)
        staged = _home(stage, key)
    except ValueError:  # build stopped before the first registry was written
        return False
    if current.name != staged.name or current.name == version:
        return False
    if not (stage / "previous").exists():
        return True
    os.replace(stage / "previous", index_dir / "registry" / key)
    return False


def tagset(index_dir: Path, corpus_key: str) -> str:
    """POS tag set of the current index (engine.query.TAGSETS); "mixed" for indexes built before it was
    recorded or when there is no index."""
    try:
        home = _home(Path(index_dir), _key(corpus_key))
    except ValueError:
        return "mixed"
    return _tagset(str(home))


@functools.lru_cache(maxsize=64)
def _tagset(home: str) -> str:
    try:
        info = json.loads((Path(home) / "info.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return "mixed"
    return info.get("tagset") or "mixed"


def _home(index_dir: Path, key: str) -> Path:
    try:
        text = (Path(index_dir) / "registry" / key).read_text(encoding="utf-8")
    except FileNotFoundError:
        raise ValueError(f"索引不存在：{key}") from None
    return Path(re.search(r'(?m)^HOME "?(.*?)"?$', text).group(1)).parent


class _Index:
    def __init__(self, home: Path):
        self.home = home
        self.docs = json.loads((home / "docs.json").read_text(encoding="utf-8"))
        self.by_id = {unicodedata.normalize("NFC", d[0]): d for d in self.docs}
        self.empty = not (home / "data").exists()

    def doc(self, doc_id: str) -> list:
        try:
            return self.by_id[unicodedata.normalize("NFC", doc_id)]
        except KeyError:
            raise ValueError(f"索引中没有文档：{doc_id}") from None

    def text(self, d: list, a: int, b: int) -> str:
        a, b = max(0, a), min(d[2], b)
        if a >= b:
            return ""
        chunks = d[3]
        k0, k1 = a // CHUNK, (b - 1) // CHUNK + 1
        start = d[1] + chunks[k0]
        end = d[1] + (chunks[k1] if k1 < len(chunks) else d[6])
        with open(self.home / "text.bin", "rb") as f:
            f.seek(start)
            s = f.read(end - start).decode("utf-8")
        return s[a - k0 * CHUNK : b - k0 * CHUNK]

    def pairs(self, name: str, first: int, count: int) -> list[tuple[int, int]]:
        arr = self.ints(name, first * 2, count * 2)
        return list(zip(arr[0::2], arr[1::2]))

    def ints(self, name: str, first: int, count: int) -> array:
        """int32 values first..first+count-1 of offsets.bin, tokens.bin or sents.bin."""
        arr = array("i")
        with open(self.home / name, "rb") as f:
            f.seek(first * 4)
            arr.frombytes(f.read(count * 4))
        return arr


@functools.lru_cache(maxsize=16)
def _open(home: str) -> _Index:
    return _Index(Path(home))  # version directories are immutable


def document_ids(index_dir: Path, corpus_key: str):
    """All documents of the active index, including those without words."""
    return _open(str(_home(index_dir, _key(corpus_key)))).by_id.keys()


# ---------------------------------------------------------------- CQP and hit rows


class Cancelled(RuntimeError):
    """A CQP run stopped through its `cancel` event."""


class TooManyHits(RuntimeError):
    """The main query has more hits than `max_hits`."""

    def __init__(self, limit: int):
        super().__init__(f"命中超过 {limit}")
        self.limit = limit


def _cqp_lines(
    index_dir: Path,
    key: str,
    commands: list[str],
    timeout: float,
    cancel: threading.Event | None = None,
    *,
    reg_dir: Path | None = None,
):
    """Run CQP and yield its output as it arrives: a list of tab-separated fields per line, None at each
    `.EOL.` marker. subprocess.TimeoutExpired after `timeout` seconds and Cancelled once `cancel` is set (a
    watchdog kills the process); closing the generator early also kills it."""
    if cancel is not None and cancel.is_set():
        raise Cancelled("检索已取消")
    script = (
        "\n".join(
            [f"{key.upper()};", "set MatchingStrategy traditional;", *commands, "exit;"]
        )
        + "\n"
    )
    args = ["cqp", "-c", "-r", str(reg_dir or (Path(index_dir) / "registry"))]
    with tempfile.TemporaryFile() as err_f:
        p = subprocess.Popen(
            args,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=err_f,
            text=True,
            encoding="utf-8",
        )
        stopped, done = [], threading.Event()

        def watch():
            deadline = time.monotonic() + timeout
            while not done.wait(min(0.2, max(0.0, deadline - time.monotonic()))):
                if cancel is not None and cancel.is_set():
                    stopped.append("cancel")
                elif time.monotonic() >= deadline:
                    stopped.append("timeout")
                else:
                    continue
                p.kill()
                return

        threading.Thread(target=watch, daemon=True).start()
        errors = []
        try:
            try:
                p.stdin.write(script)
                p.stdin.close()
            except BrokenPipeError:  # CQP exited early; its error is on stderr
                pass
            first = True
            for line in p.stdout:
                if stopped:  # killed by the watchdog: the last line may be cut short
                    break
                line = line.rstrip("\n")
                if first and line.startswith("CQP version"):
                    first = False
                    continue
                first = False
                if line == EOL:
                    yield None
                elif "CQP Error" in line or "PARSE ERROR" in line:
                    errors.append(line)
                elif line:
                    yield line.split("\t")
            p.wait()
        finally:
            done.set()
            if p.poll() is None:
                p.kill()
            p.wait()
            p.stdout.close()
        if stopped == ["cancel"]:
            raise Cancelled("检索已取消")
        if stopped:
            raise subprocess.TimeoutExpired(args, timeout)
        err_f.seek(0)
        err = err_f.read().decode("utf-8", "replace") + "\n".join(errors)
    if p.returncode != 0 or "CQP Error" in err or "PARSE ERROR" in err:
        raise CQPError(err.strip())


class Row(NamedTuple):
    """A hit: corpus positions of its first and last word (matchend = match - 1 for a span without words, which lies
    between the two), document, sentence of its first character. kpf: pattern frequency of sorted rows, else -1.
    start, end: code points of a hit that is not just its words (characters, spans), else -1."""

    match: int
    matchend: int
    doc_id: str
    sentence: int
    kpf: int = -1
    start: int = -1
    end: int = -1


WIDTH = len(Row._fields)


class RowSet:
    """Rows packed as int32 with the doc ids by number; slicing and iteration give Rows."""

    def __init__(self, arr: array | None = None, docs: list[str] | None = None):
        self.arr = arr if arr is not None else array("i")
        self.docs = docs if docs is not None else []

    @classmethod
    def of(cls, rows: Iterable[Row]) -> "RowSet":
        arr, num = array("i"), {}
        for m, me, doc_id, *rest in rows:
            arr.extend((m, me, num.setdefault(doc_id, len(num)), *rest))
        return cls(arr, list(num))

    def __len__(self) -> int:
        return len(self.arr) // WIDTH

    def __getitem__(self, s: slice) -> list[Row]:
        lo, hi, _ = s.indices(len(self))
        return _rows(self.arr[lo * WIDTH : hi * WIDTH], self.docs)

    def __iter__(self):
        return iter(self[:])

    def __eq__(self, other) -> bool:
        return list(self) == list(other)


def _rows(arr: array, docs: list[str]) -> list[Row]:
    return [
        Row(arr[i], arr[i + 1], docs[arr[i + 2]], *arr[i + 3 : i + WIDTH])
        for i in range(0, len(arr), WIDTH)
    ]


def count_rows(rows: RowSet) -> Counts:
    """Exact hits / sentences / documents of complete rows."""
    a = rows.arr
    sents = {(a[i], a[i + 1]) for i in range(2, len(a), WIDTH)}
    return Counts(len(rows), len(sents), len({d for d, _ in sents}), True)


def write_rows(path: Path, rows: RowSet) -> int:
    """Store rows in directory `path` (rows.bin: the packed rows; docs.json: doc ids by number), so any slice can be
    read back with read_rows without holding the rows in memory. Returns the bytes written."""
    path = Path(path)
    path.mkdir(parents=True, exist_ok=True)
    meta = json.dumps(rows.docs, ensure_ascii=False).encode("utf-8")
    (path / "docs.json").write_bytes(meta)
    data = rows.arr.tobytes()
    (path / "rows.bin").write_bytes(data)
    return len(meta) + len(data)


def read_row_set(path: Path) -> RowSet:
    """RowSet written by write_rows; FileNotFoundError when gone."""
    arr = array("i", ())
    arr.frombytes((Path(path) / "rows.bin").read_bytes())
    docs = json.loads((Path(path) / "docs.json").read_text("utf-8"))
    return RowSet(arr, docs)


def read_rows(path: Path, lo: int, hi: int) -> list[Row]:
    """Rows lo..hi-1 written by write_rows (fewer past the end); FileNotFoundError when the files are gone."""
    path, size = Path(path), WIDTH * 4
    arr = array("i")
    with open(path / "rows.bin", "rb") as f:
        f.seek(max(0, lo) * size)
        arr.frombytes(f.read(max(0, hi - max(0, lo)) * size))
    if not arr:
        return []
    return _rows(arr, json.loads((path / "docs.json").read_text("utf-8")))


def _around(text, length, sentence, start, end, ctx: Context) -> tuple[str, str]:
    """(left, right) context of code points start..end of a document: text(a, b) reads its code points a..b-1
    (clamped), length = its code points, sentence() = (start, end) of the sentences it runs through."""
    if ctx.unit == "sentence" or (ctx.sentence_only and ctx.unit == "paragraph"):
        ss, se = sentence()
        return text(ss, start), text(end, se)
    if ctx.unit == "paragraph":
        left = text(start - PARA_MAX, start).rsplit("\n", 1)[-1]
        return left, text(end, end + PARA_MAX).split("\n", 1)[0]
    floor, ceil = sentence() if ctx.sentence_only else (0, length)
    lo, hi = max(floor, start - ctx.size), min(ceil, end + ctx.size)
    # the window cuts the text: one extra character outside it tells whether a word is cut
    more_l, more_r = lo > floor, hi < ceil
    left = _word_cut_left(text(lo - more_l, start), more_l)
    return left, _word_cut_right(text(end, hi + more_r), more_r)


class DocText:
    """Code-point reads of the documents of a corpus, for hits given in document code points: text.bin /
    sents.bin of the current index, so a page never reads whole documents. Documents
    the index lacks (no index yet, or added after it was built) come from fallback(doc_id) → (text, {sentence
    index: (start, end)})."""

    def __init__(self, index_dir: Path, corpus_key: str, fallback=None):
        try:
            self.ix = _open(str(_home(Path(index_dir), _key(corpus_key))))
        except ValueError:
            self.ix = None
        self.fallback = fallback
        self._loaded = {}
        self._sent_starts = {}

    def _doc(self, doc_id: str):
        if self.ix is not None:
            with contextlib.suppress(ValueError):
                return self.ix.doc(doc_id), None
        if doc_id not in self._loaded:
            if self.fallback is None:
                raise ValueError(f"索引中没有文档：{doc_id}")
            self._loaded[doc_id] = self.fallback(doc_id)
        return None, self._loaded[doc_id]

    def sentence_at(self, doc_id: str, cp: int) -> int:
        """0-based index of the sentence containing document code point `cp` (0 when the document has none)."""
        starts = self._sent_starts.get(doc_id)
        if starts is None:
            d, mem = self._doc(doc_id)
            if d is not None:
                n_sents = d[5]
                if n_sents <= 0:
                    starts = ([], None)
                else:
                    pairs = self.ix.pairs("sents.bin", d[4], n_sents)
                    starts = ([s for s, _ in pairs], None)
            else:
                ordered = sorted((a, idx) for idx, (a, _) in mem[1].items())
                starts = ([a for a, _ in ordered], [idx for _, idx in ordered])
            self._sent_starts[doc_id] = starts
        s_list, idx_list = starts
        if not s_list:
            return 0
        pos = max(0, bisect_right(s_list, cp) - 1)
        return pos if idx_list is None else idx_list[pos]

    def length(self, doc_id: str) -> int:
        d, mem = self._doc(doc_id)
        return d[2] if d is not None else len(mem[0])

    def text(self, doc_id: str, a: int, b: int) -> str:
        d, mem = self._doc(doc_id)
        if d is not None:
            return self.ix.text(d, a, b)
        return mem[0][max(0, a) : max(0, b)]

    def hit(self, doc_id: str, n: int, start: int, end: int, ctx: Context) -> Hit:
        """The hit at code points start..end, which begins in sentence n. A sentence context runs to the end of the
        sentence the hit ends in."""
        d, mem = self._doc(doc_id)
        length = d[2] if d is not None else len(mem[0])

        def span(i):
            if d is not None:
                return self.ix.pairs("sents.bin", d[4] + i, 1)[0]
            return mem[1].get(i, (start, end))

        def sentence():
            last = max(n, self.sentence_at(doc_id, max(start, end - 1)))
            return span(n)[0], span(last)[1]

        left, right = _around(
            lambda a, b: self.text(doc_id, a, b), length, sentence, start, end, ctx
        )
        match = self.text(doc_id, start, end)
        hit = Hit(f"{doc_id}:{start}-{end}", doc_id, n, start, end, left, match, right)
        hit.text_map = [[0, start - len(left)]]
        return hit


def _wordy(c: str) -> bool:
    """Letter or digit of a space-separated script (Latin, Cyrillic …), not CJK."""
    return c.isalnum() and not query._CJK.match(c)


def _word_cut_left(s: str, more: bool) -> str:
    """Left character context; with `more` it starts with one extra character from outside the window, which
    tells whether the window cut a word in half: then that half word is dropped (English starts at a word)."""
    if not more or not s:
        return s
    extra, s = s[0], s[1:]
    if s and _wordy(extra) and _wordy(s[0]) and (m := re.search(r"\s", s)):
        return s[m.end() :]
    return s


def _word_cut_right(s: str, more: bool) -> str:
    """Right character context; with `more` it ends with one extra character (see _word_cut_left)."""
    if not more or not s:
        return s
    s, extra = s[:-1], s[-1]
    if s and _wordy(extra) and _wordy(s[-1]) and (m := re.search(r"\s\S*$", s)):
        return s[: m.start()]
    return s


def lexicon(index_dir: Path, corpus_key: str, attr: str) -> list[str]:
    """Distinct values of a positional attribute (pos, deprel …) in the current index, "_" (empty) excluded;
    [] without an index. Meant for small lexicons: callers check `has_values` before reading lemma/word."""
    try:
        home = _home(Path(index_dir), _key(corpus_key))
    except ValueError:
        return []
    return list(_lexicon(str(home), attr))


@functools.lru_cache(maxsize=256)
def _lexicon(home: str, attr: str) -> tuple[str, ...]:
    try:
        raw = (Path(home) / "data" / f"{attr}.lexicon").read_bytes()
    except FileNotFoundError:
        return ()
    return tuple(v for v in raw.decode("utf-8").split("\0") if v and v != "_")


def has_values(index_dir: Path, corpus_key: str, attr: str) -> bool | None:
    """Whether any token has a value for the attribute (deprel: the corpus has system dependencies);
    None when unknown (no index on disk)."""
    try:
        home = _home(Path(index_dir), _key(corpus_key))
        size = (home / "data" / f"{attr}.lexicon").stat().st_size
    except (ValueError, FileNotFoundError):
        return None
    return size > 2 or bool(_lexicon(str(home), attr))


def context(
    index_dir: Path,
    corpus_key: str,
    doc_id: str,
    sentence_index: int,
    before: int,
    after: int,
) -> list[str]:
    ix = _open(str(_home(index_dir, _key(corpus_key))))
    d = ix.doc(doc_id)
    if not 0 <= sentence_index < d[5]:
        raise ValueError(f"句子序号超出范围：{sentence_index}")
    lo, hi = max(0, sentence_index - before), min(d[5] - 1, sentence_index + after)
    return [ix.text(d, s, e) for s, e in ix.pairs("sents.bin", d[4] + lo, hi - lo + 1)]
