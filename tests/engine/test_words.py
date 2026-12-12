"""engine.words (contracts/p15.md §1.2, §2.2): the AntConc words of a document with the annotations of its tokens,
one case per rule."""

import copy
from pathlib import Path

import pytest

from engine import antconc, cwb
from engine.model import Document, Sentence, Token
from engine.parsers import parse
from engine.words import project

FIX = Path(__file__).resolve().parents[1] / "fixtures"


def make(text, *sentences, language="en"):
    """A document; each sentence a list of tokens (form, pos, lemma, head, deprel), later fields optional, found
    in the text one after another. A form "surface=part" is a multiword-token part spanning its surface."""
    out, pos = [], 0
    for rows in sentences:
        toks = []
        for form, *fields in rows:
            surface, _, part = form.partition("=")
            if part and toks and text[toks[-1].start : toks[-1].end] == surface:
                start, end = toks[-1].start, toks[-1].end
            else:
                start = text.index(surface, pos)
                end = pos = start + len(surface)
            toks.append(Token(start, end, part or surface, *fields))
        out.append(Sentence(toks[0].start, toks[-1].end, toks))
    return Document("t", language, text, {}, out)


def words(doc, source="text"):
    return [w for s in project(doc, source).sentences for w in s.tokens]


def lemmas(text, *tokens, source="text"):
    return [(w.form, w.lemma) for w in words(make(text, tokens), source)]


OWN = make(
    "I don't own PM2.5 or well-known 2019 data.",
    [
        ("I", "PRON", "I", 4, "nsubj"),
        ("do", "AUX", "do", 4, "aux"),
        ("n't", "PART", "not", 4, "advmod"),
        ("own", "VERB", "own", 0, "root"),
        ("PM2.5", "NOUN", "PM2.5", 4, "obj"),
        ("or", "CCONJ", "or", 8, "cc"),
        ("well-known", "ADJ", "well-known", 9, "amod"),
        ("2019", "NUM", "2019", 9, "nummod"),
        ("data", "NOUN", "data", 5, "conj"),
        (".", "PUNCT", ".", 4, "punct"),
    ],
)


def test_contract_example():
    """§1.2: nine words; the number 2019 and the full stop make none."""
    assert [(w.form, w.token, w.lemma) for w in words(OWN)] == [
        ("I", 1, "I"),
        ("don", 2, "do"),
        ("t", 3, "not"),
        ("own", 4, "own"),
        ("PM", 5, "pm"),
        ("or", 6, "or"),
        ("well", 7, "well"),
        ("known", 7, "known"),
        ("data", 9, "data"),
    ]


def test_a_word_takes_the_token_of_its_first_character():
    doc = make("cannot", [("can", "AUX", "can"), ("not", "PART", "not")])
    assert [(w.form, w.token, w.pos) for w in words(doc)] == [("cannot", 1, "AUX")]


def test_tokens_sharing_a_span_give_a_text_word_the_first():
    """The stored text of an imported French au (à + le), read as text."""
    doc = make(
        "au lit", [("au=à", "ADP", "à"), ("au=le", "DET", "le"), ("lit", "NOUN", "lit")]
    )
    assert [(w.form, w.token, w.pos, w.lemma) for w in words(doc)] == [
        ("au", 1, "ADP", "à"),
        ("lit", 3, "NOUN", "lit"),
    ]


def test_conllu_words_come_from_their_own_line():
    doc = make(
        "au lit",
        [
            ("au=à", "ADP", "à", 3, "case"),
            ("au=le", "DET", "le", 3, "det"),
            ("lit", "NOUN", "lit", 0, "root"),
        ],
    )
    assert [(w.form, w.start, w.end, w.token, w.pos) for w in words(doc, "conllu")] == [
        ("à", 0, 2, 1, "ADP"),
        ("le", 0, 2, 2, "DET"),
        ("lit", 3, 6, 3, "NOUN"),
    ]


def test_segmented_words_stay_inside_their_tokens():
    doc = make(
        "新能源车，5G网",
        [
            ("新", "a"),
            ("能源", "n"),
            ("车", "n"),
            ("，", "w"),
            ("5G", "x"),
            ("网", "n"),
        ],
        language="zh",
    )
    assert [(w.form, w.token, w.pos) for w in words(doc, "tokens")] == [
        ("新", 1, "a"),
        ("能源", 2, "n"),
        ("车", 3, "n"),
        ("G", 5, "x"),
        ("网", 6, "n"),
    ]


@pytest.mark.parametrize(
    "source, text, tokens, expected",
    [
        # a contraction: the first word of each token takes its lemma, although it is not the whole token
        ("text", "it's", [("it", "it"), ("'s", "be")], [("it", "it"), ("s", "be")]),
        ("text", "I’m", [("I", "I"), ("’m", "be")], [("I", "I"), ("m", "be")]),
        ("text", "won't", [("wo", "will"), ("n't", "not")], [("won", "will"), ("t", "not")]),
        ("text", "cannot", [("can", "can"), ("not", "not")], [("cannot", "can")]),
        ("text", "don't", [("don't", "do")], [("don", "do"), ("t", "t")]),
        # text: a token with any other character leaves its words their lower case
        ("text", "GREEN@", [("GREEN@", "Greenf")], [("GREEN", "green")]),
        ("text", "GREEN@SAI", [("GREEN@SAI", "Greenfsai")], [("GREEN", "green"), ("SAI", "sai")]),
        ("text", "Jan.", [("Jan.", "January")], [("Jan", "jan")]),
        ("text", "C+'s", [("C+'s", "Cs")], [("C", "c"), ("s", "s")]),
        ("text", "e-Mail", [("e-Mail", "email")], [("e", "e"), ("Mail", "mail")]),
        # conllu and tokens: the first word whatever the symbols, the others lower case
        ("conllu", "Jan.", [("Jan.", "January")], [("Jan", "January")]),
        ("conllu", "e-Mail", [("e-Mail", "email")], [("e", "email"), ("Mail", "mail")]),
        ("conllu", "don't", [("do", "do"), ("n't", "not")], [("do", "do"), ("n", "not"), ("t", "t")]),
        ("tokens", "e-Mail", [("e-Mail", "email")], [("e", "email"), ("Mail", "mail")]),
        # a lemma with other characters: lower case for every word
        ("text", "EPD's", [("EPD", "EPD"), ("'s", "'s")], [("EPD", "EPD"), ("s", "s")]),
        ("text", "U.S.", [("U.S.", "U.S.")], [("U", "u"), ("S", "s")]),
        ("tokens", "5G", [("5G", "5G")], [("G", "g")]),
        # a token without lemma: none, not lower case
        ("text", "The PM2.5", [("The", None), ("PM2.5", None)], [("The", None), ("PM", None)]),
        ("text", "U.S.", [("U.S.", None)], [("U", None), ("S", None)]),
    ],
)  # fmt: skip
def test_lemma(source, text, tokens, expected):
    rows = [(form, "X", lemma) for form, lemma in tokens]
    assert lemmas(text, *rows, source=source) == expected


@pytest.mark.cwb
def test_corpus_without_lemmas_is_recognised(tmp_path):
    """ "该语料无词元标注" (services.api.search.layer_problem) reads cwb.has_values."""
    bare = make(
        "A well-known PM2.5 case.",
        [("A",), ("well-known",), ("PM2.5",), ("case",), (".",)],
    )
    cwb.build(tmp_path, "bare", [project(bare, "text")], ["d"])
    cwb.build(tmp_path, "full", [project(OWN, "text")], ["d"])
    assert cwb.has_values(tmp_path, "bare", "lemma") is False
    assert cwb.has_values(tmp_path, "full", "lemma") is True


def test_heads_are_renumbered_and_lost_with_their_token():
    """I→own, own = root; data→PM2.5: the first word of that token; or→2019, a token without words: no head, no
    relation."""
    assert [(w.form, w.head, w.deprel) for w in words(OWN)] == [
        ("I", 4, "nsubj"),
        ("don", 4, "aux"),
        ("t", 4, "advmod"),
        ("own", 0, "root"),
        ("PM", 4, "obj"),
        ("or", None, None),
        ("well", 9, "amod"),
        ("known", 9, "amod"),
        ("data", 5, "conj"),
    ]


def test_head_of_several_words_is_its_first():
    doc = make(
        "very well-known",
        [
            ("very", "ADV", "very", 2, "advmod"),
            ("well-known", "ADJ", "well-known", 0, "root"),
        ],
    )
    assert [(w.form, w.head) for w in words(doc)] == [
        ("very", 2),
        ("well", 0),
        ("known", 0),
    ]


def test_every_word_of_a_token_takes_its_annotations():
    well, known = words(OWN)[6:8]
    for w in (well, known):
        assert (w.pos, w.deprel, w.head, w.token) == ("ADJ", "amod", 9, 7)


def test_sentence_is_that_of_the_token():
    """Letters running across a sentence boundary make one word, in the sentence of its first character; heads
    count within the sentence."""
    doc = make(
        "Go.Nowhere else",
        [
            ("Go", "VERB", "go", 0, "root"),
            (".", "PUNCT", ".", 1, "punct"),
            ("No", "X", "no", 1, "dep"),
        ],
        [("where", "X", "where", 2, "advmod"), ("else", "ADV", "else", 0, "root")],
    )
    out = project(doc, "text").sentences
    assert [[(w.form, w.token, w.head) for w in s.tokens] for s in out] == [
        [("Go", 1, 0), ("Nowhere", 3, 1)],
        [("else", 2, 0)],
    ]


def test_words_outside_every_token():
    """Kept without annotations, with their lower case as lemma, in the last sentence starting at or before them;
    before the first sentence, in the first."""
    doc = make(
        "Alpha one Beta two Gamma", [("one", "NUM", "one")], [("two", "NUM", "two")]
    )
    out = project(doc, "text").sentences
    assert [[(w.form, w.token, w.pos, w.lemma) for w in s.tokens] for s in out] == [
        [
            ("Alpha", 0, None, "alpha"),
            ("one", 1, "NUM", "one"),
            ("Beta", 0, None, "beta"),
        ],
        [("two", 1, "NUM", "two"), ("Gamma", 0, None, "gamma")],
    ]


def test_sentences_and_documents_without_words_stay():
    doc = make(
        "2019. Yes",
        [("2019", "NUM", "2019"), (".", "PUNCT", ".")],
        [("Yes", "INTJ", "yes")],
    )
    doc.sentences[0].external_id = "s1"
    out = project(doc, "text")
    assert [(s.start, s.end, s.external_id) for s in out.sentences] == [
        (s.start, s.end, s.external_id) for s in doc.sentences
    ]
    assert [len(s.tokens) for s in out.sentences] == [0, 1]
    assert project(Document("t", "en", "", {}, []), "text").sentences == []


def test_document_is_kept_and_the_input_unchanged():
    doc = copy.deepcopy(OWN)
    doc.metadata, doc.external_id = {"year": 2020}, "e1"
    doc.import_settings = {"segmentation": "whitespace"}  # as services.worker sets it
    before = copy.deepcopy(doc)
    out = project(doc, "text")
    assert doc == before
    for name in (
        "title",
        "language",
        "text",
        "metadata",
        "external_id",
        "import_settings",
    ):
        assert getattr(out, name) == getattr(doc, name)


@pytest.mark.parametrize(
    "name, language, source, counts",
    [
        ("ud-en-ewt-sample.conllu", "en", "text", (3914, 3781)),
        ("ud-en-ewt-sample.conllu", "en", "conllu", (3931, 3800)),
        ("zh-sample.conllu", "zh", "tokens", (16, 16)),
        ("zh-sample.conllu", "zh", "conllu", (16, 16)),
    ],
)
def test_words_are_those_of_document_words(name, language, source, counts):
    """In order, sentence by sentence; counts: words, and words that are their whole token (§2.4)."""
    total = whole = 0
    for doc in parse(FIX / name, language=language, metadata={})[0]:
        out = project(doc, source)
        got = [(w.form, w.start, w.end) for s in out.sentences for w in s.tokens]
        assert got == antconc.document_words(doc, source)
        total += len(got)
        whole += sum(
            w.token > 0 and s.tokens[w.token - 1].form == w.form
            for s, p in zip(doc.sentences, out.sentences)
            for w in p.tokens
        )
    assert (total, whole) == counts
