"""engine.query (contracts/p15.md §5.3): the syntax tree, its CQP, errors other than those of the contract's tables
(test_p15_query.py), POS tag sets, filters and 简繁通查."""

import pytest

from engine.query import (
    Atom,
    Gap,
    QueryError,
    match_words,
    parse,
    sequence_cqp,
)


def cqp(text, tagset="upos", **kw):
    return sequence_cqp(parse(text, tagset).anchor, **kw)


def test_parse_structure():
    ast = parse('语言|语法 $2-5 文化/n +研究 -"经济"')
    assert ast.anchor.text == "语言|语法 $2-5 文化/n"
    alts, gap, last = ast.anchor.items
    assert [a.text for a in alts] == ["语言", "语法"]
    assert gap == Gap(2, 5)
    assert last == [Atom("string", "文化", ("NOUN", "PROPN"))]
    assert [(c.op, c.query.text) for c in ast.conditions] == [
        ("+", "研究"),
        ("-", '"经济"'),
    ]
    assert ast.conditions[1].query.items == [[Atom("exact", "经济")]]
    assert [t.kind for t in ast.tokens] == [
        "word",
        "or",
        "word",
        "gap",
        "word",
        "cond",
        "word",
        "cond",
        "exact",
    ]


def test_parse_atoms():
    assert parse("a $3 b").anchor.items[1] == Gap(0, 3)
    assert parse("/v").anchor.items == [[Atom("any", "", ("VERB",))]]
    assert parse("* of").anchor.items[0] == [Atom("any")]
    assert parse("/PROPN").anchor.items[0][0].pos == ("PROPN",)
    # + and - are conditions at the start of a chunk only; inside a word they are no letters
    assert [c.op for c in parse("mail -e +x").conditions] == ["-", "+"]
    with pytest.raises(QueryError):
        parse("e-mail")


@pytest.mark.parametrize(
    "q, pos, msg",
    [
        ("", 0, "查询为空"),
        ("+语言", 0, "缺少主查询"),
        ("{dep=nsubj", 0, "缺少 }"),
        ("{deprel=nsubj}", 1, "属性写作"),
        ("{dep=nsubj,dep=obj}", 11, "重复"),
        ("{pos=}", 1, "取值为空"),
        ("a{pos=n}|b", 9, "|"),
        ("a|b{pos=n}", 2, "|"),
        ("语言 +{dep=nsubj}", 4, "主查询"),
        ("语言 +[时态]", 4, "主查询"),
        ("[时态", 0, "缺少 ]"),
        ("a|b[x]", 2, "|"),
        ("[]", 0, "片段标签写作"),
        ("学生[x][y]", 5, "重复"),
        ("(语言 | 文化) 研究", 0, "括号"),
        ("$3 语言", 0, "间隔"),
        ("语言 $3", 3, "间隔"),
        ("语言 |", 3, "|"),
        ("语言/zz", 3, "未知词性"),
        ('"语言', 0, "引号"),
        ("语言 +", 3, "缺少条件"),
    ],
)
def test_parse_errors(q, pos, msg):
    with pytest.raises(QueryError) as e:
        parse(q)
    assert e.value.position == pos and msg in e.value.message


def test_long_chinese_words_are_queries():
    assert parse("一二三四五六七八九").anchor.items == [
        [Atom("string", "一二三四五六七八九")]
    ]


def test_cqp():
    assert cqp("the") == cqp("THE") == cqp('"The"') == '[lower="the"]'
    assert cqp('"The"/det') == '[lower="the" & pos="DET"]'
    assert cqp("the $1-2 /v") == '[lower="the"] []{1,2} [pos="VERB"]'
    assert cqp("a|b *") == '[lower="a" | lower="b"] []'
    assert cqp("语言/n") == '[lower="语言" & pos="NOUN|PROPN"]'


def test_cqp_inside_a_sentence():
    """no_cross: every word after the first, those in a gap included, has no punctuation before it."""
    assert cqp("the", no_cross=True) == '[lower="the"]'
    assert cqp("the $1-2 a|b * /v", no_cross=True) == (
        '[lower="the"] [punct="0"]{1,2} [(lower="a" | lower="b") & punct="0"]'
        ' [punct="0"] [pos="VERB" & punct="0"]'
    )


@pytest.mark.parametrize(
    "text, words, want",
    [
        ("th?n*", "then thin than thinner thn", [(0, 0), (1, 1), (2, 2), (3, 3)]),
        ("*ing", "ing going gone", [(0, 0), (1, 1)]),
        ("语?言", "语言 语言言 语文言 语", [(1, 1), (2, 2)]),
        ("语言", "语言 语言学 语 言", [(0, 0)]),  # whole words
        ("a $1-2 b", "a b b b", [(0, 2)]),  # the shortest
        ("a $1 b", "a x x b a b", [(4, 5)]),
        ("a|c *", "a b c", [(0, 1)]),
        ("i*", "ice İzmir", [(0, 0)]),
    ],
)
def test_matching_words(text, words, want):
    assert match_words(parse(text).anchor, words.lower().split()) == want


def test_pos_tagsets():
    from engine.query import JIEBA_ALIASES, infer_tagset, resolve_pos

    assert resolve_pos("n") == ("NOUN", "PROPN")
    n = resolve_pos("n", "jieba")
    assert set(n) == {"n", "ng", "nr", "nrfg", "nrt", "ns", "nt", "nz"}
    assert set(resolve_pos("v", "jieba")) == {"v", "vd", "vg", "vi", "vn", "vq"}
    assert set(resolve_pos("a", "jieba")) == {"a", "ad", "ag", "an"}
    assert set(resolve_pos("u", "jieba")) >= {"u", "uj", "ul", "uz"}
    assert "eng" not in JIEBA_ALIASES["e"]
    for tag in ("p", "c", "w", "x", "q", "m", "r", "d"):
        assert resolve_pos(tag, "jieba")[0] == tag
    assert resolve_pos("nr", "jieba") == ("nr",)
    assert resolve_pos("VERB", "jieba") == resolve_pos("v", "jieba")
    assert "nr" not in resolve_pos("NOUN", "jieba")
    assert resolve_pos("PROPN", "jieba") == ("nr", "nrfg", "nrt", "ns", "nt", "nz")
    assert resolve_pos("n", "mixed") == ("NOUN", "PROPN", *n)
    assert resolve_pos("x") == ("X",)
    with pytest.raises(QueryError):
        resolve_pos("nr")  # jieba tag on a UPOS corpus
    with pytest.raises(QueryError):
        resolve_pos("DET", "jieba")
    with pytest.raises(QueryError):
        resolve_pos("zz", "mixed")
    assert infer_tagset(["NOUN", None, "PUNCT"]) == "upos"
    assert infer_tagset(["n", "uj", "eng", "w"]) == "jieba"
    assert infer_tagset(["NOUN", "n"]) == "mixed" and infer_tagset([]) == "mixed"


def test_jieba_pos():
    assert cqp("语言/n", "jieba") == '[lower="语言" & pos="n|ng|nr|nrfg|nrt|ns|nt|nz"]'
    assert cqp("/nr 的/uj", "jieba") == '[pos="nr"] [lower="的" & pos="uj"]'
    assert cqp("翻译/v", "jieba") == '[lower="翻译" & pos="v|vd|vg|vi|vn|vq"]'
    with pytest.raises(QueryError) as e:
        parse("语言/zz", "jieba")
    assert e.value.position == 3 and "北大词性标记（如 nr、vn）" in e.value.message
    assert "jieba" not in e.value.message


def test_attributes():
    ast = parse("{dep=nsubj}")
    assert ast.anchor.items == [[Atom("any", attrs={"dep": ("nsubj",)})]]
    assert [(t.kind, t.text) for t in ast.tokens] == [("attr", "{dep=nsubj}")]
    assert cqp("{dep=nsubj}") == '[deprel="nsubj"]'

    text = '学生{dep=nsubj} "run"{pos=v} /d{ dep = advmod|amod , lemma=Go }'
    ast = parse(text, "jieba")
    a, b, c = (item[0] for item in ast.anchor.items)
    assert (a.kind, a.text, a.attrs) == ("string", "学生", {"dep": ("nsubj",)})
    assert b.attrs == {"pos": ("v", "vd", "vg", "vi", "vn", "vq")}
    assert c.kind == "any" and c.pos == ("d", "df", "dg")
    assert c.attrs == {"dep": ("advmod", "amod"), "lemma": ("Go",)}
    kinds = ["word", "attr", "exact", "attr", "pos", "attr"]
    assert [t.kind for t in ast.tokens] == kinds
    assert cqp(text, "jieba") == (
        '[lower="学生" & deprel="nsubj"] [lower="run" & pos="v|vd|vg|vi|vn|vq"]'
        ' [pos="d|df|dg" & deprel="advmod|amod" & lemma_lower="go"]'
    )
    # pos values resolve like /pos on the corpus tagset; unknown labels stay literal (project label sets)
    assert parse("{pos=n}").anchor.items[0][0].attrs == {"pos": ("NOUN", "PROPN")}
    assert parse("{pos=VERB|myTag}").anchor.items[0][0].attrs == {
        "pos": ("VERB", "myTag")
    }


def test_script_variants_expand_han_terms():
    """简繁通查 (contracts/p11.md §一): Han terms gain their other spellings as `|` alternatives."""
    from engine.query import script_variants

    assert script_variants("语言") == "语言|語言"
    assert script_variants("語言/n +文化") == "語言/n|语言/n +文化"
    assert (
        script_variants('"头发" 头发') == '"头发" 头发|頭髮'
    )  # quoted: exact spelling
    # a term carrying {…} cannot take alternatives; Latin text is unchanged
    assert script_variants("学生{dep=nsubj} 发展") == "学生{dep=nsubj} 发展|發展"
    assert script_variants("language +the") == "language +the"
    ast = parse(script_variants("语言"))
    assert [a.text for a in ast.anchor.items[0]] == ["语言", "語言"]
