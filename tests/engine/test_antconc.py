"""engine.antconc (contracts/p13.md §2.3, §4.1–4.7, §5.2): AntConc words, word sources, the AntConc tools with their
thresholds and stop words, searches on the words of the corpus index and in memory; platform keywords with likelihood
and threshold."""

import csv
import json
import math
from pathlib import Path

import pytest

from engine import antconc, cwb, query
from engine.model import Document, Sentence, Token
from engine.words import project
from tests.engine import hit_inputs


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
    assert not any("search_profile" in r for r in table.rows)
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


def _lines(text) -> list[Sentence]:
    """Each line a sentence, its tokens left out."""
    out, pos = [], 0
    for part in text.split("\n"):
        out.append(Sentence(pos, pos + len(part), []))
        pos += len(part) + 1
    return out


def index(root, key, texts: dict) -> cwb.IndexInfo:
    """The corpus index of {document id: text}."""
    docs = [Document(d, "en", t, {}, _lines(t)) for d, t in texts.items()]
    return cwb.build(root, key, [project(d, "text") for d in docs], list(texts))


@pytest.mark.cwb
def test_index_build_and_word_list(tmp_path):
    docs = {"d1": "The cat and THE dog", "d2": "2024", "d3": "cat cat"}
    info = index(tmp_path, "Ctest", docs)
    assert info.tokens == 7 and info.documents == 3
    full = antconc.word_sequence(tmp_path, "Ctest").word_list()
    assert full.tokens == 7 and full.docs == 3 and full.version == info.index_version
    assert (
        full.types
        == wl({"d1": "The cat and THE dog", "d2": "2024", "d3": "cat cat"}).types
    )
    # The / THE tie: the lower-cased type, though no document writes it so (2.3)
    assert full.shown("cat") == "cat" and full.shown("the") == "the"
    part = antconc.word_sequence(tmp_path, "Ctest", ["d2", "d3", "gone"]).word_list()
    assert part.docs == 2 and part.tokens == 2 and part.types == {"cat": [2, 1]}
    # same documents: same version; others: a new version replaces the old one
    assert index(tmp_path, "Ctest", docs).index_version == info.index_version
    other = index(tmp_path, "Ctest", {"d1": docs["d1"]})
    assert other.index_version != info.index_version
    versions = [p.name for p in (tmp_path / "ctest").iterdir()]
    assert versions == [other.index_version]
    with pytest.raises(antconc.NotBuilt):
        antconc.word_sequence(tmp_path, "Cnone").word_list()


@pytest.mark.cwb
def test_index_of_documents_without_words(tmp_path):
    info = index(tmp_path, "Cempty", {"d1": "2024", "d2": "..."})
    assert info.tokens == 0
    w = antconc.word_sequence(tmp_path, "Cempty").word_list()
    assert w.tokens == 0 and w.docs == 2 and w.types == {}
    assert antconc.frequency(w).totals["ttr"] is None


@pytest.mark.cwb
def test_lemma_keywords_likelihood_and_threshold(tmp_path):
    def doc(text, part):
        toks, pos = [], 0
        for w in text.split():
            start = text.index(w, pos)
            toks.append(Token(start, start + len(w), w, "NOUN", w))
            pos = start + len(w)
        return Document("d", "en", text, {"part": part}, [Sentence(0, len(text), toks)])

    t_text = "alpha " * 40 + "beta " * 5 + "gamma " * 60
    r_text = "alpha " * 2 + "beta " * 5 + "gamma " * 300
    docs = [
        project(doc(t_text.strip(), "a"), "text"),
        project(doc(r_text.strip(), "b"), "text"),
    ]
    cwb.build(tmp_path, "kw", docs, ["a", "b"])

    unit = antconc.Unit.of("lemma", None, "upos", False)

    def keywords(**kw):
        lists = [
            antconc.word_sequence(tmp_path, "kw", [part]).word_list(unit)
            for part in ("a", "b")
        ]
        return antconc.keywords(
            *lists, unit=unit, link=lambda item: unit.slot(item, "upos"), **kw
        )

    base = keywords(likelihood="ll2", threshold="all")
    assert base.totals["likelihood"] == "ll2" and base.totals["threshold"] == "all"
    ll4 = keywords(threshold="all")
    a4 = next(r for r in ll4.rows if r["key"] == "alpha")["values"]["likelihood"]
    assert a4 == pytest.approx(antconc.log_likelihood(40, 2, 105, 307, "ll4"))
    strict = keywords(likelihood="ll2", threshold="p0001_bonf")
    crit = antconc.critical("p0001_bonf", base.totals["m"])
    assert strict.totals["critical"] == pytest.approx(crit)
    assert {r["key"] for r in strict.rows} == {
        r["key"] for r in base.rows if r["values"]["likelihood"] >= crit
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
    index(tmp_path, "Cnfc", texts)
    full = antconc.word_sequence(tmp_path, "Cnfc").word_list()
    pure = wl(texts)
    assert full.types == pure.types and full.forms == pure.forms
    assert full.types["\uf98e"] == [1, 1] and full.types["\u5e74"] == [1, 1]


# ---------------------------------------------------------------- AntConc query parser (§4.7)


def seq_of(docs: dict) -> antconc.WordSequence:
    return antconc.WordSequence.from_words(
        {k: antconc.words(v) for k, v in docs.items()}
    )


def test_queries_of_words():
    def match(text, words):
        seq = antconc.WordSequence.from_words({"d": words})
        rows = seq.search_rows(query.parse(text), sort="position")
        return [(r.match, r.matchend) for r in rows]

    assert match("Language", ["the", "language", "of", "language"]) == [(1, 1), (3, 3)]
    assert not query.parse("Language").can_substring
    assert query.parse("能源").can_substring
    assert match('"MUST"', ["must", "should"]) == [(0, 0)]
    wild = query.parse("st*e | *waste")
    assert not wild.can_substring
    words = ["state", "foodwaste", "store", "cat"]
    assert match("st*e | *waste", words) == [(0, 0), (1, 1), (2, 2)]
    assert len(query.parse("* ? * waste").anchor.slots) == 4
    words = ["of", "a", "solid", "waste", "waste"]
    assert match("* ? * waste", words) == [(0, 3)]
    # Non-NFC code points are preserved without NFC folding (§2.3)
    assert match("\uf98e", ["\uf98e", "\u5e74"]) == [(0, 0)]
    # conditions on annotations, gaps and sentences apply to the same words (contracts/p15.md §5.3)
    for text in (
        "language/n",
        "/VERB",
        '"must"/v',
        "{pos=NOUN}",
        "word{dep=nsubj}",
        "[时态]",
        "a $3 b",
        "a +b",
        "a -b",
    ):
        assert query.parse(text), text


@pytest.mark.parametrize(
    "text, code",
    [
        *((t, "QUERY_NOT_WORD") for t in ("st+e", "a+", r"\w", r"\*", "#", "@")),
        *((t, "QUERY_INVALID") for t in ("{be}", "+culture", "-culture", "(a|b)")),
        *((t, "QUERY_INVALID") for t in ("", "   ", '"unclosed', '""')),
        *((t, "QUERY_INVALID") for t in ("|a", "a|", "a||b")),
    ],
)
def test_queries_that_are_refused(text, code):
    with pytest.raises(query.QueryError) as e:
        query.parse(text)
    assert e.value.code == code


# ---------------------------------------------------------------- N-Gram (§4.4)


def test_ngrams_boundaries_denominator_stop_words_and_truncation(monkeypatch):
    # Crosses punctuation, digits and line breaks within a document; never crosses documents
    s = seq_of(
        {
            "d1": "The cat. 42!\nthe dog, The Cat",
            "d2": "cat dog. A cat",
            "d3": "only",
        }
    )
    # d1 words (6): The cat the dog The Cat -> five 2-grams
    # d2 words (4): cat dog A cat -> three 2-grams
    # d3 words (1): zero 2-grams
    t = antconc.ngrams(s, n=2)
    assert t.totals == {
        "tokens": 11,
        "ngram_tokens": 8,
        "types": 7,
        "docs": 3,
        "rows_total": 7,
        "hidden": 0,
        "rows_visible": 7,
        "truncated": False,
    }
    first = t.rows[0]
    assert first["key"] == "the cat" and first["values"]["ngram"] == "the cat"
    assert first["values"]["freq"] == 2 and first["values"]["range"] == 1
    assert first["values"]["per_million"] == pytest.approx(2 / 8 * 1e6)
    assert first["values"]["norm_range"] == pytest.approx(1 / 3)
    assert [r["values"]["rank"] for r in t.rows] == [1, 2, 2, 2, 2, 2, 2]

    # contains + stopwords: stopword in ANY slot hides the row without altering totals or ranks
    filtered = antconc.ngrams(s, n=2, contains="CAT", stopwords={"a"})
    assert [(r["key"], r["values"]["rank"], r["hidden"]) for r in filtered.rows] == [
        ("the cat", 1, False),
        ("a cat", 2, True),
        ("cat dog", 2, False),
        ("cat the", 2, False),
    ]
    assert filtered.totals["types"] == 7 and filtered.totals["ngram_tokens"] == 8
    assert (
        filtered.totals["rows_total"] == 4
        and filtered.totals["hidden"] == 1
        and filtered.totals["rows_visible"] == 3
    )

    # Empty / too-short scope: no error, no NaN
    short = antconc.ngrams(seq_of({"d1": "one", "d2": "2024 ..."}), n=3)
    assert (
        short.rows == []
        and short.totals["ngram_tokens"] == 0
        and short.totals["tokens"] == 1
    )
    json.dumps(short.totals, allow_nan=False)

    # Truncation at ROW_LIMIT
    monkeypatch.setattr(antconc, "ROW_LIMIT", 2)
    cut = antconc.ngrams(s, n=2)
    assert len(cut.rows) == 2 and cut.totals["truncated"] is True
    assert cut.totals["rows_total"] == 7
    assert cut.totals["truncated_at"] == {"freq": 1, "key": "a cat"}


def test_ngrams_200k_row_limit_direct():
    """§9.3 截断: over 200,000 distinct 2-grams without monkeypatching ROW_LIMIT."""
    ws = [f"w{i}" for i in range(200_005)]
    t = antconc.ngrams(antconc.WordSequence.from_words({"d1": ws}), n=2)
    assert len(t.rows) == antconc.ROW_LIMIT == 200_000
    assert t.row_count == 200_004
    assert t.totals["truncated"] is True and t.totals["rows_total"] == 200_004
    assert t.totals["truncated_at"]["freq"] == 1


# ---------------------------------------------------------------- Collocate (§4.5)


@pytest.mark.parametrize(
    "texts, left, right, r1",
    [
        (["x 42! node x y"], 0, 1, 2),
        (["x y node. x 42"], 1, 0, 2),
        (["x node x", "x y node x y"], 1, 1, 4),
        (["x y. node x y"], 1, 1, 4),
        (["a b node x node c d"], 1, 1, 8),
    ],
    ids=["short-left", "short-right", "short-both", "full", "overlap"],
)
def test_collocations_complete_sides(texts, left, right, r1):
    seq = seq_of({str(i): text for i, text in enumerate(texts)})
    table = hit_inputs.collocations(seq, "node", 2, 2, threshold="all")
    assert table.totals["r1"] == r1
    x = next(row["values"] for row in table.rows if row["key"] == "x")
    assert (x["freq_left"], x["freq_right"], x["range"]) == (left, right, 1)
    count = sum(text.count("x") for text in texts)
    assert x["effect"] == pytest.approx(
        math.log2((left + right) * seq.tokens / (r1 * count))
    )


def test_collocations_protection_antconc_export():
    # Legislative Council replies, Words, Case off. The 66 non-overlapping 4L/3R
    # snippets are grouped by document. Only frequencies survive outside them.
    fixtures = Path(__file__).with_name("fixtures")
    sample = json.loads(
        (fixtures / "protection-windows.json").read_text(encoding="utf8")
    )
    docs = {f"{i:04}": text.split() for i, text in enumerate(sample["windows"], 1)}
    for word, count in sample["background"].items():
        docs["0001"].extend([word] * count)
    seq = antconc.WordSequence.from_words(docs)
    table = hit_inputs.collocations(seq, "protection", 4, 3, threshold="all")
    assert (seq.docs, seq.tokens, table.totals["node_hits"], table.totals["r1"]) == (
        50,
        51743,
        66,
        450,
    )
    with (fixtures / "collocate-protection-442.txt").open(encoding="utf8") as f:
        expected = list(csv.DictReader(f, delimiter="\t"))
    assert table.row_count == len(table.rows) == len(expected) == 135
    environmental = next(r for r in table.rows if r["key"] == "environmental")
    near = antconc.CollocateFilter(**environmental["search_collocate"])
    hits = seq.search_rows(query.parse(environmental["search_query"]), collocate=near)
    assert len(hits) == environmental["values"]["freq"] == 61
    assert {"0004", "0013", "0021"}.isdisjoint(hit.doc_id for hit in hits)
    actual = {row["key"]: row["values"] for row in table.rows}
    for row in expected:
        word = row["Collocate"]
        values = actual[word]
        assert values == {
            "collocate": word,
            "rank": int(row["Rank"]),
            "freq_scaled": int(row["Freq(Scaled)"]),
            "freq": int(row["FreqLR"]),
            "freq_left": int(row["FreqL"]),
            "freq_right": int(row["FreqR"]),
            "range": int(row["Range"]),
            "likelihood": pytest.approx(float(row["Likelihood"]), abs=0.0005),
            "effect": pytest.approx(float(row["Effect"]), abs=0.0005),
        }


def test_collocations_measures_stop_words_and_zero_denominator():
    # Overlapping windows counted separately; node itself can be a collocate; positive & negative kept
    s = seq_of(
        {
            "d1": "x node y node z",
            "d2": "other words far from target " * 10 + "node y",
        }
    )
    t = hit_inputs.collocations(
        s, "node", window_left=2, window_right=2, threshold="all", effect="mi"
    )
    by_k = {r["key"]: r["values"] for r in t.rows}
    # d1: only R (y, node) at 1, only L (node, y) at 3. d2: only L (from, target).
    assert t.totals["r1"] == 6
    assert set(by_k) == {"y", "node", "from", "target"}
    assert (
        by_k["y"]["freq_left"] == 1
        and by_k["y"]["freq_right"] == 1
        and by_k["y"]["freq"] == 2
    )
    assert by_k["y"]["range"] == 1
    assert (
        by_k["node"]["freq_left"] == 1
        and by_k["node"]["freq_right"] == 1
        and by_k["node"]["freq"] == 2
    )
    assert by_k["y"]["freq_scaled"] == 2 * 4
    assert (
        t.totals["scale"] == 4
        and t.totals["node_hits"] == 3
        and t.totals["excluded"] == 0
    )

    # All 12 effect formulas + ll2 run cleanly without NaN
    for eff in antconc.ALL_COLLOCATION_EFFECTS:
        res = hit_inputs.collocations(
            s,
            "node",
            window_left=2,
            window_right=2,
            likelihood="ll2",
            threshold="all",
            effect=eff,
        )
        json.dumps([r["values"] for r in res.rows], allow_nan=False)

    # Stop words hide rows without changing m, critical, ranks or values
    stopped = hit_inputs.collocations(
        s,
        "node",
        window_left=2,
        window_right=2,
        threshold="all",
        effect="mi",
        stopwords={"y"},
    )
    assert stopped.totals["m"] == t.totals["m"]
    assert stopped.totals["hidden"] == 1
    assert [r["values"] for r in stopped.rows] == [r["values"] for r in t.rows]
    assert next(r for r in stopped.rows if r["key"] == "y")["hidden"] is True

    # §9.3: R1=4, R2=2, C2=0. MI is defined, ΔP predicting the node is not.
    aaa = seq_of({"d1": "a a a"})
    mi = hit_inputs.collocations(aaa, "a", 1, 1, threshold="all")
    assert (mi.totals["r1"], mi.totals["excluded"], mi.totals["m"]) == (4, 0, 1)
    item = mi.rows[0]["values"]
    assert (item["freq"], item["likelihood"], item["effect"]) == (4, 0, 0)
    zero = hit_inputs.collocations(aaa, "a", 1, 1, effect="delta_p_node")
    assert zero.rows == []
    assert (zero.totals["excluded"], zero.totals["m"], zero.totals["rows_total"]) == (
        1,
        0,
        0,
    )

    single = hit_inputs.collocations(
        seq_of({"d1": "a b"}), "a|b", 1, 0, threshold="all"
    )
    assert (single.totals["r1"], single.totals["excluded"], single.totals["m"]) == (
        1,
        0,
        1,
    )
    assert [(r["key"], r["values"]["effect"]) for r in single.rows] == [("a", 1)]

    with pytest.raises(ValueError, match="不能都为 0"):
        hit_inputs.collocations(s, "node", window_left=0, window_right=0)


# ---------------------------------------------------------------- Breakdown (§4.6)


def test_breakdown_modes_boundaries_and_lowercasing():
    s = seq_of(
        {
            "d1": "Electric Hong. electric buses! Electric",
            "d2": "Store stage electric vehicles",
        }
    )
    # right1: the trailing "Electric" at the end of d1 has no right neighbour and does not form a row
    r1 = hit_inputs.breakdown(s, "electric", by="right1")
    assert (
        r1.totals["hits"] == 4
        and r1.totals["counted"] == 3
        and r1.totals["rows_total"] == 3
    )
    # Word-based breakdown rows always display lower-cased ("Hong" -> "hong")
    assert [
        (r["key"], r["values"]["item"], r["values"]["freq"], r["values"]["rank"])
        for r in r1.rows
    ] == [
        ("buses", "buses", 1, 1),
        ("hong", "hong", 1, 1),
        ("vehicles", "vehicles", 1, 1),
    ]
    assert r1.rows[0]["search_query"] == "electric buses"
    assert "search_collocate" not in r1.rows[0] and not r1.rows[0]["search_no_cross"]

    # left1: the leading "Electric" at the start of d1 has no left neighbour
    l1 = hit_inputs.breakdown(s, "electric", by="left1")
    assert l1.totals["hits"] == 4 and l1.totals["counted"] == 3
    assert {r["key"] for r in l1.rows} == {"hong", "buses", "stage"}
    hong = next(r for r in l1.rows if r["key"] == "hong")
    assert hong["search_query"] == "hong electric"
    assert "search_collocate" not in hong and not hong["search_no_cross"]

    # word with wildcard
    w = hit_inputs.breakdown(s, "st*e", by="word")
    assert [(r["key"], r["values"]["item"], r["values"]["freq"]) for r in w.rows] == [
        ("stage", "stage", 1),
        ("store", "store", 1),
    ]
    assert w.totals["hits"] == 2 and w.totals["counted"] == 2

    # meta:<field> including missing metadata
    meta = hit_inputs.breakdown(
        s, "electric", by="meta:year", doc_meta={"d1": {"year": 2024}}, numeric=True
    )
    assert [
        (r["key"], r["values"]["freq"], r["search_query"], r.get("bin_value"))
        for r in meta.rows
    ] == [
        ("2024", 3, "electric", 2024),
        ("（无）", 1, None, None),
    ]

    for bad_by in ("lemma", "pos", "meta:"):
        with pytest.raises(ValueError):
            hit_inputs.breakdown(s, "electric", by=bad_by)


@pytest.mark.cwb
def test_cwb_word_sequence_matches_memory_across_all_three_tools(tmp_path):
    texts = {
        "d1": "The cat sat! 2024\nThe CAT ran, store stage \uf98e",
        "d2": "A cat and a dog. Store \u5e74",
        "d3": "123 ...",
    }
    index(tmp_path, "Cs2a", texts)
    mem = seq_of(texts)
    cwb_full = antconc.word_sequence(tmp_path, "Cs2a")
    for call in (
        lambda sq: antconc.ngrams(sq, n=2, stopwords={"the"}),
        lambda sq: antconc.ngrams(sq, n=3, contains="cat"),
        lambda sq: hit_inputs.collocations(
            sq, "cat|dog", 2, 3, threshold="all", effect="logdice", stopwords={"a"}
        ),
        lambda sq: hit_inputs.breakdown(sq, "st*e|\uf98e", by="word"),
        lambda sq: hit_inputs.breakdown(sq, "cat", by="left1"),
        lambda sq: hit_inputs.breakdown(sq, "cat", by="right1"),
        lambda sq: hit_inputs.breakdown(
            sq, "cat", by="meta:part", doc_meta={"d1": "x", "d2": "y"}
        ),
    ):
        a, b = call(mem), call(cwb_full)
        assert a.totals == b.totals and a.rows == b.rows

    # Subcorpus filtering via doc_ids (CQP undump Sub + cwb-scan-corpus ranges)
    mem_sub = seq_of({"d2": texts["d2"], "d3": texts["d3"]})
    cwb_sub = antconc.word_sequence(tmp_path, "Cs2a", ["d2", "d3"])
    assert antconc.ngrams(mem_sub, n=2).rows == antconc.ngrams(cwb_sub, n=2).rows
    assert (
        hit_inputs.collocations(mem_sub, "cat", 2, 2, threshold="all").rows
        == hit_inputs.collocations(cwb_sub, "cat", 2, 2, threshold="all").rows
    )
    assert (
        hit_inputs.breakdown(mem_sub, "st*e", by="right1").rows
        == hit_inputs.breakdown(cwb_sub, "st*e", by="right1").rows
    )


def test_unicode_spaces_in_antconc_queries_python_and_cwb(tmp_path):
    """§4.7 / Review #5: U+00A0 (NBSP) and U+3000 (ideographic space) separate adjacent words and `a|b` tokens."""
    import shutil

    texts = {"d1": "alpha beta gamma"}
    mem = seq_of(texts)
    for sp in ("\u00a0", "\u3000"):
        assert len(query.parse(f"{sp}alpha{sp}beta{sp}").anchor.slots) == 2
        assert [
            r["key"]
            for r in hit_inputs.breakdown(mem, f"alpha{sp}beta", by="word").rows
        ] == ["alpha beta"]
        assert len(query.parse(f"alpha{sp}|{sp}gamma").anchor.slots) == 1
        assert {
            r["key"]
            for r in hit_inputs.breakdown(mem, f"alpha{sp}|{sp}gamma", by="word").rows
        } == {
            "alpha",
            "gamma",
        }
    if shutil.which("cqp"):
        index(tmp_path, "Cuws", texts)
        cwb_seq = antconc.word_sequence(tmp_path, "Cuws")
        for sp in ("\u00a0", "\u3000"):
            assert [
                r["key"]
                for r in hit_inputs.breakdown(cwb_seq, f"alpha{sp}beta", by="word").rows
            ] == ["alpha beta"]
            assert {
                r["key"]
                for r in hit_inputs.breakdown(
                    cwb_seq, f"alpha{sp}|{sp}gamma", by="word"
                ).rows
            } == {
                "alpha",
                "gamma",
            }


def test_ngrams_disk_spill_matches_in_memory(monkeypatch):
    """Review #2: disk-spilled bucket + SQLite aggregation preserves totals, ranks, ties, spellings and truncation."""
    s = seq_of(
        {
            "d1": "The Cat sat. The cat ran! \uf98e x",
            "d2": "the CAT sat, a dog ran, \u5e74 x",
            "d3": "beta alpha gamma delta",
        }
    )
    monkeypatch.setattr(antconc, "ROW_LIMIT", 4)
    in_mem = antconc.ngrams(s, n=2, stopwords={"a"})
    monkeypatch.setattr(antconc, "NGRAM_SPILL_TYPES", 2)
    monkeypatch.setattr(antconc, "NGRAM_BUCKETS", 4)
    spilled = antconc.ngrams(s, n=2, stopwords={"a"})
    assert spilled.totals == in_mem.totals
    assert spilled.rows == in_mem.rows

    # With contains returning 0 rows, Pass 2 spelling scan is skipped cleanly
    empty = antconc.ngrams(s, n=3, contains="nonexistent")
    assert (
        empty.rows == []
        and empty.totals["rows_total"] == 0
        and empty.totals["types"] > 0
    )


@pytest.mark.cwb
def test_engine_raises_index_changed_without_internal_retry(tmp_path, monkeypatch):
    """Review2 #1–#2: engine.antconc does zero internal retries; any version switch before or during a read raises
    antconc.IndexChanged directly to the single task-layer retry entrypoint."""
    v1_docs = {"A": "outside", "B": "my words"}
    v2_docs = {"A": "outside alpha beta", "B": "my words"}

    info1 = index(tmp_path, "Crace", v1_docs)
    seq_b = antconc.word_sequence(tmp_path, "Crace", ["B"])
    assert seq_b.version == info1.index_version

    # Publish V2 AFTER seq_b captured V1's positions for subcorpus B: raises IndexChanged immediately without reload
    info2 = index(tmp_path, "Crace", v2_docs)
    assert info2.index_version != info1.index_version
    with pytest.raises(antconc.IndexChanged):
        antconc.ngrams(seq_b, n=2)

    # Mid-scan publish during word_list raises IndexChanged immediately without internal retry
    index(tmp_path, "Crace", v1_docs)
    real_iter_scan = antconc._iter_scan
    real_open = antconc._open_version
    opens = 0
    calls = 0

    def tracked_open(*args, **kwargs):
        nonlocal opens
        opens += 1
        return real_open(*args, **kwargs)

    def publish_mid_scan(*args, **kwargs):
        nonlocal calls
        calls += 1
        gen = real_iter_scan(*args, **kwargs)
        first = next(gen, None)
        if calls == 1:
            index(tmp_path, "Crace", v2_docs)
        if first is not None:
            yield first
        yield from gen

    monkeypatch.setattr(antconc, "_open_version", tracked_open)
    monkeypatch.setattr(antconc, "_iter_scan", publish_mid_scan)
    with pytest.raises(antconc.IndexChanged):
        antconc.word_sequence(tmp_path, "Crace", ["B"]).word_list()
    assert opens == 1 and calls == 1


@pytest.mark.cwb
def test_open_lower_attr_version_switch_raises_index_changed(tmp_path, monkeypatch):
    """Review2 #3: publishing a new index right before stats._Attr.__enter__() opens lower.corpus raises IndexChanged
    on both collocations and breakdown, while genuine missing files on an unchanged version keep FileNotFoundError."""
    from engine import stats

    v1_docs = {"d1": "the cat sat on the mat"}
    v2_docs = {"d1": "the dog ran in the park"}
    orig_enter = stats._Attr.__enter__

    for fn in (
        lambda seq: hit_inputs.collocations(seq, "cat", 2, 2, threshold="all"),
        lambda seq: hit_inputs.breakdown(seq, "cat", by="right1"),
        lambda seq: hit_inputs.breakdown(seq, "cat", by="word"),
    ):
        index(tmp_path, "Clow", v1_docs)
        seq = antconc.word_sequence(tmp_path, "Clow")
        published = False

        def switch_before_open(self):
            nonlocal published
            if not published:
                published = True
                index(tmp_path, "Clow", v2_docs)
            return orig_enter(self)

        monkeypatch.setattr(stats._Attr, "__enter__", switch_before_open)
        with pytest.raises(antconc.IndexChanged):
            fn(seq)
        monkeypatch.setattr(stats._Attr, "__enter__", orig_enter)

    # Unchanged version with lower.corpus missing must propagate FileNotFoundError, not IndexChanged
    index(tmp_path, "Clow", v1_docs)
    seq = antconc.word_sequence(tmp_path, "Clow")
    (seq.home / "data" / "lower.corpus").unlink()
    with pytest.raises(FileNotFoundError):
        hit_inputs.collocations(seq, "cat", 2, 2, threshold="all")


@pytest.mark.cwb
def test_cqp_streaming_propagates_cqp_error_instead_of_empty_hits(tmp_path):
    """Review2 #4: missing version-specific registry or missing STRUCTURE doc declaration raises cwb.CQPError
    rather than silently returning hits=0 on breakdown (including meta:) or collocations."""
    from engine import cwb

    index(tmp_path, "Ccerr", {"d1": " ".join(["cat"] * 200)})
    seq = antconc.word_sequence(tmp_path, "Ccerr")
    reg_file = seq.reg_dir / seq.key
    orig_reg = reg_file.read_text(encoding="utf-8")

    # Counterexample 1: version-specific registry missing
    reg_file.unlink()
    with pytest.raises(cwb.CQPError):
        hit_inputs.breakdown(seq, "cat", by="meta:part", doc_meta={"d1": {"part": "A"}})
    with pytest.raises(cwb.CQPError):
        hit_inputs.collocations(seq, "cat", 2, 2, threshold="all")

    # Counterexample 2: STRUCTURE doc declaration removed from registry
    no_doc_reg = (
        "\n".join(
            ln
            for ln in orig_reg.splitlines()
            if not ln.strip().startswith("STRUCTURE doc")
        )
        + "\n"
    )
    reg_file.write_text(no_doc_reg, encoding="utf-8")
    with pytest.raises(cwb.CQPError):
        hit_inputs.breakdown(seq, "cat", by="meta:part", doc_meta={"d1": {"part": "A"}})
    with pytest.raises(cwb.CQPError):
        hit_inputs.collocations(seq, "cat", 2, 2, threshold="all")


def test_scan_subprocess_async_cancellation_before_first_line(tmp_path, monkeypatch):
    """Review2 #5: cancelling 0.1s into a 6s first-line-delayed scan kills the child via watchdog well within 3s
    and yields zero rows; cancel set right as the child exits 0 also raises cwb.Cancelled."""
    import sys
    import threading
    import time

    from engine import cwb, stats

    monkeypatch.setattr(
        antconc,
        "SCAN_CMD",
        (
            sys.executable,
            "-c",
            "import time; time.sleep(6); print('1\\talpha\\td1', flush=True)",
        ),
    )
    cancel = threading.Event()
    timer = threading.Timer(0.1, cancel.set)
    yielded = []
    t0 = time.monotonic()
    timer.start()
    try:
        with stats.cancellable(cancel), pytest.raises(cwb.Cancelled):
            yielded.extend(
                antconc._iter_scan(tmp_path, "cdelay", [(0, 1)], ["lower", "doc_id"])
            )
    finally:
        timer.cancel()
    elapsed = time.monotonic() - t0
    assert yielded == []
    assert elapsed < 1.5, f"expected prompt cancellation (<1.5s), took {elapsed:.3f}s"

    # Boundary check: child exits 0 without outputting more lines after cancel is set -> raises cwb.Cancelled
    monkeypatch.setattr(
        antconc,
        "SCAN_CMD",
        (sys.executable, "-c", "import time; time.sleep(0.2)"),
    )
    cancel2 = threading.Event()
    timer2 = threading.Timer(0.05, cancel2.set)
    timer2.start()
    try:
        with stats.cancellable(cancel2), pytest.raises(cwb.Cancelled):
            list(antconc._iter_scan(tmp_path, "cdelay", [(0, 1)], ["lower", "doc_id"]))
    finally:
        timer2.cancel()


# ================================================================ Slice 2b: search & KWIC (§4.7, §4.5)


BACKENDS = ["python", pytest.param("cwb", marks=pytest.mark.cwb)]


def _build_search_fixture(tmp_path, backend: str, docs: list[tuple[str, str]]):
    """(WordSequence, DocText) over [(doc_id, text), ...] for either 'python' or 'cwb'; each line of a text is a
    sentence, so that the sentence of a hit's first word can be checked."""
    texts = dict(docs)
    doc_text = cwb.DocText(
        tmp_path,
        "no_plat",
        fallback=lambda d: (
            texts[d],
            {n: (s.start, s.end) for n, s in enumerate(_lines(texts[d]))},
        ),
    )
    if backend == "python":
        items = [
            (d, antconc.document_words(Document(d, "en", t, {}, []), "text"))
            for d, t in docs
        ]
        return antconc.WordSequence.from_documents(items, "v1", texts=texts), doc_text
    index(tmp_path, "kwic_t", texts)
    return antconc.word_sequence(tmp_path, "kwic_t"), doc_text


@pytest.mark.parametrize("backend", BACKENDS)
def test_search_word_context_newlines_boundaries_and_long_hits(tmp_path, backend):
    from engine.model import Context

    # d1 has 24 alphabetic words with punctuation and newlines; d2 is a separate document (never crossed)
    lw = ["wa", "wb", "wc", "wd", "we", "wf", "wg", "wh", "wi", "wj"]
    rw = ["ra", "rb", "rc", "rd", "re", "rf", "rg", "rh", "ri", "rj", "rk"]
    d1 = (
        "wa wb, wc wd; we wf\n\nwg wh wi wj "
        "NODEA-\nNODEB! "
        "ra, rb rc\nrd re rf rg rh (ri) rj rk."
    )
    d2 = "othera NODEA NODEB otherb"
    seq, doc_text = _build_search_fixture(tmp_path, backend, [("d1", d1), ("d2", d2)])
    wctx = Context(unit="word", size=10)

    # 1-word hit: 10 words left, max(0, 10 - 1) = 9 words right; newlines flattened to space;
    # each word owns its trailing non-letter separator up to the next word (or end of document).
    rows1 = seq.search_rows(query.parse("NODEA"), sort="position")
    assert antconc.count_rows(rows1) == {"hits": 2, "documents": 2, "complete": True}
    hits1 = seq.hits(rows1, doc_text, wctx)
    h0, h1 = hits1
    assert h0.doc_id == "d1" and h0.word_index == 10
    assert (h0.start_cp, h0.end_cp) == (d1.index("NODEA"), d1.index("NODEA") + 5)
    assert d1[h0.start_cp : h0.end_cp] == "NODEA"
    assert h0.match == "NODEA- "
    assert antconc.words(h0.left) == lw
    assert "\n" not in h0.left and "wf wg" in h0.left and "wb, wc" in h0.left
    assert antconc.words(h0.right) == ["NODEB", *rw[:8]]
    assert (
        "\n" not in h0.right
        and h0.right.startswith("NODEB! ra,")
        and h0.right.endswith("rh (")
    )
    # sentence_index is the sentence containing the hit's first word (line index 2 because of \n\n)
    assert h0.sentence_index == 2
    # d2 never leaks words from d1; trailing word at doc end owns up to end of d2
    assert h1.doc_id == "d2" and h1.word_index == 1
    assert (h1.left, h1.match, h1.right) == ("othera ", "NODEA ", "NODEB otherb")

    # 2-word hit crossing newline & hyphen: 10 words left, max(0, 10 - 2) = 8 words right
    rows2 = seq.search_rows(query.parse("NODEA NODEB"), sort="position")
    hits2 = seq.hits(rows2, doc_text, wctx)
    assert d1[hits2[0].start_cp : hits2[0].end_cp] == "NODEA-\nNODEB"
    assert hits2[0].match == "NODEA- NODEB! "
    assert (
        hits2[0].sentence_index == 2
    )  # sentence of first word NODEA, not NODEB's line 3
    assert antconc.words(hits2[0].right) == rw[:8]
    assert hits2[0].right.endswith("rh (")

    # >= 10-word hit: right context has max(0, 10 - 11) = 0 words; hit owns trailing gap before `rh`
    q11 = "wi wj NODEA NODEB ra rb rc rd re rf rg"
    h_long = seq.hits(
        seq.search_rows(query.parse(q11), sort="position"), doc_text, wctx
    )[0]
    assert antconc.words(h_long.left) == lw[:8]
    assert h_long.match.endswith("rg ")
    assert h_long.right == ""


@pytest.mark.parametrize("backend", BACKENDS)
def test_search_sorts_multiword_anchor_kpf_and_disk_spill(
    tmp_path, backend, monkeypatch
):
    from engine.model import Context

    # Construct > 30 hits across 3 documents to test tie-breaks, doc-edge empty sort keys,
    # multi-word sort anchor from hit's FIRST word m, and disk-spill parity.
    docs = [
        ("d1", "x a b c d  y a b c e  z a b f g  a b"),
        ("d2", "m a b c d  n a b f h  p a b c d  q a b"),
        ("d3", "a b k m  w a b c e"),
    ]
    seq, doc_text = _build_search_fixture(tmp_path, backend, docs)
    ctx = Context(unit="word", size=10)
    q_ab = query.parse(
        "a b"
    )  # 10 hits; right1 from FIRST word `a` is ALWAYS `b` (S1 = 10)!

    for sort in ("right3", "left3"):
        for mode in ("freq", "alpha"):
            monkeypatch.setattr(antconc, "SEARCH_SPILL_HITS", 16_384)
            in_mem = seq.search_rows(q_ab, sort=sort, sort_mode=mode)
            monkeypatch.setattr(antconc, "SEARCH_SPILL_HITS", 3)
            spilled = seq.search_rows(q_ab, sort=sort, sort_mode=mode)
            assert list(spilled) == list(in_mem), (sort, mode)

    # Verify right3 freq KPF anchored at `a` (first word of "a b"):
    # Every hit of "a b" has r1="b" (S1=10).
    # Hits followed by "c d" (3 times: d1#0, d2#0, d2#2) have r2="c" (S2=5: 3x "c d" + 2x "c e"), r3="d" (S3=3)
    # -> KPF = 10 + 5 + 3 = 18, ordered by (doc_order, word_index): (d1,1), (d2,1), (d2,11).
    # Hits at doc end ("a b" at end of d1 and d2) have r1="b" (10), r2="" (2), r3="" (2) -> KPF = 14!
    r_hits = seq.hits(
        seq.search_rows(q_ab, sort="right3", sort_mode="freq"), doc_text, ctx
    )
    assert len(r_hits) == 10
    assert [(h.doc_id, h.word_index, h.kpf) for h in r_hits[:3]] == [
        ("d1", 1, 18),
        ("d2", 1, 18),
        ("d2", 11, 18),
    ]
    assert [(h.doc_id, h.word_index, h.kpf) for h in r_hits[3:5]] == [
        ("d1", 6, 17),  # 10 + 5 + 2 ("b", "c", "e")
        ("d3", 5, 17),
    ]
    # Doc-end hits ("b", "", "") have S2=2, S3=2 -> KPF=14, and "" < "f" so they come BEFORE ("b","f","g") (S2=2,S3=1,KPF=13)
    assert [(h.doc_id, h.word_index, h.kpf) for h in r_hits[5:7]] == [
        ("d1", 15, 14),
        ("d2", 16, 14),
    ]

    # Alpha mode and position/random have kpf=None
    alpha_hits = seq.hits(
        seq.search_rows(q_ab, sort="right3", sort_mode="alpha"), doc_text, ctx
    )
    assert all(h.kpf is None for h in alpha_hits)
    # In right3 alpha, r1 is always "b", and r2="" sorts before r2="c"
    assert [(h.doc_id, h.word_index) for h in alpha_hits[:2]] == [
        ("d1", 15),
        ("d2", 16),
    ]

    # Random sort with seed is deterministic across backends
    rand_a = list(seq.search_rows(q_ab, sort="random", seed=42))
    rand_b = list(seq.search_rows(q_ab, sort="random", seed=42))
    assert rand_a == rand_b and len(rand_a) == 10


@pytest.mark.parametrize("backend", BACKENDS)
def test_search_substring_and_non_nfc_and_conllu_multiword(tmp_path, backend):
    from engine.model import Context

    # 1. Matching by character (contracts/p15.md §5.4): each occurrence of the string is a hit and spans just the
    # string; the non-NFC compatibility ideograph U+F98E 年 is kept distinct from U+5E74 年.
    compat_nian = "\uf98e"  # U+F98E, NFC -> U+5E74 年
    d_zh = f"乞乞科夫说 乞乞科夫 哈哈哈 今年 跨{compat_nian}度"
    seq, doc_text = _build_search_fixture(tmp_path / "sub", backend, [("z1", d_zh)])
    ctx = Context(unit="word", size=10)

    q_qi = query.parse("乞乞科夫")
    assert len(seq.search_rows(q_qi, match="word")) == 1
    sub_rows = seq.search_rows(q_qi, match="substring", sort="position")
    assert len(sub_rows) == 2 and seq.substring_hits(q_qi) == 2
    sub_hits = seq.hits(sub_rows, doc_text, ctx)
    # "乞乞科夫说 乞乞科夫 …": characters 0–3 and 6–9, in the words 0 and 1
    assert [(h.start_cp, h.end_cp, h.word_index) for h in sub_hits] == [
        (0, 4, 0),
        (6, 10, 1),
    ]
    assert [h.match for h in sub_hits] == ["乞乞科夫", "乞乞科夫"]
    assert sub_hits[0].right.startswith("说 乞乞科夫 ")

    # 哈哈哈 stands at 11–13: three times 哈, once 哈哈 (no overlaps, from the left)
    def spans(text):
        rows = seq.search_rows(query.parse(text), match="substring", sort="position")
        return [
            (h.start_cp, h.end_cp, h.word_index) for h in seq.hits(rows, doc_text, ctx)
        ]

    assert spans("哈") == [(11, 12, 2), (12, 13, 2), (13, 14, 2)]
    assert spans("哈哈") == [(11, 13, 2)]

    # Non-NFC compatibility ideograph substring does not match NFC 年 ("今年")
    q_compat = query.parse(compat_nian)
    c_hits = seq.hits(seq.search_rows(q_compat, match="substring"), doc_text, ctx)
    assert [(h.match, h.word_index) for h in c_hits] == [(compat_nian, 4)]
    q_nfc = query.parse("年")
    n_hits = seq.hits(seq.search_rows(q_nfc, match="substring"), doc_text, ctx)
    assert [(h.match, h.word_index) for h in n_hits] == [("年", 3)]

    # Non-NFC wildcards, `#hex` escaped quotes, and Turkish `İ` single-letter wildcards match identically across backends
    edge_doc = f"\u0130zmir izmir {compat_nian} \u5e74 {compat_nian}\u5ea6 \u5e74\u5ea6"
    edge_seq, edge_dt = _build_search_fixture(
        tmp_path / "edge", backend, [("e1", edge_doc)]
    )
    assert [
        edge_doc[h.start_cp : h.end_cp]
        for h in edge_seq.hits(
            edge_seq.search_rows(query.parse(f"{compat_nian}*"), sort="position"),
            edge_dt,
            ctx,
        )
    ] == [
        compat_nian,
        f"{compat_nian}\u5ea6",
    ]
    assert [
        edge_doc[h.start_cp : h.end_cp]
        for h in edge_seq.hits(
            edge_seq.search_rows(query.parse(f"*{compat_nian}"), sort="position"),
            edge_dt,
            ctx,
        )
    ] == [
        compat_nian,
    ]
    with pytest.raises(query.QueryError):  # the escaped form of the index is no word
        query.parse('"#f98e"')
    assert [
        edge_doc[h.start_cp : h.end_cp]
        for h in edge_seq.hits(
            edge_seq.search_rows(query.parse("?zmir"), sort="position"), edge_dt, ctx
        )
    ] == [
        "\u0130zmir",
        "izmir",
    ]
    assert len(edge_seq.search_rows(query.parse("??zmir"), sort="position")) == 0
    assert [
        edge_doc[h.start_cp : h.end_cp]
        for h in edge_seq.hits(
            edge_seq.search_rows(query.parse("i*"), sort="position"), edge_dt, ctx
        )
    ] == [
        "izmir",
    ]
    assert [
        edge_doc[h.start_cp : h.end_cp]
        for h in edge_seq.hits(
            edge_seq.search_rows(query.parse("\u0130*"), sort="position"), edge_dt, ctx
        )
    ] == [
        "\u0130zmir",
    ]

    # Invalid substring queries raise ValueError
    for bad in ("乞乞 科夫", "乞乞*", "乞?科夫", "must"):
        pq = query.parse(bad)
        assert pq.can_substring is False
        with pytest.raises(ValueError):
            seq.search_rows(pq, match="substring")
    # alternatives are the spellings of 简繁通查; typed by the user they are refused
    assert not query.suits_substring(query.parse("乞|科"))
    for bad in ('"乞 科"', '"乞*"'):
        with pytest.raises(query.QueryError):
            query.parse(bad)

    # 2. French CoNLL-U multiword token: "au" (6..8) splits into "à" and "le" sharing span (6, 8)
    fr_text = "Il va au marché."
    fr_toks = [
        Token(0, 2, "Il"),
        Token(3, 5, "va"),
        Token(6, 8, "à"),
        Token(6, 8, "le"),
        Token(9, 15, "marché"),
        Token(15, 16, "."),
    ]
    fr_doc = Document("fr1", "fr", fr_text, {}, [Sentence(0, 16, fr_toks)])
    fr_dt = cwb.DocText(
        tmp_path / "fr", "no_plat", fallback=lambda _: (fr_text, {0: (0, 16)})
    )
    if backend == "python":
        fr_items = [("fr1", antconc.document_words(fr_doc, "conllu"))]
        fr_seq = antconc.WordSequence.from_documents(
            fr_items, "vfr", texts={"fr1": fr_text}
        )
    else:
        cwb.build(tmp_path / "fr", "fr_c", [project(fr_doc, "conllu")], ["fr1"])
        fr_seq = antconc.word_sequence(tmp_path / "fr", "fr_c")

    h_a = fr_seq.hits(fr_seq.search_rows(query.parse("à")), fr_dt, ctx)[0]
    h_le = fr_seq.hits(fr_seq.search_rows(query.parse("le")), fr_dt, ctx)[0]
    assert (h_a.word_index, h_a.start_cp, h_a.end_cp, h_a.match) == (2, 6, 8, "au ")
    assert (h_le.word_index, h_le.start_cp, h_le.end_cp, h_le.match) == (3, 6, 8, "au ")
    assert (h_a.left, h_a.right) == ("Il va ", "marché.")
    assert (h_le.left, h_le.right) == ("Il va ", "marché.")


@pytest.mark.parametrize("backend", BACKENDS)
def test_search_collocate_dedup_and_limits(tmp_path, backend):
    import subprocess
    import threading

    from engine.model import Context

    # Hit 1 of "node": "coll" appears TWICE on left AND ONCE on right -> listed ONCE
    # Hit 2 of "node": no "coll" in 2L/2R window -> excluded
    # Hit 3 of "node": "coll" appears TWICE on right -> listed ONCE
    text = "coll coll node coll x x x node x x x node coll coll"
    seq, doc_text = _build_search_fixture(tmp_path, backend, [("d1", text)])
    coll_tbl = hit_inputs.collocations(
        seq, "node", window_left=2, window_right=2, threshold="all"
    )
    coll_row = next(r for r in coll_tbl.rows if r["key"] == "coll")
    assert coll_row["values"]["freq"] == 5  # 2 left + 3 right co-occurrences

    cf = antconc.CollocateFilter(**coll_row["search_collocate"])
    rows = seq.search_rows(query.parse("node"), collocate=cf, sort="position")
    assert len(rows) == 2  # 2 node hits, not 5!
    hits = seq.hits(rows, doc_text, Context(unit="word", size=10))
    assert [h.word_index for h in hits] == [2, 11]

    # prefix_rows grows cut past non-matching anchor hits
    pref = seq.prefix_rows(query.parse("node"), 2, collocate=cf)
    assert [r.match for r in pref] == [2, 11]

    # TooManyHits and pre-set cancel event
    with pytest.raises(cwb.TooManyHits):
        seq.search_rows(query.parse("x"), max_hits=2)
    ev = threading.Event()
    ev.set()
    with pytest.raises(cwb.Cancelled):
        seq.search_rows(query.parse("node"), cancel=ev)
    with pytest.raises(subprocess.TimeoutExpired):
        seq.search_rows(query.parse("node"), timeout=-1.0)


@pytest.mark.cwb
def test_cwb_search_propagates_cqp_errors_and_detects_version_switch(
    tmp_path, monkeypatch
):
    seq, _doc_text = _build_search_fixture(
        tmp_path, "cwb", [("d1", "alpha beta alpha")]
    )
    # 1. Version switch mid-read raises IndexChanged
    index(tmp_path, "kwic_t", {"d1": "gamma"})
    with pytest.raises(antconc.IndexChanged):
        seq.search_rows(query.parse("alpha"))

    # 2. CQP syntax/runtime error is never swallowed
    seq2 = antconc.word_sequence(tmp_path, "kwic_t")
    bad_q = query.parse("gamma")
    with monkeypatch.context() as m:
        m.setattr(query, "_word_cqp", lambda *a, **kw: '[lower="unclosed')
        with pytest.raises(cwb.CQPError):
            seq2.search_rows(bad_q)
        with pytest.raises(cwb.CQPError):
            seq2.prefix_rows(bad_q, 5)

    # 3. word_sequence skips subcorpus restriction when doc_ids matches the full index,
    #    and restricts to remaining documents when any indexed document was deleted.
    _build_search_fixture(
        tmp_path / "m",
        "cwb",
        [("d1", "one cat 学生"), ("d2", "two cat 研究生")],
    )
    full_seq = antconc.word_sequence(
        tmp_path / "m", "kwic_t", ["d1", "d2", "d_pending"]
    )
    assert full_seq.filtered is False
    assert len(full_seq.search_rows(query.parse("cat"), sort="position")) == 2

    rem_seq = antconc.word_sequence(tmp_path / "m", "kwic_t", ["d1"])
    assert rem_seq.filtered is True
    rem_rows = rem_seq.search_rows(query.parse("cat"), sort="position")
    assert [r.doc_id for r in rem_rows] == ["d1"]
    assert [r.doc_id for r in rem_seq.prefix_rows(query.parse("cat"), 5)] == ["d1"]
    assert rem_seq.substring_hits(query.parse("生")) == 1


@pytest.mark.cwb
@pytest.mark.parametrize("n", [2, 3, 4])
@pytest.mark.parametrize(
    "kind,case,pattern",
    [
        ("word", False, False),
        ("word", True, False),
        ("word", False, True),
        ("lemma", False, False),
        ("lemma", True, True),
    ],
)
def test_ngram_contains_matches_complete_list(
    tmp_path, n, kind, case, pattern, monkeypatch
):
    def doc(text):
        sentences = []
        for start in (0, text.index(". ") + 2):
            end = text.index(".", start) + 1
            tokens = []
            at = start
            for w in text[start : end - 1].replace(",", "").split():
                i = text.index(w, at)
                at = i + len(w)
                tokens.append(
                    Token(
                        i,
                        at,
                        w,
                        "ADV" if w.lower() == "very" else "NOUN",
                        "cat" if w == "cats" else w,
                    )
                )
            sentences.append(Sentence(start, end, tokens))
        return project(Document("d", "en", text, {}, sentences), "text")

    docs = [
        doc("Very very very cats, dogs very. very very cats very very."),
        doc("very cats very cats. Very cats very very very."),
    ]
    cwb.build(tmp_path, "Ctest", docs, ["d1", "d2"])
    seq = antconc.word_sequence(tmp_path, "Ctest")
    opts = {
        "n": n,
        "unit": antconc.Unit.of(kind, None, "upos", case),
        "pos_pattern": ["ADV"] + [None] * (n - 1) if pattern else None,
        "stopwords": {"cat"},
    }
    full = antconc.ngrams(seq, **opts)
    for want in ["very", "cat", "missing"]:
        selected = [r for r in full.rows if want in r["key"].split()]
        prev = None
        for i, r in enumerate(selected, 1):
            if r["values"]["freq"] != prev:
                rank = i
                prev = r["values"]["freq"]
            r["values"]["rank"] = rank
            r["order"] = i
        if want == "missing":
            monkeypatch.setattr(antconc, "NGRAM_SPILL_TYPES", 1)
        actual = antconc.ngrams(seq, contains=want, **opts)
        assert actual.rows == selected
        assert actual.totals == {
            **full.totals,
            "rows_total": len(selected),
            "rows_visible": sum(not r["hidden"] for r in selected),
            "hidden": sum(r["hidden"] for r in selected),
        }
        if n == 2 and want == "very" and not case and not pattern and kind == "word":
            assert (
                next(r for r in selected if r["key"] == "very very")["values"]["freq"]
                == 7
            )  # five in d1 (including the sentence boundary), two in d2
