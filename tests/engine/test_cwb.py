"""engine.cwb: the index of projected documents, its files, and the searches on it (contracts/p15.md §5.1, §5.4)."""

import io
import subprocess
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

from engine import antconc, cwb, query
from engine.model import Context, Document, Sentence, Token
from engine.parsers import parse
from engine.words import project
from tests.engine.engine_reference import words_of
from tests.engine.searching import Search

pytestmark = pytest.mark.cwb
FIX = Path(__file__).resolve().parents[1] / "fixtures"


def run(index, q, ctx=None, key="zh", docs=None, **kw):
    """All hits of a query, in corpus order unless sort says otherwise."""
    search = Search(index, key, docs)
    rows = search.rows(q, **kw)
    items = search.seq.hits(rows, None, ctx or Context())
    return SimpleNamespace(rows=list(rows), counts=cwb.count_rows(rows), items=items)


def chars(index, q, ctx=None):
    return run(index, q, ctx, match="substring")


def build(root, key, docs, ids, source="conllu"):
    return cwb.build(root, key, [project(d, source) for d in docs], ids)


@pytest.fixture(scope="module")
def zh(tmp_path_factory):
    d = tmp_path_factory.mktemp("zh")
    docs, _ = parse(FIX / "zh-sample.conllu", language="zh", metadata={})
    docs[0].metadata = {"year": 1990, "genre": "news", "年份": 1990}
    docs[1].metadata = {"year": 2005, "genre": "a.b"}
    info = build(d, "zh", docs, ["zh1", "zh2"])
    # 社会 语言学 研究 语言 与 社会 | 语言 文化 很 重要 || 他 说语 言 | 汉 语言 文字学: 10 + 6 words
    assert (info.documents, info.sentences, info.tokens) == (2, 4, 16)
    return d


def spans(r):
    return [
        (h.doc_id, h.sentence_index, h.start_cp, h.end_cp, h.match) for h in r.items
    ]


def test_by_character_a_string_crosses_words(zh):
    r = chars(zh, "语言")
    assert (r.counts.hits, r.counts.sentences, r.counts.documents) == (5, 4, 2)
    assert spans(r) == [
        ("zh1", 0, 2, 4, "语言"),
        ("zh1", 0, 7, 9, "语言"),
        ("zh1", 1, 14, 16, "语言"),
        ("zh2", 0, 2, 4, "语言"),
        ("zh2", 1, 7, 9, "语言"),
    ]
    assert spans(chars(zh, "言文")) == [
        ("zh1", 1, 15, 17, "言文"),
        ("zh2", 1, 8, 10, "言文"),
    ]
    assert spans(chars(zh, "语言学")) == [("zh1", 0, 2, 5, "语言学")]


def test_words_and_sequences(zh):
    """Words are matched whole: 语言 is one in zh1-1, zh1-2 and zh2-2, not in 语言学 nor in 说语 言."""
    assert spans(run(zh, "语言")) == [
        ("zh1", 0, 7, 9, "语言"),
        ("zh1", 1, 14, 16, "语言"),
        ("zh2", 1, 7, 9, "语言"),
    ]
    for q in ('"语言"', "语言/n"):
        assert run(zh, q).rows == run(zh, "语言").rows
    assert [h.match for h in run(zh, "语言*").items] == ["语言学", *["语言"] * 3]
    assert spans(run(zh, "说?")) == [("zh2", 0, 1, 3, "说语")]
    assert spans(run(zh, "语言 文化")) == [("zh1", 1, 14, 18, "语言文化")]
    assert spans(run(zh, "/v $1 社会")) == []
    assert spans(run(zh, "/v $2 社会")) == [("zh1", 0, 5, 12, "研究语言与社会")]
    assert spans(run(zh, "汉 语言 文字学")) == [("zh2", 1, 6, 12, "汉语言文字学")]
    # 社会 ends a sentence, 语言 begins the next
    assert [h.match for h in run(zh, "社会 语言").items] == ["社会。 语言"]
    assert run(zh, "社会 语言", no_cross=True).items == []


def test_conditions(zh):
    r = run(zh, "语言 +社会")
    assert (r.counts.hits, r.counts.sentences, r.counts.documents) == (1, 1, 1)
    r = run(zh, "语言 -社会")
    assert (r.counts.hits, r.counts.sentences, r.counts.documents) == (2, 2, 2)
    assert run(zh, "语言 +社会 +重要").counts.hits == 0
    assert run(zh, "语言 -社会 -重要").counts.hits == 1


def test_restrict(zh):
    """A search and the statistics are given the documents of their scope."""

    def sizes(docs=None):
        seq = antconc.word_sequence(zh, "zh", docs)
        return {doc: n for doc, _, n in seq.entries}

    assert sizes() == {"zh1": 10, "zh2": 6}
    assert sizes(["zh2"]) == {"zh2": 6}
    assert sizes([]) == {}
    r = run(zh, "语言", docs=["zh2"])
    assert spans(r) == [("zh2", 1, 7, 9, "语言")]
    assert run(zh, "语言", docs=[]).items == []


def test_context_units(zh):
    h = chars(zh, "文字", Context("char", 2)).items[0]
    assert (h.left, h.match, h.right) == ("语言", "文字", "学")
    h = chars(zh, "文字", Context("paragraph")).items[0]
    assert (h.left, h.right) == ("汉语言", "学")
    h = chars(zh, "说", Context("sentence")).items[0]
    assert (h.left, h.match, h.right) == ("他", "说", "语言。")
    h = run(zh, "研究", ctx=Context("char", 100)).items[0]
    assert h.left == "社会语言学" and h.right == "语言与社会。 语言文化很重要。"
    # parallel corpora: the context never leaves the hit's sentence (neighbours are unrelated pairs)
    for unit in ("char", "paragraph"):
        h = run(zh, "研究", ctx=Context(unit, 100, sentence_only=True)).items[0]
        assert (h.left, h.right) == ("社会语言学", "语言与社会。")
    h = run(zh, "重要", ctx=Context("char", 3, sentence_only=True)).items[0]
    assert (h.left, h.right) == ("文化很", "。")
    assert cwb.context(zh, "zh", "zh2", 1, 1, 1) == ["他说语言。", "汉语言文字学"]
    assert cwb.context(zh, "zh", "zh1", 0, 0, 5) == [
        "社会语言学研究语言与社会。",
        "语言文化很重要。",
    ]


def test_sort(zh):
    def order(**kw):
        return [h.hit_id for h in run(zh, "语言", **kw).items]

    a, b, c = order()
    assert [a, b, c] == ["zh1:7-9", "zh1:14-16", "zh2:7-9"]
    # by the words after the hit: 与 < 文化 < 文字学; before it: 汉 < 研究 < 社会 (the end of the last sentence)
    for mode in ("alpha", "freq"):
        assert order(sort="right3", sort_mode=mode) == [a, b, c]
        assert order(sort="left3", sort_mode=mode) == [c, a, b]
    # every pattern of three neighbours occurs once
    assert {h.kpf for h in run(zh, "语言", sort="right3").items} == {3}
    shuffled = order(sort="random", seed=7)
    assert shuffled == order(sort="random", seed=7) and sorted(shuffled) == sorted(
        [a, b, c]
    )


def test_timeout(zh):
    search = Search(zh, "zh")
    with pytest.raises(subprocess.TimeoutExpired):
        search.rows("语言", timeout=0.0001)
    # what a page shows until the count is done: the hits in corpus order
    rows = search.seq.prefix_rows(query.parse("语言"), 2)
    assert rows == list(search.rows("语言"))[:2]


def test_version_and_special_tokens(tmp_path):
    text = "cafe\u0301 café <b> & x"  # e + combining acute, then é
    toks = [
        Token(0, 5, "cafe\u0301"),
        Token(6, 10, "café"),
        Token(11, 14, "<b>"),
        Token(15, 16, "&"),
        Token(17, 18, "x"),
    ]
    doc = Document("t", "en", text, {"n": 3}, [Sentence(0, len(text), toks)])

    def index():
        return build(tmp_path, "t", [doc], ["d1"], "text")

    info = index()
    assert info.tokens == 4 and index().index_version == info.index_version

    def found(q, **kw):
        items = run(tmp_path, q, key="t", **kw).items
        return [(h.start_cp, h.end_cp, h.match) for h in items]

    # the combining accent is no letter and ends the word; nothing is normalised
    assert found("café") == [(6, 10, "café")]
    assert found("cafe") == [(0, 4, "cafe")]
    assert found("b x") == [(12, 18, "b> & x")]
    assert found("b x", no_cross=True) == []  # & between spaces is punctuation
    doc.text = text.replace("x", "y")
    doc.sentences[0].tokens[-1].form = "y"
    info2 = index()
    assert info2.index_version != info.index_version
    assert run(tmp_path, "y", key="t").counts.hits == 1
    assert sorted(p.name for p in (tmp_path / "t").iterdir()) == [info2.index_version]


def test_corpus_without_words(tmp_path):
    doc = Document("e", "en", "2019 ...", {}, [Sentence(0, 8, [Token(0, 4, "2019")])])
    info = build(tmp_path, "e", [doc], ["d1"], "text")
    assert (info.tokens, info.sentences, info.documents) == (0, 1, 1)
    assert run(tmp_path, "x", key="e").counts.hits == 0
    assert cwb.context(tmp_path, "e", "d1", 0, 1, 1) == ["2019 ..."]


@pytest.fixture(scope="module")
def ud(tmp_path_factory):
    d = tmp_path_factory.mktemp("ud")
    docs, _ = parse(FIX / "ud-en-ewt-sample.conllu", language="en", metadata={})
    build(d, "ud", docs, [f"u{i}" for i in range(len(docs))])
    return d, {f"u{i}": doc for i, doc in enumerate(docs)}


class TokenLayer:
    """LayerSource answering {pos=} and {dep=} from the tokens of documents; remembers what it was asked about."""

    attrs = frozenset(("pos", "dep"))

    def __init__(self, docs):
        self.docs, self.asked = docs, []

    def tokens(self, atom, keys=None):
        self.asked.append(keys)
        for doc_id, doc in self.docs.items():
            for n, s in enumerate(doc.sentences):
                for i, t in enumerate(s.tokens, 1):
                    if keys is not None and (doc_id, n, i) not in keys:
                        continue
                    own = {"pos": t.pos, "dep": t.deprel, "lemma": None}
                    if all(
                        own[k] in v for k, v in atom.attrs.items() if k in self.attrs
                    ):
                        head = t.head if "dep" in atom.attrs else None
                        yield doc_id, n, i, head, None

    def spans(self, atom):
        return []


def test_attributes_from_the_index_and_from_a_layer(ud):
    """{dep=} read from the index and from a layer with the same values: the words an independent projection finds."""
    index, docs = ud
    words = {d: [w for s in words_of(doc) for w in s] for d, doc in docs.items()}
    want = [
        (d, w.start)
        for d, ws in words.items()
        for w in ws
        if w.low == "the" and w.deprel == "det"
    ]
    assert len(want) > 10
    layer = TokenLayer(docs)
    for layers in (None, layer):
        r = run(index, "the{dep=det}", key="ud", layers=layers)
        assert [(h.doc_id, h.start_cp) for h in r.items] == want
    # the layer was asked only about the tokens of the word "the"
    (keys,) = layer.asked
    assert {docs[d].sentences[s].tokens[i - 1].form.lower() for d, s, i in keys} == {
        "the"
    }

    # an attribute on the slot after a gap
    q = "/DET $1 {dep=nsubj}"
    r = run(index, q, key="ud")
    assert r.items and r.rows == run(index, q, key="ud", layers=layer).rows
    for h in r.items:
        last = next(w for w in words[h.doc_id] if w.end == h.end_cp)
        assert last.deprel == "nsubj"

    with pytest.raises(ValueError, match="片段标注层"):
        run(index, "[时态]", key="ud")


def test_lexicon_and_has_values(zh, tmp_path):
    assert {"NOUN", "VERB"} <= set(cwb.lexicon(zh, "zh", "pos"))
    assert (
        cwb.has_values(zh, "zh", "deprel") is True
    )  # CoNLL-U fixture carries dependencies
    plain = Document(
        "t",
        "zh",
        "语言。",
        {},
        [Sentence(0, 3, [Token(0, 2, "语言", "n"), Token(2, 3, "。", "w")])],
    )
    build(tmp_path, "plain", [plain], ["p1"], "tokens")
    assert cwb.has_values(tmp_path, "plain", "deprel") is False
    assert (
        cwb.has_values(tmp_path, "missing", "deprel") is None
        and cwb.lexicon(tmp_path, "missing", "pos") == []
    )


def test_stored_rows_give_the_same_pages(zh, tmp_path):
    """write_rows → read_rows → hits rebuilds exactly the hits of the rows."""
    for q, kw, ctx in [
        ("语言", {"match": "substring"}, Context()),
        ("语言", {"sort": "left3"}, Context(unit="sentence")),
        ("语言 +文化", {"sort": "right3"}, Context(size=3)),
        ("语言", {"sort": "random", "seed": 7}, Context(unit="word", size=10)),
    ]:
        search = Search(zh, "zh")
        rows = search.rows(q, **kw)
        cwb.write_rows(path := tmp_path / f"{kw}", rows)
        paged = [
            h
            for lo in range(0, len(rows), 2)
            for h in search.seq.hits(cwb.read_rows(path, lo, lo + 2), None, ctx)
        ]
        assert paged and paged == search.seq.hits(rows, None, ctx)


def test_cancel_stops_cqp(zh):
    cancel = threading.Event()
    cancel.set()
    with pytest.raises(cwb.Cancelled):
        Search(zh, "zh").rows("语言", timeout=5, cancel=cancel)


class _KilledMidLine:
    """CQP stand-in: one complete row, then output stops until kill(), which leaves a row cut short."""

    def __init__(self, *args, **kwargs):
        self.killed = threading.Event()
        self.returncode = None
        self.stdin = io.StringIO()
        self.stdout = self._out()

    def _out(self):
        yield "CQP version 3.5\n"
        yield "7\n"
        yield cwb.EOL + "\n"
        yield "0\t1\t0\n"
        self.killed.wait(10)
        yield "5\t"

    def kill(self):
        self.returncode = -9
        self.killed.set()

    def poll(self):
        return self.returncode

    def wait(self):
        return self.returncode


def test_stopped_cqp_ignores_cut_line(zh, monkeypatch):
    """A row cut short by the watchdog's kill is not parsed: TimeoutExpired / Cancelled, not ValueError."""
    search = Search(zh, "zh")
    monkeypatch.setattr(cwb.subprocess, "Popen", _KilledMidLine)
    with pytest.raises(subprocess.TimeoutExpired):
        search.rows("语言", timeout=0.3)
    cancel = threading.Event()
    threading.Timer(0.1, cancel.set).start()
    with pytest.raises(cwb.Cancelled):
        search.rows("语言", timeout=10, cancel=cancel)


def test_max_hits_and_prefix_with_conditions(zh, ud):
    search = Search(zh, "zh")
    assert len(search.rows("语言", max_hits=3)) == 3
    with pytest.raises(cwb.TooManyHits):
        search.rows("语言", max_hits=2)
    # a condition keeps few of the hits: the prefix doubles its cut until `need` rows survive
    search = Search(ud[0], "ud")
    ast = query.parse("the +of")
    full = list(search.rows("the +of"))
    assert 3 < len(full) < search.count("the")

    def prefix(need, **kw):
        return search.seq.prefix_rows(ast, need, no_cross=True, **kw)

    for need in (1, 3, len(full), len(full) + 5):
        assert prefix(need) == full[:need]
    assert len(prefix(50, max_hits=3)) <= 3
