"""Statistics (contracts/p15.md §六) against the pure-Python reference (tests/golden/p2-stats.json) on UD English."""

import json
import unicodedata

import pytest
from engine_reference import load_docs
from stats_reference import GOLDEN, golden

from engine import antconc, query, stats
from tests.engine import hit_inputs
from tests.engine.searching import Search, build, document

GOLD = json.loads(GOLDEN.read_text(encoding="utf-8"))
TOL = 1e-6


def close(a, b):
    if isinstance(a, float) or isinstance(b, float):
        return a is not None and b is not None and abs(a - b) <= TOL * max(1, abs(b))
    return a == b


def same(a, b):
    """Equal up to 1e-12 relative on floats (math.log2 differs by an ulp between platforms)."""
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
    if isinstance(a, list):
        return len(a) == len(b) and all(map(same, a, b))
    if isinstance(a, float):
        return b is not None and abs(a - b) <= 1e-12 * max(1, abs(a))
    return a == b


def test_golden_file_matches_reference():
    assert same(golden(), GOLD)


@pytest.fixture(scope="module")
def ud(tmp_path_factory):
    d = tmp_path_factory.mktemp("stats")
    build(d, load_docs(), "conllu", "ud_en")
    return d


def words(root, docs=None, key="ud_en"):
    """The words of some documents (numbers), or of all."""
    ids = None if docs is None else [f"d{i}" for i in docs]
    return antconc.word_sequence(root, key, ids)


def frequency(seq, unit="word", pos=None, case_sensitive=False, **kw):
    unit = antconc.Unit.of(unit, pos, seq.tagset, case_sensitive)
    items = antconc.IndexItems(seq, unit)
    return antconc.frequency(
        items.word_list(),
        unit=unit.name,
        case_sensitive=case_sensitive,
        link=lambda item: unit.slot(item, seq.tagset),
        **kw,
    )


def keywords(target, reference, unit="word", case_sensitive=False, **kw):
    unit = antconc.Unit.of(unit, None, target.tagset, case_sensitive)
    return antconc.keywords(
        target.word_list(unit),
        reference.word_list(unit),
        unit=unit,
        link=lambda item: unit.slot(item, target.tagset),
        **kw,
    )


def ngrams(seq, unit="word", case_sensitive=False, **kw):
    unit = antconc.Unit.of(unit, None, seq.tagset, case_sensitive)
    return antconc.ngrams(seq, unit=unit, **kw)


def collocations(seq, unit="word", pos=None, case_sensitive=False, **kw):
    unit = antconc.Unit.of(unit, pos, seq.tagset, case_sensitive)
    return hit_inputs.collocations(seq, unit=unit, **kw)


def distribution(root, text, field, bins=10, values=None, numeric=False):
    seq = words(root)
    hits = Search(root, "ud_en").rows(text) if text else None
    return stats.distribution(seq, hits, text, field, bins, values, numeric)


def newdocs():
    return {f"d{i}": doc.external_id for i, doc in enumerate(load_docs())}


def compute(ud, case):
    p, method = dict(case["params"]), case["method"]
    if method == "keywords":
        return keywords(words(ud, range(8)), words(ud, range(8, 16)), **p)
    if method == "distribution":
        values = newdocs() if p["field"] == "newdoc" else None
        return distribution(ud, p.pop("query_text"), p.pop("field"), values=values, **p)
    return globals()[method](words(ud), **p)


@pytest.mark.cwb
@pytest.mark.parametrize("case", GOLD["cases"], ids=[c["name"] for c in GOLD["cases"]])
def test_stats_match_golden(ud, case):
    table = compute(ud, case)
    assert table.row_count == case["row_count"]
    assert [r["key"] for r in table.rows[:20]] == [r["key"] for r in case["rows"]]
    for got, want in zip(table.rows, case["rows"]):
        assert set(want["values"]) == set(got["values"]), got["key"]
        for k, v in want["values"].items():
            assert close(got["values"][k], v), (got["key"], k, got["values"][k], v)
    for k, v in case["totals"].items():
        assert close(table.totals[k], v), (k, table.totals[k], v)


@pytest.mark.cwb
@pytest.mark.parametrize(
    "case",
    [c for c in GOLD["cases"] if c["method"] in ("frequency", "ngrams", "keywords")],
    ids=lambda c: c["name"],
)
def test_the_query_of_a_row_finds_its_number(ud, case):
    """contracts/p15-a.md §10.8: the first 100 rows, including exact spellings."""
    table = compute(ud, case)
    target = case["method"] == "keywords"
    search = Search(ud, "ud_en", [f"d{i}" for i in range(8)] if target else None)
    assert table.rows
    for r in table.rows[:100]:
        if case["params"].get("case_sensitive"):
            assert r["search_case_sensitive"] is True
        want = r["values"]["target_freq" if target else "freq"]
        assert (
            search.count(
                r["search_query"], case_sensitive=r.get("search_case_sensitive", False)
            )
            == want
        ), r["search_query"]


@pytest.mark.cwb
def test_collocate_rows_list_each_hit_once(ud):
    table = collocations(words(ud), node="of", threshold="all", unit="lemma", pos="n")
    search = Search(ud, "ud_en")
    for r in table.rows[:30]:
        c = dict(r["search_collocate"])
        tags = query.resolve_pos(c.pop("pos"), "upos")
        assert c == {
            "word": r["key"],
            "window_left": 5,
            "window_right": 5,
            "unit": "lemma",
        }
        near = antconc.CollocateFilter(r["key"], 5, 5, "lemma", tags)
        hits = search.count(r["search_query"], collocate=near)
        assert 0 < hits <= r["values"]["freq"]


@pytest.mark.cwb
def test_one_number_of_words_whatever_is_counted(ud):
    seq = words(ud)
    n = stats.totals(seq)["tokens"]
    assert n == sum(size for _, _, size in seq.entries)
    tables = [frequency(seq, unit=u) for u in ("word", "lemma", "pos", "deprel")]
    tables += [frequency(seq, pos="n"), frequency(seq, case_sensitive=True)]
    tables += [collocations(seq, node=q) for q in ("the", "the /n")]
    tables += [hit_inputs.breakdown(seq, q, "lemma") for q in ("the", "the /n")]
    tables.append(ngrams(seq, unit="lemma"))
    assert {t.totals["tokens"] for t in tables} == {n}
    part = words(ud, range(8))
    assert stats.totals(part)["documents"] == 8
    assert stats.totals(part)["tokens"] < n


@pytest.mark.cwb
def test_distribution_over_a_field(ud):
    numbers = {f"d{i}": i for i in range(16)}
    by_n = distribution(ud, "the", "n", values=numbers, numeric=True)
    assert [r["bin_value"] for r in by_n.rows] == list(range(16))
    assert by_n.rows[0]["values"]["hits"] == sum(
        r.doc_id == "d0" for r in Search(ud, "ud_en").rows("the")
    )
    n = stats.totals(words(ud))["tokens"]
    assert sum(r["values"]["tokens"] for r in by_n.rows) == n


@pytest.mark.cwb
def test_jieba_tagset(tmp_path):
    from engine import nlp
    from engine.model import Document
    from engine.words import project

    text = "语言是文化的载体。我们研究语言和翻译。翻译促进文化交流。"
    doc = Document("zh", "zh", text, {}, [])
    nlp.annotate(doc)
    build(tmp_path, [doc], "tokens", "zh")
    seq = words(tmp_path, key="zh")
    assert seq.tagset == "jieba"
    assert seq.tokens == sum(len(s.tokens) for s in project(doc, "tokens").sentences)
    toks = [t for s in doc.sentences for t in s.tokens]
    nouns = [t.form for t in toks if t.pos in query.resolve_pos("n", "jieba")]
    for tag in ("n", "NOUN", "nr"):
        frequency(seq, pos=tag)  # accepted on a jieba corpus
    assert sum(r["values"]["freq"] for r in frequency(seq, pos="n").rows) == len(nouns)
    by_pos = {r["key"]: r for r in frequency(seq, unit="pos").rows}
    assert by_pos["uj"]["search_query"] == "/uj"  # exact tag
    assert by_pos["n"]["search_query"] == '/"n"'  # `/n` would also match nr, ns …
    big = ngrams(seq, n=2, pos_pattern=["n", "uj"])
    assert [r["key"] for r in big.rows] == ["文化 的"]
    with pytest.raises(query.QueryError):
        frequency(seq, pos="DET")


@pytest.mark.cwb
def test_a_search_in_one_document_part_finds_the_hits_of_its_distribution_row(ud):
    """回到例句 of a 文档位置 row (B06): scope.position counts words as the distribution does."""
    search = Search(ud, "ud_en")
    whole = list(search.rows("the"))
    dist = distribution(ud, "the", "position", 7)
    assert len({r["values"]["hits"] for r in dist.rows}) > 1
    found = []
    for k, r in enumerate(dist.rows):
        assert r["bin_index"] == k
        rows = list(search.rows("the", part=(k, 7)))
        assert len(rows) == r["values"]["hits"]
        found += rows
    assert sorted(found) == whole


@pytest.mark.cwb
def test_case_variants_merge(ud):
    """Default case_sensitive=False (contracts/p11.md §一): `The` and `the` are one row whose frequency is the
    sum of the spellings; its query finds exactly that many hits."""
    seq, search = words(ud), Search(ud, "ud_en")
    exact = {
        r["key"]: r["values"]["freq"] for r in frequency(seq, case_sensitive=True).rows
    }
    assert exact["The"] and exact["the"]
    merged = {r["key"]: r for r in frequency(seq).rows}
    lowered = {}
    for k, f in exact.items():
        lowered[k.lower()] = lowered.get(k.lower(), 0) + f
    assert {k: r["values"]["freq"] for k, r in merged.items()} == lowered
    both = exact["The"] + exact["the"]
    assert merged["the"]["values"]["item"] == "the"
    assert merged["the"]["search_query"] == "the" and search.count("the") == both

    bi = ngrams(seq)
    bi_exact = ngrams(seq, case_sensitive=True)
    assert sum(r["values"]["freq"] for r in bi.rows) == sum(
        r["values"]["freq"] for r in bi_exact.rows
    )
    assert all(r["search_case_sensitive"] is True for r in bi_exact.rows)
    for r in bi_exact.rows[:100]:
        assert (
            search.count(r["search_query"], case_sensitive=True) == r["values"]["freq"]
        )

    a, b = words(ud, range(8)), words(ud, range(8, 16))
    kw = keywords(a, b, items=["THE"])
    kw_exact = keywords(a, b, items=["The", "the"], case_sensitive=True)
    assert kw.rows[0]["values"]["word"] == "THE"  # items: as given
    assert kw.rows[0]["values"]["target_freq"] == sum(
        r["values"]["target_freq"] for r in kw_exact.rows
    )

    near = {"node": "of", "window_left": 2, "window_right": 2, "threshold": "all"}
    coll = collocations(seq, **near)
    coll_exact = collocations(seq, case_sensitive=True, **{**near, "node": "of|Of|OF"})
    the = next(r for r in coll.rows if r["key"] == "the")
    assert the["values"]["freq"] == sum(
        r["values"]["freq"] for r in coll_exact.rows if r["key"].lower() == "the"
    )
    assert all(
        r["search_collocate"]["word"] == r["key"] and r["search_case_sensitive"]
        for r in coll_exact.rows
    )

    by_word = hit_inputs.breakdown(seq, "th?", "word")
    row = next(r for r in by_word.rows if r["key"] == "the")
    assert row["values"]["freq"] == both
    assert search.count(row["search_query"]) == both
    assert all(
        r["key"].startswith("th")
        for r in hit_inputs.breakdown(seq, "th?", "word", case_sensitive=True).rows
    )
    spellings = hit_inputs.breakdown(seq, "th?|Th?", "word", case_sensitive=True)
    got = {r["key"]: r["values"]["freq"] for r in spellings.rows}
    assert (got["The"], got["the"]) == (exact["The"], exact["the"])


@pytest.mark.cwb
def test_ngrams_of_words_cross_punctuation_those_with_annotations_do_not(tmp_path):
    """contracts/p15.md §6.2. `cats, dogs run. Dogs run` has 5 words: 4 bigrams; without those over the comma and the
    sentence end 2, both `dogs run`."""
    doc = document(
        "Cats, dogs run. Dogs run",
        [
            ("Cats", "NOUN", "cat"),
            (",", "PUNCT", ","),
            ("dogs", "NOUN", "dog"),
            ("run", "VERB", "run"),
            (".", "PUNCT", "."),
        ],
        [("Dogs", "NOUN", "dog"), ("run", "VERB", "run")],
    )
    build(tmp_path, [doc])
    seq = words(tmp_path, key="t")

    def rows(**kw):
        t = ngrams(seq, n=2, **kw)
        return t.totals["ngram_tokens"], {r["key"]: r["values"]["freq"] for r in t.rows}

    assert rows() == (4, {"dogs run": 2, "cats dogs": 1, "run dogs": 1})
    assert rows(unit="lemma") == (2, {"dog run": 2})
    assert rows(pos_pattern=["NOUN", None]) == (2, {"dogs run": 2})
    assert rows(pos_pattern=["NOUN", "NOUN"]) == (2, {})


def test_the_worked_example_of_the_contract():
    """contracts/p15.md §6.2: N = 1000, node 10 times, S = 10, collocate 20 times, together 8 times."""
    r1, c1, n = 10 * 10, 20 * 10, 1000 * 10
    want = {
        "mi": 2,
        "mi3": 8,
        "z": 4.242641,
        "delta_p_coll": 0.060606,
        "delta_p_node": 0.030612,
    }
    for kind, value in want.items():
        got = antconc.collocation_effect(8, c1 - 8, r1, n - r1, c1, n, kind)
        assert got == pytest.approx(value, abs=1e-6), kind


@pytest.mark.cwb
def test_values_nfc_would_change_are_shown_as_written(tmp_path):
    """The index holds them escaped (engine.query.stored); no table shows the escape."""
    word = unicodedata.normalize("NFD", "가")  # two letters; one after NFC
    forms = [word, "나", word, "나"]
    text = " ".join(forms)
    doc = document(text, [(f, "NOUN", f, 0, "root") for f in forms], language="ko")
    build(tmp_path, [doc])
    seq = words(tmp_path, key="t")
    for table in (
        frequency(seq),
        frequency(seq, unit="lemma"),
        frequency(seq, case_sensitive=True),
        hit_inputs.breakdown(seq, "/n", "word"),
        hit_inputs.breakdown(seq, "/n", "lemma"),
        collocations(seq, node="나", threshold="all", window_left=1, window_right=0),
    ):
        names = [
            r["values"].get("item") or r["values"]["collocate"] for r in table.rows
        ]
        assert word in names and not any("#" in name for name in names)
    assert ngrams(seq, n=2).rows[0]["values"]["ngram"] == f"{word} 나"
    assert [w for _, ss in stats.documents(seq) for s in ss for w, *_ in s] == forms
