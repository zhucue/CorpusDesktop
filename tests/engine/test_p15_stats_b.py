"""P15-B examples and Plot comparisons, independent of production corpora except test_plot_exports."""

import pytest

from engine import antconc, compare, methods, query, stats
from tests.engine import hit_inputs
from tests.engine import test_antconc_acceptance as acc
from tests.engine.antconc import loader
from tests.engine.searching import Search, build, document


@pytest.mark.parametrize(
    "text,value,kind,tagset,want",
    [
        ("th*/DET", "this", "word", "upos", "this/DET"),
        ("waste/NOUN", "waste", "word", "upos", "waste/NOUN"),
        ("to", "ADP", "pos", "upos", "to/ADP"),
        ("需要/v", "v", "pos", "jieba", '需要/"v"'),
        ("研究/v", "vn", "pos", "jieba", "研究/vn"),
        ("went", "go", "lemma", "upos", "went{lemma=go}"),
        (
            "went{lemma=go|went,dep=root}",
            "go",
            "lemma",
            "upos",
            "went{dep=root,lemma=go}",
        ),
        (
            "th*/DET{lemma=this}[用词]",
            "this",
            "word",
            "upos",
            "this/DET{lemma=this}[用词]",
        ),
        ("st*/VERB|th*/DET", "this", "word", "upos", "this/DET"),
        ("go|went", "VERB", "pos", "upos", "go/VERB|went/VERB"),
        ("go|went", "go", "lemma", "upos", None),
        (
            "make $1-1 decision",
            "VERB DET NOUN",
            "pos",
            "upos",
            "make/VERB /DET decision/NOUN",
        ),
        (
            "make $2 decision",
            "make a good decision",
            "word",
            "upos",
            "make a good decision",
        ),
        ("make $2 decision", "VERB DET NOUN", "pos", "upos", None),
        ("make/v $2 decision", "make a decision", "word", "upos", None),
        ("语言", "語言", "word", "jieba", '"語言"'),
    ],
)
def test_merge(text, value, kind, tagset, want):
    anchor = query.parse(text, tagset).anchor
    got = query.merge_items(
        anchor, value.split(), kind, tagset, False, tagset == "jieba", False
    )
    assert got == want
    if got:
        query.parse(got, tagset)


def test_exact_pos():
    assert set(query.resolve_pos("v", "jieba")) >= {"v", "vn", "vd"}
    assert query.parse('/"v"', "jieba").anchor.slots[0][0].pos == ("v",)
    assert query.parse('{pos="v"}', "jieba").anchor.slots[0][0].attrs == {"pos": ("v",)}
    assert (
        antconc.Unit.of("pos", None, "jieba", False, {"pos"}).slot("v", "jieba")
        == '{pos="v"}'
    )
    for t in ["语言", "语言|語言"]:
        assert (
            query.merge_items(
                query.parse(t, "jieba").anchor, ["n"], "pos", "jieba", False, True, True
            )
            is None
        )


@pytest.mark.cwb
def test_ten_words(tmp_path):
    text = "I went to him. He wants to go to Paris."
    doc = document(
        text,
        [("I", "PRON"), ("went", "VERB", "go"), ("to", "ADP"), ("him", "PRON")],
        [
            ("He", "PRON"),
            ("wants", "VERB"),
            ("to", "PART"),
            ("go", "VERB", "go"),
            ("to", "ADP"),
            ("Paris", "PROPN"),
        ],
    )
    build(tmp_path, [doc])
    search = Search(tmp_path)

    def check(q, by, expected, **kw):
        rows = hit_inputs.breakdown(search.seq, q, by, **kw).rows
        assert {r["search_query"]: r["values"]["freq"] for r in rows} == expected
        for row in rows:
            near = (
                antconc.CollocateFilter(**row["search_collocate"])
                if row.get("search_collocate")
                else None
            )
            assert (
                search.count(
                    row["search_query"], no_cross=row["search_no_cross"], collocate=near
                )
                == row["values"]["freq"]
            )
        return rows

    rows = check("to", "pos", {"to/ADP": 2, "to/PART": 1})
    assert not any(r["search_no_cross"] for r in rows)
    check("to", "left1", {"went to": 1, "wants to": 1, "go to": 1})
    assert all(
        r["search_no_cross"]
        for r in check("to/ADP", "right1", {"to/ADP him": 1, "to/ADP paris": 1})
    )
    check("him", "right1", {"him he": 1})
    check("him", "right1", {}, no_cross=True)
    row = check("he +paris", "left1", {"he +paris": 1}, no_cross=False)[0]
    assert row["search_collocate"] == {
        "word": "him",
        "window_left": 1,
        "window_right": 0,
    }


def test_plot_numbers():
    docs = []
    for doc, n, segments, last in [
        ("ten", 1646, [0, 1, 1, 0, 1, 2, 0, 1, 1, 0], False),
        ("two", 783, [7, 8, 5, 4, 14, 7, 6, 8, 9, 6], True),
    ]:
        words = ["x"] * n
        for k, count in enumerate(segments):
            start = n * k // 10
            words[start : start + count] = ["y"] * count
        if last:
            words[-1] = "y"
        docs.append((doc, words))
    seq = antconc.MemoryWordSequence(docs + [("short", ["x", "y"]), ("empty", [])])

    def plot(q):
        hits = seq.search_rows(query.parse(q), sort="position")
        return stats.plot(seq, hits, q, {d: d for d, _, _ in seq.entries})

    table = plot("y")
    assert table.totals == {
        "documents": 4,
        "documents_hit": 3,
        "tokens": 2431,
        "hits": 83,
        "per_million": 83 / 2431 * 1e6,
    }
    two, ten, short = table.rows
    assert ten["values"] == {
        "document": "ten",
        "tokens": 1646,
        "hits": 7,
        "per_million": 4252.734,
        "dispersion": 0.695,
        "segments": [0, 1, 1, 0, 1, 2, 0, 1, 1, 0],
    }
    assert two["values"] == {
        "document": "two",
        "tokens": 783,
        "hits": 75,
        "per_million": 95785.441,
        "dispersion": 0.884,
        "segments": [7, 8, 5, 4, 14, 7, 6, 8, 9, 6],
    }
    assert short["values"]["dispersion"] == 0.667 and short["plot"] == [100]
    multi = next(r for r in plot("x y").rows if r["key"] == "short")
    assert multi["values"]["segments"] == [0] * 5 + [1] + [0] * 4 and multi["plot"] == [
        0
    ]


@pytest.mark.parametrize(
    "it",
    [it for it in loader.items() if it["id"].startswith("luxun.plot_")],
    ids=lambda it: it["id"],
)
def test_plot_exports(it):
    acc._available(it)
    seq = acc._python_seq(it["corpus"]["target"])
    q = it["settings"]["search_query"]
    hits = seq.search_rows(query.parse(q), sort="position")
    table = stats.plot(seq, hits, q, {d: d for d, _, _ in seq.entries})
    expected = loader.read_expected(it["expected"][0]).dicts()
    assert [
        (v["document"], v["tokens"], v["hits"], v["per_million"], v["dispersion"])
        for v in (r["values"] for r in table.rows)
    ] == [
        (
            r["FilePath"],
            int(r["FileTokens"]),
            int(r["Freq"]),
            float(r["NormFreq"]),
            float(r["Dispersion"]),
        )
        for r in expected
    ]
    assert table.totals["hits"] == sum(int(r["Freq"]) for r in expected)
    assert table.totals["documents_hit"] == len(expected)


def test_groups():
    mw = compare.mann_whitney([0, 100, 200, 200, 500], [200, 300, 400, 600, 700])
    signed = compare.wilcoxon(
        [500, 300, 400, 200, 600, 100, 700, 300], [200, 300, 100, 300, 200, 0, 200, 100]
    )
    assert (
        mw["u"],
        mw["n"],
        round(mw["z"], 3),
        round(mw["p"], 4),
        round(mw["r"], 3),
    ) == (4, 10, -1.798, 0.0723, 0.568)
    assert (
        signed["v"],
        signed["n"],
        signed["zeros"],
        round(signed["z"], 3),
        round(signed["p"], 4),
        round(signed["r"], 3),
    ) == (26.5, 7, 1, -2.12, 0.034, 0.801)
    assert "本例为 0.567" in methods._test_formula("wilcoxon", signed)
    for test, reason in [
        (
            compare.mann_whitney([0] * 3, [1] * 12),
            "文档太少（3 篇、12 篇），每组至少 5 篇才检验。" + compare.SMALL,
        ),
        (compare.mann_whitney([1] * 5, [1] * 6), "各文档的频次全部相同，无法检验"),
        (compare.wilcoxon([1] * 7, [1] * 7), "两项在每篇文档里的频次都相同，无法检验"),
        (
            compare.wilcoxon([1] * 7, [2] * 4 + [1] * 3),
            "两项频次不同的文档只有 4 篇，至少 6 篇才检验。" + compare.SMALL,
        ),
    ]:
        assert test["reason"] == reason and all(
            test[k] is None for k in ("u", "v", "p", "r", "z")
        )
    assert round(antconc.log_likelihood(120, 60, 100000, 80000), 3) == 9.244
    assert round(antconc.effect_size(120, 60, 100000, 80000, "log_ratio"), 3) == 0.678


def test_spearman_reproduction_columns():
    formula = methods._test_formula("spearman", {})
    assert "x 为所选数值字段一列，y 为该查询的每百万词一列" in formula
    assert 'cor.test(x, y, method = "spearman", exact = FALSE)' in formula
    assert "分析 › 相关 › 双变量，勾选“斯皮尔曼”" in formula
