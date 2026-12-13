"""P15 batch U2, queries on words (contracts/p15.md §5.1 punct, §5.3 errors and suggestions, §5.4 matching by
character, §5.5 default and examples): every row of the contract's tables, with the contract's numbers."""

import re
from itertools import pairwise

import pytest

from engine import antconc, nlp, query
from engine.model import Document
from engine.parsers import parse as parse_file
from engine.words import project
from tests.engine import test_antconc_acceptance as acc
from tests.engine.antconc import loader
from tests.engine.searching import Search, build, document
from tests.engine.test_words import FIX

# ---------------------------------------------------------------- §5.1 punct


def zh(text, *forms):
    return document(text, [(f,) for f in forms], language="zh")


def en(text, *forms):
    return document(text, [(f,) for f in forms or text.split()])


# (document, word source, [(word, whether punctuation stands before it)]); the first word of a document has none
PUNCT = {
    "well-known": (en("well-known"), "text", [("well", 0), ("known", 0)]),
    "don't": (en("don't", "do", "n't"), "text", [("don", 0), ("t", 0)]),
    "C&I": (en("C&I"), "text", [("C", 0), ("I", 0)]),
    "C&I, three tokens": (en("C&I", "C", "&", "I"), "text", [("C", 0), ("I", 0)]),
    "COVID-19 vaccine": (en("COVID-19 vaccine"), "text", [("COVID", 0), ("vaccine", 0)]),
    "增长 10% 左右": (zh("增长 10% 左右", "增长", "10", "%", "左右"), "tokens", [("增长", 0), ("左右", 0)]),
    "增长3.5倍": (zh("增长3.5倍", "增长", "3.5", "倍"), "tokens", [("增长", 0), ("倍", 0)]),
    "C & I": (en("C & I"), "text", [("C", 0), ("I", 1)]),
    "and/or": (en("and/or", "and", "/", "or"), "text", [("and", 0), ("or", 1)]),
    "U.S. officials": (en("U.S. officials"), "text", [("U", 0), ("S", 0), ("officials", 0)]),
    "Gen. Pervez": (en("Gen. Pervez"), "text", [("Gen", 0), ("Pervez", 0)]),
    "约翰·史密斯": (zh("约翰·史密斯", "约翰", "·", "史密斯"), "tokens", [("约翰", 0), ("史密斯", 0)]),
    "约翰‧史密斯": (zh("约翰‧史密斯", "约翰", "‧", "史密斯"), "tokens", [("约翰", 0), ("史密斯", 0)]),
    "约翰•史密斯": (zh("约翰•史密斯", "约翰", "•", "史密斯"), "tokens", [("约翰", 0), ("史密斯", 0)]),
    "约翰・史密斯": (zh("约翰・史密斯", "约翰", "・", "史密斯"), "tokens", [("约翰", 0), ("史密斯", 0)]),
    "climate, change": (en("climate, change", "climate", ",", "change"), "text", [("climate", 0), ("change", 1)]),
    "energy. Security": (en("energy. Security", "energy", ".", "Security"), "text", [("energy", 0), ("Security", 1)]),
    # the rules the table leaves without an example
    "a@b, three tokens": (en("a@b", "a", "@", "b"), "text", [("a", 0), ("b", 0)]),
    "x 5‰ y": (en("x 5‰ y", "x", "5", "‰", "y"), "text", [("x", 0), ("y", 0)]),
    "x 9:30 y": (en("x 9:30 y", "x", "9:30", "y"), "text", [("x", 0), ("y", 0)]),
    "x % y": (en("x % y"), "text", [("x", 0), ("y", 1)]),
    "他，说 in one token": (zh("他，说 话", "他，说", "话"), "text", [("他", 0), ("说", 0), ("话", 0)]),
    "话， with its comma": (zh("话， 他", "话，", "他"), "text", [("话", 0), ("他", 1)]),
}  # fmt: skip


@pytest.mark.parametrize("doc, source, want", PUNCT.values(), ids=PUNCT)
def test_punctuation_between_words(doc, source, want):
    found = [w for s in project(doc, source).sentences for w in s.tokens]
    assert [(w.form, int(w.punct)) for w in found] == want


# ---------------------------------------------------------------- §5.3 errors and suggestions

NOT_WORD = "标点、数字和符号不计为词，无法检索"


def fails(text, **kw):
    with pytest.raises(query.QueryError) as e:
        query.parse(text, **kw)
    return e.value


@pytest.mark.parametrize(
    "text, position",
    [
        ("，", 0),
        ("2019", 0),
        ("%", 0),
        ("climate 2019", 8),
        ('"2019"', 0),
        ("/PUNCT", 1),
        ("the/PUNCT", 4),
        ("the +，", 5),
        ("{lemma=2019}", 1),
        ("{pos=PUNCT}", 1),
        ("2019?", 0),
    ],
)
def test_text_without_letters_is_no_word(text, position):
    e = fails(text)
    assert (e.code, e.position, e.message, e.suggestion) == (
        "QUERY_NOT_WORD",
        position,
        NOT_WORD,
        None,
    )


def test_a_tag_of_punctuation_only_is_no_word_on_a_jieba_corpus():
    for text in ("/w", "语言/w", "/PUNCT", "{pos=w}"):
        assert fails(text, tagset="jieba").message == NOT_WORD
    assert query.parse("/x", "jieba").anchor.items[0][0].pos == ("x",)
    assert query.parse("/x").anchor.items[0][0].pos == ("X",)


@pytest.mark.parametrize("text", ["*", "?", "th??", "* of the", "st*e"])
def test_wildcards_are_words(text):
    assert query.parse(text)


def test_messages_name_the_words():
    e = fails("well-known")
    assert (e.code, e.position) == ("QUERY_NOT_WORD", 0)
    assert e.message == "「well-known」计为 well、known 共 2 个词，请分开写"
    assert fails("PM2.5").message == "「PM2.5」中只有 PM 计为词，请改写"
    assert fails("the +don't").position == 5
    assert (
        fails("don't", conllu=True).message
        == "「don't」计为 do、n、t 共 3 个词，请分开写"
    )
    # the first word at fault is named, all are put right
    e = fails("PM2.5 +well-known")
    assert e.message.startswith("「PM2.5」") and e.suggestion == "PM +well known"


@pytest.mark.parametrize("text, position", [("(语言 | 文化) 研究", 0), ("语言)", 2)])
def test_brackets(text, position):
    e = fails(text)
    assert (e.code, e.position, e.suggestion) == ("QUERY_INVALID", position, None)
    assert e.message == "不支持括号嵌套；标点不计为词，无法检索"


SUGGESTIONS = [
    ("don't", "don t"),
    ("don’t", "don t"),
    ("PM2.5", "PM"),
    ("C&I +waste", "C I +waste"),
    ("U.S.", "U S"),
    ("约翰·史密斯", "约翰 史密斯"),
    ("约翰‧史密斯/n", "约翰/n 史密斯/n"),
    ("well-known/a +don't", "well/a known/a +don t"),
    ('"climate change"', '"climate" "change"'),
    ("well-kn*", "well kn*"),
    ("well-known[偏误]", "well[偏误] known[偏误]"),
    ("well-known{dep=amod}", "well{dep=amod} known{dep=amod}"),
    ("PM2.5{lemma=pm}", "PM{lemma=pm}"),
    ("PM2.5|smog", "PM|smog"),
    ('"st*e"', '"st" "e"'),
    # rule 4: none
    ("well-known|famous", None),
    ("2019 report", None),
    ("don't/v", None),
    ("don't{pos=v}", None),
    ("well-known{lemma=well}", None),
    ("well-known +，", None),
    # rule 5: the corrected text is no query either
    ("well-known +(a b)", None),
]


@pytest.mark.parametrize("text, want", SUGGESTIONS)
def test_suggestions(text, want):
    assert fails(text).suggestion == want


@pytest.mark.parametrize(
    "text, want", [("don't", "do n t"), ("can't", "ca n t"), ("won't", "wo n t")]
)
def test_suggestions_for_conllu(text, want):
    assert fails(text, conllu=True).suggestion == want


def test_a_suggestion_must_suit_the_match():
    assert fails("新-能源").suggestion == "新 能源"
    assert fails("新-能源", match="substring").suggestion is None


TXT = document(
    "I don't think so. C&I waste is well known. A well-known plan: PM2.5. Climate change."
    " They can't see U.S. officials and 约翰·史密斯.",
    [(f,) for f in ("I", "do", "n't", "think", "so", ".")],
    [(f,) for f in ("C&I", "waste", "is", "well", "known", ".")],
    [(f,) for f in ("A", "well-known", "plan", ":", "PM2.5", ".")],
    [(f,) for f in ("Climate", "change", ".")],
    [
        (f,)
        for f in (
            "They",
            "ca",
            "n't",
            "see",
            "U.S.",
            "officials",
            "and",
            "约翰",
            "·",
            "史密斯",
            ".",
        )
    ],
)
CONLLU = document(
    "I don't and can't, won't. C&I waste. A well-known U.S. plan of 约翰·史密斯.",
    [(f,) for f in ("I", "do", "n't", "and", "ca", "n't", ",", "wo", "n't", ".")],
    [(f,) for f in ("C&I", "waste", ".")],
    [
        (f,)
        for f in ("A", "well-known", "U.S.", "plan", "of", "约翰", "·", "史密斯", ".")
    ],
)


SPELLINGS = ["well-known", "don't", "can't", "C&I", "U.S.", "约翰·史密斯", "C&I +waste"]


@pytest.mark.cwb
@pytest.mark.parametrize(
    "doc, source, texts",
    [
        (
            TXT,
            "text",
            [
                *SPELLINGS,
                "PM2.5",
                "well-kn*",
                '"climate change"',
            ],
        ),
        (CONLLU, "conllu", [*SPELLINGS, "won't"]),
    ],
    ids=["text", "conllu"],
)
def test_suggestions_find_the_spelling(tmp_path, doc, source, texts):
    """The suggestion is a query, and finds what was written where the text has it."""
    build(tmp_path, [doc], source)
    search = Search(tmp_path)
    for text in texts:
        suggestion = fails(text, conllu=source == "conllu").suggestion
        assert search.count(suggestion) >= 1, (text, suggestion)


# ---------------------------------------------------------------- §5.5 default


@pytest.mark.parametrize(
    "text, aligned, want",
    [
        ("energy security", False, False),
        ('"climate" "change"', False, False),
        ("st*e", False, False),
        ("能源 | 环保", False, False),
        ("make $2 decision", False, False),
        ("需要/v", False, True),
        ("{lemma=make} decision", False, True),
        ("[时态]", False, True),
        ("去[偏误:时态]", False, True),
        ("需要 +工作", False, True),
        ("waste -water", False, True),
        ("energy security", True, True),
    ],
)
def test_default(text, aligned, want):
    """The remaining row, a collocate condition, is not part of the query (tests/api/test_p15_search_api.py)."""
    assert query.default_no_cross(query.parse(text, "mixed"), aligned) is want


# ---------------------------------------------------------------- §5.5 examples

ONE = document(
    "他需要工作。工作需要他，需要努力工作。",
    [("他", "r"), ("需要", "v"), ("工作", "vn"), ("。", "w")],
    [
        ("工作", "vn"),
        ("需要", "v"),
        ("他", "r"),
        ("，", "w"),
        ("需要", "v"),
        ("努力", "ad"),
        ("工作", "vn"),
        ("。", "w"),
    ],
    language="zh",
)
TWO = document(
    "The policy on climate, change of plan. Climate change policy works.",
    [
        (f,)
        for f in ("The", "policy", "on", "climate", ",", "change", "of", "plan", ".")
    ],
    [(f,) for f in ("Climate", "change", "policy", "works", ".")],
)


@pytest.fixture(scope="module")
def examples(tmp_path_factory):
    found = []
    for doc, source, words in ((ONE, "tokens", 9), (TWO, "text", 11)):
        root = tmp_path_factory.mktemp("example")
        assert build(root, [doc], source).tokens == words
        found.append(Search(root))
    return found


@pytest.mark.cwb
@pytest.mark.parametrize(
    "example, text, no_cross, want",
    [
        (0, "需要", None, 3),
        (0, "他 需要", None, 2),
        (0, "他 需要", True, 1),
        (0, "他/r 需要/v", None, 1),
        (0, "他/r 需要/v", False, 2),
        (0, "工作 工作", False, 1),
        (0, "工作 工作", True, 0),
        (0, "需要 +努力", None, 2),
        (1, "policy", None, 2),
        (1, "climate change", None, 2),
        (1, "climate change", True, 1),
        (1, "policy +climate change", None, 1),
        (1, "policy +climate change", False, 1),
        (1, "policy -climate change", None, 1),
        (1, "policy -climate change", False, 1),
    ],
)
def test_examples(examples, example, text, no_cross, want):
    assert examples[example].count(text, no_cross=no_cross) == want


@pytest.mark.cwb
def test_examples_by_character(examples):
    assert examples[0].count("要工", match="substring") == 1
    assert examples[0].count("工作工", match="substring") == 0


@pytest.mark.cwb
def test_a_gap_stays_between_the_same_bounds_as_a_phrase(examples):
    """policy … change: one word between, then a comma; in the second sentence the two are the other way round."""
    two = examples[1]
    assert two.count("policy $2 change", no_cross=False) == 1
    assert two.count("policy $2 change", no_cross=True) == 0
    assert two.count("policy $1 climate", no_cross=True) == 1
    # plan. Climate: the next sentence
    assert two.count("plan climate", no_cross=False) == 1
    assert two.count("plan climate", no_cross=True) == 0


# ---------------------------------------------------------------- §5.4 matching by character


@pytest.mark.parametrize(
    "text", ["language", "新能*", "新能源|能源", "能源/n", "新 能源", "能源{pos=n}", "[时态]", "能源 +能源 环保"]
)  # fmt: skip
def test_matching_by_character_is_for_one_plain_chinese_word(text):
    e = fails(text, match="substring")
    assert e.code == "VALIDATION_ERROR"
    assert e.message == "按字符匹配只用于单个、不带通配符的中文词"


def test_spellings_are_matched_by_character_too():
    ast = query.parse("为|為")
    assert ast.can_substring and not query.suits_substring(ast)
    assert query.parse("为 +能源 -oil", match="substring")


HAN = "[㐀-䶿一-鿿]"


@pytest.mark.cwb
def test_every_two_characters_of_the_sample(tmp_path):
    """Pairs inside words and over the end of a word, counted as str.count does in every text."""
    docs = parse_file(FIX / "zh-sample.conllu", language="zh", metadata={})[0]
    build(tmp_path, docs, "tokens")
    search = Search(tmp_path)
    texts = [d.text for d in docs]
    pairs = {m[1] for t in texts for m in re.finditer(f"(?=({HAN}{{2}}))", t)}
    assert len(pairs) > 15
    for s in pairs:
        found = [r.doc_id for r in search.rows(s, match="substring")]
        want = [f"d{i}" for i, t in enumerate(texts) for _ in range(t.count(s))]
        assert found == want, s


def _strings(texts, inside):
    """20 strings of a segmented text, spread over it: parts of one word / the characters around the space
    between two words, without the space."""
    found = {}
    for text in texts:
        words = re.findall(rf"(?<!\S){HAN}+(?!\S)", text)
        if inside:
            found |= dict.fromkeys(w[1:] for w in words if len(w) > 2)
        else:
            spaced = re.findall(rf"(?<!\S){HAN}+(?: {HAN}+)+(?!\S)", text)
            around = (
                a[-1] + b[0] for run in spaced for a, b in pairwise(run.split(" "))
            )
            found |= dict.fromkeys(around)
    found = list(found)
    return found[:: len(found) // 20][:20]


@pytest.mark.cwb
@pytest.mark.parametrize("inside", [True, False], ids=["inside", "across"])
@pytest.mark.parametrize("spaced", [True, False], ids=["segmented", "unsegmented"])
def test_matching_by_character_counts_like_a_text_search(tmp_path, spaced, inside):
    """Acceptance 4 on the Chinese EEB texts: 20 strings inside words and 20 across them. The expected number is a
    left-to-right search of the file itself, in which a space may stand between two characters of a text imported
    with its segmentation; unsegmented: the same files without the spaces between Chinese characters, cut by jieba."""
    acc._available(loader.get("eeb.t2.wordlist_zh"))
    files = [loader.read_text(p) for p in loader.corpus_files("eeb_zh_icu")]
    strings = _strings(files, inside)
    assert len(set(strings)) == 20
    if not spaced:
        files = [re.sub(rf"(?<={HAN}) +(?={HAN})", "", t) for t in files]
    docs = []
    for text in files:
        doc = Document("t", "zh", text, {}, [])
        doc.import_settings = {"segmentation": "whitespace"} if spaced else {}
        nlp.annotate(doc)
        docs.append(doc)
    source = antconc.word_source("zh", docs[0].import_settings)
    build(tmp_path, docs, source)
    search = Search(tmp_path)
    keep = {"spaced": frozenset(f"d{i}" for i in range(len(docs)))} if spaced else {}
    for s in strings:
        pattern = re.compile((" *" if spaced else "").join(s))
        want = [
            (f"d{i}", *m.span())
            for i, doc in enumerate(docs)
            for m in pattern.finditer(doc.text)
        ]
        rows = search.rows(s, match="substring", **keep)
        assert [(r.doc_id, r.start, r.end) for r in rows] == want != [], s


@pytest.mark.cwb
def test_hits_by_character(tmp_path):
    """Overlaps count once, from the left; word positions are those of the words holding the first and the last
    character; a sentence end, a number or a space between the characters is no match."""
    text = "哈哈哈 新能源车\n能2源 能 源"
    doc = document(
        text,
        [("哈哈哈",), ("新",), ("能源",), ("车",)],
        [("能",), ("2",), ("源",), ("能",), ("源",)],
        language="zh",
    )
    build(tmp_path, [doc], "tokens")
    search = Search(tmp_path)

    def spans(q, **kw):
        rows = search.rows(q, match="substring", **kw)
        return [(r.match, r.matchend, r.start, r.end) for r in rows]

    assert spans("哈") == [(0, 0, 0, 1), (0, 0, 1, 2), (0, 0, 2, 3)]
    assert spans("哈哈") == [(0, 0, 0, 2)]
    assert spans("新能") == [(1, 2, 4, 6)]
    assert spans("源车") == [(2, 3, 6, 8)]
    assert spans("能源") == [(2, 2, 5, 7)]
    # a document imported with its own segmentation: the space between the characters is left out
    assert spans("能源", spaced=frozenset({"d0"})) == [(2, 2, 5, 7), (6, 7, 13, 16)]
    assert spans("能源", spaced=frozenset({"d1"})) == [(2, 2, 5, 7)]
    # the conditions: by character too, in the sentence of the first character
    assert spans("能源 +哈") == [(2, 2, 5, 7)]
    assert spans("能源 +车子") == []


@pytest.mark.cwb
def test_two_spellings_are_found_in_one_pass_by_character(tmp_path):
    doc = document("因為为了", [("因為",), ("为了",)], language="zh")
    build(tmp_path, [doc], "tokens")
    seq = antconc.word_sequence(tmp_path, "t")
    rows = seq.search_rows(query.parse("为|為"), match="substring", sort="position")
    assert [(r.start, r.end) for r in rows] == [(1, 2), (2, 3)]


# ---------------------------------------------------------------- §1.2 lemmas in queries


@pytest.mark.cwb
def test_lemma_is_the_projected_one_ignoring_case(tmp_path):
    doc = document(
        "China can't and cannot export well-known goods to china. It's not done.",
        [
            ("China", "PROPN", "China"),
            ("ca", "AUX", "can"),
            ("n't", "PART", "not"),
            ("and", "CCONJ", "and"),
            ("can", "AUX", "can"),
            ("not", "PART", "not"),
            ("export", "VERB", "export"),
            ("well-known", "ADJ", "well-known"),
            ("goods", "NOUN", "good"),
            ("to", "ADP", "to"),
            ("china", "PROPN", "China"),
            (".", "PUNCT", "."),
        ],
        [
            ("It", "PRON", "it"),
            ("'s", "AUX", "be"),
            ("not", "PART", "not"),
            ("done", "VERB", "do"),
            (".", "PUNCT", "."),
        ],
    )
    build(tmp_path, [doc])
    search = Search(tmp_path)
    for text, want in {
        "{lemma=china}": 2,
        "{lemma=China}": 2,
        "{lemma=can}": 2,  # can (ca + n't) and cannot
        "{lemma=not}": 2,  # t and not; cannot has the lemma can
        "not|cannot|t/PART": 3,
        "{lemma=be}": 1,  # s
        "{lemma=do}": 1,
        "{lemma=well}": 1,
        "{lemma=well|known}": 2,
        "{lemma=good} to": 1,
    }.items():
        assert search.count(text) == want, text


@pytest.mark.cwb
def test_lemmas_of_the_english_sample(tmp_path):
    """Acceptance 8: CoNLL-U, where n't gives the words n (lemma not) and t."""
    docs = parse_file(FIX / "ud-en-ewt-sample.conllu", language="en", metadata={})[0]
    build(tmp_path, docs, "conllu")
    search = Search(tmp_path)
    assert search.count("{lemma=not}") == 36
    assert search.count("not|cannot|t/PART") == 36

    def forms(lemma):
        return {x.lower() for x in search.matches(f"{{lemma={lemma}}}")}

    assert {"do", "did"} <= forms("do")
    assert {"is", "s", "m"} <= forms("be")
    assert {"not", "n"} <= forms("not")


@pytest.mark.nlp
@pytest.mark.cwb
def test_lemmas_of_english_contractions(tmp_path):
    """§8.3 item 8: a text file annotated by Stanza; the words of do, be and not by §1.2, in text order."""
    nlp = pytest.importorskip("engine.nlp")
    text = (
        "I don't own it.\nHe didn't say so.\nIt isn't China's well.\nThey're here.\n"
        "We are not late.\nIt wasn't cold.\n"
    )
    doc = Document("t", "en", text, {}, [])
    nlp.annotate(doc)
    build(tmp_path, [doc])
    search = Search(tmp_path)
    for q, want in (
        ("{lemma=do}", ["don", "didn"]),
        ("{lemma=be}", ["isn", "re", "are", "wasn"]),
        ("{lemma=not}", ["t", "t", "t", "not", "t"]),
        ("{lemma=china}", ["China"]),
        ("{lemma=well}", ["well"]),
    ):
        assert search.matches(q) == want, q
