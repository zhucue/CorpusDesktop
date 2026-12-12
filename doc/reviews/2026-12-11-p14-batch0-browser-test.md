# P14 第 0 批与 P13 收尾浏览器实测

11 条用例中，8 条通过，3 条部分通过。B41、B42 和「左一词」复测通过。新增 B43–B46，涉及检索失效后的导出入口和解析请求、关键词参照恢复、统计结果按钮遮挡。

## 环境

| 项目 | 实测环境 |
| --- | --- |
| 日期 | 2026-12-12（UTC+8） |
| 部署 | `http://127.0.0.1:8088`，任务指定提交 `aabc8e7`。开测前请求 `/index.html` 返回 200，入口为 `/assets/index-DMRNtCfG.js`，上一轮为 `/assets/index-DDHbo_rU.js`。新版上传对话框显示「自动导入其余列（按每个文件）」。 [部署核对](../../tmp/batch0/sol/B0-10-upload-scrolled.png) |
| 浏览器 | Windows，headless agent-browser 0.33.0。主测 1280 × 720，检索和统计结果也测 1440 × 900。 |
| 项目与账号 | Sol 浏览器测试。负责人、编辑者和查看者各用独立会话。规范用负责人和编辑者并行编辑。 |
| 数据 | 维基百科中文和英文 1000 篇、Tatoeba 中英、项目现有 S-HF 导出及当轮自制 CSV、301 行 JSONL。只在自制的两句语料上提交一次模型预标。 [样本与截图](../../tmp/batch0/sol/) |
| 依据 | [P14 第 0 批及验收](../../contracts/p14.md#第-0-批缺陷修复)，[前端设计 §4](../frontend-design.md#四-页面清单)，[重构设计](../platform-redesign.md)，[上一轮报告](2026-12-10-p13-ui-b-browser-test.md) |

## 用例结果

| 用例 | 结果 | 证据 |
| --- | --- | --- |
| B0-01 新建标注层 | 通过 | 单人片段、关系、词级对齐和多人词级对齐默认不勾预标。手工片段层建好后显示人工层，载入首句可进入编辑，任务列表无该层的预标任务。勾选后才显示估算、外发提示和「新建并预标」。自制 CSV 的 2 句估算 1 次调用，提交后预标任务完成。 [单人默认](../../tmp/batch0/sol/B0-01-span-default.png) · [关系](../../tmp/batch0/sol/B0-01-relation.png) · [词级对齐](../../tmp/batch0/sol/B0-01-word-align.png) · [多人](../../tmp/batch0/sol/B0-01-multiplayer.png) · [估算与外发](../../tmp/batch0/sol/B0-10-prelabel-scrolled.png) · [任务完成](../../tmp/batch0/sol/B0-01-job-result.png) |
| B0-02 笔记与方法说明导出 Word | 通过 | 笔记预览显示标题、粗斜体、嵌套列表、引用、表格和两个独立链接。只读脚本核对 DOCX，正文两级标题均为宋体，粗斜体分立，无序列表保留层级，有序列表从 0 起且有悬挂缩进，引用左缩进。笔记表格为两行的网格表，无底色。中文分号处截断第一个网址，第二个网址仍是单独的超链接，换页符生成 Word 分页。从抽样汇总直接下载的 DOCX 保留带表头的 13 行比例表，无底色。 [预览](../../tmp/batch0/sol/B0-02-note-preview.png) · [笔记 DOCX](../../tmp/batch0/sol/B0-02-note.docx) · [方法说明](../../tmp/batch0/sol/B0-02-method.png) · [方法说明 DOCX](../../tmp/batch0/sol/B0-02-method.docx) |
| B0-03 抽样编码显示译文 | 通过 | 逐条检查 Tatoeba 的 13 条命中，其中 12 条含对齐译文，均在原句下显示。剩余 1 条在原检索中就没有对齐译文。维基百科英文抽取 3 条，打开首条核对只有原句和编码操作。 [平行样本](../../tmp/batch0/sol/B0-03-parallel.png) · [第 13 条](../../tmp/batch0/sol/B0-03-parallel-last.png) · [单语样本](../../tmp/batch0/sol/B0-03-monolingual.png) |
| B0-04 检索页回到现场 | 通过 | 英文 AntConc 的 `the` 加 `of` 左右各 5 词搭配条件，返回后仍是第 2 页、51–100 / 20,457，地址仍保留搭配条件，无新检索请求。平台口径以同句条件 `the +of` 测试，返回后仍是第 2 页、51–100 / 29,379，无新检索请求。切到「Sol 删除测试」再切回，原项目恢复自己的查询与页码。通过统计「回到例句」打开检索时，以链接中的 `the water` 和范围为准。 [AntConc 搭配](../../tmp/batch0/sol/B0-04-antconc-collocate.png) · [平台条件](../../tmp/batch0/sol/B0-04-platform-filtered.png) · [切项目返回](../../tmp/batch0/sol/B0-04-project-return.png) · [带链接打开](../../tmp/batch0/sol/P13-01-left-examples.png) |
| B0-05 AntConc 失效后只读 | 部分通过 | 负责人删自建 JSONL 的一个文档，索引更新后，查看者翻页的 `/api/search` 返回 409。保留原第 1 页的 50 行及已完成的 301 次，摘要和页脚一致。语境、排序、翻页、分析和分布计算置灰。再次复现后，从统计返回仍保留 300 次和旧行，点「重新检索」仅有一次 `/api/search`，命中更新为 299 次。导出菜单仍可展开，返回时仍发一次解析请求，见 B43、B44。 [首次失效](../../tmp/batch0/sol/B0-05-after-reindex.png) · [返回时](../../tmp/batch0/sol/B0-05-restored-readonly.png) · [重新检索](../../tmp/batch0/sol/B0-05-researched.png) |
| B0-06 打开保存的统计结果 | 部分通过 | 在 S-HF 导出对 `the` 计算体裁分布，选 news 后存为命中分解。从「统计结果」打开时，项目仍为中文维基，结果摘要显示自身范围与体裁筛选、515 次命中及范围切换按钮。切换后，只更换项目语料。关键词以 BE06 为参照时恢复成功，同语料带筛选结果见 B45。自制 JSONL 在删除一篇文档并重建索引后提示「基于旧版索引」，在中文范围点击「重算」仍按原英文语料、news 筛选、`stone`、平台口径、按词形、最低频次 1 和前 200 项提交。结果从 299 降为 298，均为同一词形，词频保持 90,909.09 每百万词。 [跨范围打开](../../tmp/batch0/sol/B0-06-opened-1440.png) · [切换范围](../../tmp/batch0/sol/B0-06-switched.png) · [BE06 参照](../../tmp/batch0/sol/B0-06-keyword-reference-distinct.png) · [旧索引](../../tmp/batch0/sol/B0-06-stale-stat.png) · [重算后](../../tmp/batch0/sol/B0-06-recomputed.png) |
| B0-07 规范冲突 | 通过 | 编辑者先保存，负责人后保存时收到冲突提示。延后编辑者的保存请求 1 秒核对，标题和正文只读、标签集禁用。载入最新版本后，本地标题、标签集与正文均保留，标题和标签集可以点「使用」，正文可复制到编辑区。合并保存后刷新，显示双方段落、负责人标题和选中的标签集。 [保存锁定](../../tmp/batch0/sol/B0-07-saving-locked.png) · [冲突](../../tmp/batch0/sol/B0-07-conflict.png) · [载入后](../../tmp/batch0/sol/B0-07-merge.png) · [刷新后](../../tmp/batch0/sol/B0-07-after-refresh.png) |
| B0-08 表格导入与行号字段 | 通过 | 两个 CSV 的第二个独有年份，导入后文档显示 2026。JSONL 第 301 行独有年份，导入后该文档也显示 2026。通过 `/api/corpora/{id}/documents` 复核，pandas 行号未入库，用户原编号仍保存，修改文档标题后原编号不变。文档窗口、编辑框、字段列表和检索的分布字段选择器均不显示行号。「指定列」初始为空且禁用上传，把唯一元数据列改作标题后再次提示选择，上传仍禁用。「不导入元数据」实导两个 CSV，两篇文档元数据均为空。 [CSV 文档](../../tmp/batch0/sol/B0-08-csv-meta.png) · [JSONL 末行](../../tmp/batch0/sol/B0-08-jsonl-last-row.png) · [字段列表](../../tmp/batch0/sol/B0-08-jsonl-fields.png) · [分布字段](../../tmp/batch0/sol/B0-08-stat-fields.png) · [指定列初态](../../tmp/batch0/sol/B0-08-specified-empty.png) · [改为标题列](../../tmp/batch0/sol/B0-08-title-reassign.png) · [不导入结果](../../tmp/batch0/sol/B0-08-none-result.png) |
| B0-09 查询式示例 | 通过 | 两种口径的检索框随语言更新，照示例检索所得 AntConc / 平台命中分别为中文维基 31 / 7，英文维基 1,409 / 26，Tatoeba 8 / 13。统计「分布」按 [P13 §4.8](../../contracts/p13.md#48-只有平台口径的方法) 使用平台口径，英文显示 `take/v +place`，中文和中英平行显示 `需要/v +工作`。 [中文](../../tmp/batch0/sol/B0-09-zh-antconc.png) · [英文](../../tmp/batch0/sol/B0-09-en-platform.png) · [Tatoeba](../../tmp/batch0/sol/B0-09-tatoeba-antconc.png) · [分布英文](../../tmp/batch0/sol/B0-09-distribution-en.png) · [分布中文](../../tmp/batch0/sol/B0-09-distribution-zh.png) · [分布平行](../../tmp/batch0/sol/B0-09-distribution-tatoeba.png) |
| P13-01 B41、B42 与左一词 | 通过 | B41 查看者在有命中的检索页看不到「术语」。B42 从英文 `water` 用命令面板打开中文按字符保存查询，延后该查询的解析请求 1.7 秒观察，过渡显示「解析中…」，无误报，最终为 27 次、3 篇。英文 `water` 左一词分解有 194 次命中、78 种左邻词，表与图首项 `the` 均为 27，点击「回到例句」得到 `the water` 的 27 次命中。 [查看者行操作](../../tmp/batch0/sol/P13-01-viewer-results.png) · [解析中](../../tmp/batch0/sol/P13-01-parsing.png) · [中文结果](../../tmp/batch0/sol/P13-01-character-result.png) · [表与图](../../tmp/batch0/sol/P13-01-left-chart.png) · [回到例句](../../tmp/batch0/sol/P13-01-left-examples.png) |
| B0-10 权限与布局 | 部分通过 | 查看者没有新建标注层、编辑规范和上传语料入口。1280 × 720 下，新建层和上传对话框可滚动到关键选项和提交按钮。冲突提示和失效提示可见。统计结果的跨范围提示出现时，图卡遮挡结果按钮，1280 × 720 和 1440 × 900 均复现，见 B46。 [查看者标注](../../tmp/batch0/sol/B0-10-viewer-layers.png) · [查看者规范](../../tmp/batch0/sol/B0-10-viewer-guidelines.png) · [查看者语料库](../../tmp/batch0/sol/B0-10-viewer-corpora.png) · [上传对话框](../../tmp/batch0/sol/B0-10-upload-scrolled.png) · [预标对话框](../../tmp/batch0/sol/B0-10-prelabel-scrolled.png) · [1440 检索](../../tmp/batch0/sol/B0-04-search-1440.png) |

## 新问题

| 编号 | 严重程度 | 复现步骤 | 实际结果 | 期望结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| B43 | 一般 | 在自建语料上执行 AntConc 检索。另一会话删除该语料的一个文档，等索引更新，回到检索翻页触发 409，再点「导出」。 | 失效提示已出现，「导出」仍可点击并展开菜单。四个导出项均禁用。 | 失效结果只保留「重新检索」可操作，结果栏的导出入口不可用。 [P14 §0.4、§0.9](../../contracts/p14.md#04-回到检索时恢复上次检索) | [展开的导出菜单](../../tmp/batch0/sol/B43-stale-export-menu.png) |
| B44 | 一般 | 复现 B43 的失效状态，清空浏览器的网络观测，再从侧栏进统计并返回检索。 | 旧行和已完成的 300 次命中继续显示。未发起新检索或命中计数，但返回时向 `/api/search/parse` 发了一次请求，响应 200。 | 回到已确认失效的 AntConc 结果时，直接显示只读现场，无需重新请求查询解析。 [P14 §0.4](../../contracts/p14.md#04-回到检索时恢复上次检索) | [只读现场](../../tmp/batch0/sol/B0-05-restored-readonly.png) |
| B45 | 一般 | 当前范围选中文维基。从「统计结果」打开 12-09 11:56 的关键词结果，目标是 S-HF 导出（年份 = 2022），参照是完整 S-HF 导出。点「切换到此范围」，再打开「调整参数」。 | 项目范围切换成功，结果摘要仍显示正确参照。参数卡未恢复该参照。首次显示「选择参照」，从以 BE06 为参照的结果切过来时仍显示 BE06。 | 切换到保存的关键词结果范围时，恢复该结果的参照，并保持结果的年份筛选只用于查看和重算。 [P14 §0.5、§0.9](../../contracts/p14.md#05-打开保存的统计结果只查看) | [切换前](../../tmp/batch0/sol/B45-keyword-before.png) · [保留了上一份参照](../../tmp/batch0/sol/B45-keyword-after.png) · [参照空白](../../tmp/batch0/sol/B0-06-keyword-reference.png) |
| B46 | 一般 | 当前范围选中文维基，从「统计结果」打开 S-HF 导出、体裁为 news 的 `the` 命中分解。分别查看 1280 × 720 和 1440 × 900。 | 结果卡的跨范围提示和操作占满一行，右侧图卡覆盖溢出的按钮。1280 下「方法说明」和「导出」被遮挡，1440 下「导出」被部分遮挡，按钮中心点击落在图卡上。 | 跨范围提示及切换操作可见，结果卡的「方法说明」「导出」保持完整可见、可点击。 [前端设计 §4.6 区域与打开保存的结果](../frontend-design.md#46-统计) | [1280 × 720](../../tmp/batch0/sol/B46-stat-overlap-1280.png) · [1440 × 900](../../tmp/batch0/sol/B46-stat-overlap-1440.png) |

## 清理与复核

- 删除本轮新建的 5 个语料库、5 个标注层、1 篇笔记、1 份规范和 1 条保存查询。再次读取列表确认临时数据已移除。 [语料库](../../tmp/batch0/sol/cleanup-corpora.png) · [标注层](../../tmp/batch0/sol/cleanup-layers.png) · [知识库](../../tmp/batch0/sol/cleanup-knowledge.png)
- 关闭负责人、编辑者和查看者的无头浏览器。截图、样本及 Word 导出留在实测目录。两份 Word 的作者字段均由应用写为 `python-docx`。 [实测目录](../../tmp/batch0/sol/)

## 复测

2026-12-12（UTC+8），部署提交 `6631e38`。开测前请求 `http://127.0.0.1:8088/index.html` 返回 200，入口为 `/assets/index-DgiIjCMx.js`。浏览器为 headless agent-browser 0.33.0。B43、B45、B46 和两条回归均通过。

| 用例 | 结论与证据 |
| --- | --- |
| B43 失效后禁用导出 | 通过。编辑者对自建语料检索 `stone`，得到 64 次命中。负责人删除其中一篇并完成索引更新后，编辑者翻页收到 `/api/search` 的 409。「导出」按钮禁用，悬停显示「检索结果已失效，请重新检索」，在按钮处实际点击未展开菜单。 [悬停提示](../../tmp/batch0/sol/retest-B43-disabled-tooltip.png) · [点击后](../../tmp/batch0/sol/retest-B43-click.png) |
| B45 关键词参照与重算 | 通过。从以 BE06 为参照的结果切到 S-HF 导出（年份 = 2022）对完整 S-HF 导出的结果，参数卡显示 S-HF 导出，BE06 已清除。点「切换到此范围」后参照为空，出现「请另选参照」提示，结果摘要仍显示原目标和参照。原 S-HF 的索引未变，旧索引重算用等价的自建语料验证。将自建语料按年份筛选的子集与全库比较，重建索引后清空参数卡参照，再点「重算」。浏览器捕获的 `/api/stats/keywords` 请求保留了原目标的 2022 年筛选、完整语料参照和统计参数，返回 200。结果目标由 32 篇更新为 31 篇，参照由 64 篇更新为 63 篇。 [BE06](../../tmp/batch0/sol/retest-B45-BE06.png) · [原参照](../../tmp/batch0/sol/retest-B45-saved-reference.png) · [切换后参照为空](../../tmp/batch0/sol/retest-B45-empty-reference.png) · [旧索引](../../tmp/batch0/sol/retest-B45-stale-keywords.png) · [重算结果](../../tmp/batch0/sol/retest-B45-keywords-rerun.png) |
| B46 跨范围提示与操作栏 | 通过。中文维基为当前范围时打开 S-HF 导出、体裁为 news 的 `the` 命中分解。1280 × 720 和 1440 × 900 下，范围提示与「切换到此范围」同在摘要下方独立一行，「方法说明」与「导出」完整可见。两种尺寸均实际点击，分别打开方法说明和含 CSV、XLSX 的导出菜单。 [1280 布局](../../tmp/batch0/sol/retest-B46-1280.png) · [1280 方法说明](../../tmp/batch0/sol/retest-B46-1280-method.png) · [1280 导出](../../tmp/batch0/sol/retest-B46-1280-export.png) · [1440 布局](../../tmp/batch0/sol/retest-B46-1440.png) · [1440 方法说明](../../tmp/batch0/sol/retest-B46-1440-method.png) · [1440 导出](../../tmp/batch0/sol/retest-B46-1440-export.png) |
| B0-05 失效后只读回归 | 通过。语境切换、排序、翻页、分析、分布计算、钉住与术语均禁用。保留原第 1 页的全部 50 行，摘要和页脚均保留 64 次。从统计返回时旧行及计数一致，没有新检索或计数请求。点「重新检索」仅发出一次 `/api/search`，得到 63 次。返回时仍有一次查询解析，按变更记录列为 B44 不修项。 [返回时](../../tmp/batch0/sol/retest-B0-05-restored.png) · [重新检索](../../tmp/batch0/sol/retest-B0-05-researched.png) |
| B0-06 切换范围与重算回归 | 通过。打开保存的结果时，项目保持中文维基，结果摘要显示 S-HF 导出与其 news 筛选。点「切换到此范围」后项目语料切换为 S-HF 导出，摘要仍显示原筛选及 515 次命中。另在中文范围重算自建语料的旧索引命中分解，`/api/stats/breakdown` 请求和保存的输入一致，包括 2022 年筛选、`stone`、平台口径、按词形、最低频次 1 和前 200 项。命中从 32 降为 31，仍为每百万词 76,923.08。 [切换后](../../tmp/batch0/sol/retest-B0-06-switched.png) · [旧结果](../../tmp/batch0/sol/retest-B0-06-stale-breakdown.png) · [重算结果](../../tmp/batch0/sol/retest-B0-06-breakdown-rerun.png) |

删除本轮的 1 个自建语料库和 4 份统计结果，复核确认已移除。三个测试浏览器会话均已关闭。 [清理后语料库](../../tmp/batch0/sol/retest-cleanup.png)
