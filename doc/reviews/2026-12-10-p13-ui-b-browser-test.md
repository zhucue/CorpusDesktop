# P13 界面 B 与上传修复浏览器实测

10 条用例中，7 条通过，3 条部分通过。B39、B40 复测通过。新问题为查看者的术语入口可提交（B41）和重开按字符查询时短暂误报（B42）。

## 环境

| 项目 | 实测环境 |
| --- | --- |
| 日期 | 2026-12-10 实测，2026-12-11 整理（UTC+8） |
| 部署 | `http://127.0.0.1:8088`，开测前请求 `/index.html`，模块入口为 `/assets/index-DDHbo_rU.js`，上轮为 `index-xrupuy1m.js`。 |
| 浏览器 | Windows，agent-browser 0.33.0，Headless Chrome。主测 1280 × 720，检索和搭配另测 1440 × 900、浅色和深色。 |
| 项目与账号 | Sol 浏览器测试。负责人执行功能实测，查看者在独立会话执行权限实测。 |
| 数据 | 维基百科英文和中文 1000 篇，自制分句、纯数字、双语表、警告、跨批去重与负关联样本。 [样本与截图](../../tmp/p13/ui-b/sol/) |
| 依据 | [前端设计 §4.16–4.16.8](../frontend-design.md#416-antconc-对齐2026-年-12-月-6-日p13-设计)、[P13 契约第四、七、十二节](../../contracts/p13.md)、[上轮实测](2026-12-10-p13-s3-browser-test.md) |

## 用例结果

| 用例 | 结果 | 证据 |
| --- | --- | --- |
| UB-01 检索口径 | 通过 | AntConc 口径输入 `{pos=NOUN}` 后出现「切换到平台口径」，点击后保留查询式并开始重新检索。中文 `佛得` 整词 0 次，提示按字符有 27 处，切换后实际命中 27 次。四种语境均可切换，英文 `water` 抽查单词命中的词数为左 10、命中 1、右 9。右 1–3、左 1–3、出处、随机均可选，按字母生效。英文随机种子 830232689 在翻页和改为 40 字后均保留。 [不支持的写法](../../tmp/p13/ui-b/sol/UB-01-unsupported.png) · [切换口径](../../tmp/p13/ui-b/sol/UB-01-switch-platform.png) · [按字符入口](../../tmp/p13/ui-b/sol/UB-01-whole-fallback.png) · [整段](../../tmp/p13/ui-b/sol/UB-01-random.png) · [随机与 40 字](../../tmp/p13/ui-b/sol/UB-01-seed.png) |
| UB-02 跨句命中 | 通过 | `temple the` 中 Melukote 第 21 句跨无标点换行，`supply in` 中 Bayelsa State 第 23 句跨句号，两行的术语和钉住均置灰。监测 Melukote 行从首次出现起，两项操作一直禁用。悬停为「命中跨句，术语例句和证据篮只收单句」。Eddie Buczynski 第 141 句可钉住并写入术语例句，来源为维基百科英文 1000 篇。 [首次渲染](../../tmp/p13/ui-b/sol/UB-02-first-render.png) · [悬停](../../tmp/p13/ui-b/sol/UB-02-cross-tooltip.png) · [句号跨句](../../tmp/p13/ui-b/sol/UB-02-punctuation.png) · [钉住](../../tmp/p13/ui-b/sol/UB-02-pinned.png) · [例句出处](../../tmp/p13/ui-b/sol/UB-02-term-source.png) |
| UB-03 分布区间 | 通过 | 英文 `water` 全部 194 次。从第 2 页点文档位置 0–10%，区间与例句均为 23 次。清除后回到第 2 页同一首行，恢复 AntConc、40 字、随机顺序和种子。中文 `能源 \| 環保` 首段的 2 次与点开后的 2 次一致，原分布条保留各段计数。切换到「发布日期」并计算后撤销筛选，恢复 AntConc、整段、随机与 12 次命中。 [英文第 2 页](../../tmp/p13/ui-b/sol/UB-03-en-page2.png) · [区间 23 次](../../tmp/p13/ui-b/sol/UB-03-en-interval.png) · [清除后恢复](../../tmp/p13/ui-b/sol/UB-03-en-restored.png) · [中文区间](../../tmp/p13/ui-b/sol/UB-03-zh-interval.png) · [换分布字段](../../tmp/p13/ui-b/sol/UB-03-zh-field-change.png) |
| UB-04 结果绑定 | 通过 | 在浏览器给一次检索请求加短延迟，旧行术语、钉住和命中 CSV/XLSX 均置灰。修改自建样本的文档元数据后用旧结果导出，出现「检索结果已失效」和「重新检索」，旧行操作仍置灰。英文命中保留在页面时，把范围切到中文再加术语，实际记录英文来源。重新检索 `甲`，两种格式均导出 1 行。通过浏览器会话读取任务下载链接，并只读核对 CSV、XLSX 的查询式、口径、文档、命中与左右语境，均和当前结果一致。 [待返回](../../tmp/p13/ui-b/sol/UB-04-pending.png) · [失效](../../tmp/p13/ui-b/sol/UB-04-expired.png) · [仍显示旧行](../../tmp/p13/ui-b/sol/UB-04-old-scope-term.png) · [术语实际来源](../../tmp/p13/ui-b/sol/UB-02-term-source.png) · [导出任务](../../tmp/p13/ui-b/sol/UB-04-completed-exports.png) · [CSV](../../tmp/p13/ui-b/sol/UB-04-hits.csv) · [XLSX](../../tmp/p13/ui-b/sol/UB-04-hits.xlsx) |
| UB-05 历史与保存查询 | 部分通过 | 历史为 `佛得` 标明「AntConc 口径 · 按字符」，为 `water` 标明搭配「reticulated」，重开搭配历史恢复为 1 次。命令面板打开新保存的字符查询，恢复按字符、随机排序和种子，稳定后为 27 次。保存的搭配查询恢复节点、左右各 5 词及 1 次命中。原有「研究-维基」以平台口径打开。跨语料重开字符查询时出现 B42。 [字符历史](../../tmp/p13/ui-b/sol/UB-05-character-history.png) · [搭配历史恢复](../../tmp/p13/ui-b/sol/UB-05-collocate-history-restored.png) · [字符查询恢复](../../tmp/p13/ui-b/sol/UB-05-saved-character-stable.png) · [已保存搭配](../../tmp/p13/ui-b/sol/UB-05-saved-collocation.png) · [旧查询](../../tmp/p13/ui-b/sol/UB-05-old-platform.png) |
| UB-06 n-gram | 通过 | 可设 n、最低频次、最低文档数、包含词和停用词表。英文 2-gram 含 `water` 有 191 项，可翻页。表含每百万和 NormRange，副条列 656,594 个 2-gram、跨句跨标点、不区分大小写。收紧包含词后 0 项，纯数字范围显示「没有可计数的词」及 0 词次、0 词种、TTR —。平台口径结果可重算并打开新的 AntConc 结果。 [参数](../../tmp/p13/ui-b/sol/UB-06-params.png) · [表与副条](../../tmp/p13/ui-b/sol/UB-06-result.png) · [翻页](../../tmp/p13/ui-b/sol/UB-06-page2.png) · [条件为空](../../tmp/p13/ui-b/sol/UB-06-empty.png) · [纯数字](../../tmp/p13/ui-b/sol/UB-06-no-letters.png) · [平台结果](../../tmp/p13/ui-b/sol/UB-06-platform-old.png) · [重算](../../tmp/p13/ui-b/sol/UB-06-recomputed.png) |
| UB-07 搭配 | 通过 | 左右都为 0 时标红提示，节点 `{pos=NOUN}` 提示切换平台口径。英文 `water` 在左右 5、全部显示下有 820 项，可从 MI 改算 Dice。第 1 页网络显示 supply 等，第 2 页改为 Reticulated 等，随表页变化。负关联样本只有一项「苹果」，MI 为 −1.093，表仍显示该行，网络提示「没有正关联的搭配词」。Reticulated 回到例句打开 AntConc 检索，带窗口条件，清除后恢复 194 次。 [非法节点](../../tmp/p13/ui-b/sol/UB-07-invalid.png) · [窗口校验](../../tmp/p13/ui-b/sol/UB-07-window-0.png) · [MI](../../tmp/p13/ui-b/sol/UB-07-result-1280.png) · [第 2 页](../../tmp/p13/ui-b/sol/UB-07-page2.png) · [Dice](../../tmp/p13/ui-b/sol/UB-07-dice.png) · [负关联](../../tmp/p13/ui-b/sol/UB-07-negative.png) · [回到例句](../../tmp/p13/ui-b/sol/UB-07-return-to-hits.png) |
| UB-08 命中分解 | 部分通过 | `water` 按词形得到 1 项、194 次。左一词已覆盖无命中与文档首尾无邻词两个空态，尚缺左一词有结果的实测。自建样本 `甲` 的右一词为「乙」1 次，按「类型」分解为「分句样本」1 次。「回到例句」用 AntConc 口径打开 `甲 乙`，得到 1 次。检索页按字符时「分解」置灰。 [词形](../../tmp/p13/ui-b/sol/UB-08-word-form.png) · [无命中](../../tmp/p13/ui-b/sol/UB-08-no-match.png) · [无左邻词](../../tmp/p13/ui-b/sol/UB-08-boundary-empty.png) · [右一词](../../tmp/p13/ui-b/sol/UB-08-right.png) · [元数据](../../tmp/p13/ui-b/sol/UB-08-metadata.png) · [回到例句](../../tmp/p13/ui-b/sol/UB-08-return.png) · [按字符时置灰](../../tmp/p13/ui-b/sol/UB-08-character-disabled.png) |
| UB-09 上传复测 | 通过 | `甲。 乙。 丙。 丁` 手选保留原分词后有首句预览，无「未检测到空格」提示（B39）。两文件取样期间「正在识别…」按钮禁用，取样结束后可操作。手选保留原分词导入无空格与逐词换行文件，1280 × 720 下任务列表完整显示「2 条警告」（B40）。中英各一行的 CSV 在自动语言下不显示中文分词，成功入库 2 篇。先自动分词导入一篇，再以保留原分词上传相同正文和新文件，结果为导入 1 篇、跳过重复 1 篇，并写明原因。平台口径按数词检索，两篇样本各命中 `-12`、`+2`、`-5%`、`１，２３４．５６％`，共 8 次，词形保留。 [B39](../../tmp/p13/ui-b/sol/UB-09-B39.png) · [识别中](../../tmp/p13/ui-b/sol/UB-09-identifying.png) · [B40](../../tmp/p13/ui-b/sol/UB-09-B40.png) · [双语表映射](../../tmp/p13/ui-b/sol/UB-09-mixed-table.png) · [双语入库](../../tmp/p13/ui-b/sol/UB-09-imports.png) · [去重详情](../../tmp/p13/ui-b/sol/UB-09-duplicate-detail.png) · [数词](../../tmp/p13/ui-b/sol/UB-09-num-search.png) |
| UB-10 权限与布局 | 部分通过 | 查看者可检索并完成自己的 CSV 导出，下载链接返回 200，结果行没有钉住按钮。术语入口仍可提交，服务端拒绝，见 B41。1280 × 720 下检索结果栏、搭配图卡、分解表均在视口内，搭配首屏有至少 5 行；1440 × 900 下检索、搭配的浅色和深色均已核对。 [查看者](../../tmp/p13/ui-b/sol/UB-10-viewer.png) · [查看者导出完成](../../tmp/p13/ui-b/sol/UB-10-viewer-export-complete.png) · [1280 检索](../../tmp/p13/ui-b/sol/UB-01-chinese.png) · [1280 搭配](../../tmp/p13/ui-b/sol/UB-07-result-1280.png) · [1280 分解](../../tmp/p13/ui-b/sol/UB-08-metadata.png) · [1440 检索浅色](../../tmp/p13/ui-b/sol/UB-10-search-light-1440.png) · [1440 检索深色](../../tmp/p13/ui-b/sol/UB-10-search-dark-1440.png) · [1440 搭配浅色](../../tmp/p13/ui-b/sol/UB-07-result-1440.png) · [1440 搭配深色](../../tmp/p13/ui-b/sol/UB-10-collocate-dark.png) |

## 新问题

| 编号 | 程度 | 复现步骤 | 实际结果 | 期望结果 | 证据 |
| --- | --- | --- | --- | --- | --- |
| B41 | 一般 | 查看者选一个有单句命中的语料，按 AntConc 口径检索。点该行「术语」，选择一个现有术语并点「加入」。实测用自建语料中的 `甲` 和临时术语。 | 行内「术语」可点，可选择术语并提交，提交后才提示「权限不足」。服务端拒绝写入。 | 查看者在结果行不能发起添加术语例句。 [前端设计 §4.16.8「命中操作」](../frontend-design.md#4168-检索antconc-口径) · [重构设计「权限」](../platform-redesign.md#权限) | [可打开选择](../../tmp/p13/ui-b/sol/B41-viewer-term-open.png) · [提交后拒绝](../../tmp/p13/ui-b/sol/B41-viewer-term-rejected.png) |
| B42 | 一般 | 在中文维基搜索 `佛得`，关闭整词匹配，选随机排序并保存。在英文维基执行 `water`，刷新此英文检索页，再由命令面板打开已保存的 `佛得`。 | 查询框已经是 `佛得`，却短暂出现「按字符匹配只用于单个、不带通配符、含汉字的查询串」，检索按钮不可用，随后自动恢复为 27 次、3 篇。正常网络下重复捕获到错误文字。截图时在浏览器延迟该查询的解析请求 2.2 秒，保留了错误画面。 | 重开时恢复有效的 AntConc 按字符查询和排序。新查询正在解析时，界面显示处理中状态，解析提示只依据当前查询。 [前端设计 §4.16.8「保存查询」「处理中」](../frontend-design.md#4168-检索antconc-口径) | [误报](../../tmp/p13/ui-b/sol/B42-saved-character-parse.png) · [恢复](../../tmp/p13/ui-b/sol/UB-05-saved-character-stable.png) |

## 清理与复核

- 验证单句钉住后已即时移出，证据篮恢复为 205 条。已在知识库删除首次测试所建的术语。
- 8088 恢复后，已删除本轮创建的 6 个语料、复测术语「UB10-B41 只读复测术语」和保存查询「UB-05 字符实测」「UB-05 搭配实测」。重新读取项目列表，确认这 9 项及首次测试术语均已移除。清理用的无头浏览器已关闭。
- 查看者能从任务列表下载本次负责人生成的普通网页命中导出，下载请求返回 200。P13 第十二节的「私有材料」与桌面助手批次产物一起描述，此项记录为权限范围待确认。 [查看者任务列表](../../tmp/p13/ui-b/sol/UB-10-viewer-export-complete.png)
