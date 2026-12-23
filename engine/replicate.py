"""Reproduction instructions, result previews and corpus files (contracts/p13-2.md)."""

import io
import math
import re
from collections import Counter, defaultdict

from engine import antconc, query
from engine.methods import METHODS, local_time

VERSIONS = ["4.4.1", "4.4.2"]
ONLINE = "2006_BE06"
EMPTY_SCOPE = "当前范围没有文档，无法在 AntConc 中建库。"
TOOLS = {
    "frequency": "Word",
    "keywords": "Keyword",
    "ngrams": "N-Gram",
    "collocations": "Collocate",
    "distribution": "Plot",
    "search": "KWIC",
}
LIKELIHOOD = {"ll4": "Log-Likelihood (4-term)", "ll2": "Log-Likelihood (2-term)"}
EFFECT = {
    "dice": "Dice",
    "log_ratio": "LogRatio",
    "mi": "MI",
    "mi3": "MI3",
    "t": "T-Score",
    "z": "Z-Score",
    "logdice": "LogDice",
}
THRESHOLD = {"all": "All values"}
for digits, critical in (
    ("05", "3.84"),
    ("01", "6.63"),
    ("001", "10.83"),
    ("0001", "15.13"),
):
    THRESHOLD["p" + digits] = f"p<0.{digits} ({critical})"
    THRESHOLD[f"p{digits}_bonf"] = f"p<0.{digits} ({critical} with Bonferroni)"

COLUMNS = {
    "Word": ["Type", "Rank", "Freq", "Range"],
    "N-Gram": ["Type", "Rank", "Freq", "Range"],
    "Cluster": ["Cluster", "Rank", "Freq", "Range"],
    "Keyword": [
        "Type",
        "Rank",
        "Freq_Tar",
        "Freq_Ref",
        "Keyness (Likelihood)",
        "Keyness (Effect)",
    ],
    "Collocate": [
        "Collocate",
        "Rank",
        "FreqLR",
        "FreqL",
        "FreqR",
        "Likelihood",
        "Effect",
    ],
    "Plot": ["FilePath", "FileTokens", "Freq", "Dispersion"],
    "KWIC": ["File", "KPF", "Hit"],
}
STATUS = {
    "Word": ("Entries", "Total Freq"),
    "N-Gram": ("N-Gram Types", "N-Gram Tokens"),
    "Cluster": ("Cluster Types", "Cluster Tokens"),
    "Keyword": ("Keyword Types",),
    "Collocate": ("Collocate Types",),
    "Plot": ("Total Hits:", "Total Files With Hits:"),
    "KWIC": ("Total Hits:",),
}
ROLES = {"target": "Target", "reference": "Reference"}
PREPARE = {
    "segmented": "AntConc 不会给中文、日文分词。请下载平台本次使用的空格分词文本再建库，确保两边词界一致。",
    "conllu": "AntConc 不读取 CoNLL-U。请下载平台按词整理的文本（每句一行，词间空格）再建库。",
    "plain": "下载平台保存的文本再建库。",
}
BUILDER = "Corpus Builder (Files)"
LIBRARY = "Corpus Library"
GLOBAL = "Settings › Global Settings › "
TOOL_SETTINGS = "Settings › Tool Settings › "
EXPORT = "把表格上方的 Page Size 改为 All hits，再用 File › Save Current Tab Results…（Ctrl+S）保存为 .txt。"
PLOT_EXPORT = "在 Table view 下用 File › Save Current Tab Results… 保存为 .txt。"


def clean_name(name: str) -> str:
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f-\x9f]', "_", name)
    name = re.sub(r"\s+", " ", name)[:60].lstrip().rstrip(". ") or "文档"
    stem, dot, ext = name.partition(".")
    if re.fullmatch(r"CON|PRN|AUX|NUL|(?:COM|LPT)[1-9]", stem, re.IGNORECASE):
        name = stem + "_" + dot + ext
    return name[:60].rstrip(". ")


def document_filename(index: int, total: int, title: str) -> str:
    return f"{index:0{max(4, len(str(total)))}d}_{clean_name(title)}.txt"


def corpus_text(doc, source: str) -> str:
    if source == "text":
        return doc.text
    if source == "conllu":
        return "\n".join(" ".join(t.form for t in s.tokens) for s in doc.sentences)
    if source != "tokens":
        raise ValueError(source)
    pieces, start, end = [], 0, None
    for sentence in doc.sentences:
        for t in sentence.tokens:
            if end == t.start:
                pieces.append(doc.text[start:end])
                start = end
            end = t.end
    return " ".join([*pieces, doc.text[start:]])


def rewrite(text: str) -> str:
    """Only called for reproducible word queries, with quotes around individual words."""
    return re.sub(r"\s*\|\s*", "|", " ".join(text.replace('"', "").split()))


def unsupported(method, p, *, builtin=False):
    """First applicable reason in §3. Search references carry the resolved no_cross."""
    if method not in (*TOOLS, "breakdown"):
        return f"AntConc 4.4 没有{METHODS[method]}，无法在 AntConc 中复现。"
    by = p.get("by")
    if method == "distribution" and by != "document":
        label = "文档位置" if by == "position" else "字段"
        return f"按{label}的分布在 AntConc 中没有对应工具，无法复现。"
    if method == "breakdown" and by not in ("word", "left1", "right1"):
        label = {"lemma": "词元", "pos": "词性"}.get(by, "字段")
        return f"按{label}分解在 AntConc 中没有对应工具，无法复现。"
    if builtin:
        return "内置语料不提供文本下载，无法在 AntConc 中建同样的库。"
    d = p.get("search", p).get("definition", {})
    if any(
        (side or {}).get("position")
        for side in (
            d.get("scope"),
            p.get("scope"),
            p.get("target"),
            p.get("reference"),
        )
    ):
        return "文档位置在 AntConc 中没有对应设置，无法复现。"
    text = d.get("query", "")
    if text:
        ast = query.parse(text, "mixed")
        sequences = [ast.anchor, *(c.query for c in ast.conditions)]
        if any(
            a.pos or a.attrs or a.span
            for s in sequences
            for slot in s.slots
            for a in slot
        ):
            return "查询式中的词性、词元或标注条件在 AntConc 中没有对应写法，无法复现。"
        if any(isinstance(i, query.Gap) for s in sequences for i in s.items):
            return "间隔写法 $N 在 AntConc 中没有对应写法，无法复现。"
        if ast.conditions:
            return "同句含、同句不含在 AntConc 中没有对应设置，无法复现。"
    if d.get("collocate"):
        return "左右窗口筛选暂不支持在 AntConc 中复现。"
    if d.get("aligned"):
        return "译文条件在 AntConc 中没有对应设置，无法复现。"
    if d.get("script_variants"):
        return "简繁通查在 AntConc 中没有对应设置，无法复现。"
    if d.get("match") == "substring":
        return "按字符匹配暂不支持在 AntConc 中复现。"
    if d.get("no_cross"):
        return "不跨句、不跨标点在 AntConc 中没有对应设置，无法复现。"
    if method == "search" and p.get("sort") == "random":
        return "随机排序在 AntConc 中没有对应设置，无法复现。"
    if method == "search" and p.get("sample"):
        return "抽样的结果在 AntConc 中抽不到同样的行，无法复现。"
    if (
        method in ("search", "breakdown", "distribution")
        and text
        and len(ast.anchor.slots) > 10
    ):
        return "查询式超过 10 个词，暂不支持在 AntConc 中复现。"
    if method == "search":
        if d.get("case_sensitive"):
            return "区分大小写的检索暂不支持在 AntConc 中复现。"
        if p.get("sort") == "position":
            return "按出处排序暂不支持在 AntConc 中复现。"
        if p.get("sort") == "left3":
            return "按左 3 词排序暂不支持在 AntConc 中复现。"
        if p.get("sort_mode") == "alpha":
            return "按字母排序暂不支持在 AntConc 中复现。"
        return None
    if (
        p.get("unit", "word") != "word"
        or p.get("pos")
        or (method == "frequency" and p.get("layers"))
        or any(p.get("pos_pattern") or ())
    ):
        return "按词元、词性或标注统计在 AntConc 中没有对应设置，无法复现。"
    if method in ("frequency", "ngrams", "keywords") and p.get("case_sensitive"):
        return "区分大小写的词表暂不支持在 AntConc 中复现。"
    if method in ("collocations", "breakdown", "distribution") and d.get(
        "case_sensitive"
    ):
        return "区分大小写的搭配、分解与分布暂不支持在 AntConc 中复现。"
    if p.get("dispersion"):
        return "离散度在 AntConc 的 Word 中没有对应设置，无法复现。"
    if p.get("contains"):
        return '"包含词"暂不支持在 AntConc 中复现。'
    if p.get("items"):
        return "指定词在 AntConc 中没有对应设置，无法复现。"
    effect = p.get("effect")
    if effect in ("pct_diff", "odds_ratio"):
        label = "%DIFF" if effect == "pct_diff" else "Odds Ratio"
        return f"效应量 {label} 在 AntConc 中没有对应设置，无法复现。"
    if effect in ("delta_p_node", "delta_p_coll"):
        return "效应量 ΔP 在 AntConc 中没有对应设置，无法复现。"
    if p.get("window_left") == 0 or p.get("window_right") == 0:
        return "单侧窗口暂不支持在 AntConc 中复现。"
    if by in ("left1", "right1") and re.search(r"[?*|]", text):
        return '带通配符或"|"的查询按邻词分解时，AntConc 按整个短语分行，无法复现。'
    if method == "ngrams" and p.get("stoplist"):
        return "带停用词表的 n-gram 暂不支持在 AntConc 中复现。"
    if method == "keywords" and p.get("min_freq", 1) > 1:
        return "关键词的最低频次暂不支持在 AntConc 中复现。"
    return None


def _values(area, *rows):
    return [
        {"area": area, "control": c, "label": label, "value": str(v)}
        for c, label, v in rows
    ]


def _build(c):
    if c["get"] == "online":
        return _values(
            LIBRARY,
            ("Show online corpora", "显示在线语料库", "勾选"),
            (f"{ONLINE} · Download from cloud", "下载", "点击"),
            ("Ref", "设为参照", "点击"),
        )
    name = c["name"]
    role = ROLES[c["role"]]
    area = f"{BUILDER} · {role}"
    return [
        *_values(
            area,
            ("库名", "库名", name),
            (
                "Add Directory",
                "添加文件夹",
                f"解压出的「{name}」文件夹（{c['files']} 个 .txt）",
            ),
            ("Indexer", "索引方式", "simple_word_indexer"),
            ("File Encoding", "编码", "UTF-8"),
        ),
        *_values(
            f"{area} › Show Token Definition Settings",
            ("Character Classes", "按字符类", "选中，只勾 Letters，点 Apply"),
        ),
        *_values(
            area,
            (
                "Ignore header / Ignore footer / Ignore non-embedded tags / Ignore embedded tags",
                "忽略头、尾、标签",
                "都不勾",
            ),
            ("One text per file", "每个文件一篇", "选中"),
            ("Create", "创建", f"点击，完成对话框中选 {role}"),
        ),
    ]


def _settings(tool, p, text):
    stop = (
        "先清空原有的词，再粘贴词表或拖入复现包里的「停用词表.txt」，然后启用"
        if p.get("stoplist")
        else "不启用"
    )
    values = _values(
        GLOBAL + "Stoplist/Allowlist",
        ("Hide punctuation", "隐藏标点", "勾选"),
        ("Stoplist 一组的勾选框", "停用词表", stop),
        ("Allowlist", "保留词表", "不启用"),
    )
    values += _values(
        GLOBAL + "Statistics",
        ("Normalized frequency multiplier", "标准化倍数", 1000000),
        ("Floating-point precision", "小数位数", 3),
    )
    if tool == "Keyword":
        values += _values(tool, ("Source", "来源", "Word"))
    values += _values(tool, ("Search Query", "检索框", text or "空"))
    if tool in ("Plot", "KWIC"):
        # Full Regex forces Regex on and disables Words.
        values += _values(tool, ("Full Regex", "全文正则", "不勾"))
    if tool in ("Word", "Cluster", "Collocate", "Plot", "KWIC") or (
        tool == "N-Gram" and text
    ):
        values += _values(tool, ("Words", "整词", "勾"), ("Case", "区分大小写", "不勾"))
    elif tool == "N-Gram":
        values += _values(tool, ("Case", "区分大小写", "不勾"))
    values += _values(
        tool,
        ("Regex", "正则", "不勾"),
        ("Adv Search", "高级检索", "不勾"),
        ("AI Search", "AI 检索", "不勾"),
    )
    if tool == "KWIC":
        return (
            values
            + _values(
                tool,
                ("Results Set", "结果集", "All hits"),
                ("Context Size", "语境词数", 10),
                ("Sort Options", "排序预设", "Sort to right（Sort 1–3 为 1R、2R、3R）"),
                (
                    "Order by freq / Order by value",
                    "按模式频次 / 按值",
                    "选 Order by freq",
                ),
                ("Group KPF singletons", "合并单例", "不勾"),
                ("Fold KPF groups", "折叠分组", "不勾"),
            )
            + _values(
                TOOL_SETTINGS + "KWIC Settings（Display Options）",
                ("Hide file names in display", "隐藏文件名", "不勾"),
                ("Hide search term in display", "隐藏检索词", "不勾"),
            )
        )
    if tool == "N-Gram":
        values += _values(
            tool,
            ("N-Gram Size", "n", p.get("n", len(text.split()))),
            ("Open Slots", "空槽", 0),
        )
    if tool == "Cluster":
        position = "On Left" if p["by"] == "right1" else "On Right"
        values += _values(
            tool,
            ("Cluster Size", "词数", len(text.split()) + 1),
            ("Search Term Position", "检索词位置", position),
        )
    if tool == "Collocate":
        values += _values(
            tool,
            ("Window Span From", "左窗口", f"{p['window_left']}L"),
            ("To", "右窗口", f"{p['window_right']}R"),
        )
    if tool == "Plot":
        values += _values(tool, ("Overlay", "叠加", "不勾"))
    else:
        values += _values(
            tool,
            ("Min. Freq", "最低频次", p["min_freq"]),
            ("Min. Range", "最低文档数", p["min_range"]),
        )
    order = {
        "Keyword": "Likelihood",
        "Collocate": "Likelihood",
        "Plot": "Dispersion",
    }.get(tool, "Frequency")
    values += _values(
        tool, ("Sort by", "排序", order), ("Invert Order", "倒序", "不勾")
    )
    area = TOOL_SETTINGS + ("Keyword List" if tool == "Keyword" else tool) + " Settings"
    if tool in ("Keyword", "Collocate"):
        values += _values(
            area,
            ("Likelihood Measure", "似然公式", LIKELIHOOD[p["likelihood"]]),
            ("Likelihood Measure", "显著性", THRESHOLD[p["threshold"]]),
            ("Effect Size Measure", "效应量", EFFECT[p["effect"]]),
            ("Effect Size Measure", "效应量门槛", "All values"),
        )
        if tool == "Keyword":
            values += _values(
                area,
                (
                    "Show negative keywords",
                    "显示负关键词",
                    "勾" if p["show_negative"] else "不勾",
                ),
            )
    if tool in ("Cluster", "N-Gram"):
        kind = "ngrams" if tool == "N-Gram" else "clusters"
        values += _values(
            area,
            (
                f"Only include {kind} with whitespace separators",
                f"只计空格分隔的 {tool}",
                "不勾",
            ),
        )
    if tool == "Plot":
        values += _values(
            area,
            ("View Style", "显示方式", "Table view"),
            ("Dispersion measure", "离散度", "Juilland's D"),
            ("Dispersion bin size", "分段数", 10),
            ("Show files with no hits", "显示无命中的文件", "不勾"),
        )
    return values


def _step(key, title, lines, values=None):
    return {"id": key, "title": title, "lines": lines, "values": values or []}


def steps(corpora, tool, settings):
    prepare, build = [], []
    for c in corpora:
        if c["get"] == "online":
            prepare.append(
                f"参照 BE06 不用下载，在 AntConc 中从在线语料库取 {ONLINE}（下一步）。"
            )
        else:
            role = "目标" if c["role"] == "target" else "参照"
            prepare.append(f"{role}「{c['name']}」：{PREPARE[c['text']]}")
        build.extend(_build(c))
    run = ["点 Start。"]
    if tool == "KWIC":
        run.append("AntConc 的 KPF 显示为“总分: 行数”时，只比冒号前的总分。")
    return [
        _step("corpus", "准备语料文件", prepare),
        _step(
            "build",
            "建库与载入",
            [
                f"打开 File › Open Corpus Manager… › {BUILDER}，库名不要与已有的库重名。",
                f"库中已有用同一个 ZIP 建的库时，在 {LIBRARY} 中选中后点 Tar（参照点 Ref）。载入后面板的 Files、Tokens 与第四步不同就删掉重建。",
            ],
            build,
        ),
        _step("settings", "选工具与设置", [f"选择 {tool}。"], settings),
        _step("run", "运行并核对数字", run),
        _step("export", "导出全部行", [PLOT_EXPORT if tool == "Plot" else EXPORT]),
    ]


def decimal(value):
    text = f"{value:.3f}"
    return "0.000" if text == "-0.000" else text


def preview_row(tool, p, text, row, filenames):
    v = row["values"]
    if tool == "Plot":
        cells = [
            filenames[row["key"]],
            v["tokens"],
            v["hits"],
            decimal(v["dispersion"]),
        ]
    elif tool == "Keyword":
        cells = [
            v["word"].lower(),
            v["rank"],
            v["target_freq"],
            v["ref_freq"],
            decimal(v["likelihood"]),
            decimal(v["effect"]),
        ]
    elif tool == "Collocate":
        cells = [
            v["collocate"].lower(),
            v["rank"],
            v["freq"],
            v["freq_left"],
            v["freq_right"],
            decimal(v["likelihood"]),
            decimal(v["effect"]),
        ]
    else:
        item = v["ngram"] if "ngram" in v else v["item"]
        if tool == "Cluster":
            item = f"{text} {item}" if p["by"] == "right1" else f"{item} {text}"
        cells = [item.lower(), v["rank"], v["freq"], v["range"]]
    return list(map(str, cells))


def _status(method, tool, p, totals):
    if p.get("stoplist"):
        return []
    if tool == "Plot":
        counts = [totals["hits"], totals["documents_hit"]]
    else:
        counts = [totals["rows_total"]]
        if len(STATUS[tool]) > 1 and p["min_freq"] == p["min_range"] == 1:
            key = {
                "frequency": "tokens",
                "ngrams": "ngram_tokens",
                "breakdown": "counted",
            }[method]
            counts.append(totals[key])
    return [{"label": label, "value": str(n)} for label, n in zip(STATUS[tool], counts)]


def recipe_text(recipe):
    source = recipe["source"]
    lines = [
        f"在 AntConc 中复现：{source['name']}",
        f"平台结果计算于 {local_time(source['created_at'])} · 适用 AntConc {' / '.join(VERSIONS)}",
    ]
    for i, step in enumerate(recipe["steps"], 1):
        lines.extend(["", f"{i}. {step['title']}", *step["lines"]])
        for v in step["values"]:
            label = f"（{v['label']}）" if v["control"] != v["label"] else ""
            lines.append(f"{v['area']} · {v['control']}{label}：{v['value']}")
        if step["id"] == "run":
            expect = recipe["expect"]
            for panel in expect["panel"]:
                lines.append(
                    f"{ROLES[panel['role']]} Corpus\tFiles\t{panel['files']}\tTokens\t{panel['tokens']}"
                )
            lines.extend(f"{s['label']}\t{s['value']}" for s in expect["status"])
            lines.extend("\t".join(r) for r in [expect["columns"], *expect["rows"]])
    return "\r\n".join(lines) + "\r\n"


def recipe_base(source, method, p, reason):
    stoplist = p.get("stoplist")
    return {
        "version": 1,
        "source": source,
        "method": method,
        "tool": None,
        "antconc_versions": VERSIONS,
        "supported": not reason,
        "reason": reason,
        "checkable": not reason,
        "check_reason": reason,
        "corpora": [],
        "steps": [],
        "expect": None,
        "text": None,
        "stoplist": {"name": stoplist["name"], "words": stoplist["words"]}
        if stoplist
        else None,
    }


def kwic_context(words, start, size):
    """Word offsets within one document, shared with the comparison in §8.3."""
    end = start + size
    return (
        words[max(0, start - 10) : start],
        words[start:end],
        words[end : end + max(0, 10 - size)],
    )


def search_recipe(source, query_text, corpus, total, rows):
    tool = TOOLS["search"]
    recipe = recipe_base(source, "search", {}, None)
    recipe.update(
        tool=tool,
        corpora=[corpus],
        steps=steps([corpus], tool, _settings(tool, {}, rewrite(query_text))),
        expect={
            "panel": [{k: corpus[k] for k in ("role", "files", "tokens")}],
            "status": [{"label": STATUS[tool][0], "value": str(total)}],
            "columns": COLUMNS[tool],
            "rows": rows,
        },
    )
    if total > 200_000:
        recipe.update(checkable=False, check_reason="命中超过 200,000 条，不能核对")
    recipe["text"] = recipe_text(recipe)
    return recipe


def check_reason(method, p):
    if method == "breakdown" and p["by"] in ("left1", "right1"):
        return "暂不支持核对 Cluster 导出。"
    return None


def stat_recipe(source, method, p, corpora, totals, rows, filenames):
    recipe = recipe_base(source, method, p, None)
    if reason := check_reason(method, p):
        recipe.update(checkable=False, check_reason=reason)
    text = rewrite(p.get("search", {}).get("definition", {}).get("query", ""))
    if method == "breakdown":
        tool = (
            "Cluster"
            if p["by"] != "word"
            else ("Word" if len(text.split()) == 1 else "N-Gram")
        )
    else:
        tool = TOOLS[method]
    recipe.update(
        tool=tool,
        corpora=corpora,
        steps=steps(corpora, tool, _settings(tool, p, text)),
        expect={
            "panel": [{k: c[k] for k in ("role", "files", "tokens")} for c in corpora],
            "status": _status(method, tool, p, totals),
            "columns": COLUMNS[tool],
            "rows": [preview_row(tool, p, text, r, filenames) for r in rows[:3]],
        },
    )
    recipe["text"] = recipe_text(recipe)
    return recipe


# Upload columns and their sources in stored result rows (§8.1–8.3).
FREQUENCIES = {
    "Rank": "rank",
    "Freq": "freq",
    "Range": "range",
    "NormFreq": "per_million",
    "NormRange": "norm_range",
}
LL = "Keyness (Likelihood)"
FIELDS = {
    "Word": {"Type": "item", **FREQUENCIES},
    "N-Gram": {"Type": "ngram", **FREQUENCIES},
    "Keyword": {
        "Type": "word",
        "Rank": "rank",
        "Freq_Tar": "target_freq",
        "Freq_Ref": "ref_freq",
        "Range_Tar": "target_range",
        "Range_Ref": "ref_range",
        "NormFreq_Tar": "target_pm",
        "NormFreq_Ref": "ref_pm",
        "NormRange_Tar": "target_norm_range",
        "NormRange_Ref": "ref_norm_range",
        LL: "likelihood",
        "Keyness (Effect)": "effect",
    },
    "Collocate": {
        "Collocate": "collocate",
        "Rank": "rank",
        "Freq(Scaled)": "freq_scaled",
        "FreqLR": "freq",
        "FreqL": "freq_left",
        "FreqR": "freq_right",
        "Range": "range",
        "Likelihood": "likelihood",
        "Effect": "effect",
    },
    "Plot": {
        "FilePath": "document",
        "FileTokens": "tokens",
        "Freq": "hits",
        "NormFreq": "per_million",
        "Dispersion": "dispersion",
    },
    "Cluster": {"Cluster": "item", "Rank": "rank", "Freq": "freq", "Range": "range"},
}
REQUIRED = {tool: set(fields) for tool, fields in FIELDS.items()}
REQUIRED["Word"].add("Headword")
REQUIRED["KWIC"] = {"File", "Left Context", "Hit", "Right Context"}
EXCLUSIVE = {
    "Keyword": "Freq_Tar",
    "Word": "Headword",
    "Collocate": "FreqLR",
    "Plot": "FilePath",
    "KWIC": "Hit",
    "Cluster": "Cluster",
}
INTEGERS = {
    "Rank",
    "FileTokens",
    "Range",
    "Range_Tar",
    "Range_Ref",
    "Freq",
    "Freq_Tar",
    "Freq_Ref",
    "Freq(Scaled)",
    "FreqLR",
    "FreqL",
    "FreqR",
}
UNRECOGNIZED = (
    "无法识别：请上传 AntConc 用 File › Save Current Tab Results 保存的 .txt 文件"
)
TOLERANCE = 0.0005 + 1e-9


class CheckError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def identify_tool(header):
    names = set(header)
    markers = {tool for tool, name in EXCLUSIVE.items() if name in names}
    # Keyword also exports POS and Headword. A full Word header is still ambiguous.
    if "Keyword" in markers and not REQUIRED["Word"] <= names:
        markers.discard("Word")
    candidates = [
        tool
        for tool, needed in REQUIRED.items()
        if needed <= names and markers <= {tool}
    ]
    if len(names) != len(header) or len(candidates) != 1:
        raise CheckError("CHECK_UNRECOGNIZED", UNRECOGNIZED)
    return candidates[0]


def _cell(name, value):
    if name in INTEGERS:
        if not re.fullmatch(r"[+-]?[0-9]+", value.strip()):
            raise ValueError
        return int(value)
    if name == "KPF":
        if not value.strip():
            return None
        match = re.match(r"\s*(\d+)", value)
        if not match:
            raise ValueError
        return int(match[1])
    if name.startswith("Norm") or name in {
        LL,
        "Keyness (Effect)",
        "Likelihood",
        "Effect",
        "Dispersion",
    }:
        try:
            number = float(value)
            if math.isfinite(number):
                return number
        except ValueError:
            pass
    return value


def parse_upload(raw, expected, target_name):
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise CheckError(
            "CHECK_ENCODING",
            "文件不是 UTF-8 文本，请用 AntConc 的 File › Save Current Tab Results 重新导出",
        ) from None
    if not text.strip():
        raise CheckError("CHECK_EMPTY", "文件为空")
    stream = io.StringIO(text)
    header = stream.readline().rstrip("\r\n").split("\t")
    tool = identify_tool(header)
    if tool != expected:
        raise CheckError(
            "CHECK_TOOL_MISMATCH",
            f"上传的是 {tool} 结果，当前核对对象是{target_name}结果",
        )
    keep = REQUIRED[tool] | (
        {"KPF"} if tool == "KWIC" else {"Row"} if tool == "Plot" else set()
    )
    columns = [(i, k) for i, k in enumerate(header) if k in keep]
    seen = set()
    for line, content in enumerate(stream, 2):
        cells = content.rstrip("\r\n").split("\t")
        try:
            if len(cells) != len(header):
                raise ValueError
            values = {k: _cell(k, cells[i]) for i, k in columns}
        except ValueError:
            raise CheckError("CHECK_PARSE", f"第 {line} 行无法解析") from None
        if tool not in {"KWIC", "Plot"}:
            item = values[next(iter(FIELDS[tool]))]
            key = item.lower()
            if key in seen:
                raise CheckError("CHECK_DUPLICATE", f"文件中有重复的词：{item}")
            seen.add(key)
        yield line, values


def comparison_fields(tool, method):
    if method == "breakdown":
        return {"Type": "item", "Rank": "rank", "Freq": "freq", "Range": "range"}
    return FIELDS[tool]


def file_lookup(documents):
    """documents is {generated filename: original title}, including files without hits."""
    titles = {}
    for name, title in documents.items():
        key = title.casefold()
        titles[key] = None if key in titles else name

    def resolve(path):
        base = path.replace("\\", "/").rsplit("/", 1)[-1]
        if base in documents:
            return base
        return titles.get(base.rsplit(".", 1)[0].casefold())

    return resolve


def _same(a, b):
    if isinstance(a, (int, float)) and isinstance(b, float):
        return abs(a - b) <= TOLERANCE
    return a == b


def _row(status, key, a, p, line, *, diff=None, cause=None):
    return {
        "status": status,
        "cause": cause,
        "key": key,
        "antconc": a,
        "platform": p,
        "diff": diff or {},
        "line": line,
    }


def _other_likelihood(tool, p, totals, other):
    if tool == "Keyword":
        return antconc.log_likelihood(
            p["Freq_Tar"],
            p["Freq_Ref"],
            totals["target_tokens"],
            totals["ref_tokens"],
            other,
        )
    freq = p["FreqLR"]
    r1 = totals["r1"]
    return antconc.log_likelihood(
        freq,
        p["Freq(Scaled)"] - freq,
        r1,
        totals["tokens"] * totals["scale"] - r1,
        other,
    )


def _boundary(tool, a, cut):
    if "freq" in cut:
        value, limit = a["Freq"], cut["freq"]
    else:
        value, limit = a[LL if tool == "Keyword" else "Likelihood"], cut["likelihood"]
        if not isinstance(value, (int, float)):
            return "undecided"
        if tool == "Collocate":
            value = round(value, 3)
        if abs(value - limit) <= TOLERANCE:
            return "undecided"
    if value == limit:
        return "undecided"
    return "skip" if value < limit else "antconc_only"


def _below_limits(a, params, totals):
    freq = a.get("Freq_Tar", a.get("FreqLR", a.get("Freq")))
    docs = a.get("Range_Tar", a.get("Range"))
    ll = a.get(LL, a.get("Likelihood"))
    return (
        freq < params.get("min_freq", 1)
        or docs < params.get("min_range", 1)
        or (
            isinstance(ll, (int, float))
            and totals.get("critical") is not None
            and ll < totals["critical"]
        )
    )


def _summarize(
    rows,
    uploaded,
    visible,
    text,
    *,
    kwic=False,
    stop=None,
    truncated=None,
    unmapped=0,
    other=None,
    case_only=0,
):
    counts = Counter(row["status"] for row in rows)
    page_only = bool(
        uploaded
        and not (truncated and truncated["not_compared"])
        and uploaded < visible
        and all(r["platform"] is not None for r in rows if r["antconc"] is not None)
    )
    causes = Counter()
    for row in rows:
        status = row["status"]
        if status == "same":
            continue
        if not row["cause"]:
            if page_only and status == "platform_only":
                row["cause"] = "page_only"
            elif status in {"antconc_only", "platform_only"} and text in {
                "conllu",
                "segmented",
            }:
                row["cause"] = "segmentation"
            elif status in {"kpf", "order"}:
                row["cause"] = "sort"
            else:
                row["cause"] = "unknown"
        causes[row["cause"]] += 1
    details = []
    for code, n in causes.most_common():
        detail = {"code": code, "rows": n, "conclusive": code == "likelihood_formula"}
        if code.startswith("likelihood_formula"):
            detail["other"] = other
        details.append(detail)
    kinds = {k: counts[k] for k in ("kpf", "context", "order")} if kwic else None
    return {
        "antconc_rows": uploaded,
        "platform_rows": visible,
        "same": counts["same"],
        "case_only": case_only,
        "diff": counts["diff"] + sum((kinds or {}).values()),
        "antconc_only": counts["antconc_only"],
        "platform_only": counts["platform_only"],
        "undecided": counts["undecided"],
        "kwic": kinds,
        "range": {"stoplist": stop, "truncated": truncated, "unmapped_files": unmapped},
        "causes": details,
    }


def compare_stat(
    tool, method, params, totals, platform, uploaded, *, documents=None, text="plain"
):
    """Match visible rows before using the stored cutoff to classify the unmatched tail."""
    fields = comparison_fields(tool, method)
    identifier = next(iter(fields))
    resolve = file_lookup(documents or {})
    visible, hidden = {}, set()
    ranks = defaultdict(set)
    rank_key = (
        LL if tool == "Keyword" else "Likelihood" if tool == "Collocate" else "Freq"
    )

    def group(values):
        value = values[rank_key]
        return round(value, 3) if tool == "Collocate" else value

    kept = 0
    for raw in platform:
        kept += 1
        values = {label: raw["values"][field] for label, field in fields.items()}
        if tool == "Plot":
            key = raw["file"]
            values[identifier] = key
        else:
            key = values[identifier].lower()
            if raw.get("hidden"):
                hidden.add(key)
                continue
            ranks[group(values)].add(values["Rank"])
        visible[key] = values
    n = len(visible)
    stop = params.get("stoplist")
    stopwords = set(stop["words"]) if stop else set()
    cut = totals.get("truncated_at") if totals.get("truncated") else None
    truncated = {"kept": kept, "not_compared": 0, "boundary": 0} if cut else None
    other = (
        "ll2"
        if totals.get("likelihood", params.get("likelihood", "ll4")) == "ll4"
        else "ll4"
    )
    different = False
    evidence = []
    distinguishable = case_only = unmapped = received = 0
    rows = []
    for line, a in uploaded:
        received += 1
        name = a[identifier]
        key = resolve(name) if tool == "Plot" else name.lower()
        label = documents[key] if tool == "Plot" and key else name
        p = visible.pop(key, None)
        if key is None:
            unmapped += 1
            rows.append(_row("undecided", name, a, None, line))
            continue
        if p is None:
            hide = key in hidden or (
                cut
                and stopwords
                and (
                    antconc._has_stop_word(key, stopwords)
                    if tool == "N-Gram"
                    else key in stopwords
                )
            )
            cause = "stoplist" if hide else None
            rows.append(_row("antconc_only", label, a, None, line, cause=cause))
            continue
        diffs, changed = {}, set()
        for column in fields:
            if column == identifier or _same(a[column], p[column]):
                continue
            if column == "Rank" and a[column] in ranks[group(p)]:
                continue
            changed.add(column)
            if isinstance(a[column], (int, float)) and isinstance(
                p[column], (int, float)
            ):
                diffs[column] = p[column] - a[column]
        row = _row("diff" if changed else "same", label, a, p, line, diff=diffs)
        rows.append(row)
        if not changed and tool != "Plot" and name != p[identifier]:
            case_only += 1
        freq_changed = any(k.startswith("Freq") for k in changed)
        different |= freq_changed or bool(changed & {LL, "Likelihood"})
        if tool in ("Keyword", "Collocate") and not freq_changed:
            ll = LL if tool == "Keyword" else "Likelihood"
            alt = _other_likelihood(tool, p, totals, other)
            if not _same(alt, p[ll]):
                distinguishable += 1
                if ll in changed and _same(a[ll], alt):
                    evidence.append(row)

    for row in evidence:
        row["cause"] = (
            "likelihood_formula"
            if len(evidence) == distinguishable
            else "likelihood_formula_partial"
        )
    for row in rows:
        if row["status"] != "antconc_only" or row["cause"] or tool == "Plot":
            continue
        a = row["antconc"]
        if cut:
            status = "undecided" if different else _boundary(tool, a, cut)
            row["status"] = status
            if status == "skip":
                truncated["not_compared"] += 1
            if status == "undecided" and not different:
                truncated["boundary"] += 1
        if row["status"] == "antconc_only" and _below_limits(a, params, totals):
            row["cause"] = "thresholds"
    rows = [r for r in rows if r["status"] != "skip"]
    for key, p in visible.items():
        label = documents[key] if tool == "Plot" else p[identifier]
        rows.append(_row("platform_only", label, None, p, None))
    summary = _summarize(
        rows,
        received,
        n,
        text,
        stop={"name": stop["name"], "hidden": totals.get("hidden", 0)}
        if stop
        else None,
        truncated=truncated,
        unmapped=unmapped,
        other=other,
        case_only=case_only,
    )
    return rows, summary


def _kwic_key(row, filename, case_sensitive, *, stored=False):
    def words(field):
        if stored:
            # Platform values have already been joined at document_words boundaries.
            return (
                row[field] if case_sensitive and field == "Hit" else row[field].lower()
            )
        values = antconc.words(row[field])
        if field == "Hit" and case_sensitive:
            return " ".join(values)
        return " ".join(w.lower() for w in values)

    return filename, words("Hit"), words("Left Context"), words("Right Context")


def compare_kwic(
    platform,
    uploaded,
    documents,
    *,
    text="plain",
    case_sensitive=False,
    sort="right3",
    sort_mode="freq",
):
    """Pair exact hits as multisets first. Only a unique remainder can diagnose context."""
    resolve = file_lookup(documents)
    use_kpf = sort in {"left3", "right3"} and sort_mode == "freq"
    by_score = defaultdict(list)
    keys = [_kwic_key(p, p["File"], case_sensitive, stored=True) for p in platform]
    if use_kpf:
        for i in reversed(range(len(keys))):
            by_score[keys[i], platform[i].get("KPF")].append(i)
    rows, pending, paired = [], [], {}
    used = set()
    unmapped = 0

    def pair(index, i, *, context_changed=False):
        paired[index] = i
        used.add(i)
        row, p = rows[index], platform[i]
        row["platform"] = p
        a = row["antconc"]
        if context_changed:
            row["status"] = "context"
        elif (
            use_kpf
            and a.get("KPF") is not None
            and p.get("KPF") is not None
            and a["KPF"] != p["KPF"]
        ):
            row["status"] = "kpf"
            row["diff"] = {"KPF": p["KPF"] - a["KPF"]}
        else:
            row["status"] = "same"

    for index, (line, a) in enumerate(uploaded):
        filename = resolve(a["File"])
        rows.append(
            _row("undecided", documents.get(filename, a["File"]), a, None, line)
        )
        if filename is None:
            unmapped += 1
            continue
        key = _kwic_key(a, filename, case_sensitive)
        exact = by_score.get((key, a.get("KPF"))) if use_kpf else None
        if exact:
            pair(index, exact.pop())
        else:
            pending.append((index, key))
    del by_score
    by_context = defaultdict(list)
    for i in reversed(range(len(keys))):
        if i not in used:
            by_context[keys[i]].append(i)
    left = defaultdict(list)
    right = defaultdict(list)
    for index, key in pending:
        candidates = by_context.get(key)
        if candidates:
            pair(index, candidates.pop())
        else:
            left[key[:2]].append(index)
    del by_context, pending
    for i, key in enumerate(keys):
        if i not in used:
            right[key[:2]].append(i)
    for key, indices in left.items():
        candidates = right.get(key)
        if not candidates:
            for index in indices:
                rows[index]["status"] = "antconc_only"
        elif len(indices) == len(candidates) == 1:
            pair(indices[0], candidates[0], context_changed=True)

    def order_key(i):
        _, hit, before, after = keys[i]
        return (
            tuple(reversed(before.split()[-3:]))
            if sort == "left3"
            else tuple((*hit.lower().split()[1:], *after.split())[:3])
        )

    previous = {}
    for index, row in enumerate(rows):
        if index not in paired:
            continue
        i = paired[index]
        group = keys[i][0] if sort == "position" else None
        last = previous.get(group)
        if (
            last is not None
            and i < last
            and row["status"] == "same"
            and (sort == "position" or order_key(i) != order_key(last))
        ):
            row["status"] = "order"
        previous[group] = i
    received = len(rows)
    for i, p in enumerate(platform):
        if i not in used:
            status = "undecided" if keys[i][:2] in left else "platform_only"
            rows.append(_row(status, documents[p["File"]], None, p, None))
    return rows, _summarize(
        rows, received, len(platform), text, kwic=True, unmapped=unmapped
    )
