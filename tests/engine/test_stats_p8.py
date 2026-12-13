"""P8 options of the statistics (contracts/p8.md §一~§四, contracts/p15.md §6.2) against the pure-Python reference
(tests/golden/p8-stats.json)."""

import json
from collections import Counter

import pytest
from engine_reference import load_docs
from stats_p8_reference import (
    GOLDEN,
    TR_HITS,
    TR_OTHERS,
    TR_TOKENS,
    golden,
    ref_dispersion,
)

from engine import antconc, query, stats, translations
from tests.engine.searching import Search, build, document
from tests.engine.test_stats import (
    close,
    collocations,
    frequency,
    keywords,
    same,
    words,
)

GOLD = json.loads(GOLDEN.read_text(encoding="utf-8"))
CWB_CASES = [c for c in GOLD["cases"] if c["method"] != "translations"]
TR_CASES = [c for c in GOLD["cases"] if c["method"] == "translations"]


def test_golden_file_matches_reference():
    assert same(golden(), GOLD)


@pytest.fixture(scope="module")
def ud(tmp_path_factory):
    d = tmp_path_factory.mktemp("stats_p8")
    build(d, load_docs(), "conllu", "ud_en")
    return d


def part(i):
    return "a" if i < 8 else "b"


def dispersion(seq, parts="document", values=None, **kw):
    """Frequency with the dispersion columns; values: {document id: value} of a field."""
    items = antconc.IndexItems(seq, antconc.WORDS)
    return frequency(
        seq, parts=lambda wanted: stats.part_counts(items, parts, wanted, values), **kw
    )


def compute(ud, case):
    p, m = dict(case["params"]), case["method"]
    seq = words(ud)
    if m == "frequency":
        values = {f"d{i}": part(i) for i in range(16)}
        return dispersion(seq, p["parts"], values)
    if m == "keywords":
        return keywords(words(ud, range(8)), words(ud, range(8, 16)), **p)
    if m == "collocations":
        return collocations(seq, **p)
    return breakdown(seq, p["query"], p["by"])


def breakdown(seq, text, by, numeric=False, **kw):
    meta = {f"d{i}": {"part": part(i), "n": i} for i in range(16)}
    return antconc.breakdown(seq, text, by, doc_meta=meta, numeric=numeric, **kw)


def same_rows(got, want):
    assert [r["key"] for r in got] == [r["key"] for r in want]
    for g, w in zip(got, want):
        assert set(g["values"]) == set(w["values"]), g["key"]
        for k, v in w["values"].items():
            assert close(g["values"][k], v), (g["key"], k, g["values"][k], v)


@pytest.mark.cwb
@pytest.mark.parametrize("case", CWB_CASES, ids=[c["name"] for c in CWB_CASES])
def test_p8_stats_match_golden(ud, case):
    table = compute(ud, case)
    assert table.row_count == case["row_count"]
    same_rows(table.rows[:20], case["rows"])
    for k, v in case["totals"].items():
        assert close(table.totals[k], v), (k, table.totals[k], v)


@pytest.mark.parametrize("case", TR_CASES, ids=[c["name"] for c in TR_CASES])
def test_translations_match_golden(case):
    values = {t: {w for w in ws if w.isalpha()} for t, ws in TR_TOKENS.items()}
    a, n = translations.cooccurrence(TR_HITS, values)
    universe = {**{s: ts for s, ts in TR_HITS.items() if ts}, **TR_OTHERS}
    b, big_n = translations.cooccurrence(universe, values)
    extra = case["totals"]
    assert (n, big_n, dict(sorted(b.items()))) == (extra["n"], extra["N"], extra["b"])
    p = case["params"]
    t = translations.table(
        a, n, b, big_n, query_text="翻译", measure=p["measure"], min_freq=p["min_freq"]
    )
    assert t.row_count == case["row_count"]
    same_rows(t.rows, case["rows"])
    row = next(r for r in t.rows if r["key"] == "translate")
    assert row["search_query"] == "翻译"
    assert row["search_aligned"] == {"op": "+", "query": "translate"}
    unit = antconc.Unit("lemma")
    lemma = translations.table(a, n, b, big_n, query_text="翻译", unit=unit)
    assert lemma.rows[0]["search_aligned"]["query"].startswith("{lemma=")


def corpus(root, texts):
    """One sentence per document, every word a token of its own."""
    docs = [document(t, [(w, "NOUN", w) for w in t.split()]) for t in texts]
    build(root, docs, key="c")
    return words(root, key="c")


@pytest.mark.cwb
def test_dispersion_uniform_and_concentrated(tmp_path):
    """20 equal documents: `even` once in each (DP 0, D 1), `lump` 20 times in one (DP 0.95, DPnorm 1)."""
    texts = [
        "even filler filler filler" + (" lump" if i == 3 else " pad") * 20
        for i in range(20)
    ]
    seq = corpus(tmp_path, texts)
    rows = {r["key"]: r["values"] for r in dispersion(seq).rows}
    assert rows["even"]["dp"] == pytest.approx(0, abs=1e-12)
    assert rows["even"]["juilland_d"] == pytest.approx(1)
    assert rows["even"]["part_range"] == 20 and rows["even"]["part_range_pct"] == 100
    assert rows["lump"]["dp"] == pytest.approx(0.95)
    assert rows["lump"]["dp_norm"] == pytest.approx(1)
    assert rows["lump"]["juilland_d"] == pytest.approx(0, abs=1e-12)
    assert rows["lump"]["range"] == rows["lump"]["part_range"] == 1
    assert dispersion(seq, "segments").totals["parts"] == 10
    halves = {f"d{i}": "x" if i < 10 else "y" for i in range(20)}
    by_g = dispersion(seq, "field:g", halves)
    assert by_g.totals["parts"] == 2
    assert {r["key"]: r["values"]["dp"] for r in by_g.rows}["lump"] == pytest.approx(
        0.5
    )
    one = dispersion(words(tmp_path, [0], "c"))
    assert one.totals["parts"] == 1
    assert all(
        r["values"]["dp"] is None and r["values"]["part_range"] is None
        for r in one.rows
    )
    with pytest.raises(ValueError):
        dispersion(seq, "chapters")
    plain = frequency(seq)
    assert "dp" not in plain.rows[0]["values"] and "parts" not in plain.totals


@pytest.mark.cwb
def test_breakdown_counts_equal_search(ud):
    """Row hits sum to the search count; left1 / right1 / word rows reopen exactly their hits."""
    seq, search = words(ud), Search(ud, "ud_en")
    for q in ("the", "/v", "of", "I +/v -not", "the $1 /n"):
        t = breakdown(seq, q, "word")
        assert t.totals["hits"] == search.count(q) == t.totals["counted"]
        assert sum(r["values"]["freq"] for r in t.rows) == t.totals["hits"]
    for q, by in (
        ("of", "left1"),
        ("the", "right1"),
        ("I +/v -not", "left1"),
        # word rows are exact forms: equal to the hits when the query has no POS
        ("th??", "word"),
    ):
        t = breakdown(seq, q, by)
        if q == "I +/v -not":
            assert len(t.rows) >= 3 and all(r["search_query"] is None for r in t.rows)
            continue
        rows = [r for r in t.rows if r["search_query"]][:3]
        assert len(rows) == 3
        for r in rows:
            near = (
                antconc.CollocateFilter(**r["search_collocate"])
                if by != "word"
                else None
            )
            assert (
                search.count(r["search_query"], collocate=near) == r["values"]["freq"]
            ), r
    for r in breakdown(seq, "the /n", "pos").rows:
        query.parse(r["search_query"])
    lemma = breakdown(seq, "/v", "lemma")
    assert lemma.rows[0]["search_query"].startswith("{lemma=")
    # `What` begins three documents' first sentences or follows a word: no row for the missing neighbour
    start = breakdown(seq, "What", "left1")
    assert start.totals["counted"] == sum(r["values"]["freq"] for r in start.rows)
    assert start.totals["counted"] <= start.totals["hits"] == search.count("What")
    meta = breakdown(seq, "the", "meta:part")
    assert {r["key"]: r["bin_value"] for r in meta.rows} == {"a": "a", "b": "b"}
    a_row = next(r for r in meta.rows if r["key"] == "a")
    part_a = Search(ud, "ud_en", [f"d{i}" for i in range(8)])
    assert part_a.count("the") == a_row["values"]["freq"]
    by_n = breakdown(seq, "the", "meta:n", numeric=True)
    assert all(isinstance(r["bin_value"], int) for r in by_n.rows)
    with pytest.raises(ValueError):
        breakdown(seq, "the", "left2")


@pytest.mark.cwb
def test_neighbours_of_a_hit_that_stays_inside(tmp_path):
    """contracts/p15.md §6.2: 3 `run`: after `dogs`, after a comma, at the start. The plain word has the neighbour
    behind the comma; with a POS the hit stays inside, and the word behind the comma is none."""
    seq = corpus(tmp_path, ["dogs run", "dogs , run", "run dogs"])

    def left(text):
        t = antconc.breakdown(seq, text, "left1")
        rows = {r["key"]: r["values"]["freq"] for r in t.rows}
        return rows, t.totals["hits"], t.totals["counted"]

    assert left("run") == ({"dogs": 2}, 3, 2)
    assert left("run/n") == ({"dogs": 1}, 3, 1)


@pytest.mark.cwb
def test_keywords_items_and_sign(ud):
    a, b = words(ud, range(8)), words(ud, range(8, 16))
    neg = keywords(a, b, show_negative=True, threshold="all")
    assert neg.rows and all(
        r["values"]["ref_pm"] > r["values"]["target_pm"] for r in neg.rows
    )
    pos = keywords(a, b, threshold="all")
    assert all(r["values"]["target_pm"] > r["values"]["ref_pm"] for r in pos.rows)
    rare = keywords(a, b, items=["Google", "nope"], min_freq=1000, effect="log_ratio")
    assert [r["values"]["word"] for r in rare.rows] == ["Google", "nope"]
    assert rare.totals["critical"] is None
    values = rare.rows[1]["values"]
    assert values["target_freq"] == values["ref_freq"] == 0


@pytest.mark.cwb
def test_dispersion_field_leaves_out_documents_without_it(tmp_path):
    """parts=field:g: documents without g count neither in f nor in the part sizes (reference ref_dispersion)."""
    plan = [  # (g or None, number of `w`, number of `pad`)
        ("x", 3, 5),
        ("x", 0, 7),
        ("y", 1, 2),
        ("y", 2, 9),
        (None, 6, 1),
        (None, 4, 4),
    ]
    seq = corpus(tmp_path, [" ".join(["w"] * w + ["pad"] * pad) for _, w, pad in plan])
    t = dispersion(seq, "field:g", {f"d{i}": g for i, (g, _, _) in enumerate(plan)})
    assert t.totals["parts"] == 2
    sizes, f_parts = Counter(), {}
    for g, w, pad in plan:
        if g:
            sizes[g] += w + pad
            f_parts.setdefault("w", Counter())[g] += w
            f_parts.setdefault("pad", Counter())[g] += pad
    for row in t.rows:
        want = ref_dispersion(f_parts[row["key"]], sizes)
        for k, v in want.items():
            assert close(row["values"][k], v), (row["key"], k, row["values"][k], v)
    w = next(r["values"] for r in t.rows if r["key"] == "w")
    assert w["freq"] == 16  # the frequency column still counts the whole scope
    assert w["dp"] == pytest.approx(0.5 * (abs(3 / 6 - 15 / 29) + abs(3 / 6 - 14 / 29)))


def test_translation_rows_show_merged_spellings():
    """P11: merged values show the most frequent spelling; a word condition finds them all (contracts/p15.md §3.1)."""
    t = translations.table(
        Counter({"the": 3}),
        4,
        {"the": 3},
        10,
        query_text="书",
        min_freq=1,
        spellings={"the": ["The", "the"]},
    )
    row = t.rows[0]
    assert row["key"] == row["values"]["item"] == "The"
    assert row["search_aligned"] == {"op": "+", "query": "the"}
