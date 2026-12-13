"""Annotation layers on words (contracts/p15.md §5.6, §1.2): a word has the annotations of the token its first
character is in, a span counts as one hit whatever it covers. Every count is made by hand on the texts below."""

import pytest

from engine import nlp
from tests.api.conftest import drain
from tests.api.test_annotations import act, label_set, make_layer, set_system
from tests.api.test_p13_antconc_api import error, make_corpus, run_stat, scope

# Tokens are what stands between spaces. Words: A, well, known, result, really | Fine, it, works | He, stopped
ENGLISH = "A well-known 2019 result , really .\nFine , it works .\n, He stopped ,"
TOKENS = {
    0: [
        ("DET", "det", 4),
        ("ADJ", "amod", 3),  # its head is a number: no dependency of a word
        ("NUM", "nummod", 4),
        ("NOUN", "root", 0),
        ("PUNCT", "punct", 4),
        ("ADV", "advmod", 4),
        ("PUNCT", "punct", 4),
    ],
    1: [
        ("ADJ", "root", 0),
        ("PUNCT", "punct", 1),
        ("PRON", "nsubj", 4),
        ("VERB", "conj", 1),
        ("PUNCT", "punct", 4),
    ],
}
CHINESE = "他 昨天 去 了 学校 。\n她 今天 去 了 学校 。\n他 走 了 。"


def reindex(client, c):
    assert client.post(f"/api/corpora/{c['id']}/reindex").status_code == 200
    drain()


def document(client, c, title):
    items = client.get(f"/api/corpora/{c['id']}/documents").json()["items"]
    return next(d["id"] for d in items if d["title"] == title)


@pytest.fixture
def english(owner, project):
    c = make_corpus(owner, project, "折算", {"a.txt": ENGLISH, "b.txt": "More text ."})
    set_system(document(owner, c, "a"), TOKENS)
    reindex(owner, c)
    return c


@pytest.fixture
def chinese(owner, project):
    return make_corpus(owner, project, "中文", {"z.txt": CHINESE}, language="zh")


def spans(client, project, c, title, source, *marks):
    """Span layer with a mark (text, label) on the first place of each text after the one before."""
    r = client.post(
        f"/api/projects/{project['id']}/layers",
        json={
            "corpus_id": c["id"],
            "kind": "span",
            "name": "偏误",
            "label_set_id": label_set(client, "learner-errors")["id"],
        },
    )
    assert r.status_code == 200, r.text
    drain()
    layer, at = r.json()["id"], 0
    for marked, label in marks:
        at = source.index(marked, at)
        r = client.post(
            f"/api/layers/{layer}/spans",
            json={
                "document_id": document(client, c, title),
                "start_cp": at,
                "end_cp": at + len(marked),
                "label": label,
            },
        )
        assert r.status_code == 200, r.text
        at += len(marked)
    return {"span": layer}


def search(client, c, query, **kw):
    """Hits in document order."""
    body = {"scope": scope(c), "query": query, "sort": "position", **kw}
    r = client.post("/api/search", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def count(client, c, query, **kw):
    return search(client, c, query, **kw)["counts"]["hits"]


def test_spans_cover_words(owner, project, english):
    """Only `known` of well-known is marked; a mark on a comma is a hit without a word in it."""
    layers = spans(
        owner,
        project,
        english,
        "a",
        ENGLISH,
        ("known", "用词"),
        (",", "标点"),
        ("it works", "时态"),
    )
    assert count(owner, english, "known[偏误]", layers=layers) == 1
    assert count(owner, english, "well[偏误]", layers=layers) == 0
    assert count(owner, english, "known[时态]", layers=layers) == 0
    # a word begins inside the span: both words of `it works`, one hit for the span itself
    assert count(owner, english, "it[时态]", layers=layers) == 1
    assert count(owner, english, "works[时态]", layers=layers) == 1
    got = search(owner, english, "[偏误]", layers=layers)
    assert got["counts"]["hits"] == 3 and got["counts"]["sentences"] == 2
    marked = [(ENGLISH[h["start_cp"] : h["end_cp"]], h["match"]) for h in got["items"]]
    assert marked == [("known", "known"), (",", ","), ("it works", "it works")]
    assert [h["sentence_index"] for h in got["items"]] == [0, 0, 1]
    assert count(owner, english, "[标点]", layers=layers) == 1
    # the frequency of labels counts spans, also the one on the comma; per million of all twelve words
    stat = run_stat(
        owner,
        "frequency",
        {
            "scope": scope(english),
            "unit": "span_label",
            "layers": layers,
            "min_freq": 1,
        },
    )
    rows = {r["key"]: r["values"] for r in stat["rows"]}
    assert {k: v["freq"] for k, v in rows.items()} == {"用词": 1, "标点": 1, "时态": 1}
    assert rows["标点"]["per_million"] == pytest.approx(1e6 / 12)


def test_a_span_with_conditions_is_one_hit(owner, project, chinese):
    """`去 了 学校` is one hit of three words, kept or left out by the sentence it begins in."""
    layers = spans(
        owner,
        project,
        chinese,
        "z",
        CHINESE,
        ("去 了 学校", "时态"),
        ("去 了 学校", "时态"),
        ("走 了", "用词"),
    )
    for q, hits in (
        ("[时态]", 2),
        ("[时态] +他", 1),
        ("[时态] -他", 1),
        ("[时态] +学校", 2),
        ("[时态] +他 +今天", 0),
        ("[偏误] +他", 2),
        ("去[时态] +他", 1),
    ):
        assert count(owner, chinese, q, layers=layers) == hits, q
    stat = run_stat(
        owner,
        "distribution",
        {
            "scope": scope(chinese),
            "query": "[时态] +他",
            "layers": layers,
            "field": "position",
            "bins": 2,
        },
    )
    assert stat["totals"]["hits"] == 1
    r = owner.post(
        f"/api/projects/{project['id']}/samples",
        json={
            "search": {
                "definition": {
                    "scope": scope(chinese),
                    "query": "[时态] +他",
                    "layers": layers,
                }
            },
            "n": 5,
            "seed": 1,
            "layer": {
                "name": "抽样",
                "label_set_id": label_set(owner, "learner-errors")["id"],
            },
        },
    )
    assert r.status_code == 200, r.text
    sampled = owner.get(f"/api/layers/{r.json()['layer']['id']}/spans").json()["items"]
    assert [s["text"] for item in sampled for s in item["spans"]] == ["去 了 学校"]


def test_a_span_is_distributed_where_its_first_word_is(owner, project, english):
    """Document a has ten words, so ten parts hold a word each; b has two."""
    layers = spans(
        owner,
        project,
        english,
        "a",
        ENGLISH,
        ("known", "用词"),  # third word
        (",", "标点"),  # after `result`, the fourth
        ("it works", "时态"),  # seventh and eighth
        (", He", "主谓一致"),  # ninth
        (",", "标点"),  # at the end of the text, after the tenth
    )

    def parts(query):
        stat = run_stat(
            owner,
            "distribution",
            {
                "scope": {"corpus_id": english["id"], "filter": {"part": "a"}},
                "query": query,
                "layers": layers,
                "field": "position",
                "bins": 10,
            },
        )
        return [k + 1 for k, r in enumerate(stat["rows"]) if r["values"]["hits"]]

    url = f"/api/corpora/{english['id']}/documents/{document(owner, english, 'a')}"
    assert (
        owner.patch(
            url, json={"set": {"part": "a"}, "base": {"part": None}}
        ).status_code
        == 200
    )
    drain()
    assert parts("[用词]") == [3]
    assert parts("[标点]") == [4, 10]
    assert parts("[时态]") == [7]
    assert parts("[主谓一致]") == [9]


def test_a_span_before_every_word_is_at_the_first(owner, project):
    source = ", He stopped here ."
    c = make_corpus(owner, project, "开头", {"a.txt": source})
    layers = spans(owner, project, c, "a", source, (",", "标点"))
    stat = run_stat(
        owner,
        "distribution",
        {
            "scope": scope(c),
            "query": "[标点]",
            "layers": layers,
            "field": "position",
            "bins": 3,
        },
    )
    assert [r["values"]["hits"] for r in stat["rows"]] == [1, 0, 0]


def test_tokens_of_a_layer_are_counted_by_word(owner, project, english):
    """A token of two words is two hits, a token without a word none, a dependency on a number none; with the
    system values the index and an unreviewed layer agree."""
    pos = make_layer(owner, project, english, "pos")
    dep = make_layer(owner, project, english, "dep")
    pos["_doc"] = dep["_doc"] = document(owner, english, "a")
    both = {"pos": pos["id"], "dep": dep["id"]}
    for q, hits in (
        ("{pos=ADJ}", 3),  # well, known, Fine
        ("{pos=NUM}", 0),
        ("known{pos=ADJ}", 1),
        ("well known/ADJ", 1),
        ("{dep=amod}", 0),
        ("{dep=nummod}", 0),
        ("{dep=advmod}", 1),
        ("{dep=nsubj}", 1),
        ("{lemma=well}", 1),  # the index has the lemmas, with a layer as without
        ("{lemma=well,pos=ADJ}", 1),
        ("{lemma=known,dep=amod}", 0),
    ):
        assert count(owner, english, q) == hits, q
        assert count(owner, english, q, layers=both) == hits, (q, "layer")
    # reviewed: `result` a verb, `really` on the number, `well-known` on `result`
    for layer, token, new in (
        (pos, 3, {"label": "VERB"}),
        (dep, 5, {"label": "advmod", "head": 3}),
        (dep, 1, {"label": "amod", "head": 4}),
    ):
        r = act(owner, layer, 0, token + 1, "modify", **new)
        assert r.status_code == 200, r.text
    for q, without, with_ in (
        ("{pos=VERB}", 1, 2),
        ("result{pos=VERB}", 0, 1),
        ("{dep=advmod}", 1, 0),
        ("{dep=amod}", 0, 2),
        ("known{dep=amod}", 0, 1),
    ):
        assert count(owner, english, q) == without, q
        assert count(owner, english, q, layers=both) == with_, q
    stat = run_stat(
        owner,
        "frequency",
        {"scope": scope(english), "unit": "deprel", "layers": both, "min_freq": 1},
    )
    freq = {r["key"]: r["values"]["freq"] for r in stat["rows"]}
    assert freq["amod"] == 2 and "advmod" not in freq


def test_dependencies_written_back_are_indexed(owner, project, monkeypatch):
    """Chinese dependency pre-annotation fills `tokens`: one new index at the end, with the dependencies."""
    from services.api.db import session
    from services.api.models import Job

    def jobs():
        with session() as db:
            return db.query(Job).filter(Job.kind == "index").count()

    def parse(doc):
        for s in doc.sentences:
            for i, t in enumerate(s.tokens):
                t.head, t.deprel = ((0, "root"), (1, "nsubj"))[min(i, 1)]

    monkeypatch.setattr(nlp, "annotate_dependencies_zh", parse)
    c = make_corpus(
        owner,
        project,
        "预标",
        {"a.txt": CHINESE, "b.txt": "他 走 了 。"},
        language="zh",
    )
    body = {"scope": scope(c), "query": "{dep=nsubj}"}
    error(owner.post("/api/search", json=body), 422, "INVALID_LAYER", "无依存层")
    before = jobs()
    first = owner.get(f"/api/corpora/{c['id']}").json()["index_version"]
    layer = make_layer(owner, project, c, "dep")
    assert layer["status"] == "ready"
    drain()
    view = owner.get(f"/api/corpora/{c['id']}").json()
    assert jobs() == before + 1 and view["index_version"] != first
    assert view["status"] == "ready" and view["index_pending"] is False
    assert count(owner, c, "{dep=nsubj}") == 4 + 4 + 2 + 2  # all words but the first
    assert count(owner, c, "昨天{dep=nsubj}") == 1
