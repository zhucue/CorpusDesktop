"""P13-2 §2–4, §6–7. No database or changes to counting."""

from pathlib import Path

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
    assert controls["Words"] == "勾"
    assert controls["Order by freq / Order by value"] == "选 Order by freq"
    assert "Invert Order" not in controls
    assert (
        data["steps"][3]["lines"][-1]
        == "AntConc 的 KPF 显示为“总分: 行数”时，只比冒号前的总分。"
    )
    assert {
        v["control"]: v["value"]
        for v in data["steps"][2]["values"]
        if v["area"] == "Settings › Tool Settings › KWIC Settings（Display Options）"
    } == {"Hide file names in display": "不勾", "Hide search term in display": "不勾"}
    assert controls["Context Size"] == "10"
    assert controls["Results Set"] == "All hits"
    assert controls["Sort Options"] == "Sort to right（Sort 1–3 为 1R、2R、3R）"
    for name in (
        "Case",
        "Regex",
        "Full Regex",
        "Adv Search",
        "AI Search",
        "Group KPF singletons",
        "Fold KPF groups",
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
    assert data["supported"]
    if data["tool"] == "Cluster":
        assert not data["checkable"]
        assert data["check_reason"] == "暂不支持核对 Cluster 导出。"
    else:
        assert data["checkable"]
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
    assert "视为小写" not in data["text"]
    if tool in ("N-Gram", "Collocate"):
        assert [v for v in values if v["control"] == "Case"] == [
            {
                "area": tool,
                "control": "Case",
                "label": "区分大小写",
                "value": "不勾",
            }
        ]
        assert f"{tool} · Case（区分大小写）：不勾" in data["text"]
    if tool != "Plot":
        assert "Full Regex" not in controls
    if tool == "N-Gram":
        assert controls["N-Gram Size"] == str(params.get("n", 3))
        assert controls["Open Slots"] == "0"
        assert controls["Only include ngrams with whitespace separators"] == "不勾"
    if tool == "Cluster":
        right = params["by"] == "right1"
        assert controls["Cluster Size"] == "3"
        assert "Cluster Size（词数）：3" in data["text"]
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


@pytest.mark.parametrize(
    "tool", ["Word", "N-Gram", "Keyword", "Collocate", "KWIC", "Plot", "Cluster"]
)
def test_check_headers(tool):
    header = sorted(r.REQUIRED[tool], reverse=True)
    assert r.identify_tool(header) == tool
    raw = ("\ufeff" + "\t".join([*header, "extra"]) + "\r\n").encode()
    assert list(r.parse_upload(raw, tool, "测试")) == []
    for extra in ([header[0]], ["Hit"] if tool != "KWIC" else ["Cluster"]):
        with pytest.raises(r.CheckError) as error:
            r.identify_tool(header + extra)
        assert error.value.code == "CHECK_UNRECOGNIZED"
    if tool == "KWIC":
        assert r.identify_tool(header + ["KPF"]) == "KWIC"
        with pytest.raises(r.CheckError):
            r.identify_tool(header + list(r.REQUIRED["Plot"]))


def test_keyword_with_headword_442():
    raw = (Path(__file__).parent / "fixtures/keyword-442.txt").read_bytes()
    rows = list(r.parse_upload(raw, "Keyword", "关键词"))
    assert len(rows) == 12
    assert rows[0][1]["Type"] == "in" and rows[0][1]["Freq_Tar"] == 1246
    with pytest.raises(r.CheckError):
        r.identify_tool(list(r.REQUIRED["Word"] | r.REQUIRED["Keyword"]))


def _word(key, freq=3, rank=1):
    return {
        "Type": key,
        "Rank": rank,
        "Freq": freq,
        "Range": 1,
        "NormFreq": 12.1234,
        "NormRange": 0.5,
    }


def _stored(tool, a, hidden=False):
    return {"hidden": hidden, "values": {v: a[k] for k, v in r.FIELDS[tool].items()}}


@pytest.mark.parametrize("size", [0, 100, 250, 300])
def test_check_page_only_and_case(size):
    values = [_word(f"word{i}", 300 - i, i + 1) for i in range(300)]
    platform = [_stored("Word", v) for v in values]
    values[0]["Type"] = "WORD0"
    values[0]["NormFreq"] = 12.123
    rows, summary = r.compare_stat(
        "Word", "frequency", {}, {}, platform, enumerate(values[:size], 2)
    )
    assert (
        len(rows) == 300
        and summary["same"] == size
        and summary["case_only"] == int(size > 0)
    )
    assert summary["platform_only"] == 300 - size
    assert all(
        row["cause"] == ("page_only" if size else "unknown") for row in rows[size:]
    )
    if size == 300:
        assert summary["causes"] == []


def test_check_hidden_limits_and_cutoff():
    stop = {"name": "常用", "words": ["the"]}
    platform = [_stored("Word", _word("the"), True), _stored("Word", _word("go"))]
    params = {"stoplist": stop, "min_freq": 3}
    uploaded = [_word("the"), _word("go"), _word("at", 1)]
    rows, summary = r.compare_stat(
        "Word",
        "frequency",
        params,
        {"hidden": 1},
        platform,
        enumerate(uploaded, 2),
        text="segmented",
    )
    assert [row["cause"] for row in rows] == ["stoplist", None, "thresholds"]
    assert summary["range"]["stoplist"] == {"name": "常用", "hidden": 1}
    cut = {"truncated": True, "truncated_at": {"freq": 3, "key": "how far"}}
    values = [
        _word("the end", 1),
        _word("go up", 3),
        _word("past it", 2),
        _word("now go", 4),
    ]
    rows, summary = r.compare_stat(
        "N-Gram", "ngrams", params, cut, [], enumerate(values, 2), text="segmented"
    )
    assert [(row["status"], row["cause"]) for row in rows] == [
        ("antconc_only", "stoplist"),
        ("undecided", "unknown"),
        ("antconc_only", "segmentation"),
    ]
    assert summary["range"]["truncated"] == {
        "kept": 0,
        "boundary": 1,
        "not_compared": 1,
    }
    row = _word("hello")
    raw = b"Type\tHeadword\tRank\tFreq\tRange\tNormFreq\tNormRange\nhello\t\t1\t3\t1\tbad\t0.5"
    rows, _ = r.compare_stat(
        "Word",
        "frequency",
        {},
        {},
        [_stored("Word", row)],
        r.parse_upload(raw, "Word", "频次"),
    )
    assert rows[0]["status"] == "diff" and rows[0]["antconc"]["NormFreq"] == "bad"
    assert rows[0]["diff"] == {}


def _keyword(key, a, b):
    from engine.antconc import log_likelihood

    return {
        "Type": key,
        "Rank": 1,
        "Freq_Tar": a,
        "Freq_Ref": b,
        "Range_Tar": 1,
        "Range_Ref": 1,
        "NormFreq_Tar": a * 10000.0,
        "NormFreq_Ref": b * 10000.0,
        "NormRange_Tar": 1.0,
        "NormRange_Ref": 1.0,
        r.LL: log_likelihood(a, b, 100, 100, "ll4"),
        "Keyness (Effect)": 0.1,
    }


@pytest.mark.parametrize(
    "count,changed,cause",
    [
        (4, 4, "likelihood_formula"),
        (4, 2, "likelihood_formula_partial"),
        (1, 1, "likelihood_formula"),
        (0, 0, None),
    ],
)
def test_check_likelihood(count, changed, cause):
    from engine.antconc import log_likelihood

    values = [_keyword(str(i), 10 + i, 1) for i in range(count)]
    values.append(_keyword("equal", 1, 1))
    platform = [_stored("Keyword", v) for v in values]
    for v in values[:changed]:
        v[r.LL] = round(log_likelihood(v["Freq_Tar"], 1, 100, 100, "ll2"), 3)
    totals = {
        "target_tokens": 100,
        "ref_tokens": 100,
        "likelihood": "ll4",
        "threshold": "all",
    }
    rows, summary = r.compare_stat(
        "Keyword", "keywords", {}, totals, platform, enumerate(values, 2)
    )
    assert summary["same"] == len(values) - changed
    assert [row["cause"] for row in rows] == [cause] * changed + [None] * (
        len(values) - changed
    )
    if changed:
        assert summary["causes"] == [
            {
                "code": cause,
                "rows": changed,
                "conclusive": count == changed,
                "other": "ll2",
            }
        ]
    else:
        assert not summary["causes"]


def test_check_formula_cutoff_and_collocate():
    from engine.antconc import log_likelihood

    totals = {
        "target_tokens": 100,
        "ref_tokens": 100,
        "truncated": True,
        "truncated_at": {"likelihood": 7.50041, "key": "x"},
    }
    values = [_keyword("a", 20, 2), _keyword("b", 10, 1), _keyword("c", 8, 2)]
    platform = [_stored("Keyword", values[0])]
    values[1][r.LL], values[2][r.LL] = 7.500, 6.99
    rows, summary = r.compare_stat(
        "Keyword", "keywords", {}, totals, platform, enumerate(values, 2)
    )
    assert [v["status"] for v in rows] == ["same", "undecided"]
    assert summary["range"]["truncated"] == {
        "kept": 1,
        "boundary": 1,
        "not_compared": 1,
    }
    values[0][r.LL] = log_likelihood(20, 2, 100, 100, "ll2")
    rows, summary = r.compare_stat(
        "Keyword", "keywords", {}, totals, platform, enumerate(values, 2)
    )
    assert [v["status"] for v in rows] == ["diff", "undecided", "undecided"]
    assert summary["range"]["truncated"]["not_compared"] == 0
    values[0]["Freq_Tar"] += 1
    rows, _ = r.compare_stat(
        "Keyword", "keywords", {}, totals, platform, enumerate(values, 2)
    )
    assert rows[0]["cause"] == "unknown" and rows[-1]["status"] == "undecided"
    a = {
        "Collocate": "word",
        "Rank": 1,
        "Freq(Scaled)": 20,
        "FreqLR": 7,
        "FreqL": 3,
        "FreqR": 4,
        "Range": 1,
        "Likelihood": log_likelihood(7, 13, 20, 180, "ll4"),
        "Effect": 0.3,
    }
    platform = [_stored("Collocate", a)]
    a["Likelihood"] = log_likelihood(7, 13, 20, 180, "ll2")
    rows, _ = r.compare_stat(
        "Collocate",
        "collocations",
        {},
        {"node_hits": 11, "r1": 20, "scale": 2, "tokens": 100},
        platform,
        [(2, a)],
    )
    assert rows[0]["cause"] == "likelihood_formula"


FILES = {
    "0001_a.txt": "a",
    "0002_b.txt": "b",
    "0003_同名.txt": "同名",
    "0004_同名.txt": "同名",
}


def test_check_plot_and_file_identity():
    find = r.file_lookup(FILES)
    assert find("path/0003_同名.txt") == "0003_同名.txt"
    assert find("C:\\data\\A.txt") == "0001_a.txt"
    assert find("同名.txt") is find("2024_讲义.txt") is find("0001_b.txt") is None
    items = [
        {
            "FilePath": f,
            "FileTokens": 10,
            "Freq": 1,
            "NormFreq": 100000.0,
            "Dispersion": 0.1,
        }
        for f in ("a.txt", "b.txt")
    ]
    platform = [{**_stored("Plot", v), "file": name} for v, name in zip(items, FILES)]
    rows, summary = r.compare_stat(
        "Plot",
        "distribution",
        {},
        {},
        platform,
        enumerate(items[::-1], 2),
        documents=FILES,
    )
    assert summary["same"] == 2 and [r["key"] for r in rows] == ["b", "a"]


def _hit(right="go", kpf=3, hit="the", file="0001_a.txt"):
    return {
        "File": file,
        "Left Context": "this",
        "Hit": hit,
        "Right Context": right,
        "KPF": kpf,
    }


def _kwic(platform, uploaded, **options):
    return r.compare_kwic(platform, enumerate(uploaded, 2), FILES, **options)


def test_check_kwic_multiset_and_order():
    platform = [_hit("go", 9), _hit("go", 8), _hit("yes", 6)]
    rows, summary = _kwic(platform, [_hit("GO!", 8), _hit("go", 9), _hit("yes", 5)])
    assert [r["status"] for r in rows] == ["same", "same", "kpf"]
    assert summary["kwic"] == {"kpf": 1, "order": 0, "context": 0}
    assert rows[-1]["diff"] == {"KPF": 1}
    rows, summary = _kwic([_hit("go"), _hit("now")], [_hit("now"), _hit("go")])
    assert [r["status"] for r in rows] == ["same", "order"]
    assert summary["diff"] == 1 and rows[1]["cause"] == "sort"
    rows, _ = _kwic(
        [_hit(), _hit(file="0002_b.txt")],
        [_hit(file="b.txt"), _hit(file="a.txt")],
        sort="position",
    )
    assert [r["status"] for r in rows] == ["same", "same"]
    rows, summary = _kwic([_hit("go")], [_hit("now")])
    assert rows[0]["status"] == "context" and summary["kwic"]["context"] == 1


def test_check_kwic_ambiguous_unmatched_and_case():
    rows, summary = _kwic([_hit("a"), _hit("b")], [_hit("c")])
    assert summary["undecided"] == 3
    rows, summary = _kwic([_hit(hit="The")], [_hit(hit="the")], case_sensitive=True)
    assert [r["status"] for r in rows] == ["antconc_only", "platform_only"]
    rows, summary = _kwic([], [_hit(file="同名.txt"), _hit(file="2024_讲义.txt")])
    assert summary["range"]["unmapped_files"] == summary["undecided"] == 2
    rows, summary = _kwic([_hit()], [_hit(kpf=None)])
    assert summary["same"] == 1
