# golden 期望值变化

新值由 `tests/engine/*_reference.py` 独立算出（按 p15 第一节另写的取词、折算和 `punct`，不引用 `engine/words.py`），语料为 `tests/fixtures/ud-en-ewt-sample.conllu`，16 篇 221 句。

总词数 N：4546（含标点、数字）→ 3931。每百万词、MI、LL、离散度等随 N 变化，下表不逐项重复。

规则代号：A 标点、数字不计为词；B 一个分词含几个词（`U.S.`、`pic's`、`n't`、网址）按词各计一次；C `$N` 只数词；D 引号不分大小写；E 命中不跨标点（带词性或条件时的默认值）；F 没有条件时可跨标点；G 词元按 1.2 折算；H 支配词或关系落在没有词的分词上时不计，依存距离按句内词序。

## p1-queries.json

| 查询 | 旧（命中 / 句 / 篇） | 新 | 规则与差异 |
| --- | --- | --- | --- |
| `the` | 254 / 119 / 14 | 254 / 119 / 14 | 命中不变 |
| `"The"` | 27 / 26 / 8 | 254 / 119 / 14 | D：另有 227 处 `the` |
| `Google` | 6 / 6 / 3 | 6 / 6 / 3 | 命中不变 |
| `/v` | 432 / 165 / 16 | 432 / 165 / 16 | 命中不变 |
| `/PROPN` | 572 / 161 / 15 | 583 / 161 / 15 | A、B：去掉 20 个带标点或数字的分词（`U.S.`、`E17`、网址等），换成它们的 31 个词 |
| `have/v` | 8 / 8 / 7 | 8 / 8 / 7 | 命中不变 |
| `the /n` | 181 / 105 / 14 | 184 / 107 / 14 | A、B：去掉 `the pic's`、`the anti-proliferation`、`the D.C.` 整个分词的写法，计为 `the pic`、`the anti`、`the D`；另多 `the 10.000.000 people`、`the 1993 World`、`the 9/11 hijackers`，数字不占位 |
| `in the` | 19 / 18 / 8 | 19 / 18 / 8 | 命中不变 |
| `the $2 of` | 47 / 33 / 12 | 48 / 34 / 12 | C、F：多 `the altar, where of`，逗号不占 `$2` 的位 |
| `a $1-3 /n` | 57 / 51 / 14 | 52 / 49 / 14 | C：`a "ploy`、`a "war`、`a 'Declaration` 的引号和 `a 5-3 decision` 的数字不再占位，间隔不足 1，少 4 处；E：`a communique, the AMS`、`a city, the population`、`a Tom, Dick` 隔着逗号，少 3 处；B：`a few of the pic's` 改计为 `a few of the pic`；C：多 `a 5-3 decision that is 185 pages`、`a 10 to 50% chance` |
| `the\|a /adj` | 93 / 67 / 13 | 94 / 67 / 13 | A：多 `the 5,000-strong`，数字不占位 |
| `is\|was\|are /adv\|/adj` | 33 / 32 / 12 | 33 / 32 / 12 | 命中不变 |
| `* of the` | 31 / 29 / 11 | 31 / 29 / 11 | 命中不变（`" of the` 换成 `Brigade" of the`，A、F） |
| `Google +search` | 2 / 2 / 2 | 2 / 2 / 2 | 命中不变 |
| `the -of` | 84 / 57 / 14 | 84 / 57 / 14 | 命中不变 |
| `I +/v -not` | 17 / 15 / 8 | 17 / 15 / 8 | 命中不变 |
| `th??` | 116 / 84 / 14 | 116 / 84 / 14 | 命中不变 |
| `go*` | 33 / 31 / 14 | 33 / 31 / 14 | 命中不变 |
| `"'s" → "s"` | 31 / 25 / 9 | 36 / 30 / 10 | A：`'s` 不再是查询，改为 `"s"`；除原有 31 处外，多 `pic's`、`video's`、`80's`、`U.S.`（2 处）中的 `s` |
| `/det /adj /noun -/propn` | 16 / 13 / 11 | 16 / 13 / 11 | 命中不变 |

## p2-stats.json

| 用例 | 总行数 | 移出前 20 行 | 移入前 20 行 | 两份都有的行：计数变化 | 规则 |
| --- | --- | --- | --- | --- | --- |
| frequency-word | 1499 → 1440 | `,`、`.`、`-`、`"`、`'s` | `s`、`for`、`as`、`he`、`not` | 无 | A、B |
| bigrams-word | 381 → 300 | `, and`、`al -`、`- Qaeda`、`, London`、`, the`、`London E17`、`, "`、`, in`、`, 24`、`, but` | `al Qaeda`、`n t`、`London E`、`a few`、`from the`、`as the`、`for the`、`with the`、`Holy War`、`Monotheism and` | 无 | A、B |
| collocations-the | 122 → 125 | 无 | 无 | 无 | A、B；窗口 5 个词不再被标点占位 |
| collocations-verb | 185 → 181 | `.`、`,`、`(`、`n't`、`-`、`out` | `would`、`n`、`t`、`an`、`This`、`Hezbollah` | `that` freq 47→50 | A、B；窗口 5 个词不再被标点占位 |
| keywords-ll | 87 → 85 | `Government` | `news` | `D` target_freq 3→4 | A、B |
| keywords-log-ratio | 87 → 85 | `KENNEDY` | `news` | `D` target_freq 3→4 | A、B |
| distribution-newdoc | 16 → 16 | 无 | 无 | `email-enronsent23_09` tokens 25→23；`email-enronsent23_10` tokens 26→22；`weblog-blogspot.com_aggressivevoicedaily_20060629164800_ENG_20060629_164800` tokens 276→226；`weblog-blogspot.com_aggressivevoicedaily_20060811122000_ENG_20060811_122000` tokens 533→393；`weblog-blogspot.com_floppingaces_20041126180010_ENG_20041126_180010` tokens 137→128；`weblog-blogspot.com_floppingaces_20050313182621_ENG_20050313_182621` tokens 375→336；`weblog-blogspot.com_grandpasgripes_20060413051000_ENG_20060413_051000` tokens 201→190；`weblog-blogspot.com_marketview_20050224181500_ENG_20050224_181500` tokens 154→134；`weblog-blogspot.com_marketview_20050511222700_ENG_20050511_222700` tokens 92→77；`weblog-blogspot.com_marketview_20060625150800_ENG_20060625_150800` tokens 366→329；`weblog-blogspot.com_tacitusproject_20040715092419_ENG_20040715_092419` tokens 289→249；`weblog-blogspot.com_zentelligence_20040423000200_ENG_20040423_000200` tokens 39→32；`weblog-juancole.com_juancole_20030914114200_ENG_20030914_114200` tokens 229→212；`weblog-juancole.com_juancole_20040722101300_ENG_20040722_101300` tokens 792→686；`weblog-juancole.com_juancole_20041018060600_ENG_20041018_060600` tokens 597→522；`weblog-juancole.com_juancole_20041109060653_ENG_20041109_060653` tokens 415→372 | A |
| distribution-position | 10 → 10 | 无 | 无 | `0–10%` hits 27→25，tokens 462→401；`10–20%` hits 28→31，tokens 454→393；`20–30%` hits 33→31，tokens 455→391；`30–40%` hits 23→22，tokens 453→394；`40–50%` hits 20→24，tokens 454→389；`50–60%` hits 29→28，tokens 457→399；`60–70%` hits 29→28，tokens 456→394；`70–80%` tokens 452→391；`80–90%` tokens 457→393；`90–100%` tokens 446→386 | A；位置按词序 |

## p8-stats.json

| 用例 | 总行数 | 移出前 20 行 | 移入前 20 行 | 两份都有的行：计数变化 | 规则 |
| --- | --- | --- | --- | --- | --- |
| dispersion-document | 1499 → 1440 | `,`、`.`、`-`、`"`、`'s` | `s`、`for`、`as`、`he`、`not` | 无 | A、B |
| dispersion-segments | 1499 → 1440 | `,`、`.`、`-`、`"`、`'s` | `s`、`for`、`as`、`he`、`not` | `on` range 9→10；`The` range 8→7；`it` range 9→8 | A、B |
| dispersion-field | 1499 → 1440 | `,`、`.`、`-`、`"`、`'s` | `s`、`for`、`as`、`he`、`not` | 无 | A、B |
| keywords-positive-pct-diff | 87 → 85 | `KENNEDY` | `news` | `D` target_freq 3→4 | A、B |
| keywords-negative-log-ratio | 142 → 130 | `;`、`E17` | `E`、`been` | `Muslim` ref_freq 7→8 | A、B |
| keywords-both-odds-ratio | 229 → 215 | `Government` | `news` | `D` target_freq 3→4 | A、B |
| keywords-items | 4 → 4 | 无 | 无 | 无 | A、B |
| collocations-the-mi3 | 122 → 125 | `,`、`.`、`"`、`-` | `al`、`Fallujah`、`I`、`be` | `of` freq 72→75；`the` freq 85→94；`in` freq 39→40；`to` freq 38→41；`and` freq 37→39；`that` freq 31→32；`a` freq 26→27；`is` freq 19→21；`by` freq 12→13；`from` freq 11→12；`with` freq 13→16；`as` freq 11→12；`was` freq 11→13 | A、B；窗口只数词 |
| collocations-verb-delta-p | 272 → 270 | `n't`、`we`、`not`、`I`、`"` | `n`、`t`、`they`、`by`、`me` | `he` freq 18→17；`in` freq 43→45；`you` freq 16→15；`it` freq 18→19；`could` freq 11→10 | A、B；窗口只数词 |
| breakdown-v-word | 300 → 300 | 无 | 无 | 无 | A、B |
| breakdown-the-n-lemma | 141 → 142 | `the king` | `the people` | 无 | A、B、E、G |
| breakdown-the-pos | 8 → 7 | `DET NUM PROPN` | 无 | `DET NOUN` hits 128→130；`DET PROPN` hits 53→54；`DET NUM NOUN` hits 3→1 | A、C、E |
| breakdown-of-left1 | 95 → 97 | `,`、`"`、`%` | `Brigade`、`Khalid`、`Sunnis` | 无 | A：左邻标点不再是行 |
| breakdown-the-right1 | 204 → 202 | `early` | `people` | 无 | A：右邻标点不再是行 |
| breakdown-cond-left1 | 7 → 7 | `,` | `symptomatic` | 无 | A：左邻标点不再是行 |
| breakdown-the-meta | 2 → 2 | 无 | 无 | 无 | 命中不变，N 变 |
| translations-dice | 10 → 10 | 无 | 无 | 无 | 手写对齐，不经语料，不变 |
| translations-ll | 3 → 3 | 无 | 无 | 无 | 手写对齐，不经语料，不变 |

## p10-stats.json

| 项 | 旧 | 新 | 规则 |
| --- | --- | --- | --- |
| 文本指标 words，d0–d15 | 31，77，126，132，185，203，225，248，326，336，371，386，522，682，22，22 | 32，77，128，134，190，212，226，249，329，336，372，393，522，686，23，22 | B（旧值只去掉不含字母的分词） |
| 文本指标 sentences，d0–d15 | 3，7，9，5，16，9，10，10，14，15，13，42，21，40，3，4 | 3，7，9，5，16，9，10，10，14，14，13，42，21，40，3，4 | 只算含词的句 |
| 文本指标 ttr，d0–d15 | 0.871，0.7792，0.6746，0.7273，0.627，0.6355，0.4267，0.6492，0.5399，0.5952，0.5121，0.6166，0.5077，0.4751，0.7727，0.9545 | 0.875，0.7792，0.6719，0.7239，0.6211，0.6415，0.4159，0.6506，0.538，0.5923，0.5108，0.6005，0.5077，0.4738，0.7826，0.9545 | B |
| 文本指标 sttr，d0–d15 | null，null，null，null，null，null，null，null，null，null，null，null，null，null，null，null | null，null，null，null，null，null，null，null，null，null，null，null，null，null，null，null | B |
| 文本指标 mtld，d0–d15 | null，null，79.6676，115.8641，98.5174，90.9855，47.4073，109.5241，100.8881，96.6974，79.8284，120.6483，101.1238，113.5203，null，null | null，null，81.1718，116.1047，101.3395，100.0045，46.9518，110.1897，101.8165，96.6974，76.8632，107.2625，101.1238，113.9605，null，null | B |
| 文本指标 lexical_density，d0–d15 | 0.6129，0.4805，0.4921，0.4924，0.5189，0.5764，0.5156，0.5524，0.5061，0.5506，0.5445，0.6891，0.5613，0.5367，0.3182，0.5455 | 0.625，0.4805，0.5，0.4851，0.5105，0.5943，0.5177，0.5542，0.5046，0.5506，0.5457，0.6845，0.5613，0.5364，0.3043，0.5455 | B |
| 文本指标 mean_sentence_length，d0–d15 | 10.3333，11，14，26.4，11.5625，22.5556，22.5，24.8，23.2857，22.4，28.5385，9.1905，24.8571，17.05，7.3333，5.5 | 10.6667，11，14.2222，26.8，11.875，23.5556，22.6，24.9，23.5，24，28.6154，9.3571，24.8571，17.15，7.6667，5.5 | B |
| 文本指标 mean_dependency_distance，d0–d15 | 3.8611，3.6，3.0938，5.1611，2.7946，3.8273，4.109，4.1685，3.9574，3.5917，4.0174，3.2749，3.7812，3.5332，2.1364，2.6364 | 3.1724，2.8429，2.4454，3.4341，2.2989，2.7488，2.8843，3.2385，3.0579，2.7931，3.0334，2.5954，2.8858，2.7378，2.2，2 | H |
| 文本指标 flesch_reading_ease，d0–d15 | 57.166，77.0103，75.125，64.0345，57.9099，35.9953，54.2775，49.3049，59.1546，33.5311，34.6641，52.8538，38.9843，60.5205，110.9462，93.5798 | 61.1771，77.0103，75.4135，64.0972，59.4219，40.4629，54.3756，49.735，59.2968，31.9071，34.971，53.9696，38.9843，60.9245，110.7751，93.5798 | B |
| 文本指标 flesch_kincaid_grade，d0–d15 | 7.8529，5.2506，6.2589，10.8863，8.0545，13.8421，11.2783，12.5433，10.7933，14.1472，15.5141，8.1705，13.997，9.0536，-0.3936，1.5732 | 7.3763，5.2506，6.2739，10.9769，7.9213，13.4674，11.2895，12.5081，10.8267，14.7712，15.4904，8.0562，13.997，9.0221，-0.287，1.5732 | B |
| 文本指标 sttr（窗口 50），d0–d15 | null，null，0.81，0.82，0.8267，0.81，0.635，0.85，0.82，0.8067，0.7914，0.8143，0.818，0.8292，null，null | null，null，0.8，0.83，0.8133，0.815，0.635，0.855，0.8167，0.8067，0.7914，0.8086，0.818，0.8277，null，null | B |
| 词汇等级总词数 | 3894 | 3931 | B、G |
| 词汇等级 频率排名 1–1000：词次 / 词种 / 覆盖率 | 2616 / 465 / 67.1803 | 2619 / 465 / 66.6243 | B、G |
| 词汇等级 频率排名 1001–2000：词次 / 词种 / 覆盖率 | 209 / 154 / 5.3672 | 211 / 156 / 5.3676 | B、G |
| 词汇等级 频率排名 2001–2809：词次 / 词种 / 覆盖率 | 93 / 61 / 2.3883 | 96 / 62 / 2.4421 | B、G |
| 词汇等级 表外：词次 / 词种 / 覆盖率 | 976 / 531 / 25.0642 | 1005 / 525 / 25.566 | B、G |
| 对比 `the` 各篇命中 | 0，3，10，4，12，16，8，21，19，35，41，10，35，38，2，0 | 0，3，10，4，12，16，8，21，19，35，41，10，35，38，2，0 | 不变 |
| 对比第 1 项：词数 / 每百万 | 1417 / 52223.0064 | 1248 / 59294.8718 | A、B |
| 对比第 2 项：词数 / 每百万 | 3129 / 57526.3663 | 2683 / 67089.0794 | A、B |
| 对比 LL / log ratio | 0.4971 / -0.1395 | 0.8133 / -0.1782 | 随词数 |
| Mann-Whitney U / p | 26.5 / 0.5992 | 25.5 / 0.5283 | 随词数 |
| Spearman ρ（两项） | 0.4048，-0.4524 | 0.5238，-0.4524 | 随词数 |
| 词汇画像 make：节点频次；行数 | 7；20 | 7；20 | G、H。移出：无；移入：无；计数变化：无 |
| 词汇画像 say：节点频次；行数 | 14；14 | 14；15 | G、H。移出：无；移入：advmod t；计数变化：无 |
| 词汇画像 people：节点频次；行数 | 7；13 | 7；13 | G、H。移出：无；移入：无；计数变化：无 |

## golden 之外的测试

只列期望值变了的断言；写法变动（`left` 改 `left3`、CQP 字符串改为解析结果、假引擎改为真实索引）不列。来源"手数"指在测试文本里数得出。

| 测试 | 旧 | 新 | 规则与来源 |
| --- | --- | --- | --- |
| `test_antconc_acceptance.check_kwic_carrier`（引擎与接口两层）`乞乞科夫` 的 `substring_hits` | 0 | 635；命中仍为 0 | 5.4；原始文件独立计数 |
| `test_p13_search_api` 按字符匹配 `哈`、`哈哈` | 1（整词 `哈哈哈`） | 3、1 | 5.4，从左到右不重叠；手数 |
| 同上 `乞乞科夫` 按字符匹配的 `match` | `乞乞科夫说 ` 等整词 | `乞乞科夫`，3 处 | 5.4；手数 |
| `test_nlp.test_txt_to_search` `语言` | 4 | 整词 3，按字符 4 | 5.3、5.4：`社会语言学` 是另一个词；手数 |
| 同上 `/w` | 标点数 | 报错 | 5.3 |
| `test_search_p11.test_script_variants` `語言`；两种写法合查 | 2；4 | 1；3 | 整词，`語言學` 是另一个词；手数 |
| 同上，中文语料的 `script_variants` 默认值 | `true` | `false` | 5.2 |
| `test_search_p11` `{pos=NOUN}` 的命中 | 全部分词 | 去掉数字的分词 | 1.1；按原文切分计算 |
| `test_search`、`test_search_cwb` 的 `match`、默认语境 | `language`，40 字符 | `language `，10 个词 | 5.2；P13 4.7 |
| `test_search` 命中超过上限时第一页的条数 | 3 | 2（上限） | 5.2 |
| `test_stats_p8_api` 文档位置的检索在计数完成前 | 空页 | 该部分的命中 | 5.2 `scope.position` 对所有查询可用 |
| 同上 `{lemma=language}` 命中分解 | 422 | 与检索同数 | 6.1 |
| `test_annotations` 搭配节点 `{dep=nsubj}` | 422 | 节点命中 2 | 6.1；手数 |
| `test_p13_antconc_api` 节点、分解的 `cat/NOUN`、`cat +dog`、`cat $2 dog`、`{pos=NOUN}` | 422 | 200 | 5.3 |
| 同上 `c+t`、`cat\.`、`cat#` | `ANTCONC_QUERY_UNSUPPORTED` | `QUERY_NOT_WORD` | 5.3 |
| 同上 统计快照的词序列版本 | `_ac` 索引的版本 | 主索引的版本 | 5.1 |
| `test_stats_p10_api` 中文词汇画像不指定依存层时 | 读依存层，`search_layers` 为该层 | 读索引，`search_layers` 为空 | 5.6：预标注写回后重建索引 |
| `test_p13_segmented_import` EEB 中文主索引的词数 | 平台分词数 | 32,938 | 1.1；AntConc 词表的总词数 |
| `test_p5_engine` `pure_span("[x] +y")` | 否 | 是 | 5.6 |
| `test_stats_p8` `breakdown(max_hits=5)` 报错 | 有 | 删除 | 参数已无；上限由检索一处判断 |
| `test_queue_updating` 没有词性的语料的 `tagset` | `upos`（假引擎写死） | `mixed` | 5.1；真实索引 |
| `test_corpora_jobs`、`test_builtin_sources` 的 `stats` | 三项 | 加 `word_sources` | 5.1 |
| `test_batch0`、`test_p8_samples` 的中文句 | `我翻译书。` | `我 翻译 书 。` | 测试文本加空格，使假分词得出词；命中数不变 |

# 阶段二（统计，契约第六节）

旧值为阶段一结束时的 golden，新值由 `tests/engine/stats_reference.py`、`stats_p8_reference.py`、`stats_p10_reference.py` 独立算出。N 不变（3,931；关键词两侧 1,248 与 2,683）。

规则代号：I 默认不分大小写，同一词的各种写法合为一行，显示最常见的写法，并列时取小写（P13 2.3）；J 词形 n-gram 与搭配窗口跨句、跨标点（6.2，P13 4.4、4.5）；K 四格表按窗口宽度 S 放大，似然值默认 `ll4`，门槛取参数 `threshold`，负数格的行不列（6.2，P13 4.5）；L 邻词不存在时不成行（6.2）；M 列改为 P13 4.2 至 4.6 的列（名次、文档数、NormRange、似然值、效应量），P8 离散度的 `range` 改名 `part_range`。

## p2-stats.json

| 用例 | 总行数 | 移出前 20 行 | 移入前 20 行 | 计数变化 | 规则 |
| --- | --- | --- | --- | --- | --- |
| frequency-word | 1440 → 1366 | `not` | `I`、`this` | `the` 227 + `The` 27 → 254，其余词同样合并 | I、M |
| bigrams-word | 300 → 327 | `with the`、`Holy War`、`Monotheism and` | `it s`、`at the`、`he s` | `of the` 30→31，`al Qaeda` 15→16，`that the` 10→11，`to the` 10→11，`on the` 8→13，`bin Laden` 7→8 | I、J、M |
| collocations-the | 125 → 38（门槛 `p05`） | 高 MI 的低频词，如 `United`、`forces` | `of`、`Fallujah`、`media`、`on` 等 | `government` 3→13，`Americans`、`city`、`threat` 4→7 | I、J、K、M；节点 227→254 |
| collocations-verb | 181 → 339（`threshold=all`） | `could`、`will`、`that` 等 | `tremendous`、`of`、`nuclear` 等 | `to` 83→174，`is` 15→32，`he` 19→48，`you` 16→38 | I、J、K、M |
| keywords-ll | 85 → 50（门槛 `p05`） | `VI`、`ALITO`、`Darfur`、`Falluja` | `Kennedy`、`post`、`security`、`use` | `two` 4→5；`opinion` 的似然值 20.6523（二项）→ 20.6968（四项） | I、K、M |
| keywords-log-ratio | 85 → 84 | `VI`、`ALITO`、`Darfur`、`Falluja`、`Government`、`Iranian` | `I`、`which`、`Kennedy`、`post`、`security`、`use` | `two` 4→5 | I、M；取 `ll2`，似然值不变 |
| distribution-newdoc、distribution-position | 不变 | 无 | 无 | 无 | 只加 `totals` |

新增用例：`frequency-word-exact`、`frequency-lemma`、`frequency-lemma-verbs`、`frequency-pos`、`frequency-deprel`、`trigrams-word-contains`、`bigrams-lemma`、`trigrams-word-pattern`、`collocations-of-lemma-nouns`、`keywords-lemma`。`frequency-word-exact`（区分大小写）仍为 1,440 行，与阶段一相同。

## p8-stats.json

| 用例 | 总行数 | 移出前 20 行 | 移入前 20 行 | 计数变化 | 规则 |
| --- | --- | --- | --- | --- | --- |
| dispersion-document、-segments、-field | 1440 → 1366 | `not` | `I`、`this` | 同 frequency-word；`the` 的 DP 随合并后的分布重算（0.1702→0.1613，0.1169→0.1213，0.0223→0.0261） | I、M |
| keywords-positive-pct-diff | 85 → 84 | `VI`、`ALITO`、`Darfur`、`Falluja`、`Government`、`Iranian` | `I`、`which`、`Kennedy`、`post`、`security`、`use` | `two` 4→5 | I、M |
| keywords-negative-log-ratio | 130 → 26 | 目标语料中没有的词，如 `al`、`Qaeda`、`London` | `of`、`is`、`his`、`was` 等 | 用例参数改为 `show_negative`、`min_range=2` | M；负关键词只列目标语料中有的词（P13 4.3） |
| keywords-both-odds-ratio → keywords-odds-ratio | 215 → 49（门槛 `p01`） | | | `direction` 已删，没有"两个方向"，改为默认方向 | 6.2 |
| keywords-items | 4 → 4 | `zzz-absent` | `zzz` | `the` 67→74 | I、M；`zzz-absent` 是两个词，不能作一个词项 |
| collocations-the-mi3 | 125 → 202 | `in`、`to`、`and` 等 | `government`、`media`、`MSM` 等 | `of` 75→116，`the` 94→136，`on` 23→40，`Fallujah` 9→19 | I、J、K、M |
| collocations-verb-delta-p | 270 → 30（门槛 `p05`） | `it`、`that`、`n` 等 | `of`、`Qaeda`、`we`、`is` 等 | `to` 81→132，`he` 17→31，`you` 15→28 | I、J、K、M；ΔP 在放大后的表上算 |
| breakdown-v-word | 300 → 296 | 无 | 无 | 无 | I |
| breakdown-the-n-lemma | 142 → 141 | `the MSM`、`the President`、`the Taliban` | `the hijacker`、`the king`、`the money` | 无 | I；同频的行按字母重排 |
| breakdown-the-pos、breakdown-the-meta | 不变 | 无 | 无 | 无 | M |
| breakdown-of-left1 | 97 → 98 | `（句首）` 及大写开头的同频词 | 跨句、跨标点的左邻词与小写开头的同频词 | 无 | I、J、L |
| breakdown-the-right1 | 202 → 199 | `MSM`、`President`、`Taliban` | `article`、`early`、`elections` | 无 | I、J、L |
| breakdown-cond-left1 | 7 → 5 | `（句首）`（8）、`symptomatic` | 无 | 无 | L；查询带条件，`no_cross` 为真，隔着句界或标点的邻词算没有 |
| translations-dice、translations-ll | 不变 | 无 | 无 | 无 | |

新增用例：`collocations-the-z`、`collocations-verb-delta-p-node`。ΔP 的两个名字按 6.2：`delta_p_coll` = O11/R1 − O21/R2（节点→搭配词），`delta_p_node` = O11/C1 − O12/C2（搭配词→节点）；旧代码两个名字相反。

## p10-stats.json

| 项 | 旧 | 新 | 规则 |
| --- | --- | --- | --- |
| 对比 `the` 的 LL | 0.8133 | 0.8686 | 6.2：二项式改 `ll4` |
| 文本指标 sentences，d9 | 14 | 15 | 1.3：句数含没有词的句；平均句长的分母仍只算有词的句 |

## golden 之外的测试

| 测试 | 旧 | 新 | 规则与来源 |
| --- | --- | --- | --- |
| `test_stats_p10` 8/100 对 2/300 的对比 LL | 二项式 | 13.742（四项） | 6.2；手算 |
| `test_stats` 6.2 的算例 | 无 | MI 2，MI3 8，Z 4.243，ΔP 0.060606、0.030612 | 契约所列数 |
| `test_stats_evidence` 频次的词数、词种 | 假统计结果 14 词（含标点） | 14 词、11 种（不含标点和数字） | 1.1；手数，去掉假统计，改用真实索引 |
| 同上 分布（按年份） | 假结果 | 2001 年 2 处 / 8 词，2010 年 1 处 / 6 词 | 手数 |
| `test_stats_p10_api` 对比 LL（3/12 对 1/9） | 二项式 | 四项 | 6.2；测试内按公式写出 |
| `test_p5` 搭配节点 `go[时态]` | 422 | 200；单独的 `[时态]` 仍 422 | 6.1 |
| `test_p13_search_api` 保存的 `collocate` | 三项 | 加 `"unit": "word"` | 6.2 |
| `test_p13_segmented_import_api` EEB 语料抽屉的词数 | 平台分词数 | 32,938；`token_count` 之和仍为原值 | 1.1；AntConc 词表总词数 |
| `test_p15_slice` 语料抽屉的词数 | 分词数，大于索引的词数 | 等于索引的词数，小于分词数 | 1.1、验收 6 |
| `test_method_appendix` 频次的 `totals` | `sentences`、`documents` | `types`、`ttr`、`docs` | P13 4.2 |
| `test_stats_p8_api` 搭配的效应量列 | 三列（MI3、两个 ΔP、Z） | 一列，列名含所选效应量 | 6.2 |
| 单独的 `[标签]` 对比（`test_p15_stats_api`） | 无 | 3 处 / 10 词对 2 处 / 9 词，各含一处标在逗号上 | 6.1、5.6；手数 |
| 单独的 `[标签]` 整洁数据 | 无 | 各篇片段数，分母为词数 | 6.1；手数 |
| `test_p15_stats_api` 繁简 | 无 | `语言` 2、`語言` 3，互为 `other_script` | 验收 9；手数 |

## 随功能删除的测试

`compile_filter` 删除：`test_query.test_compile_filter`。口径与重算删除：`test_p13_antconc_api` 的 `test_profile_resolution`、`test_recompute_old_frequency`、`test_recompute_old_keywords`、`test_recompute_unsupported`、`test_recompute_ngrams_collocations_and_breakdown`、`test_never_built_corpus_queues_its_build`、`test_platform_export_visible_rows`、`test_slice2a_profile_validation_and_query_errors`（参数校验移到 `test_parameters_…`、`test_options_without_an_effect_are_refused`、`test_query_errors_…`）。没有 `.idx` 的旧结果：`test_indexed_jsonl_pages_legacy_slice1_compatibility_and_cleanup` 改为 `test_stored_pages_and_cleanup`，旧记录归第三段 7.2。

改名或改写：索引中途替换的四条（`test_worker_retries_or_fails_…`、`test_real_whole_corpus_new_doc_retry_…`、`test_real_two_publishes_…`、`test_real_publish_before_open_…`）由 `test_an_index_replaced_while_a_statistic_reads_it`（9 种方法）、`…_while_an_export_reads_it`（2）、`…_between_two_files_of_one_reading` 取代；`test_stats` 的 `test_no_punctuation_to_exclude_…`、`test_scope_restrict_and_totals`、`test_search_queries_parse_and_count`、`test_statistics_on_the_hits_of_the_caller` 由 `test_ngrams_of_words_…`、`test_one_number_of_words_…`、`test_the_query_of_a_row_finds_its_number`（13 种）、`test_collocate_rows_…`、`test_distribution_over_a_field` 取代；其余只去掉名字里的 `antconc`、`platform`、`slice2a`。

## 第三段

golden JSON 没有改动。

| 测试 | 旧 | 新 | 规则与来源 |
| --- | --- | --- | --- |
| `test_stats_p10` 平均依存距离（我 喜欢 读书 。） | (1+1+2)/3，含标点 | (1+1)/2 = 1 | 6.3：标点不是词；手算 |
| `test_stats_p8`、`test_stats_p8_api` 候选译法一行的译文条件 | `"translate"`；合并大小写时 `"The"\|"the"` | `translate`；`the` | 3.1：一个词按小写合并，行的条件同其他统计的写法；重开命中数仍等于共现句数 |
| `test_kb_engine` 术语的相邻与频数 | 分词序列，标点占一位 | 词的序列，中间有标点的不算相邻 | 6.4；参照按词重写，期望数值不变 |
| `test_kb_engine` `发展经济、社会。` 两次 | 无 | 只有 `发展经济`（2） | 验收 14；契约所列数 |
| `test_p15_stats_api` 指定依存层的词汇画像 | 第二段换掉的断言 | `well`、`known` 两行 | 6.3；手写的依存层 |
| `test_p5` 标注导出的文件头 | `# 导出口径：` | `# 导出范围：` | 7.1 |
| `test_method_appendix`、`test_stats_evidence` 手工插入的统计与抽样 | 无 `schema` | 加 `"schema": 2` | 7.2：没有的是旧记录；数值不变 |
| `test_p13_segmented_import_api` `seg.txt` 的词数 | 7 | 6 | 7.1：任务结果的 `tokens` 是词数，`。` 不是词；手数 |
| `test_search.test_include_tokens` | 命中所在句的分词，旧字段 | 显示片段内的分词，跨两句，新字段 | 5.2；从导入的文本手写 |
| `test_kb` 抽取术语的夹具 | 直接改写词频 | 写词性后重建索引，由索引计数 | 6.4：计数只来自索引；期望数值不变 |
| `test_search*` 的导出请求 | 带 `page_size` | 不带；带了是 422 | 5.2 |
| `test_p15_records`、`test_p15_rebuild` | 无 | 旧记录四类、词数、等待与失败的文案、迁移 | 7.1–7.3；手数 |

随功能删除：`test_stats.test_is_punct`（`is_punct` 已删）；`test_p13_antconc_api` 的 `test_index_builds_with_import`、`test_backfill_keeps_platform_index_version`、`test_backfill_waits_for_an_index_build`、`test_backfill_skipped_while_an_import_is_pending`、`test_failed_build_states`、`test_failed_backfill_records_the_error`（任务类型 `antconc_index` 与 `corpora.antconc_index` 已删，建索引的等待与失败由 `test_p15_rebuild` 覆盖）；`test_project_default_profile`（`stat_profile` 已删）。`test_migration_backfill_and_conllu_history` 留下 CoNLL-U 来源一半，改名 `test_conllu_history`，排队一半由 `test_the_upgrade_queues_one_build_for_every_corpus` 取代（真实降级、升级各一次）。权限矩阵删"PATCH /projects/{id} 默认口径"一行。

## 第四段

没有期望值改动。

- `test_p15_slice.test_main_index_has_the_antconc_words` 原来拿主索引同 `_ac` 比，`_ac` 删除后直接同 `antconc.document_words` 算出的词比：位置数、词形、小写形、起止、每篇词数和文档顺序都比。
- `test_p13_segmented_import` 的两处改读主索引，32,938 词、2,869 个词形、`甲…` 两个长词的频次 2、1 不变。
- 新增 `test_p15_rebuild.test_a_build_removes_the_former_word_index`：建索引后 `<key>_ac` 的目录和登记文件不再存在。
- `tests/api/conftest.py` 的 `no_comparison_index` 删除。

## U2 后端复查

- `tests/api/test_p13_search_api.py::test_request_fields_and_queries` 的 `/search/parse` 错误整字典断言新增 `"field": "query"`，与检索接口指向同一输入框。其余字段及比较方式不变。
