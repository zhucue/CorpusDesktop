"""P10 statistics (contracts/p10.md §一、二、四、五) against the pure-Python reference (tests/golden/p10-stats.json),
from documents in memory and from a CWB index (engine.stats.documents)."""

import json
import math
import random
from collections import Counter

import pytest
from engine_reference import load_docs, words_of
from stats_p10_reference import GOLDEN, with_meta

from engine import antconc, compare, metrics, query, sketch, stats, vocab
from engine.metrics import Doc
from engine.stats import Word
from tests.engine.searching import Search, build

GOLD = json.loads(GOLDEN.read_text(encoding="utf-8"))
TOL = 1e-9


def close(a, b):
    if isinstance(a, float) or isinstance(b, float):
        return a is not None and b is not None and abs(a - b) <= TOL * max(1, abs(b))
    return a == b


def as_docs(docs):
    return [
        Doc(
            f"d{i}",
            d.title,
            d.language,
            d.metadata,
            [
                [Word(w.form, w.pos, w.lemma, w.head, w.deprel) for w in words]
                for words in words_of(d)
            ],
        )
        for i, d in enumerate(docs)
    ]


@pytest.fixture(scope="module")
def mem():
    return as_docs(with_meta(load_docs()))


@pytest.fixture(scope="module")
def ud(tmp_path_factory):
    d = tmp_path_factory.mktemp("stats_p10")
    docs = with_meta(load_docs())
    build(d, docs, "conllu", "ud_en")
    return d, docs


def indexed(ud):
    """Documents as the worker builds them: tokens from the index, title / language / metadata alongside."""
    d, docs = ud
    by_id = {f"d{i}": doc for i, doc in enumerate(docs)}
    return [
        Doc(i, by_id[i].title, by_id[i].language, by_id[i].metadata, sents)
        for i, sents in stats.documents(antconc.word_sequence(d, "ud_en"))
    ]


def test_golden_file_matches_reference():
    pytest.importorskip("scipy")
    from stats_p10_reference import golden

    assert json.loads(json.dumps(golden())) == GOLD


def check_metrics(docs):
    for case in GOLD["text_metrics"]:
        t = metrics.table(docs, group_by="part", window=case["window"])
        got = {r["key"]: r["values"] for r in t.rows}
        assert set(got) == set(case["documents"])
        for doc, want in case["documents"].items():
            for k, v in want.items():
                assert close(got[doc][k], v), (doc, k, got[doc][k], v)
        for k, groups in case["groups"].items():
            for g, w in zip(t.totals["groups"][k], groups):
                assert g["value"] == w["value"] and g["documents"] == w["documents"], k
                assert close(g["mean"], w["mean"]) and close(g["sd"], w["sd"]), (
                    k,
                    g,
                    w,
                )
        assert t.totals["documents"] == 16
        assert any("少于 100" in n for n in t.totals["notes"])


def check_vocab(docs):
    entries, levels = vocab.builtin()
    want = GOLD["vocab"]
    t = vocab.profile(docs, dict(entries), levels, "en")
    assert t.totals["words"] == want["words"]
    for r in t.rows:
        w = want["corpus"][r["key"]]
        for k in ("tokens", "types", "coverage"):
            assert close(r["values"][k], w[k]), (r["key"], k)
    by_doc = vocab.profile(docs, dict(entries), levels, "en", by="document")
    keys = [c["key"] for c in by_doc.columns][2:]
    for r in by_doc.rows:
        for k, level in zip(keys, [*levels, vocab.OFF_LIST]):
            assert close(r["values"][k], want["documents"][r["key"]][level]), (
                r["key"],
                level,
            )


def check_sketch(docs):
    for case in GOLD["sketch"]:
        t = sketch.sketch(docs, case["lemma"], min_freq=case["min_freq"], top=10_000)
        assert t.totals["node_freq"] == case["node_freq"]
        assert {r["key"]: r["freq"] for r in t.totals["relations"]} == case["relations"]
        got = {r["key"]: r["values"] for r in t.rows}
        assert set(got) == set(case["rows"]), case["lemma"]
        for key, w in case["rows"].items():
            for k, v in w.items():
                assert close(got[key][k], v), (key, k)


def test_metrics_vocab_sketch_in_memory(mem):
    check_metrics(mem)
    check_vocab(mem)
    check_sketch(mem)


@pytest.mark.cwb
def test_metrics_vocab_sketch_from_index(ud):
    docs = indexed(ud)
    assert [d.id for d in docs] == [f"d{i}" for i in range(16)]
    check_metrics(docs)
    check_vocab(docs)
    check_sketch(docs)


def compare_items(hits, sizes, meta):
    items = []
    for g in ("a", "b"):
        ds = [d for d in sizes if meta[d]["part"] == g]
        items.append(
            {
                "label": g,
                "scope_name": f"part {g}",
                "query": "the",
                "hits": {d: hits.get(d, 0) for d in ds},
                "sizes": {d: sizes[d] for d in ds},
                "meta": meta,
                "search_query": "the",
                "search_scope": {"corpus_id": "c", "filter": {"part": g}},
                "corpus_id": "c",
                "base_filter": {"part": g},
            }
        )
    return items


def check_compare(items):
    want = GOLD["compare"]
    t = compare.table(items, test="groups")
    for r, w in zip(t.rows, want["items"]):
        for k, v in w.items():
            assert close(r["values"][k], v), k
    assert close(t.totals["comparison"]["ll"], want["ll"])
    assert close(t.totals["comparison"]["log_ratio"], want["log_ratio"])
    mw = t.totals["test"]
    assert close(mw["u"], want["mann_whitney"]["u"]) and close(
        mw["p"], want["mann_whitney"]["p"]
    )
    sp = compare.table(items, by="n", numeric=True, test="spearman")
    for got, w in zip(sp.totals["test"]["items"], want["spearman"]):
        assert (
            got["n"] == w["n"]
            and close(got["rho"], w["rho"])
            and close(got["p"], w["p"])
        )
    assert [r["values"]["value"] for r in sp.rows] == list(range(16))
    row = sp.rows[3]
    assert row["values"]["per_million_2"] is None  # document 3 is in part a only
    assert row["searches"][0]["search_scope"] == {
        "corpus_id": "c",
        "filter": {"part": "a", "n": 3},
    }


def test_compare_in_memory(mem):
    want = GOLD["compare"]
    sizes = {d.id: sum(len(s) for s in d.sentences) for d in mem}
    check_compare(compare_items(want["doc_hits"], sizes, {d.id: d.meta for d in mem}))


@pytest.mark.cwb
def test_compare_from_index(ud):
    d, docs = ud
    hits = Counter(r.doc_id for r in Search(d, "ud_en").rows("the"))
    seq = antconc.word_sequence(d, "ud_en")
    sizes = {doc: n for doc, _, n in seq.entries}
    assert dict(hits) == {k: v for k, v in GOLD["compare"]["doc_hits"].items() if v}
    assert stats.totals(seq)["documents"] == 16
    check_compare(
        compare_items(
            hits, sizes, {f"d{i}": doc.metadata for i, doc in enumerate(docs)}
        )
    )


def test_compare_validation():
    item = compare_items({}, {"d0": 10}, {"d0": {"part": "a", "n": 0}})
    with pytest.raises(ValueError):
        compare.table(item[:1], test="groups")
    with pytest.raises(ValueError):
        compare.table(item, test="spearman")
    t = compare.table(item)
    assert (
        t.totals["comparison"]["ll"] is None
        and t.totals["comparison"]["log_ratio"] is None
    )  # no hits in either item
    assert t.rows[0]["search_scope"] == {"corpus_id": "c", "filter": {"part": "a"}}


def test_the_likelihood_of_two_items_is_that_of_keywords():
    """contracts/p15.md §6.2: 8 of 100 words against 2 of 300. Four terms, by hand:
    2·(8 ln 3.2 + 92 ln(92/97.5) + 2 ln(4/15) + 298 ln(298/292.5)) = 13.742…; the two-term formula gives 13.323…"""
    items = compare_items(
        {}, {"d0": 100, "d1": 300}, {"d0": {"part": "a"}, "d1": {"part": "b"}}
    )
    items[0]["hits"], items[1]["hits"] = {"d0": 8}, {"d1": 2}
    want = 2 * (
        8 * math.log(8 / 2.5)
        + 92 * math.log(92 / 97.5)
        + 2 * math.log(2 / 7.5)
        + 298 * math.log(298 / 292.5)
    )
    found = compare.table(items).totals["comparison"]
    assert found["ll"] == pytest.approx(want)
    assert found["ll"] == antconc.log_likelihood(8, 2, 100, 300, "ll4")
    assert found["log_ratio"] == pytest.approx(math.log2(12))


def test_tests_match_scipy():
    ss = pytest.importorskip("scipy.stats")
    rng = random.Random(7)
    for _ in range(200):
        x = [
            rng.choice([0, 0, 1.5, 2, rng.random() * 50])
            for _ in range(rng.randint(1, 30))
        ]
        y = [rng.choice([0, 3, rng.random() * 50]) for _ in range(rng.randint(1, 30))]
        got, want = (
            compare.mann_whitney(x, y),
            ss.mannwhitneyu(x, y, method="asymptotic", use_continuity=False),
        )
        if got["p"] is not None:
            assert (
                abs(got["u"] - min(want.statistic, len(x) * len(y) - want.statistic))
                < 1e-9
                and abs(got["p"] - want.pvalue) < 1e-9
            )
        n = rng.randint(3, 50)
        a = [rng.choice([1, 2, rng.random()]) for _ in range(n)]
        b = [rng.choice([0, rng.random()]) for _ in range(n)]
        got, want = compare.spearman(a, b), ss.spearmanr(a, b)
        if got["rho"] is not None:
            assert (
                abs(got["rho"] - want.statistic) < 1e-9
                and abs(got["p"] - want.pvalue) < 1e-9
            )


def test_mann_whitney_and_spearman_edges():
    assert compare.mann_whitney([1, 1], [1, 1])["p"] is None
    assert compare.mann_whitney([], [1])["u"] is None
    assert compare.spearman([1, 2], [3, 4])["rho"] is None
    assert compare.spearman([1, 2, 3], [5, 5, 5])["rho"] is None
    perfect = compare.spearman([1, 2, 3, 4], [10, 20, 30, 40])
    assert perfect["rho"] == 1 and perfect["p"] == 0


def test_metric_definitions():
    words = ["a", "b", "a", "c"] * 30  # 120 words, 3 types
    doc = Doc("x", "t", "en", {}, [[Word(w, "NOUN", w) for w in words]])
    m = metrics.document_metrics(doc, window=50)
    assert m["ttr"] == pytest.approx(3 / 120)
    assert m["sttr"] == pytest.approx(3 / 50)  # two full windows of 50
    assert m["mean_dependency_distance"] is None
    assert m["lexical_density"] == 1
    assert metrics.syllables("readable") == 3 and metrics.syllables("make") == 1
    assert metrics.syllables("rhythm") == 1 and metrics.syllables("table") == 2
    zh = Doc(
        "z",
        "t",
        "zh",
        {},
        [
            [
                Word("我", "r", "我", 2, "nsubj"),
                Word("喜欢", "v", "喜欢", 0, "root"),
                Word("读书", "vn", "读书", 2, "obj"),
            ]
        ],
    )
    m = metrics.document_metrics(zh)
    assert m["words"] == 3 and m["lexical_density"] == pytest.approx(2 / 3)
    assert m["flesch_reading_ease"] is None and m["sttr"] is None and m["mtld"] is None
    assert m["mean_dependency_distance"] == pytest.approx((1 + 1) / 2)
    t = metrics.table([zh], metrics=["ttr"], group_by="year")
    assert [c["key"] for c in t.columns] == ["title", "language", "group", "ttr"]
    assert t.totals["groups"]["ttr"] == [
        {"value": "（无）", "documents": 1, "mean": 1.0, "sd": None}
    ]
    with pytest.raises(ValueError):
        metrics.table([zh], metrics=["nope"])


def test_mtld_known_value():
    # forward: a b a b → TTR 1, 1, 2/3 (> .72? no: 0.667 ≤ .72) → factor after 3 words, then "b" (TTR 1)
    words = list("abab")
    assert metrics._mtld_pass(words, 0.72) == pytest.approx(4 / 1)


def test_vocab_list_parse_and_chinese_profile():
    text = "﻿词,等级\n学习,HSK 2\n# 注释\n\n朋友,HSK 1\n学习,HSK 3\n书\tHSK 1\n中华人民共和国,HSK 10\n"
    entries, levels, dup = vocab.parse(text, "zh")
    assert levels == ["HSK 1", "HSK 2", "HSK 10"] and dup == 1
    assert dict(entries)["学习"] == "HSK 2"
    named, order, _ = vocab.parse("cat,AWL\ndog,basic\nCat,basic\n", "en")
    assert order == ["AWL", "basic"] and dict(named) == {"cat": "AWL", "dog": "basic"}
    for bad in ("", "# only\n", "word\n"):
        with pytest.raises(vocab.ListError):
            vocab.parse(bad, "zh")
    doc = Doc(
        "z",
        "作文",
        "zh",
        {"grade": 3},
        [
            [Word("我", "r"), Word("学习", "v"), Word("书", "n")],
        ],
    )
    t = vocab.profile([doc], dict(entries), levels, "zh")
    got = {r["key"]: r["values"] for r in t.rows}
    assert (
        got["HSK 1"]["tokens"] == 1
        and got["HSK 2"]["tokens"] == 1
        and got["表外"]["tokens"] == 1
    )
    assert got["HSK 2"]["coverage"] == pytest.approx(100 / 3)
    assert {r["key"]: r["search_query"] for r in t.rows}["表外"] == '"我"'
    assert t.totals["off_list"] == [{"item": "我", "freq": 1, "search_query": '"我"'}]
    by_field = vocab.profile([doc], dict(entries), levels, "zh", by="grade")
    assert by_field.rows[0]["key"] == "3" and by_field.rows[0]["values"][
        "level_1"
    ] == pytest.approx(100 / 3)
    for r in t.rows:
        if r["search_query"]:
            query.parse(r["search_query"])


@pytest.mark.parametrize("language", ["en", "zh", "ja"])
def test_off_list_case_variants(language):
    doc = Doc("d", "文", language, {}, [[Word("Food"), Word("food")]])
    table = vocab.profile([doc], {}, [], language)
    assert table.rows[0]["values"]["types"] == 1
    (item,) = table.totals["off_list"]
    assert (item["item"], item["freq"]) == ("food", 2)


def test_builtin_ngsl():
    entries, levels = vocab.builtin()
    assert len(entries) == 2809 and levels == [
        "频率排名 1–1000",
        "频率排名 1001–2000",
        "频率排名 2001–2809",
    ]
    table = dict(entries)
    assert (
        table["the"] == "频率排名 1–1000"
        and table["true"] == table["i"] == "频率排名 1–1000"
    )
    assert table["thirst"] == "频率排名 2001–2809"


def test_sketch_collocate_spelling_tie():
    sentences = [
        [Word(form, head=2, deprel="compound"), Word("waste")]
        for form in ("Food", "FOOD")
    ]
    (row,) = sketch.sketch([Doc("d", "文", "en", {}, sentences)], "waste").rows
    assert row["values"]["collocate"] == "food"
    assert row["search_query"] == '"food"{dep=compound} +"waste"'


def test_sketch_queries_and_diff(mem):
    t = sketch.sketch(mem, "make", min_freq=1)
    objs = {
        r["values"]["collocate"]: r
        for r in t.rows
        if r["values"]["relation"] == "object"
    }
    assert {"mistake", "statement"} <= set(objs)
    assert objs["mistake"]["search_query"] == '"mistakes"{dep=obj} +"made"'
    for r in t.rows:
        for k in ("search_query", "search_query_reverse"):
            if r.get(k):
                query.parse(r[k])
    labels = [r["label"] for r in t.totals["relations"]]
    assert labels[:2] == ["主语", "宾语"] and "at + N" in labels
    d = sketch.diff(mem, "make", "say", min_freq=1, top=5)
    assert d.totals["node_freq_a"] == t.totals["node_freq"]
    for rel in d.totals["relations"]:
        rows = [r["values"] for r in d.rows if r["values"]["relation"] == rel["key"]]
        groups = [r["group"] for r in rows]
        assert groups == sorted(groups, key=["a", "common", "b"].index)
        for r in rows:
            assert r["diff"] == pytest.approx(
                (r["logdice_a"] or 0) - (r["logdice_b"] or 0)
            )
            assert (r["group"] == "a") == (r["freq_b"] == 0 and r["freq_a"] >= 1)
    with pytest.raises(ValueError):
        sketch.diff(mem, "make", "Make")
    say = sketch.sketch(mem, "say", pos_tags={"NOUN"})
    assert say.totals["node_freq"] == 0 and say.rows == []


def test_method_appendix_cites_p10_metrics():
    from engine import methods

    stats_ = [
        {
            "method": "text_metrics",
            "params": {
                "metrics": None,
                "group_by": "year",
                "sttr_window": 1000,
                "top": 2000,
            },
            "scope": "作文",
            "totals": {
                "documents": 2,
                "words": 300,
                "notes": ["1 篇文档词数少于 100"],
                "groups": {"ttr": []},
            },
            "columns": [
                "title",
                "language",
                "ttr",
                "sttr",
                "mtld",
                "lexical_density",
                "mean_dependency_distance",
                "flesch_reading_ease",
                "flesch_kincaid_grade",
            ],
        },
        {
            "method": "vocab_profile",
            "params": {
                "list_id": "x",
                "by": "document",
                "vocab_list": {
                    "name": "NGSL 1.2",
                    "license": "CC BY-SA 4.0",
                    "builtin": True,
                },
            },
            "scope": "作文",
            "totals": {"words": 300, "off_list": [{"item": "x"}]},
            "columns": ["item", "words", "level_1", "off_list"],
        },
        {
            "method": "compare",
            "params": {
                "items": [
                    {"label": label, "search": {"definition": {"query": q}}}
                    for label, q in [("A", "the"), ("B", "a")]
                ],
                "test": "groups",
            },
            "scope": "作文",
            "conditions": ["A：`the`", "B：`a`"],
            "totals": {
                "items": 2,
                "test": {
                    "method": "mann_whitney",
                    "u": 4.0,
                    "n": 10,
                    "p": 0.07225408757011434,
                },
            },
            "columns": ["label", "hits", "per_million"],
        },
        {
            "method": "sketch_diff",
            "params": {"lemma_a": "big", "lemma_b": "large"},
            "scope": "作文",
            "totals": {},
            "columns": [
                "relation_label",
                "collocate",
                "logdice_a",
                "logdice_b",
                "diff",
            ],
        },
    ]
    out = methods.build({"stats": stats_}, "apa")
    md, refs = out["markdown"], "\n".join(out["citations"])
    for name in (
        "McCarthy",
        "Liu, H.",
        "Flesch, R.",
        "Kincaid",
        "Ure",
        "Browne",
        "Mann, H. B.",
        "Kilgarriff, A., Rychlý",
        "Kilgarriff, A., Baisa",
        "Rychlý, P.",
    ):
        assert name in refs, name
    assert "Spearman" not in refs
    assert "按字段 year 分组汇总" in md and "词表 NGSL 1.2（CC BY-SA 4.0）" in md
    assert (
        "A：`the`" in md
        and "B：`a`" in md
        and "Mann-Whitney U" in md
        and "n 为 10 篇" in md
        and "correct = FALSE" in md
    )
    assert "词元 A big" in md and "off_list" not in md and "groups" not in md
    assert "说明：1 篇文档词数少于 100" in md
