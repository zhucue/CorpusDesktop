/**
 * Help page content (contracts/p11.md §三 1), kept with the code. Sources: contracts/p15-c.md 5.3 (查询语法, 计数规则),
 * doc/platform-redesign.md 语料导入 / 统计 / 权限. Metric formulas and references are not copied here:
 * GET /help/metrics serves them from engine/methods.py (the method appendix table); this file only groups
 * the metric keys by method.
 */
import type { StatMethod } from "../../api";

export interface HelpSection {
  id: string;
  title: string;
}

export const SECTIONS: HelpSection[] = [
  { id: "query", title: "查询语法" },
  { id: "counting", title: "计数规则" },
  { id: "word", title: "一词概览" },
  { id: "import", title: "导入格式" },
  { id: "annotate", title: "标注" },
  { id: "export", title: "标注导出" },
  { id: "metrics", title: "统计指标" },
  { id: "roles", title: "角色与权限" },
  { id: "privacy", title: "数据与隐私" },
  { id: "errors", title: "常见错误" },
];

/** An example query: copied, or searched in the built-in corpus of its language. One without a language needs labels
 *  that no built-in corpus has, and is only copied. */
export interface QueryExample {
  q: string;
  lang?: "zh" | "en";
  match?: "substring";
}
const zh = (q: string): QueryExample => ({ q, lang: "zh" });
const en = (q: string): QueryExample => ({ q, lang: "en" });

export interface QueryRow {
  examples: QueryExample[];
  /** Text between backticks is shown as written in a query, here and below. */
  meaning: string;
  /** What the corpus needs for the example to match. */
  needs?: string;
}

export const QUERY_ROWS: QueryRow[] = [
  { examples: [zh("语言"), en("language")], meaning: "一个词，不分大小写" },
  { examples: [zh("语言/n"), zh("研究/vn"), zh("/v")], meaning: "词加词性；`/v` 为任意动词" },
  { examples: [zh('/"v"'), zh('{pos="v"}')], meaning: "加引号只查 `v` 这一个标签，不含 `vn`、`vd` 等细类" },
  { examples: [zh("自己 的 语言"), en("go to")], meaning: "相邻的词，用空格隔开" },
  { examples: [zh("语言 $3 文化"), zh("语言 $2-5 文化")], meaning: "中间最多隔 3 个词；隔 2 到 5 个词" },
  { examples: [zh("语言|文化")], meaning: "或" },
  { examples: [zh("语言 +文化"), zh("语言 -文化"), zh("需要/v +工作")], meaning: "同句有、没有另一个词；数的是前面的词" },
  { examples: [en('"the"')], meaning: "与 `the` 相同，不分大小写；打开简繁通查时，引号内的词不转换" },
  { examples: [en("the *"), en("wom?n"), zh("语?")], meaning: "`*` 单独写是任意一个词，写在词里是任意几个字母；`?` 是词里任意一个字符" },
  {
    examples: [en("{lemma=go}"), en("{lemma=take} $3 place")],
    meaning: "词元：go、goes、went 一起查。cannot、gonna、wanna 各算一个词，`{lemma=not}` 查不到 cannot，一起查写 `not|cannot|t/PART`",
  },
  { examples: [en("people{dep=nsubj}"), en("{pos=VERB,dep=root}")], meaning: "依存关系", needs: "需要有依存标注的语料或标注层" },
  { examples: [{ q: "[偏误:时态]" }, { q: "go[时态]" }], meaning: "片段标签", needs: "需要片段标注层" },
];

export const QUERY_NOTES = [
  "布尔只支持“主查询 + 同句条件”，不支持括号嵌套",
  "三项计数（命中 / 句 / 文档）分开返回；总数未算完时显示“计算中”",
  "平行语料可加译文条件：只看对齐句含或不含某个查询的命中",
];

export const CHAIN_RULES = [
  "结果上方的一行从左到右生效：查询式 › 筛选 › 排序 › 抽样。点一项可以修改，点 × 去掉，点 + 添加筛选或抽样。",
  "筛选会改变命中数。“同句”就是查询式里的 `+词`、`-词`，“左右窗口”只留左边或右边几个词以内有某个词的命中。",
  "抽样只是少看几条，不改变命中数；要编码和估计比例，用抽样编码。条数和种子相同，抽到的命中也相同。",
];

export const WORD_RULES = [
  "连续的字母（含汉字）是一个词，不分大小写，`well-known` 是 well、known 两个词，`don't` 是 don、t 两个词。",
  "中文按分词结果数词，`发展经济、社会。` 是 3 个词：发展、经济、社会。",
  "标点、数字、符号不算词，不计入总词数，隔几个词时也不数，`第 3 章，共 20 页` 是 4 个词：第、章、共、页。",
];

export const HIT_RULES = [
  "每百万词 = 命中 ÷ 范围内的总词数 × 1,000,000，加了查询条件，总词数不变。",
  "一句里出现两次，命中 2、句 1。",
  "连写的几个词可以跨句、跨标点，与 AntConc 相同；用了词性、词元、标注、同句或译文条件时默认不跨，可在查询框下改。",
  "中文默认查完整的词；选“按字符匹配”查连续的字，`语言` 能查到“语言学”。",
  "`语言` 查不到“語言”，打开“简繁通查”一起查。",
  "用 AntConc 核对中文时，两边要用同一份分词。",
];

export const OVERVIEW_RULES = [
  "填一个词，按当前范围一次算出命中、每百万词、分布、搭配、n-gram 和例句。查整词，不分大小写；词组、通配符和别的条件在“检索”里查。",
  "参数是各工具的初始值。要换参数，点卡片右上角的“在…中打开”，到那里修改。",
  "点数字看对应的例句。搭配的命中可能少于共现：同一处窗口里出现两次，共现计 2，命中只列一次。",
  "同一个词在同一范围不重复计算，语料更新后点“重算”。算过的结果也列在“最近结果”里。",
];

export interface SyntaxRow {
  want: string;
  ccl: string;
  bcc: string;
  here: (string | QueryExample)[];
}

export const SYNTAX_TITLE = "与 CCL、BCC 的写法";
export const SYNTAX_HEAD = ["要查的", "CCL", "BCC", "本平台"];
const UNLISTED = "未列出";
/** How the same search is written in CCL and BCC, from the pages of SYNTAX_SOURCES. */
export const SYNTAX_ROWS: SyntaxRow[] = [
  { want: "连写的词语", ccl: "`自己的语言`", bcc: "`自己的语言`", here: [zh("自己 的 语言"), "或选“按字符匹配”，写", { q: "自己的语言", lang: "zh", match: "substring" }] },
  { want: "空格", ccl: "两个词在同一段，不限先后", bcc: UNLISTED, here: ["两个词相邻"] },
  { want: "先后出现，中间隔开", ccl: "`语言$3文化`：最多隔 3 个字", bcc: "`语言*文化`：隔多少字都行，不跨句", here: [zh("语言 $3 文化"), "最多隔 3 个词"] },
  { want: "隔开的范围", ccl: "`语言$[2-5]文化`：2 到 5 个字", bcc: UNLISTED, here: [zh("语言 $2-5 文化"), "2 到 5 个词"] },
  { want: "附近没有某个词", ccl: "`语言-5文化`：右边 5 个字内没有", bcc: UNLISTED, here: [zh("语言 -文化"), "同句没有"] },
  { want: "或", ccl: "`语言|文化`", bcc: UNLISTED, here: [zh("语言|文化")] },
  { want: "词加词性；只写词性", ccl: "未列出；`爱(v)不(v)`，在“模式查询”里用", bcc: "`研究/vn`；`喜欢n`", here: [zh("研究/vn"), zh("喜欢 /n")] },
  { want: "任意一个", ccl: "`(X)`：任意几个字", bcc: "`.` 一个字，`~` 一个词", here: ["`?` 词里一个字，`*` 一个词"] },
  { want: "英文的词形变化", ccl: "查一个词，各种变化一起查", bcc: UNLISTED, here: [en("{lemma=take}")] },
];

export const SYNTAX_SOURCES = [
  { name: "CCL 使用说明", url: "https://corpus.pku.edu.cn/CCLCorpus_User_Guide.html" },
  { name: "BCC 帮助", url: "https://bcc.blcu.edu.cn/help.html" },
];
export const SYNTAX_READ = "2026 年 12 月 12 日读取；“未列出”指说明里没有这种写法。";

export const POS_HEAD = ["词类", "中文语料", "英文等语料", "CCL 模式查询", "BCC"];
export const POS_ROWS = [
  ["名词；人名、地名、机构名", "n；nr、ns、nt", "NOUN；PROPN", "n；nh、ns、ni", "n；nr、ns、nt"],
  ["动词；名动词", "v；vn", "VERB，助动词 AUX；无", "v；无", "v；vn"],
  ["形容词、副词、代词、数词、量词", "a、d、r、m、q", "ADJ、ADV、PRON、NUM、无", "a、d、r、m、q", "a、d、r、m、q"],
  ["介词、连词、助词", "p、c、u", "ADP、CCONJ 与 SCONJ、PART", "p、c、u", "p、c、u"],
  ["时间词、方位词、处所词", "t、f、s", "无", "nt、nd、nl", "t、f、s"],
];
export const POS_NOTES = [
  '一个字母包含它的细类，`/n` 含人名、地名、机构名，`/v` 含 `vn`，只要 `v` 写 `/"v"`。',
  "`nt` 在 CCL 是时间名词，在本平台是机构名。",
  "英文等语料也可以写 `n`、`v`、`a`、`d`。",
];

export interface FormatRow {
  format: string;
  unit: string;
  rule: string;
}

export const FORMAT_ROWS: FormatRow[] = [
  { format: "TXT", unit: "1 篇", rule: "编码自动识别：UTF-8（含或不含 BOM）、UTF-16、GB18030 / GBK；空行去掉" },
  { format: "DOCX", unit: "1 篇", rule: "正文段落与表格单元格；文本框、脚注、页眉页脚、图片不读" },
  { format: "PDF", unit: "1 篇", rule: "读文字层，元数据加页数与作者；扫描件（无文字层）不支持" },
  { format: "CSV / TSV", unit: "每行 1 篇", rule: "按列映射取正文、标题、语言与元数据；正文为空的行跳过" },
  { format: "XLSX", unit: "每行 1 篇", rule: "列映射同 CSV，可选工作表（默认第一个有内容的）；表头为第一个非空行" },
  { format: "JSONL", unit: "每行 1 篇", rule: "字段映射同 CSV；嵌套对象展开为点号键（meta.year），数组存为 JSON 文本" },
  { format: "CoNLL-U", unit: "1 篇，或每个 # newdoc 1 篇", rule: "保留词形、词元、UPOS、依存；自带分词，任何语言均可" },
  { format: "TMX", unit: "每种语言 1 篇", rule: "句对对齐，语言取 xml:lang；行内格式标签去掉" },
  { format: "按行对齐的双语", unit: "原文、译文各 1 篇", rule: "两份 TXT，原文第 n 行对译文第 n 行；或一份两列的 TXT、TSV、CSV、XLSX，选原文列和译文列" },
  { format: "Tatoeba", unit: "每种语言 1 篇", rule: "sentences / links TSV（可为 .bz2）一起上传，识别为平行语料" },
];

export const MAPPING_ROWS: [string, string][] = [
  ["正文列", "必选，1–2 列（两列以空行连接）；默认取 text / content / body / sentence / abstract / 正文 / 内容 / 句子，没有时取平均最长的列"],
  ["标题列", "默认 title / headline / 标题；没有时用“文件名 #行号”"],
  ["语言列", "默认 language / lang / 语言；没有时用上传时选的语言"],
  ["元数据列", "默认其余全部列；日期、年份作普通元数据"],
  ["预览", "CSV / TSV / JSONL 读前 256 KB；XLSX 读整个文件，不超过 50 MB"],
];

export const IMPORT_LIMITS: [string, string][] = [
  ["语言", "自动分词与标注：zh、en、ja、fr、de、es、ru；“自动”按每篇内容识别"],
  ["去重", "同一语料中正文相同（忽略空白差异）的文档跳过，导入结果列出来源"],
  ["单次上传", "不超过 500 MB"],
  ["解压后", "DOCX、XLSX、.bz2 解压后不超过 500 MB；PDF 不超过 5000 页"],
  ["资料", "PDF / DOCX / MD / TXT 每个不超过 50 MB，一次最多 20 个；网页只能是公网地址，不超过 10 MB"],
];

/** 抽样编码 (contracts/p19.md §2.4). */
export const SAMPLE_NOTES = [
  "只有创建者能给抽样层编码，其他成员可以查看。要两人各自独立编同一份、计算 κ，请新建多人标注层。",
  "全部审阅后才估计全库条数。写备注不算已审阅。",
];
export const SAMPLE_KEYS: [string, string][] = [
  ["1–9，第 10 个标签起为 A–Z", "给当前行选编码，光标到下一条未编码；当前行已是这个编码时，取消编码"],
  ["X、Del", "排除，光标到下一条未编码"],
  ["Enter、↓、J / ↑、K", "下一行 / 上一行"],
  ["Tab", "写备注，Enter 保存后回到这一行"],
];

/** 导出到其他质性分析软件 (contracts/p18.md 2.3, 3.2). */
export const QDPX_NOTES = [
  "在标注页选一个片段层，点“导出”，再选“质性分析软件（.qdpx）”；只要语料不要标注，在语料页点开语料，点“导出 .qdpx”。先选用哪款软件打开，再选文档和标注层，完成后自动下载。",
  "已用 QualCoder 4.0 核对，MAXQDA、NVivo、ATLAS.ti 未核对。在其他软件里继续编的码带不回平台。",
  "打开后先看一篇的第一段和最后一段。片段逐段错位时，“用哪款软件打开”改选“其他”再导出；已经选的是 NVivo 或“其他”，就改选 MAXQDA。",
  "带过去的有正文、标题、元数据，标签的上下级与说明，已确认、已修改的片段及其属性、备注。抽样层带已编码的，多人层带各人一致或已仲裁的，不带备注。",
];
export const QDPX_LOST: [string, string][] = [
  ["未校对的建议、已拒绝的片段、没编码或已排除的抽样", "先校对、编码，再导出"],
  ["词性、依存、分词、句子的起止", "导出 CoNLL-U 或 JSON"],
  ["译文与原文的对齐", "导出 TMX 或 JSON；.qdpx 里两边各为一篇文档"],
  ["关系标注", "导出 Standoff（.ann）或 JSON"],
  ["谁标的、各标注者的原始标注、一致性与仲裁", "导出“JSON · 另附各标注者原始标注”"],
  ["原文件的版式", "平台只存正文"],
];
export const QDPX_OPENED: [string, string][] = [
  ["QualCoder", "编码颜色换成相近的；多种语言的语料，每种语言成为文档的一个属性"],
  ["MAXQDA", "据其说明：编码说明超过 511 个字符会截短，一篇文档只归入一个文档组"],
  ["NVivo", "据其说明：编码颜色要在转换时勾选才导入，编码的次序不保留"],
];

export interface MetricGroup {
  title: string;
  keys: string[];
  note?: string;
}

/** Metric keys of GET /help/metrics (engine/methods.py METRICS), grouped by statistics method. */
export const METRIC_GROUPS: MetricGroup[] = [
  { title: "频次与离散度", keys: ["per_million", "norm_range", "part_range", "dp", "dp_norm", "juilland_d"] },
  { title: "n-gram 与命中分解", keys: ["ngram_per_million", "pct"] },
  { title: "搭配", keys: ["ll4", "ll2", "bonferroni", "chisq", "mi", "mi3", "t", "z", "logdice", "dice", "delta_p_coll", "delta_p_node"] },
  { title: "关键词", keys: ["ll4", "ll2", "bonferroni", "chisq", "dice", "log_ratio", "log_ratio_ci", "pct_diff", "odds_ratio"] },
  { title: "候选译法（平行语料）", keys: ["translation_dice", "translation_ll"] },
  {
    title: "文本指标",
    keys: ["ttr", "sttr", "mtld", "lexical_density", "mean_sentence_length", "mean_dependency_distance", "flesch_reading_ease", "flesch_kincaid_grade"],
  },
  { title: "词汇等级", keys: ["coverage", "ngsl"] },
  {
    title: "对比",
    keys: ["mann_whitney", "wilcoxon", "spearman"],
    note: "比较两组文档：两组没有相同的文档，用 Mann-Whitney 检验；在同一批文档里比较两个查询式，用 Wilcoxon 符号秩检验；两组部分重叠，不检验",
  },
  { title: "词汇画像与近义词对比", keys: ["word_sketch", "logdice", "logdice_diff"] },
];

/** The group that explains a statistic: 说明 beside its parameters. */
export const METHOD_GROUP: Record<StatMethod, string> = {
  frequency: "频次与离散度",
  ngrams: "n-gram 与命中分解",
  collocations: "搭配",
  keywords: "关键词",
  distribution: "频次与离散度",
  breakdown: "n-gram 与命中分解",
  translations: "候选译法（平行语料）",
  text_metrics: "文本指标",
  vocab_profile: "词汇等级",
  compare: "对比",
  word_sketch: "词汇画像与近义词对比",
  sketch_diff: "词汇画像与近义词对比",
};

/** Names the pages use, where the API gives another. */
export const METRIC_NAMES: Record<string, string> = { word_sketch: "词汇画像" };

export const METRIC_NOTES = [
  "N 为范围内的总词数，不含标点和数字",
  "每个结果保存参数与索引版本；点数字回到对应检索",
];

export const ROLE_ROWS: [string, string][] = [
  ["负责人", "编辑者的全部权限；管理成员，课题改名、删除与恢复，看审计"],
  ["编辑者", "标注者的全部权限；上传语料、建子库、建标注层、仲裁、建语义索引、编辑词表与停用词表"],
  ["标注者", "检索、统计、导出、插入摘录、标注校对、编辑资料"],
  ["查看者", "检索、统计、导出，查看标注与资料"],
  ["平台管理员", "管理账号与内置语料；看全部课题的名称、负责人、占用空间、任务、用量与审计，不读取课题内容"],
];

export const PRIVACY_ROWS: [string, string][] = [
  ["存放", "本平台服务器的数据库和文件目录"],
  ["发送到外部模型", "助手对话、LLM 片段与关系预标、对齐候选（选用模型时）、文献摘要、术语抽取"],
  ["删除", "删除的课题 7 天内可由负责人或管理员恢复，之后清除；导出文件保留 30 天"],
];

/** What the pages say when something does not work, and what to do about it. */
export const ERROR_ROWS: [string, string][] = [
  ["第 n 个字符：缺少 ]、引号未闭合等", "按标出的位置改查询式"],
  ["标点、数字和符号不计为词，无法检索", "用提示中改写好的查询式，或去掉标点"],
  ["该语料无依存层（无片段标注层），无法检索", "先在标注页建对应的层，或换语料"],
  ["该语料无词元标注，{lemma=} 无法检索", "换有词元的语料，或按词形检索"],
  ["正在导入、等待建索引、正在建索引", "任务完成后可检索和计算，进度在「全部任务」"],
  ["语料已更新、检索结果已失效", "重新检索"],
  ["命中超过 200 万、检索超时", "缩小范围或加条件"],
  ["文件解析失败", "按写出的文件名和原因改好文件，再重试或重新上传"],
  ["文件里没有文字，未导入", "其余文件已导入；补上文字后单独上传这一个"],
  ["PDF 没有文字层（扫描件）", "先用其他软件识别成文字，再上传"],
  ["未配对、请选择语言、请选择原文列和译文列", "在配对表中补全后上传"],
  ["原文 120 行，译文 118 行，译文少 2 行", "补齐缺的行，使两份文件逐行对应"],
  ["暂不支持该语言", "上传时指定语言，或用 CoNLL-U 导入"],
  ["文件超过 500 MB", "分批上传"],
  ["该语料没有依存标注", "在标注页建依存层后再做词汇画像"],
  ["本月模型用量已达上限", "联系管理员"],
  ["模型服务限流", "稍后重新生成"],
  ["请求过于频繁、登录尝试过多", "一分钟后再试"],
  ["导出文件已过期", "重新导出；文件保留 30 天"],
];
