"""engine.methods: method appendix text and references from collected facts."""

import pytest

from engine import methods

CORPUS = {
    "name": "Tatoeba 中英",
    "language": "zh",
    "documents": 2,
    "sentences": 1200,
    "tokens": 15342,
    "indexed_at": "2026-11-02",
    "meta": {
        "license": "CC BY 2.0 FR",
        "attribution": "Tatoeba 贡献者",
        "source_url": "https://tatoeba.org",
        "version": "2026-10-01",
    },
    "builtin": True,
    "subcorpora": [
        {
            "name": "新闻",
            "filter": {"genre": "news"},
            "documents": 1,
            "sentences": 600,
            "tokens": 7000,
        }
    ],
}


@pytest.fixture(autouse=True)
def release(monkeypatch, tmp_path):
    from engine import version

    path = tmp_path / "pyproject.toml"
    path.write_text('[project]\nversion = "1.4.0"\n')
    monkeypatch.setattr(version, "PROJECT_FILE", path)


TOOLS = {
    "jieba": "0.42.1",
    "stanza": "1.10.1",
    "auto": 2,
    "zh_dep": True,
}
KEYWORDS = {
    "method": "keywords",
    "params": {
        "target": {"corpus_id": "x"},
        "reference": {"corpus_id": "y"},
        "unit": "word",
        "likelihood": "ll2",
        "threshold": "p05_bonf",
        "effect": "log_ratio",
        "show_negative": True,
        "min_freq": 3,
        "min_range": 1,
        "case_sensitive": False,
    },
    "scope": "学习者作文",
    "reference": "Tatoeba 中英",
    "totals": {"target_tokens": 1000, "ref_tokens": 15342},
    "columns": [
        "rank",
        "word",
        "target_freq",
        "ref_freq",
        "target_pm",
        "ref_pm",
        "likelihood",
        "effect",
        "log_ratio_ci_low",
        "log_ratio_ci_high",
    ],
    "created_at": "2026-11-05 10:00 UTC",
}
FREQUENCY = {
    "method": "frequency",
    "params": {"unit": "lemma", "parts": "segments", "dispersion": True},
    "scope": "学习者作文",
    "totals": {"tokens": 1000, "parts": 10},
    "columns": [
        "item",
        "freq",
        "per_million",
        "range",
        "part_range",
        "part_range_pct",
        "dp",
        "dp_norm",
        "juilland_d",
    ],
}
LAYER = {
    "name": "抽样：了",
    "kind": "span",
    "label_set": "体标记",
    "labels": 3,
    "mode": "single",
    "annotators": 1,
    "items": 20,
    "sample": {
        "search_number": 1,
        "created_at": "2026-11-05 08:00 UTC",
        "n": 20,
        "seed": 42,
        "total_hits": 512,
    },
    "sample_summary": {
        "total_hits": 512,
        "sampled": 20,
        "valid": 18,
        "reviewed": 20,
        "outdated": False,
        "exhaustive": False,
        "estimate_valid": 461,
        "rejected": 2,
        "labels": [
            {
                "label": "完成",
                "count": 12,
                "pct": 12 / 18,
                "ci_low": 0.437,
                "ci_high": 0.837,
                "estimate": 307,
                "estimate_low": 197,
                "estimate_high": 400,
            }
        ],
    },
}


def test_sections_and_metric_formulas():
    out = methods.build(
        {
            "corpora": [CORPUS],
            "tools": TOOLS,
            "stats": [KEYWORDS, FREQUENCY],
            "layers": [LAYER],
        },
        "apa",
    )
    md = out["markdown"]
    assert md.startswith("# 方法附录")
    assert (
        "## 1 语料" in md
        and "## 2 处理工具" in md
        and "## 3 统计" in md
        and "## 4 标注" in md
    )
    assert "## 3 检索" not in md  # no searches given: no section
    # corpus size, license, version, index version, subcorpus filter and size
    assert "2 篇文档，1,200 句，15,342 词；" in md
    assert (
        "许可：CC BY 2.0 FR" in md
        and "版本：2026-10-01" in md
        and "索引日期：2026-11-02" in md
    )
    assert "子库「新闻」：筛选条件 体裁 news；1 篇文档，600 句，7,000 词" in md
    # tool versions
    assert (
        "jieba 0.42.1" in md
        and "Stanza 1.10.1 zh-hans" in md
        and "CWB" not in md
        and "Corpus Workbench" not in md
    )
    assert "检索与统计：语料检索、分析与标注研究平台 1.4.0" in md
    assert "英文分词" not in md
    # parameters and only the metrics used
    assert "范围：学习者作文；参照：Tatoeba 中英" in md
    assert "似然公式 二项式对数似然比；显著性门槛 p < 0.05（Bonferroni 校正）" in md
    assert "效应量 Log Ratio；包含负关键词；最低频次 3" in md
    assert "规模：目标词数 1,000；参照词数 15,342" in md
    # only the corpus section defines a word; the sentence on annotations only where they decide the words
    rule = "标点、数字和符号不算词，不计入总词数"
    keywords, frequency = md.split("### 3.1 ")[1].split("### 3.2 ")
    assert md.count(rule) == 1 and rule in md.split("## 2 处理工具")[0]
    assert rule not in keywords and rule not in frequency
    annotated = "词性、词元和依存取该词第一个字所在分词的标注"
    assert annotated not in keywords and annotated in frequency
    assert "支配词为数字或符号的依存不计" not in md
    assert (
        "Bonferroni 校正" in md
        and "（Hardie 2014）" in md
        and "（Dunning 1993；Rayson & Garside 2000）" in md
    )
    assert "部分 按词数等分 10 段" in md and "部分数 10" in md
    assert "不区分大小写" in md and "含标点" not in md and "口径" not in md
    assert (
        "DP = ½ Σ|vᵢ − sᵢ|" in md
        and "（Lijffijt & Gries 2012）" in md
        and "Juilland D" in md
    )
    assert "MI3" not in md and "ogDice" not in md
    # sampling layer: method and coding with Wilson intervals
    assert "从检索第 1 条的全部 512 条命中中按随机种子 42 等概率无放回抽取 20 条" in md
    assert (
        "已审阅 20 条，其中有效 18 条，排除 2 条；估计有效命中约 461 条" in md
        and "（Wilson 1927）" in md
    )
    assert "区间为 95% Wilson 区间（Wilson 1927）" in md
    assert "| 完成 | 12 | 66.7%（43.7%–83.7%） | 约 307（197–400） |" in md


def test_references_apa_and_gbt():
    data = {"corpora": [CORPUS], "tools": TOOLS, "stats": [KEYWORDS], "layers": [LAYER]}
    apa = methods.build(data, "apa")["citations"]
    assert (
        "Dunning, T. (1993). Accurate methods for the statistics of surprise and coincidence. Computational "
        "Linguistics, 19(1), 61–74."
    ) in apa
    assert any(c.startswith("Wilson, E. B. (1927).") for c in apa)
    assert any(
        c.startswith("Wilson, E. B. (1927).")
        and c.endswith("https://doi.org/10.1080/01621459.1927.10502953")
        for c in apa
    )
    assert any(
        c.startswith(
            "Hardie, A. (2014, April 28). Log Ratio – an informal introduction"
        )
        for c in apa
    )
    assert not any(c.startswith("Gries") for c in apa)  # dispersion not used
    # literature sorted by author, then the built-in corpus, then the platform
    literature = apa[:-2]
    assert literature == sorted(literature, key=str.lower)
    assert apa[-2].startswith(
        "Tatoeba 中英 (Version 2026-10-01) [Data set]. Tatoeba 贡献者. License: CC BY 2.0 FR."
    )
    assert apa[-1].startswith(
        "语料检索、分析与标注研究平台 (Version 1.4.0) [Computer software]"
    )

    gbt = methods.build(data, "gbt7714")
    cites = gbt["citations"]
    assert (
        "DUNNING T. Accurate methods for the statistics of surprise and coincidence[J]. Computational "
        "Linguistics, 1993, 19(1): 61-74."
    ) in cites
    assert (
        cites[-2]
        == "Tatoeba 贡献者. Tatoeba 中英[DS/OL]. 版本 2026-10-01. 许可 CC BY 2.0 FR. https://tatoeba.org."
    )
    assert any(
        c.startswith("RAYSON P") and c.endswith("DOI: 10.3115/1117729.1117730.")
        for c in cites
    )
    assert cites[-1].startswith("语料检索、分析与标注研究平台[CP/OL]. 版本 1.4.0.")
    assert "（Dunning 1993；Rayson 和 Garside 2000）" in gbt["markdown"]
    assert gbt["markdown"].rstrip().endswith(f"{len(cites)}. {cites[-1]}")


def test_searches_agreement_and_minimal():
    data = {
        "tools": {"languages": ["en"], "stanza": "1.10.1"},
        "searches": [
            {
                "query": '"翻译"',
                "conditions": '范围：Tatoeba 中英；译文条件：含 "translate"',
                "counts": {
                    "hits": 30,
                    "sentences": 28,
                    "documents": 1,
                    "complete": True,
                },
                "searched_at": "2026-11-05 10:00 UTC",
            },
            {"query": "[x", "conditions": "范围：作文", "error": "查询式有误"},
        ],
        "layers": [
            {
                "name": "偏误",
                "kind": "span",
                "label_set": "learner-errors",
                "mode": "multi",
                "annotators": 2,
                "items": 40,
                "agreement": {"kappa": 0.7512, "alpha": 0.74, "n": 25},
            }
        ],
    }
    out = methods.build(data, "apa")
    md = out["markdown"]
    assert (
        '1. 查询式："翻译"；范围：Tatoeba 中英；译文条件：含 "translate"；命中 30 次，28 句，1 篇文档'
        in md
    )
    assert "2. 查询式：[x；范围：作文；计数失败：查询式有误" in md
    assert (
        "Cohen κ（两两平均）0.751" in md
        and "Krippendorff α（名义）0.740" in md
        and "比较单元 25 个" in md
    )
    assert "英文分词、词性、词元与依存：Stanza 1.10.1 en 模型" in md
    assert (
        "## 1 处理工具" in md
        and "## 2 检索" in md
        and "## 3 标注" in md
        and "## 4 参考文献" in md
    )
    assert any(c.startswith("Cohen, J. (1960).") for c in out["citations"])
    assert any(c.startswith("Krippendorff, K. (2004).") for c in out["citations"])
    # a report with no corpus uses the same release and defines words at the first result
    assert (
        md.count(methods.WORD_RULE) == 1
        and methods.WORD_RULE in md.split("## 2 检索")[1]
    )
    assert "- 检索与统计：语料检索、分析与标注研究平台 1.4.0\n" in md
    assert (
        out["citations"][-1]
        == "语料检索、分析与标注研究平台 (Version 1.4.0) [Computer software]. https://github.com/zhucue/CorpusDesktop"
    )
    gbt = methods.build(data, "gbt7714")["citations"][-1]
    assert (
        gbt
        == "语料检索、分析与标注研究平台[CP/OL]. 版本 1.4.0. https://github.com/zhucue/CorpusDesktop."
    )


def test_metric_detection_and_bad_style():
    stat = {
        "method": "collocations",
        "columns": ["collocate", "freq", "likelihood", "effect"],
        "params": {"likelihood": "ll4", "threshold": "p01", "effect": "delta_p_node"},
    }
    assert methods.stat_metrics(stat) == ["ll4", "chisq", "delta_p_node"]
    stat["params"] = {"likelihood": "ll2", "threshold": "all", "effect": "mi3"}
    assert methods.stat_metrics(stat) == ["ll2", "mi3"]
    # snapshots and internal hashes never leak into the appendix text
    out = methods.build(
        {
            "tools": {},
            "stats": [
                {
                    "method": "keywords",
                    "scope": "维基英文",
                    "reference": "BE06",
                    "params": {
                        "reference": {"wordlist": "be06", "name": "BE06"},
                        "unit": "word",
                        "likelihood": "ll4",
                        "threshold": "p05_bonf",
                        "effect": "dice",
                        "min_freq": 1,
                        "min_range": 2,
                        "stoplist": {
                            "id": "0000-uuid",
                            "name": "功能词",
                            "words": ["the"],
                        },
                        "snapshot": {"target": {"index_version": "deadbeef12345678"}},
                    },
                    "totals": {"target_tokens": 1000, "ref_tokens": 2000},
                    "columns": [],
                }
            ],
        },
        "gbt7714",
    )["markdown"]
    assert "停用词表「功能词」" in out and "最低文档数 2" in out
    assert "deadbeef" not in out and "0000-uuid" not in out
    with pytest.raises(ValueError):
        methods.build({}, "mla")


def test_dependency_results_say_what_is_left_out_and_where_they_come_from():
    """contracts/p15.md §5.6, §6.3."""

    def section(**stat):
        stat = {"scope": "作文", "totals": {}, "columns": [], **stat}
        return methods.build({"tools": {}, "stats": [stat]})["markdown"]

    rule = "支配词为数字或符号的依存不计"
    layer = {"source": "layer", "layer_id": "0000-uuid", "name": "依存 1"}
    text = section(method="word_sketch", params={"lemma": "做", "dependencies": layer})
    assert rule in text and "依存来源 标注层「依存 1」" in text and "uuid" not in text
    text = section(
        method="frequency",
        params={"unit": "deprel", "dependencies": {"source": "index"}},
    )
    assert rule in text and "依存来源 语料自带标注" in text
    assert rule not in section(method="frequency", params={"unit": "pos"})
    measured = {"columns": ["title", "ttr", "mean_dependency_distance"]}
    assert rule in section(method="text_metrics", params={}, **measured)
    assert rule not in section(method="text_metrics", params={}, columns=["ttr"])


def test_annotated_queries_say_whose_annotation_a_word_takes():
    rule = "词性、词元和依存取该词第一个字所在分词的标注"

    def has(method, **params):
        stat = {"method": method, "scope": "作文", "params": params, "columns": []}
        return rule in methods.build({"tools": {}, "stats": [stat]})["markdown"]

    assert has(
        "distribution", search={"definition": {"query": "需要/v"}}, by="position"
    )
    assert has(
        "compare",
        items=[{"label": "a", "search": {"definition": {"query": "{lemma=do}"}}}],
    )
    assert has("ngrams", n=2, unit="word", pos_pattern=["NOUN", None])
    assert not has("ngrams", n=2, unit="word", pos_pattern=[None, None])
    assert not has("breakdown", search={"definition": {"query": "需要"}}, by="right1")
    assert has("breakdown", search={"definition": {"query": "需要"}}, by="pos")


def test_ngrams_collocations_breakdown_and_be06_appendix():
    out = methods.build(
        {
            "tools": {},
            "stats": [
                {
                    "method": "ngrams",
                    "scope": "环保署英文",
                    "params": {
                        "n": 3,
                        "min_freq": 1,
                        "min_range": 1,
                        "contains": "waste",
                        "unit": "word",
                        "case_sensitive": False,
                        "stoplist": {"name": "虚词", "count": 57},
                    },
                    "totals": {
                        "docs": 50,
                        "tokens": 35401,
                        "ngram_tokens": 35301,
                        "types": 21846,
                        "hidden": 4,
                        "truncated": True,
                        "truncated_at": {"freq": 1, "key": "a b c"},
                    },
                    "columns": [
                        "rank",
                        "ngram",
                        "freq",
                        "range",
                        "per_million",
                        "norm_range",
                    ],
                },
                {
                    "method": "collocations",
                    "scope": "鲁迅译作",
                    "params": {
                        "search": {"definition": {"query": "对于"}},
                        "window_left": 5,
                        "window_right": 5,
                        "min_freq": 1,
                        "min_range": 1,
                        "likelihood": "ll4",
                        "threshold": "p05_bonf",
                        "effect": "mi",
                        "stoplist": {"name": "代词", "words": ["他", "我"]},
                    },
                    "totals": {
                        "tokens": 168714,
                        "node_hits": 243,
                        "window_left": 5,
                        "window_right": 5,
                        "scale": 10,
                        "m": 1047,
                        "critical": 19.635,
                        "hidden": 2,
                        "excluded": 0,
                    },
                    "columns": [
                        "rank",
                        "collocate",
                        "freq",
                        "freq_left",
                        "freq_right",
                        "range",
                        "freq_scaled",
                        "likelihood",
                        "effect",
                    ],
                },
                {
                    "method": "breakdown",
                    "scope": "立法会英文",
                    "params": {
                        "search": {"definition": {"query": "electric"}},
                        "by": "right1",
                        "min_freq": 1,
                        "min_range": 1,
                    },
                    "totals": {
                        "docs": 50,
                        "tokens": 51743,
                        "hits": 55,
                        "counted": 55,
                    },
                    "columns": ["rank", "item", "freq", "range", "per_million", "pct"],
                },
                {
                    "method": "keywords",
                    "scope": "环保署英文",
                    "reference": "BE06",
                    "params": {
                        "reference": {"wordlist": "be06", "name": "BE06"},
                        "likelihood": "ll4",
                        "threshold": "p05_bonf",
                        "effect": "dice",
                        "min_freq": 1,
                        "min_range": 1,
                    },
                    "totals": {
                        "target_tokens": 35401,
                        "ref_tokens": 1181501,
                        "m": 2324,
                        "critical": 18.081,
                    },
                    "columns": ["rank", "word", "likelihood", "effect"],
                },
            ],
        },
        "apa",
    )
    md, cites = out["markdown"], out["citations"]
    assert md.count(methods.WORD_RULE) == 1
    assert "n-gram 在文档内连续取，跨句、跨标点，不跨文档" in md
    assert "左 5、右 5 词窗口" in md and "S = 10 放大" in md and "Evert 2004" in md
    assert "四项式对数似然比" in md and "Dunning 1993" in md
    assert (
        "Bonferroni 校正" in md
        and "检验词型数 1,047" in md
        and "显著性临界值 19.635" in md
    )
    assert "上尾概率为 α/m 的临界值（即 1 − α/m 分位数）" in md
    assert "α / m 分位" not in md
    assert "MI = log₂(O₁₁ / E₁₁)" in md and "Church & Hanks 1990" in md
    assert "停用词表「虚词」，共 57 词，隐藏 4 项" in md
    assert "停用词表「代词」，共 2 词，隐藏 2 项" in md
    assert "沿用 AntConc（Anthony 2024）内置 BE06 的计数" in md and "Baker 2009" in md
    assert "truncated_at" not in md and "a b c" not in md
    assert any(c.startswith("Anthony, L. (2024). AntConc") for c in cites)
    assert any(
        c.startswith("Baker, P. (2009).") and "10.1075/ijcl.14.3.02bak" in c
        for c in cites
    )
    assert any(c.startswith("Evert, S. (2004).") for c in cites)


def test_language_names():
    names = [methods._language(v) for v in ("en", "cmn", "ko", "auto", None)]
    assert names == ["英语", "中文", "ko", "未指定", "未指定"]


def test_corpus_language_order():
    corpus = {
        "name": "平行",
        "language": "en",
        "documents": 2,
        "sentences": 4,
        "tokens": 12,
    }
    corpus["meta"] = {"languages": ["zh", "en"]}
    assert methods._corpus_lines(corpus) == [
        "- **平行**（语言 中文、英语）：2 篇文档，4 句，12 词"
    ]


def test_stat_totals_display_names():
    values = {
        "per_million": 214285.714,
        "target_language": "zh",
        "scope_aligned_sentences": 23,
        "language": "en",
        "lemma": "make",
        "lemma_a": "make",
        "lemma_b": "take",
        "group_by": "year",
    }
    assert methods._totals(values) == (
        "每百万词 214285.714；译文语言 中文；范围内有对齐的句数 23；语言 英语；"
        "词元 make；词元 A make；词元 B take；分组字段 年份"
    )
