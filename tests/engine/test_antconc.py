"""engine.antconc (contracts/p13.md §2.3, §4.1–4.3, §5.2): AntConc words, word sources, the Word and Keyword tools,
their thresholds and stop words, the AntConc index; platform keywords with likelihood and threshold."""

import json
import math

import pytest

from engine import antconc, cwb, stats
from engine.model import Document, Sentence, Token


def wl(docs: dict) -> antconc.WordList:
    return antconc.WordList.from_words({k: antconc.words(v) for k, v in docs.items()})


# ---------------------------------------------------------------- words and sources


@pytest.mark.parametrize(
    "text, expected",
    [
        ("EPD’s report", ["EPD", "s", "report"]),
        ("well-known", ["well", "known"]),
        ("2024-25 (4) 3.5% $", []),
        ("PM2.5", ["PM"]),
        ("x² Ⅳ", ["x"]),  # superscript two and roman numeral are not letters
        ("café au", ["cafe", "au"]),  # a combining mark separates words
        ("環保署 回收。", ["環保署", "回收"]),
        ("ひらがなカタカナ", ["ひらがなカタカナ"]),
        ("snake_case", ["snake", "case"]),
    ],
)
def test_words(text, expected):
    assert antconc.words(text) == expected


def test_word_sources():
    assert antconc.word_source("fr", {"format": "conllu"}) == "conllu"
    assert antconc.word_source("zh-Hans", {}) == "tokens"
    assert antconc.word_source("ja", None) == "tokens"
    assert antconc.word_source("en", {}) == "text"
    assert antconc.word_source("zh", {"segmentation": "whitespace"}) == "text"


def test_conllu_multiword_parts_share_the_surface_span():
    text = "Il va au marché."
    toks = [
        Token(0, 2, "Il"),
        Token(3, 5, "va"),
        Token(6, 8, "à"),  # au = à + le: both carry the span of "au"
        Token(6, 8, "le"),
        Token(9, 15, "marché"),
        Token(15, 16, "."),
    ]
    doc = Document("t", "fr", text, {}, [Sentence(0, 16, toks)])
    assert antconc.document_words(doc, "conllu") == [
        ("Il", 0, 2),
        ("va", 3, 5),
        ("à", 6, 8),
        ("le", 6, 8),
        ("marché", 9, 15),
    ]
    assert [w for w, _, _ in antconc.document_words(doc, "text")] == [
        "Il",
        "va",
        "au",
        "marché",
    ]


def test_conllu_token_boundaries_split_letter_runs():
    text = "don't"
    doc = Document(
        "t", "en", text, {}, [Sentence(0, 5, [Token(0, 2, "do"), Token(2, 5, "n't")])]
    )
    assert [w for w, _, _ in antconc.document_words(doc, "conllu")] == ["do", "n", "t"]
    assert antconc.words(text) == ["don", "t"]


def test_platform_tokens_are_word_boundaries():
    # one platform token 甲。乙 is two AntConc words; 环保 + 署 stay two words
    text = "甲。乙环保署"
    doc = Document(
        "t",
        "zh",
        text,
        {},
        [
            Sentence(
                0, 6, [Token(0, 3, "甲。乙"), Token(3, 5, "环保"), Token(5, 6, "署")]
            )
        ],
    )
    assert antconc.document_words(doc, "tokens") == [
        ("甲", 0, 1),
        ("乙", 2, 3),
        ("环保", 3, 5),
        ("署", 5, 6),
    ]


def test_display_tie_goes_to_lower_case():
    """2.3 同频取小写: AbC ×1, ABC ×1 shows abc, in both tools."""
    target = wl({"a": "AbC ABC Abc Abc", "b": "XyZ XYZ"})
    rows = {r["key"]: r["values"] for r in antconc.frequency(target).rows}
    assert rows["abc"]["item"] == "Abc"  # one most frequent spelling
    assert rows["xyz"]["item"] == "xyz"
    ref = wl({"r": "other words here"})
    kw = antconc.keywords(target, ref, threshold="all")
    assert {r["key"]: r["values"]["word"] for r in kw.rows}["xyz"] == "xyz"


# ---------------------------------------------------------------- Word


def test_frequency_ranks_order_and_totals():
    w = wl({"a": "The cat. the dog! A cat", "b": "dog dog bird 42", "c": "..."})
    table = antconc.frequency(w)
    keys = [r["key"] for r in table.rows]
    # freq desc, ties by code point: cat/dog 3? dog = 3, the = 2, cat = 2, a = 1, bird = 1
    assert keys == ["dog", "cat", "the", "a", "bird"]
    assert [r["values"]["rank"] for r in table.rows] == [1, 2, 2, 4, 4]
    row = table.rows[2]["values"]
    assert row["item"] == "the"  # The ×1, the ×1: the tie goes to lower case
    assert row["freq"] == 2 and row["range"] == 1
    assert row["per_million"] == pytest.approx(2 / 9 * 1e6)
    assert row["norm_range"] == pytest.approx(1 / 3)
    assert table.totals == {
        "tokens": 9,
        "types": 5,
        "ttr": pytest.approx(5 / 9),
        "docs": 3,
        "rows_total": 5,
        "hidden": 0,
        "rows_visible": 5,
        "truncated": False,
    }
    assert all(r["search_profile"] == "antconc" for r in table.rows)
    assert [r["order"] for r in table.rows] == [1, 2, 3, 4, 5]


def test_frequency_filters_and_stop_words_keep_ranks_and_totals():
    w = wl({"a": "x x x y y z", "b": "x y w"})
    t = antconc.frequency(w, min_freq=2, min_range=2)
    assert [r["key"] for r in t.rows] == ["x", "y"]
    assert t.totals["types"] == 4  # types ignore min_freq / min_range
    hidden = antconc.frequency(w, stopwords={"x"})
    assert [(r["key"], r["values"]["rank"], r["hidden"]) for r in hidden.rows][:2] == [
        ("x", 1, True),
        ("y", 2, False),
    ]
    assert hidden.totals["tokens"] == 9 and hidden.totals["hidden"] == 1
    assert hidden.totals["rows_total"] == 4 and hidden.totals["rows_visible"] == 3


def test_frequency_empty_scope():
    t = antconc.frequency(wl({"a": "2024 (4) …", "b": ""}))
    assert t.rows == [] and t.totals["tokens"] == 0 and t.totals["types"] == 0
    assert t.totals["ttr"] is None and t.totals["docs"] == 2
    json.dumps(t.totals, allow_nan=False)


def test_frequency_row_limit(monkeypatch):
    monkeypatch.setattr(antconc, "ROW_LIMIT", 2)
    t = antconc.frequency(wl({"a": "a a a b b c d"}))
    assert len(t.rows) == 2 and t.row_count == 4
    assert t.totals["truncated"] is True and t.totals["rows_total"] == 4
    assert t.totals["truncated_at"] == {"freq": 2, "key": "b"}


# ---------------------------------------------------------------- Keyword


def test_critical_values():
    assert antconc.critical("p05", 7) == pytest.approx(3.841459, abs=1e-6)
    assert antconc.critical("p01", 7) == pytest.approx(6.634897, abs=1e-6)
    assert antconc.critical("p001", 7) == pytest.approx(10.827566, abs=1e-6)
    assert antconc.critical("p0001", 7) == pytest.approx(15.136705, abs=1e-6)
    assert antconc.critical("p05_bonf", 1) == pytest.approx(3.841459, abs=1e-6)
    assert antconc.critical("p05_bonf", 100) > antconc.critical("p05", 100)
    assert antconc.critical("all", 5) is None
    assert antconc.critical("p05_bonf", 0) is None
    with pytest.raises(ValueError):
        antconc.critical("p5", 1)


def test_measures_by_hand():
    o11, o21, r1, r2 = 10, 2, 1000, 5000
    n, c1 = r1 + r2, o11 + o21
    e11, e12, e21, e22 = r1 * c1 / n, r1 * (n - c1) / n, r2 * c1 / n, r2 * (n - c1) / n
    ll4 = 2 * (
        o11 * math.log(o11 / e11)
        + (r1 - o11) * math.log((r1 - o11) / e12)
        + o21 * math.log(o21 / e21)
        + (r2 - o21) * math.log((r2 - o21) / e22)
    )
    ll2 = 2 * (o11 * math.log(o11 / e11) + o21 * math.log(o21 / e21))
    assert antconc.log_likelihood(o11, o21, r1, r2, "ll4") == pytest.approx(ll4)
    assert antconc.log_likelihood(o11, o21, r1, r2, "ll2") == pytest.approx(ll2)
    assert antconc.effect_size(o11, o21, r1, r2, "dice") == pytest.approx(
        2 * o11 / (r1 + c1)
    )
    assert antconc.effect_size(o11, 0, r1, r2, "log_ratio") == pytest.approx(
        math.log2((o11 / r1) / (0.5 / r2))
    )
    # O21 = 0: its log term counts 0, no error
    assert math.isfinite(antconc.log_likelihood(5, 0, 100, 100, "ll4"))


def test_keywords_candidates_and_bonferroni_per_direction():
    target = wl({"t1": "alpha alpha alpha beta gamma", "t2": "alpha beta delta"})
    ref = wl({"r1": "beta beta beta gamma gamma", "r2": "epsilon epsilon gamma"})
    pos = antconc.keywords(target, ref, threshold="all")
    # R1 = R2 = 8: alpha 4 vs 0 and delta 1 vs 0 are positive, beta 2 vs 3 and gamma 1 vs 3 negative
    assert {r["key"] for r in pos.rows} == {"alpha", "delta"} and pos.totals["m"] == 2
    neg = antconc.keywords(target, ref, threshold="all", show_negative=True)
    assert {r["key"] for r in neg.rows} == {"beta", "gamma"} and neg.totals["m"] == 2
    assert all(r["values"]["likelihood"] > 0 for r in neg.rows)
    lr = antconc.keywords(
        target, ref, threshold="all", show_negative=True, effect="log_ratio"
    )
    assert all(r["values"]["effect"] < 0 for r in lr.rows)
    assert neg.totals["negative"] is True and pos.totals["critical"] is None
    # only-in-reference words are never candidates (epsilon)
    assert "epsilon" not in {r["key"] for r in neg.rows}
    first = pos.rows[0]["values"]
    assert first["word"] == "alpha" and first["rank"] == 1
    assert first["ref_freq"] == 0 and first["ref_range"] == 0
    assert first["target_norm_range"] == 1.0 and first["ref_norm_range"] == 0.0
    json.dumps([r["values"] for r in pos.rows + neg.rows], allow_nan=False)


def test_keywords_threshold_lists_rows_reaching_the_critical_value():
    target = wl({"t": "a " * 30 + "b " * 3 + "c " * 200})
    ref = wl({"r": "a " * 2 + "b " * 2 + "c " * 400})
    every = antconc.keywords(target, ref, threshold="all")
    strict = antconc.keywords(target, ref, threshold="p05_bonf")
    crit = antconc.critical("p05_bonf", every.totals["m"])
    assert strict.totals["critical"] == pytest.approx(crit)
    assert [r["key"] for r in strict.rows] == [
        r["key"] for r in every.rows if r["values"]["likelihood"] >= crit
    ]
    assert len(strict.rows) < len(every.rows)
    assert [r["values"]["rank"] for r in strict.rows] == list(
        range(1, len(strict.rows) + 1)
    )


def test_keywords_min_range_applies_to_both_source_lists():
    """contracts/p13.md §4.3 (luxun v1, min_range 7: 伊 counts 0 in the reference): a word below min_range in the
    reference source list counts O21 = 0 there; R2 stays the full reference size."""
    target = wl({f"t{i}": "yi zhe" for i in range(8)})
    ref = wl({"r1": "yi " * 20 + "zhe", "r2": "yi yi zhe", "r3": "zhe yi", "r4": "zhe"})
    plain = antconc.keywords(target, ref, threshold="all")
    assert "yi" not in {
        r["key"] for r in plain.rows
    }  # 8/16 < 23/27: a negative candidate
    t = antconc.keywords(target, ref, threshold="all", min_range=4)
    yi = next(r["values"] for r in t.rows if r["key"] == "yi")
    assert yi["ref_freq"] == 0 and yi["ref_range"] == 0  # 3 reference files < 4
    zhe = next(r["values"] for r in t.rows if r["key"] == "zhe")
    assert zhe["ref_freq"] == 4 and zhe["ref_range"] == 4
    assert t.totals["ref_tokens"] == 27 == ref.tokens


def test_keywords_stop_words_hide_rows_only():
    target = wl({"t": "a " * 30 + "b " * 20 + "c " * 3})
    ref = wl({"r": "c " * 100 + "d"})
    plain = antconc.keywords(target, ref, threshold="p05_bonf")
    hidden = antconc.keywords(target, ref, threshold="p05_bonf", stopwords={"a"})
    assert hidden.totals["m"] == plain.totals["m"]  # stop words do not change m
    assert [r["key"] for r in hidden.rows] == [r["key"] for r in plain.rows]
    assert [r["hidden"] for r in hidden.rows] == [r["key"] == "a" for r in plain.rows]
    assert hidden.totals["hidden"] == 1
    assert hidden.totals["rows_visible"] == hidden.totals["rows_total"] - 1


def test_keywords_bonferroni_with_no_candidates_lists_nothing():
    same = wl({"t": "a b"})
    t = antconc.keywords(same, wl({"r": "a b"}), threshold="p05_bonf")
    assert t.rows == [] and t.totals["m"] == 0 and t.totals["critical"] is None


def test_keywords_empty_sides():
    words, empty = wl({"t": "a b"}), wl({"e": "42 ..."})
    with pytest.raises(antconc.EmptyWords) as e:
        antconc.keywords(empty, words)
    assert e.value.side == "target"
    with pytest.raises(antconc.EmptyWords) as e:
        antconc.keywords(words, empty)
    assert e.value.side == "reference"


def test_reference_word_list_without_spellings():
    target = wl({"t": "Waste waste recycling"})
    be06 = antconc.WordList({"waste": [5, 3], ",": [100, 50]}, 1000, 500)
    t = antconc.keywords(target, be06, threshold="all")
    row = next(r["values"] for r in t.rows if r["key"] == "waste")
    assert row["word"] == "waste" and row["ref_freq"] == 5
    assert row["ref_norm_range"] == pytest.approx(3 / 500)
    assert row["ref_pm"] == pytest.approx(5 / 1000 * 1e6)


# ---------------------------------------------------------------- index (CWB)


def _items(text):
    return [
        (w, a, b)
        for w, a, b in antconc.document_words(Document("", "en", text, {}, []), "text")
    ]


@pytest.mark.cwb
def test_index_build_and_word_list(tmp_path):
    docs = [
        ("d1", _items("The cat and THE dog")),
        ("d2", _items("2024")),
        ("d3", _items("cat cat")),
    ]
    info = antconc.build(tmp_path, "Ctest", docs)
    assert info.tokens == 7 and info.documents == 3
    assert antconc.current(tmp_path, "Ctest")["version"] == info.version
    full = antconc.word_list(tmp_path, "Ctest")
    assert full.tokens == 7 and full.docs == 3 and full.version == info.version
    assert (
        full.types
        == wl({"d1": "The cat and THE dog", "d2": "2024", "d3": "cat cat"}).types
    )
    # The / THE tie: the lower-cased type, though no document writes it so (2.3)
    assert full.shown("cat") == "cat" and full.shown("the") == "the"
    part = antconc.word_list(tmp_path, "Ctest", ["d2", "d3", "gone"])
    assert part.docs == 2 and part.tokens == 2 and part.types == {"cat": [2, 1]}
    # same words: same version; other words: a new version replaces the old one
    assert antconc.build(tmp_path, "Ctest", docs).version == info.version
    other = antconc.build(tmp_path, "Ctest", docs[:1])
    assert other.version != info.version
    versions = [p.name for p in (tmp_path / "ctest_ac").iterdir()]
    assert versions == [other.version]
    with pytest.raises(antconc.NotBuilt):
        antconc.word_list(tmp_path, "Cnone")


@pytest.mark.cwb
def test_index_of_documents_without_words(tmp_path):
    info = antconc.build(tmp_path, "Cempty", [("d1", []), ("d2", [])])
    assert info.tokens == 0
    w = antconc.word_list(tmp_path, "Cempty")
    assert w.tokens == 0 and w.docs == 2 and w.types == {}
    assert antconc.frequency(w).totals["ttr"] is None


@pytest.mark.cwb
def test_platform_keywords_likelihood_and_threshold(tmp_path):
    def doc(text, part):
        toks, pos = [], 0
        for w in text.split():
            start = text.index(w, pos)
            toks.append(Token(start, start + len(w), w, "NOUN", w))
            pos = start + len(w)
        return Document("d", "en", text, {"part": part}, [Sentence(0, len(text), toks)])

    t_text = "alpha " * 40 + "beta " * 5 + "gamma " * 60
    r_text = "alpha " * 2 + "beta " * 5 + "gamma " * 300
    cwb.build(
        tmp_path, "kw", [doc(t_text.strip(), "a"), doc(r_text.strip(), "b")], ["a", "b"]
    )
    from engine import query

    def part(v):
        return stats.Scope(
            tmp_path, "kw", query.compile_filter({"part": v}, {"part": "string"})
        )

    base = stats.keywords(part("a"), part("b"), min_freq=1)
    assert base.totals["likelihood"] == "ll2" and base.totals["threshold"] == "all"
    ll4 = stats.keywords(part("a"), part("b"), min_freq=1, likelihood="ll4")
    a4 = next(r for r in ll4.rows if r["key"] == "alpha")["values"]["ll"]
    assert a4 == pytest.approx(antconc.log_likelihood(40, 2, 105, 307, "ll4"))
    strict = stats.keywords(part("a"), part("b"), min_freq=1, threshold="p0001_bonf")
    crit = antconc.critical("p0001_bonf", base.totals["types_compared"])
    assert strict.totals["critical"] == pytest.approx(crit)
    assert {r["key"] for r in strict.rows} == {
        r["key"] for r in base.rows if r["values"]["ll"] >= crit
    }


@pytest.mark.cwb
def test_index_keeps_what_nfc_would_merge(tmp_path):
    """CWB stores UTF-8 values NFC-normalised; the AntConc index must count the text as stored (contracts/p13.md
    §十四.6): the compatibility ideograph 年 (U+F98E) and 年 (U+5E74), decomposed and composed 가 stay apart."""
    texts = {
        "d1": "\uf98e\u5e74 \u5e74 \uf98e 年份",
        "d2": "\u1100\u1161 \uac00 Å Å",
        "d3": "#x &amp <b>",
    }
    docs = [
        (k, antconc.document_words(Document("", "", t, {}, []), "text"))
        for k, t in texts.items()
    ]
    antconc.build(tmp_path, "Cnfc", docs)
    full = antconc.word_list(tmp_path, "Cnfc")
    pure = wl(texts)
    assert full.types == pure.types and full.forms == pure.forms
    assert full.types["\uf98e"] == [1, 1] and full.types["\u5e74"] == [1, 1]
