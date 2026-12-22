"""P13-2 §2–4, §6–7. No database or changes to counting."""

import pytest

from engine import replicate as r
from engine.methods import METHODS
from tests.engine.antconc import loader


def definition(text="water", **kw):
    return {"search": {"definition": {"query": text, **kw}}}


POS = "查询式中的词性、词元或标注条件在 AntConc 中没有对应写法，无法复现。"
UNIT = "按词元、词性或标注统计在 AntConc 中没有对应设置，无法复现。"
CASE = "区分大小写的词表暂不支持在 AntConc 中复现。"
QUERY_CASE = "区分大小写的搭配、分解与分布暂不支持在 AntConc 中复现。"
LONG = "查询式超过 10 个词，暂不支持在 AntConc 中复现。"
NEIGHBOUR = '带通配符或"|"的查询按邻词分解时，AntConc 按整个短语分行，无法复现。'


@pytest.mark.parametrize(
    "method,params,reason",
    [
        *(
            (m, {}, f"AntConc 4.4 没有{METHODS[m]}，无法在 AntConc 中复现。")
            for m in (
                "translations",
                "text_metrics",
                "vocab_profile",
                "compare",
                "word_sketch",
                "sketch_diff",
            )
        ),
        (
            "distribution",
            {"by": "position"},
            "按文档位置的分布在 AntConc 中没有对应工具，无法复现。",
        ),
        (
            "distribution",
            {"by": "meta:year"},
            "按字段的分布在 AntConc 中没有对应工具，无法复现。",
        ),
        *(
            (
                "breakdown",
                {"by": by},
                f"按{label}分解在 AntConc 中没有对应工具，无法复现。",
            )
            for by, label in [("pos", "词性"), ("lemma", "词元"), ("meta:year", "字段")]
        ),
        (
            "breakdown",
            {"by": "word", **definition("a/n", scope={"position": {"bin": 0}})},
            "文档位置在 AntConc 中没有对应设置，无法复现。",
        ),
        *(
            ("collocations", definition(q), POS)
            for q in ("cat/n", "{lemma=go}", "go[时态]", "a $2 b +c/n")
        ),
        *(
            (
                "collocations",
                definition(q),
                "间隔写法 $N 在 AntConc 中没有对应写法，无法复现。",
            )
            for q in ("a $3 b", "a $2-5 b -c")
        ),
        *(
            (
                "collocations",
                definition(q),
                "同句含、同句不含在 AntConc 中没有对应设置，无法复现。",
            )
            for q in ("a +b", "a -b")
        ),
        (
            "collocations",
            definition(collocate={"word": "cat"}, no_cross=True),
            "左右窗口筛选暂不支持在 AntConc 中复现。",
        ),
        (
            "collocations",
            definition(aligned={"query": "cat"}, script_variants=True),
            "译文条件在 AntConc 中没有对应设置，无法复现。",
        ),
        (
            "collocations",
            definition(script_variants=True, match="substring"),
            "简繁通查在 AntConc 中没有对应设置，无法复现。",
        ),
        (
            "collocations",
            definition("猫", match="substring", no_cross=True),
            "按字符匹配暂不支持在 AntConc 中复现。",
        ),
        (
            "collocations",
            definition(no_cross=True, case_sensitive=True),
            "不跨句、不跨标点在 AntConc 中没有对应设置，无法复现。",
        ),
        (
            "search",
            {"sort": "random", "sample": {"size": 2}},
            "随机排序在 AntConc 中没有对应设置，无法复现。",
        ),
        (
            "search",
            {"sample": {"size": 2}},
            "抽样的结果在 AntConc 中抽不到同样的行，无法复现。",
        ),
        *(
            (m, {"by": by, **definition("go " * 11)}, LONG)
            for m, by in [
                ("breakdown", "word"),
                ("distribution", "document"),
                ("search", None),
            ]
        ),
        *(
            (m, {"unit": "lemma", "case_sensitive": True}, UNIT)
            for m in ("frequency", "ngrams", "keywords", "collocations")
        ),
        ("frequency", {"layers": {"pos": "layer"}}, UNIT),
        ("frequency", {"pos": "n"}, UNIT),
        ("ngrams", {"pos_pattern": [None, "v"]}, UNIT),
        ("collocations", {"pos": "n"}, UNIT),
        *(
            (m, {"case_sensitive": True}, CASE)
            for m in ("frequency", "ngrams", "keywords")
        ),
        *(
            (m, {"by": by, **definition(case_sensitive=True)}, QUERY_CASE)
            for m, by in [
                ("breakdown", "word"),
                ("distribution", "document"),
                ("collocations", None),
            ]
        ),
        (
            "frequency",
            {"dispersion": True},
            "离散度在 AntConc 的 Word 中没有对应设置，无法复现。",
        ),
        (
            "ngrams",
            {"contains": "go", "stoplist": {"name": "常用", "words": ["go"]}},
            '"包含词"暂不支持在 AntConc 中复现。',
        ),
        (
            "keywords",
            {"items": ["a"], "min_freq": 2},
            "指定词在 AntConc 中没有对应设置，无法复现。",
        ),
        (
            "keywords",
            {"effect": "pct_diff"},
            "效应量 %DIFF 在 AntConc 中没有对应设置，无法复现。",
        ),
        (
            "keywords",
            {"effect": "odds_ratio"},
            "效应量 Odds Ratio 在 AntConc 中没有对应设置，无法复现。",
        ),
        *(
            (
                "collocations",
                {"effect": e, "window_left": 0},
                "效应量 ΔP 在 AntConc 中没有对应设置，无法复现。",
            )
            for e in ("delta_p_node", "delta_p_coll")
        ),
        *(
            ("collocations", {w: 0}, "单侧窗口暂不支持在 AntConc 中复现。")
            for w in ("window_left", "window_right")
        ),
        *(
            ("breakdown", {"by": by, **definition(q)}, NEIGHBOUR)
            for by, q in [("left1", "*"), ("right1", "a|b"), ("right1", "wom?n")]
        ),
        (
            "ngrams",
            {"stoplist": {"name": "常用", "words": ["a"]}},
            "带停用词表的 n-gram 暂不支持在 AntConc 中复现。",
        ),
        ("keywords", {"min_freq": 2}, "关键词的最低频次暂不支持在 AntConc 中复现。"),
    ],
)
def test_reasons(method, params, reason):
    why = r.unsupported(method, params)
    assert why == reason
    data = r.recipe_base({}, method, params, why)
    assert not data["supported"] and not data["checkable"]
    assert data["reason"] == data["check_reason"] == reason
    assert data["corpora"] == data["steps"] == []
    assert data["tool"] is data["text"] is data["expect"] is None


def test_priority():
    assert r.unsupported("breakdown", {"by": "lemma"}, builtin=True).startswith(
        "按词元分解"
    )
    assert r.unsupported("collocations", definition("a/n"), builtin=True).startswith(
        "内置语料"
    )
    assert not r.unsupported("search", definition(layers={"pos": "layer"}))
    assert (
        r.unsupported(
            "search", definition(case_sensitive=True, layers={"pos": "layer"})
        )
        == "区分大小写的检索暂不支持在 AntConc 中复现。"
    )
    assert not r.unsupported("ngrams", {"pos_pattern": [None, None]})
    assert not r.unsupported("breakdown", {"by": "word", **definition("a|b " * 10)})


@pytest.mark.parametrize(
    "fields,order,reason",
    [
        ({"query": "cat/n"}, {}, POS),
        ({"query": "cat[名词]"}, {}, POS),
        ({"query": "{lemma=go}"}, {}, POS),
        (
            {"query": "a $2-4 b"},
            {},
            "间隔写法 $N 在 AntConc 中没有对应写法，无法复现。",
        ),
        (
            {"query": "a +b", "no_cross": True},
            {},
            "同句含、同句不含在 AntConc 中没有对应设置，无法复现。",
        ),
        ({"collocate": {"word": "go"}}, {}, "左右窗口筛选暂不支持在 AntConc 中复现。"),
        (
            {"aligned": {"op": "+", "query": "去"}, "no_cross": True},
            {},
            "译文条件在 AntConc 中没有对应设置，无法复现。",
        ),
        (
            {"script_variants": True},
            {},
            "简繁通查在 AntConc 中没有对应设置，无法复现。",
        ),
        ({"match": "substring"}, {}, "按字符匹配暂不支持在 AntConc 中复现。"),
        (
            {"no_cross": True},
            {"sort": "random"},
            "不跨句、不跨标点在 AntConc 中没有对应设置，无法复现。",
        ),
        ({"query": "a " * 11}, {"sort": "left3"}, LONG),
        (
            {"case_sensitive": True},
            {"sort": "position"},
            "区分大小写的检索暂不支持在 AntConc 中复现。",
        ),
        ({}, {"sort": "position"}, "按出处排序暂不支持在 AntConc 中复现。"),
        (
            {},
            {"sort": "left3", "sort_mode": "freq"},
            "按左 3 词排序暂不支持在 AntConc 中复现。",
        ),
        (
            {},
            {"sort": "left3", "sort_mode": "alpha"},
            "按左 3 词排序暂不支持在 AntConc 中复现。",
        ),
        (
            {},
            {"sort": "right3", "sort_mode": "alpha"},
            "按字母排序暂不支持在 AntConc 中复现。",
        ),
    ],
)
def test_kwic_reasons(fields, order, reason):
    params = {"definition": {"query": "cat", **fields}, **order}
    assert r.unsupported("search", params) == reason


def test_kwic_settings_and_check_limit():
    corpus = {
        "role": "target",
        "name": "英语",
        "files": 1,
        "tokens": 300000,
        "get": "download",
        "text": "plain",
    }
    source = {"name": "KWIC", "created_at": "2026-12-22T00:00:00Z"}
    data = r.search_recipe(source, '"The" st*e|th?? *', corpus, 200_000, [])
    assert data["checkable"] and data["tool"] == "KWIC"
    controls = {v["control"]: v["value"] for v in data["steps"][2]["values"]}
    assert controls["Search Query"] == "The st*e|th?? *"
    assert controls["Words"] == controls["Order by freq"] == "勾"
    assert controls["Context Size"] == "10"
    assert controls["Results Set"] == "All hits"
    assert controls["Sort Options"] == "Sort to right（Sort 1–3 为 1R、2R、3R）"
    for name in (
        "Case",
        "Regex",
        "Full Regex",
        "Adv Search",
        "AI Search",
        "Invert Order",
        "Order by value",
        "Group KPF singletons",
        "Fold KPF groups",
        "Hide file names",
        "Hide search term",
    ):
        assert controls[name] == "不勾"
    assert "Min. Freq" not in controls and "Min. Range" not in controls
    data = r.search_recipe(source, "a", corpus, 200_001, [])
    assert data["supported"] and not data["checkable"]
    assert data["check_reason"] == "命中超过 200,000 条，不能核对"


def test_kwic_context():
    words = list("abcdefghijklmnopqrstuvwxyz")
    assert r.kwic_context(words, 11, 2) == (words[1:11], words[11:13], words[13:21])
    assert r.kwic_context(words, 0, 10) == ([], words[:10], [])
    assert r.kwic_context(words, 25, 1) == (words[15:25], ["z"], [])


@pytest.mark.parametrize(
    "key", ["lcq.09_en_adj_noun", "lcq.10_zh_adj_noun", "eeb.t9_t10.adj_noun"]
)
def test_pos_items(key):
    it = loader.get(key)
    assert loader.available(it)[0]
    assert loader.read_expected(it["expected"][0]).rows
    assert it["settings"]["ngram_size"] == 4
    # The corpora use two coded POS tokens. The equivalent platform query uses POS conditions.
    assert r.unsupported("breakdown", {"by": "word", **definition("/ADJ /NOUN")}) == POS


def example(method, **params):
    p = {
        "min_freq": 1,
        "min_range": 1,
        "likelihood": "ll4",
        "threshold": "p05_bonf",
        "effect": "dice" if method == "keywords" else "mi",
        "show_negative": False,
        "window_left": 5,
        "window_right": 5,
        **params,
    }
    c = {
        "role": "target",
        "name": "中文",
        "get": "download",
        "files": 3,
        "tokens": 10000,
        "text": "segmented",
    }
    totals = {
        "tokens": 10000,
        "rows_total": 42,
        "counted": 33,
        "ngram_tokens": 9997,
        "hits": 11,
        "documents_hit": 3,
    }
    assert r.unsupported(method, p) is None
    data = r.stat_recipe(
        {"name": "测试", "created_at": "2026-12-01T10:00:00Z"},
        method,
        p,
        [c],
        totals,
        [],
        {},
    )
    assert [s["id"] for s in data["steps"]] == [
        "corpus",
        "build",
        "settings",
        "run",
        "export",
    ]
    assert data["supported"] and data["checkable"]
    assert data["expect"]["panel"] == [{"role": "target", "files": 3, "tokens": 10000}]
    assert "Character Classes" in data["text"] and "Letters" in data["text"]
    assert "simple_word_indexer" in data["text"] and "UTF-8" in data["text"]
    values = data["steps"][2]["values"]
    controls = {x["control"]: x["value"] for x in values}
    assert controls["Hide punctuation"] == "勾选" and controls["Allowlist"] == "不启用"
    assert controls["Normalized frequency multiplier"] == "1000000"
    assert controls["Floating-point precision"] == "3"
    assert controls["Regex"] == controls["Invert Order"] == "不勾"
    if method != "distribution":
        assert controls["Min. Freq"] == str(p["min_freq"])
        assert controls["Min. Range"] == str(p["min_range"])
        assert "Page Size" in data["text"] and "All hits" in data["text"]
    return data, controls, {x["label"]: x["value"] for x in values}


@pytest.mark.parametrize(
    "method,params,tool,counts",
    [
        ("frequency", {}, "Word", ["42", "10000"]),
        ("frequency", {"min_freq": 2}, "Word", ["42"]),
        ("ngrams", {"n": 2}, "N-Gram", ["42", "9997"]),
        ("ngrams", {"n": 4, "min_range": 3}, "N-Gram", ["42"]),
        ("breakdown", {"by": "word", **definition("st*e")}, "Word", ["42", "33"]),
        ("breakdown", {"by": "word", **definition("a | b")}, "Word", ["42", "33"]),
        (
            "breakdown",
            {"by": "word", **definition('"The" * th??')},
            "N-Gram",
            ["42", "33"],
        ),
        (
            "breakdown",
            {"by": "right1", **definition("New York")},
            "Cluster",
            ["42", "33"],
        ),
        (
            "breakdown",
            {"by": "left1", **definition("New York")},
            "Cluster",
            ["42", "33"],
        ),
        (
            "distribution",
            {"by": "document", **definition('"The"')},
            "Plot",
            ["11", "3"],
        ),
        ("collocations", definition(), "Collocate", ["42"]),
        ("keywords", {}, "Keyword", ["42"]),
    ],
)
def test_tools(method, params, tool, counts):
    data, controls, labels = example(method, **params)
    assert data["tool"] == tool
    assert [s["value"] for s in data["expect"]["status"]] == counts
    values = data["steps"][2]["values"]
    lowercase = [v for v in values if v["label"] == "视为小写"]
    if tool in ("N-Gram", "Collocate"):
        assert lowercase == [
            {
                "area": f"Settings › Tool Settings › {tool} Settings",
                "control": "视为小写的勾选框",
                "label": "视为小写",
                "value": "勾",
            }
        ]
        assert "视为小写的勾选框（视为小写）：勾" in data["text"]
    else:
        assert not lowercase
    if tool != "Plot":
        assert "Full Regex" not in controls
    if tool == "N-Gram":
        assert controls["N-Gram Size"] == str(params.get("n", 3))
        assert controls["Open Slots"] == "0"
        assert controls["Only include ngrams with whitespace separators"] == "不勾"
    if tool == "Cluster":
        right = params["by"] == "right1"
        assert controls["Cluster Size"] == "两格都设为 3"
        assert controls["Search Term Position"] == ("On Left" if right else "On Right")
        assert controls["Only include clusters with whitespace separators"] == "不勾"
        row = {"values": {"item": "City", "rank": 1, "freq": 2, "range": 1}}
        assert r.preview_row(tool, params, "New York", row, {})[0] == (
            "new york city" if right else "city new york"
        )
    if tool == "Plot":
        assert controls["Full Regex"] == "不勾"
        order = [v["control"] for v in values if v["area"] == "Plot"]
        full_regex = data["text"].index("Full Regex（全文正则）：不勾")
        for control in ("Words", "Regex"):
            assert order.index("Full Regex") < order.index(control)
            assert full_regex < data["text"].index(f"Plot · {control}（")
        assert controls["View Style"] == "Table view"
        assert controls["Dispersion measure"] == "Juilland's D"
        assert controls["Dispersion bin size"] == "10"
        assert controls["Show files with no hits"] == controls["Overlay"] == "不勾"
        assert "Page Size" not in data["text"]
    if tool in ("Keyword", "Collocate"):
        assert labels["似然公式"] == "Log-Likelihood (4-term)"
        assert labels["显著性"] == "p<0.05 (3.84 with Bonferroni)"
        assert labels["效应量"] == ("Dice" if tool == "Keyword" else "MI")
        assert controls["Sort by"] == "Likelihood"
    if method in ("distribution", "breakdown", "collocations"):
        assert controls["Words"] == "勾" and controls["Case"] == "不勾"
        assert controls["Search Query"] == params["search"]["definition"][
            "query"
        ].replace('"', "").replace(" | ", "|")
    else:
        assert controls["Search Query"] == "空"


@pytest.mark.parametrize(
    "digits,critical",
    [("05", "3.84"), ("01", "6.63"), ("001", "10.83"), ("0001", "15.13")],
)
@pytest.mark.parametrize("bonf", [True, False])
def test_keyword_options(digits, critical, bonf):
    code = "p" + digits + ("_bonf" if bonf else "")
    _, c, labels = example(
        "keywords",
        threshold=code,
        likelihood="ll2",
        effect="log_ratio",
        show_negative=True,
        min_range=4,
    )
    assert c["Show negative keywords"] == "勾" and c["Source"] == "Word"
    assert labels["似然公式"] == "Log-Likelihood (2-term)"
    assert (
        labels["显著性"]
        == f"p<0.{digits} ({critical}{' with Bonferroni' if bonf else ''})"
    )
    assert labels["效应量"] == "LogRatio" and labels["效应量门槛"] == "All values"


@pytest.mark.parametrize(
    "effect,label",
    [
        ("mi", "MI"),
        ("mi3", "MI3"),
        ("t", "T-Score"),
        ("z", "Z-Score"),
        ("dice", "Dice"),
        ("logdice", "LogDice"),
    ],
)
def test_collocate(effect, label):
    data, c, labels = example(
        "collocations",
        **definition("water|air"),
        effect=effect,
        threshold="all",
        min_freq=3,
        window_left=2,
        window_right=8,
        stoplist={"name": "a", "words": ["a"]},
    )
    assert labels["效应量"] == label and labels["显著性"] == "All values"
    assert c["Window Span From"] == "2L" and c["To"] == "8R"
    assert "清空" in labels["停用词表"] and data["expect"]["status"] == []


def test_names_and_decimals():
    assert r.document_filename(1, 10000, 'a:*?"<>|/\\\x00') == "00001_a__________.txt"
    assert r.clean_name("  A   B . . ") == "A B"
    assert r.clean_name(" ... ") == "文档"
    assert r.clean_name("Lpt1.txt") == "Lpt1_.txt"
    assert r.clean_name("com9") == "com9_"
    assert r.clean_name("a" * 61) == "a" * 60
    assert r.decimal(-0.00001) == "0.000" and r.decimal(-1.5) == "-1.500"
