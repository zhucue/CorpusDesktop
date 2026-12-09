# P13 第一期界面 A 浏览器实测

9 条用例，6 条通过，2 条失败，1 条阻塞。停用词隐藏改变了频次页界，AntConc 关键词的目标字段可改写共享范围。

## 环境

| 项目 | 实测环境 |
| --- | --- |
| 日期 | 2026-12-09（UTC+8） |
| 部署 | `http://127.0.0.1:8088`。开测前请求 `/index.html`，模块入口为 `/assets/index-CBh8n1Gl.js`，结束前复核一致。 |
| 浏览器 | Windows，agent-browser 0.33.0，Headless Chrome 158.0.0.0，四个独立会话。 |
| 视口 | 主测 1280 × 720。频次、关键词复核 1440 × 900 和 1920 × 1080，并检查深色模式。 |
| 项目与数据 | Sol 浏览器测试。维基百科英文 1000 篇、内置 BE06、UD 英文 EWT、维基百科中文 1000 篇，以及本轮上传的纯数字与标点样本。 |
| 账号 | 负责人、编辑者、标注者、查看者。 |
| 截图 | [tmp/p13/ui-a/sol/](../../tmp/p13/ui-a/sol/) |

## 用例结果

| 用例 | 结果 | 实测证据与截图 |
| --- | --- | --- |
| AC-01 默认口径 | 通过 | 负责人将默认值从 AntConc 切成平台口径，立即收到保存提示。首次进入频次参数卡选中平台口径。编辑者、标注者、查看者只看到当前值和说明。已恢复原默认值。 [保存提示](../../tmp/p13/ui-a/sol/AC-01-2-owner-platform.png) · [统计初始值](../../tmp/p13/ui-a/sol/AC-01-3-stats-platform.png) · [编辑者](../../tmp/p13/ui-a/sol/AC-01-4-editor.png) · [标注者](../../tmp/p13/ui-a/sol/AC-01-4-annotator.png) · [查看者](../../tmp/p13/ui-a/sol/AC-01-4-viewer.png) · [恢复](../../tmp/p13/ui-a/sol/AC-01-5-restored.png) |
| AC-02 口径切换 | 通过 | 频次最低频次改为 7 后切到 AntConc，保留 7，最低文档数初始为 1。关键词保留已选 UD 英文 EWT 与最低频次 12，未调整的似然公式与显著性随口径改为四项式 LL 和 Bonferroni，切回后恢复二项式 LL 和全部显示。未改最低频次时，关键词从平台默认 3 切到 AntConc 默认 1。两方法在 AntConc 下均隐藏单位、显示前 N 与两个勾选项。悬停“?”显示词与总词数、是否跨句、似然公式三行。 [频次对照](../../tmp/p13/ui-a/sol/AC-02-1-frequency-tooltip.png) · [关键词对照](../../tmp/p13/ui-a/sol/AC-02-2-keyword-tooltip.png) · [参数保留](../../tmp/p13/ui-a/sol/AC-02-3-keyword-preserved.png) |
| AC-03 AntConc 频次 | 通过 | 维基英文最低频次 7，9,286 项。列与行操作齐全，每百万和 NormRange 显示三位小数。副条显示范围、657,594 词次、48,205 词种、TTR 7.33%、1,000 篇、大小写规则、索引更新和计算时间。第一页 1–100 名，第二页 101–200 名，两页各 100 行，前 10 图表的词和数值一致。用隐藏 3 词的结果发起 CSV 和 XLSX 导出，两份下载响应均有 48,202 条数据，首条均为第 4 名 `in`，均排除 `the`、`of`、`and`，并注明隐藏 3 项。方法附录说明 AntConc 词界、大小写和计算分母，并列出工具与参考文献。频次各列为非负值，真减号见 AC-05。 [第一页](../../tmp/p13/ui-a/sol/AC-03-1-frequency-1280.png) · [第二页](../../tmp/p13/ui-a/sol/AC-03-2-frequency-page2.png) · [方法附录](../../tmp/p13/ui-a/sol/AC-03-3-method.png) · [导出任务](../../tmp/p13/ui-a/sol/AC-03-5-export-jobs.png) |
| AC-04 停用词表 | 失败 | 从参数下拉新建粘贴表后自动选中。管理中完成编辑、CSV 导入、下载和删除。空表、101 字词条及重名均提示正确。查看者和标注者的管理对话框只提供查看与下载，点击下载均返回 HTTP 200。频次副条显示隐藏 3 项，打开开关可见原名次 1、2、3 的浅色行与“停用词”标签。删除两份测试表后，旧结果仍使用原快照并显示“（已删除）”。隐藏状态下页界移动，见 B35。 [下拉](../../tmp/p13/ui-a/sol/AC-04-1-stoplist-menu.png) · [空表](../../tmp/p13/ui-a/sol/AC-04-2-empty-error.png) · [超长](../../tmp/p13/ui-a/sol/AC-04-3-long-error.png) · [重名](../../tmp/p13/ui-a/sol/AC-04-9-duplicate.png) · [文件导入](../../tmp/p13/ui-a/sol/AC-04-10-upload.png) · [管理](../../tmp/p13/ui-a/sol/AC-04-11-managed.png) · [标注者](../../tmp/p13/ui-a/sol/AC-04-7-annotator-permissions.png) · [查看者](../../tmp/p13/ui-a/sol/AC-04-7-viewer-permissions.png) · [隐藏行](../../tmp/p13/ui-a/sol/AC-04-6-show-hidden.png) · [删除后的结果](../../tmp/p13/ui-a/sol/AC-04-14-deleted-result.png) |
| AC-05 关键词 | 失败 | 参照按内置词表、本项目语料与子库、内置语料分组。未选参照时计算置灰。似然公式、显著性、效应量、最低频次、最低文档数均可见。维基英文对 BE06，四项式 LL、Bonferroni、Log Ratio 得到 617 项负关键词。首项 `I` 的 LL 为 4,229.922，Log Ratio 为 −3.020（U+2212），散点横轴为 Log Ratio、纵轴为 LL。中文目标对 BE06 显示语言警告。最低频次 999,999 时显示空态，点击“改为 p < 0.05（不校正）”生成新结果，抽屉确认新门槛，仍为 0 项。平台口径显示似然公式、显著性、停用词表，BE06 置灰并有悬停提示。AntConc 目标可直接改变共享范围，见 B36。 [参照分组](../../tmp/p13/ui-a/sol/AC-05-4-grouped-reference.png) · [未选参照](../../tmp/p13/ui-a/sol/AC-05-3-no-reference.png) · [负关键词](../../tmp/p13/ui-a/sol/AC-05-6-negative-logratio.png) · [语言警告](../../tmp/p13/ui-a/sol/AC-05-11-chinese-target.png) · [门槛空态](../../tmp/p13/ui-a/sol/AC-08-6-empty.png) · [平台字段](../../tmp/p13/ui-a/sol/AC-05-1-platform-fields.png) · [BE06 置灰](../../tmp/p13/ui-a/sol/AC-05-12-platform-be06-tooltip.png) |
| AC-06 重算 | 通过 | 平台口径词形频次结果带灰色标签和重算入口。重算经计算中状态生成 AntConc 新结果，抽屉仍有原平台结果。按词元计算的平台结果不能换算，按钮置灰，悬停显示“该结果按词元统计，AntConc 口径只按词形统计”。 [平台原结果](../../tmp/p13/ui-a/sol/AC-06-1-platform-old.png) · [重算中](../../tmp/p13/ui-a/sol/AC-06-2-recomputing.png) · [AntConc 新结果](../../tmp/p13/ui-a/sol/AC-06-3-new.png) · [结果抽屉](../../tmp/p13/ui-a/sol/AC-06-4-saved-drawer.png) · [词元置灰提示](../../tmp/p13/ui-a/sol/AC-06-5-lemma-disabled.png) |
| AC-07 索引状态 | 阻塞 | 上传一篇纯数字与标点的 TXT，导入排队后建索引任务完成。进入统计首次按 AntConc 计算时已能提交，结果为 0 词次。对项目内既有语料“S-取消导入”计算也直接返回结果。索引生成中和生成失败提示均未执行，未造出相应状态。 [上传排队](../../tmp/p13/ui-a/sol/AC-07-1-sample-upload.png) · [首次计算](../../tmp/p13/ui-a/sol/AC-07-2-first-calculation.png) · [既有语料](../../tmp/p13/ui-a/sol/AC-07-3-existing-corpus.png) |
| AC-08 四态与布局 | 通过 | 未计算时提示当前口径。计算中有任务状态、骨架和顶部进度线。纯数字与标点样本频次显示无可计数词、0 词次、0 词种和 TTR —。同一样本对 BE06 算关键词，显示目标侧无可计数词的失败提示。1280 × 720 无横向溢出，频次与关键词首屏均至少有 5 个完整数据行。1440 × 900 图在表上方，1920 × 1080 图在表右侧，无横向溢出。深色模式检查了表、图和口径标签。 [未计算](../../tmp/p13/ui-a/sol/AC-08-1-uncalculated.png) · [计算中](../../tmp/p13/ui-a/sol/AC-08-2-calculating-keyword.png) · [频次空态](../../tmp/p13/ui-a/sol/AC-08-7-numbers-empty.png) · [关键词失败](../../tmp/p13/ui-a/sol/AC-08-8-failed.png) · [1440](../../tmp/p13/ui-a/sol/AC-08-3-frequency-1440.png) · [1920](../../tmp/p13/ui-a/sol/AC-08-4-frequency-1920.png) · [深色](../../tmp/p13/ui-a/sol/AC-08-5-frequency-dark.png) |
| AC-09 平台口径回归 | 通过 | 五种方法均返回数据并显示灰色“平台口径”标签。维基英文词形频次显示 197 / 49,935 项，用停用词表隐藏前 200 项中的 3 项。对 UD 英文 EWT 的关键词显示 200 / 4,433 项，2-gram 显示 200 / 60,849 项。`language` 的搭配有 71 项，命中分解为 1 项、175 次命中。 [频次](../../tmp/p13/ui-a/sol/AC-09-1-platform-frequency.png) · [关键词](../../tmp/p13/ui-a/sol/AC-09-2-platform-keyword.png) · [n-gram](../../tmp/p13/ui-a/sol/AC-09-3-platform-ngram.png) · [搭配](../../tmp/p13/ui-a/sol/AC-09-4-platform-collocation.png) · [命中分解](../../tmp/p13/ui-a/sol/AC-09-5-platform-breakdown.png) |

## 新问题

| 编号 | 严重度 | 复现步骤 | 实际 | 期望 | 截图 |
| --- | --- | --- | --- | --- | --- |
| B35 | 一般 | 对维基百科英文 1000 篇按 AntConc 口径算频次，使用含 `the`、`of`、`and` 的停用词表。保持“显示已隐藏项”关闭，翻到第二页。 | 隐藏前三名后，第一页仍填满 100 行，范围为第 4–103 名。第二页从第 104 名起。打开隐藏项后，第一页恢复第 1–100 名，页界随开关状态变化。 | 依据 [前端设计 §4.16.4](../frontend-design.md#4164-停用词表)，分页按含隐藏行的行数。关闭时第一页显示第 4–100 名，第二页仍从第 101 名开始。 | [隐藏时第二页](../../tmp/p13/ui-a/sol/AC-04-15-filtered-pagination.png) · [显示时第一页](../../tmp/p13/ui-a/sol/AC-04-16-show-hidden-pagination.png) |
| B36 | 一般 | 进入统计 › 关键词，选择 AntConc 口径，参照选 BE06。点击参数卡“目标”，由维基百科英文 1000 篇改选维基百科中文 1000 篇。 | 参数卡的“目标”可选，改选后顶部共享范围也切到维基百科中文 1000 篇。 | 依据 [前端设计 §4.16.5](../frontend-design.md#4165-关键词设置)，“目标”只读，显示顶部共享范围，由顶部范围控件修改。 | [改选后的目标和共享范围](../../tmp/p13/ui-a/sol/AC-05-11-chinese-target.png) |

本轮创建的两份停用词表已删除，项目默认恢复 AntConc 口径。纯数字样本与本轮保存的统计结果保留供复核。四个测试会话已关闭，检查时 headless Chrome 进程为 0。


## 第二轮回归

2026-12-09（UTC+8）。14 项检查，13 项通过，1 项阻塞。开测及结束时核对 `/index.html`，模块入口均为 `assets/index-Dg8Pppxb.js`。在 Sol 浏览器测试项目使用负责人和查看者账号，agent-browser 0.33.0、Headless Chrome 158.0.0.0，视口 1280 × 720。

| 检查 | 结果 | 实测证据 |
| --- | --- | --- |
| B35 停用词分页 | 通过 | 按修订后的 [前端设计 §4.16.4](../frontend-design.md#4164-停用词表) 核对。隐藏 `the`、`of`、`and` 时，前两页各有 100 行，页首分别是第 4、104 名。打开“显示已隐藏项”后，两页仍各有 100 行，页首改为第 1、101 名。前三行带“停用词”标签，`in` 始终为第 4 名，`music` 始终为第 104 名。 [隐藏第 1 页](../../tmp/p13/ui-a/sol/r2/B35-hidden-page1.png) · [隐藏第 2 页](../../tmp/p13/ui-a/sol/r2/B35-hidden-page2.png) · [显示第 1 页](../../tmp/p13/ui-a/sol/r2/B35-shown-page1.png) · [显示第 2 页](../../tmp/p13/ui-a/sol/r2/B35-shown-page2.png) |
| B36 关键词目标只读 | 通过 | 点击参数卡“目标”未打开选择菜单。从顶部把维基百科英文 1000 篇切成 UD 英文 EWT，参数卡随之更新并保持只读。 [切换前](../../tmp/p13/ui-a/sol/r2/B36-target-readonly.png) · [切换后](../../tmp/p13/ui-a/sol/r2/B36-target-shared.png) |
| 同一份旧结果连续重算 | 通过 | 打开同一份 UD 英文 EWT 平台口径词形频次（16,753 项）。第一次重算完成后离开统计页，再返回并从抽屉重新打开这份旧结果，第二次也生成了独立结果。两份新结果分别为 `f5d42081`、`97f7b24d`，均为 AntConc 口径、16,326 项。 [第一次](../../tmp/p13/ui-a/sol/r2/viewer-recomputed.png) · [第二次](../../tmp/p13/ui-a/sol/r2/AC-06-second-recompute.png) |
| 历史频次停用词表 | 通过 | 先打开使用本轮停用词表的频次，再打开同一语料未使用停用词表的历史频次。“调整参数”显示“不使用”。点击计算得到 48,205 项，`the`、`of`、`and` 位于前三名，结果没有停用词提示。 [有停用词的历史结果](../../tmp/p13/ui-a/sol/r2/stoplist-history-with.png) · [第二份参数](../../tmp/p13/ui-a/sol/r2/stoplist-history-without-params.png) · [计算结果](../../tmp/p13/ui-a/sol/r2/stoplist-history-without-result.png) |
| 空结果放宽门槛 | 通过 | 维基百科英文 1000 篇对 BE06，最低频次 999,999 时 Bonferroni 门槛下为 0 项。点击“改为 p < 0.05（不校正）”，再打开“调整参数”，显示 `p < 0.05（LL ≥ 3.84）`。直接计算后结果仍为 0 项，副条为 `p < 0.05（LL ≥ 3.841）`。 [初始空结果](../../tmp/p13/ui-a/sol/r2/threshold-empty.png) · [放宽后](../../tmp/p13/ui-a/sol/r2/threshold-relaxed.png) · [参数](../../tmp/p13/ui-a/sol/r2/threshold-adjusted.png) · [计算结果](../../tmp/p13/ui-a/sol/r2/threshold-recalculated.png) |
| 查看者权限 | 通过 | 查看者打开负责人已有的频次结果，结果卡无“钉住”，抽屉中该条无删除按钮。查看者可以按 AntConc 口径重算，也可以把最低频次改成 17 后发起新计算，得到 1,386 项。 [负责人结果](../../tmp/p13/ui-a/sol/r2/viewer-platform-result.png) · [抽屉](../../tmp/p13/ui-a/sol/r2/viewer-drawer-permissions.png) · [查看者计算结果](../../tmp/p13/ui-a/sol/r2/viewer-calculated.png) |
| 临时筛选目标与同一语料全库参照 | 通过 | 在检索页选中 S-HF 导出的 2022 年分布。以该筛选条件通过浏览器调用应用的统计接口生成一份关键词测试结果，再从“任务”打开。调整参数后目标保持“S-HF 导出 · 临时筛选”，参照可选“S-HF 导出”全库，计算完成。结果副条显示目标 202 篇、2,453 词次，参照 1,135 篇、13,746 词次。 [目标](../../tmp/p13/ui-a/sol/r2/filtered-target-params.png) · [参照选项](../../tmp/p13/ui-a/sol/r2/filtered-full-reference-option.png) · [计算结果](../../tmp/p13/ui-a/sol/r2/filtered-full-reference-result.png) |
| AC-07 索引状态 | 阻塞 | 上传含英文字母的 73 字节 TXT，提交后转到统计页。上传提示曾短暂遮挡范围控件。样本在范围控件中首次可选时，AntConc 口径可提交计算，返回 1 篇、9 词次、8 词种。未捕获“正在生成 AntConc 口径索引”，因此无法核对该提示是否在就绪后消失。 [上传](../../tmp/p13/ui-a/sol/r2/AC-07-upload-input.png) · [导入提交](../../tmp/p13/ui-a/sol/r2/AC-07-upload-queued.png) · [首次计算](../../tmp/p13/ui-a/sol/r2/AC-07-first-calculation.png) · [就绪结果](../../tmp/p13/ui-a/sol/r2/AC-07-index-ready.png) |

### AC-01 至 AC-06 快速回归

| 用例 | 结果 | 实测证据 |
| --- | --- | --- |
| AC-01 默认口径 | 通过 | 负责人改为平台口径，进入统计时频次默认选中平台口径。查看者在设置中只读。已恢复 AntConc 口径并确认统计页初始值。 [设置](../../tmp/p13/ui-a/sol/r2/AC-01-default-platform.png) · [统计](../../tmp/p13/ui-a/sol/r2/AC-01-stats-platform.png) · [查看者](../../tmp/p13/ui-a/sol/r2/AC-01-viewer-readonly.png) |
| AC-02 口径切换 | 通过 | 频次最低频次改为 7，在平台和 AntConc 间切换后仍为 7，AntConc 最低文档数为默认 1。 [频次参数](../../tmp/p13/ui-a/sol/r2/AC-02-frequency-switch.png) |
| AC-03 AntConc 频次 | 通过 | 打开方法附录，核对 AntConc Word 口径和每百万分母。结果每百万显示三位小数，两页各 100 行，1280 宽无页面横向溢出。 [附录](../../tmp/p13/ui-a/sol/r2/AC-03-method.png) · [频次表](../../tmp/p13/ui-a/sol/r2/B35-hidden-page1.png) |
| AC-04 停用词表 | 通过 | 粘贴新建 3 词的停用词表，保存后自动选中。计算结果隐藏 3 项，打开开关可见原名次与停用词标签。 [选中词表](../../tmp/p13/ui-a/sol/r2/AC-04-stoplist-selected.png) · [显示隐藏项](../../tmp/p13/ui-a/sol/r2/B35-shown-page1.png) |
| AC-05 关键词 | 通过 | 未选参照时“计算”置灰，参照下拉分组展示 BE06，选中后可计算。 [参照分组](../../tmp/p13/ui-a/sol/r2/AC-05-reference-groups.png) · [计算结果](../../tmp/p13/ui-a/sol/r2/threshold-empty.png) |
| AC-06 重算 | 通过 | 旧频次带“平台口径”，点击“按 AntConc 口径重算”得到新结果，旧结果仍可在抽屉中打开。 [旧结果](../../tmp/p13/ui-a/sol/r2/viewer-platform-result.png) · [新结果](../../tmp/p13/ui-a/sol/r2/viewer-recomputed.png) |

### 新问题与清理

未发现需要新增编号的问题。AC-07 仍待捕获生成中状态。

已删除本轮停用词表、字母样本和首轮数字样本。两个测试会话均已关闭，检查时无活动 agent-browser 会话，headless Chrome 进程为 0。 [停用词表清理](../../tmp/p13/ui-a/sol/r2/cleanup-stoplist.png) · [语料清理](../../tmp/p13/ui-a/sol/r2/cleanup-corpora.png)

## 第三轮回归

2026-12-09（UTC+8）。11 项检查，10 项通过，1 项部分通过。查看者的结果删除权限符合预期，确认删除后的页面跳转有误（B37）。开测和结束时请求 `/index.html`，模块入口均为 `assets/index-53IifSf8.js`。在 `http://127.0.0.1:8088` 的 Sol 浏览器测试项目中使用负责人、查看者账号，以 headless agent-browser 0.33.0 在 1280 × 720 视口实测。

| 检查 | 结果 | 实测证据 |
| --- | --- | --- |
| 提交频次后立即切到关键词 | 通过 | 对维基百科英文 1000 篇提交频次后立即切换。关键词页未出现频次结果。返回频次页显示 48,205 项，首屏结果表载入 100 行。 [切到关键词](../../tmp/p13/ui-a/sol/r3/01-keywords-after-frequency-submit.png) · [返回频次](../../tmp/p13/ui-a/sol/r3/01-frequency-completed.png) |
| 历史关键词目标跟随共享范围 | 通过 | 打开 S-HF 导出 2022 年临时筛选对 BE06 的历史结果，目标为 202 篇。在频次页切换到 UD 英文 EWT，回到关键词时参数卡目标同步更新。计算请求使用 UD 英文 EWT 全库，结果为 858 篇、729 项。再次打开同一历史结果，在顶部重选 S-HF 导出后，“临时筛选”消失，计算请求未带年份条件，结果为全库 1,135 篇、80 项。 [历史范围](../../tmp/p13/ui-a/sol/r3/02-keyword-history-filtered.png) · [切换目标](../../tmp/p13/ui-a/sol/r3/02-keyword-target-switched.png) · [UD 结果](../../tmp/p13/ui-a/sol/r3/02-keyword-result-new-scope.png) · [重选同一语料](../../tmp/p13/ui-a/sol/r3/02-keyword-same-corpus-filter-cleared.png) · [全库结果](../../tmp/p13/ui-a/sol/r3/02-keyword-same-corpus-full-result.png) |
| 提交后修改最低频次 | 通过 | 以最低频次 7 提交维基百科英文 1000 篇频次任务，任务排队时改为 19。任务按提交时的 7 完成，得到 9,286 项，点击“调整参数”仍为 19。 [排队时编辑](../../tmp/p13/ui-a/sol/r3/03-frequency-edit-while-running.png) · [参数保留](../../tmp/p13/ui-a/sol/r3/03-frequency-parameters-retained.png) |
| 查看者的计算与删除权限 | 部分通过 | 抽屉中负责人创建的维基英文频次结果没有删除按钮。查看者以最低频次 23 计算 UD 英文 EWT，得到 997 项，自己的结果有删除按钮。确认删除返回 204，详情返回 404，重新打开抽屉后该条消失。确认时页面跳到已删除的结果，见 B37。 [计算结果](../../tmp/p13/ui-a/sol/r3/04-viewer-calculated.png) · [删除入口对照](../../tmp/p13/ui-a/sol/r3/04-viewer-drawer-ownership.png) · [删除确认](../../tmp/p13/ui-a/sol/r3/04-viewer-delete-confirm.png) · [重新打开抽屉](../../tmp/p13/ui-a/sol/r3/04-viewer-deleted.png) |
| 散点图显示并选中隐藏词 | 通过 | UD 英文 EWT 对 BE06，停用词表隐藏 `s`、`t` 时两词未出现在散点图。开启“显示已隐藏项”后出现两个词的散点，悬停 `s` 显示 LL 5,182.753、Dice 0.014，点击该点选中表中带“停用词”标签的第 1 行。 [关闭](../../tmp/p13/ui-a/sol/r3/05-scatter-hidden-off.png) · [开启](../../tmp/p13/ui-a/sol/r3/05-scatter-hidden-on.png) · [点选](../../tmp/p13/ui-a/sol/r3/05-scatter-hidden-selected.png) |

### AC-01 至 AC-06 快速回归

| 用例 | 结果 | 实测证据 |
| --- | --- | --- |
| AC-01 默认口径 | 通过 | 负责人将默认值改为平台口径并收到保存提示。重新加载统计页，频次初始选中平台口径。随后恢复 AntConc 口径并重新加载确认。查看者在项目设置中只读。 [保存](../../tmp/p13/ui-a/sol/r3/AC-01-owner-saved-platform.png) · [统计初始值](../../tmp/p13/ui-a/sol/r3/AC-01-stats-platform-default.png) · [恢复后](../../tmp/p13/ui-a/sol/r3/AC-01-stats-antconc-restored.png) · [查看者](../../tmp/p13/ui-a/sol/r3/AC-01-viewer-readonly.png) |
| AC-02 口径切换 | 通过 | 频次最低频次设为 7，在平台和 AntConc 口径之间切换，两个口径下均保留 7。 [切回 AntConc](../../tmp/p13/ui-a/sol/r3/AC-02-profile-toggle.png) |
| AC-03 AntConc 频次 | 通过 | 计算维基百科英文 1000 篇的频次并打开“方法说明”。附录显示 AntConc Word 口径、657,594 词次和每百万的分母说明。 [频次表](../../tmp/p13/ui-a/sol/r3/01-frequency-completed.png) · [方法附录](../../tmp/p13/ui-a/sol/r3/AC-03-frequency-method.png) |
| AC-04 停用词表 | 通过 | 粘贴新建包含 `s`、`t`、`the` 的停用词表，保存后参数卡自动选中。关键词计算隐藏 2 项，切换显示后保留原名次，带“停用词”标签。 [自动选中](../../tmp/p13/ui-a/sol/r3/AC-04-stoplist-selected.png) · [显示隐藏项](../../tmp/p13/ui-a/sol/r3/05-scatter-hidden-on.png) |
| AC-05 关键词 | 通过 | 初次打开关键词页，“计算”置灰。参照下拉分组展示 BE06，选中后“计算”可用。 [参照分组](../../tmp/p13/ui-a/sol/r3/AC-05-references.png) · [选中 BE06](../../tmp/p13/ui-a/sol/r3/AC-05-be06-selected.png) |
| AC-06 重算 | 通过 | 打开 UD 英文 EWT 的平台口径词形频次结果，按 AntConc 口径重算生成 16,326 项。可从抽屉重新打开原平台结果，仍为 16,753 项。 [平台原结果](../../tmp/p13/ui-a/sol/r3/AC-06-platform-old.png) · [AntConc 新结果](../../tmp/p13/ui-a/sol/r3/AC-06-recomputed.png) · [重新打开原结果](../../tmp/p13/ui-a/sol/r3/AC-06-old-reopened.png) |

### 新问题与清理

| 编号 | 严重度 | 复现步骤 | 实际 | 期望 | 截图 |
| --- | --- | --- | --- | --- | --- |
| B37 | 一般 | 查看者计算一份频次，切到关键词页，打开“统计结果”，从抽屉删除自己刚计算的频次并确认。 | 删除返回 204，但抽屉关闭，页面从关键词切到频次并打开刚删除的结果。已载入的结果仍可显示，未载入时会提示“统计结果不存在”。重新打开抽屉后该条已移除。 | 确认后留在当前统计页，抽屉保持打开并移除该条。 | [关键词页确认](../../tmp/p13/ui-a/sol/r3/B37-confirm-from-keywords.png) · [跳转到已删除的结果](../../tmp/p13/ui-a/sol/r3/B37-delete-opens-cached-result.png) · [结果不存在提示](../../tmp/p13/ui-a/sol/r3/B37-delete-opens-not-found.png) · [重开抽屉](../../tmp/p13/ui-a/sol/r3/B37-deleted-result-reopened.png) |

已删除本轮 8 份统计结果和 1 份停用词表，逐条查验均返回 404。已恢复项目默认 AntConc 口径。已完成的计算任务仍留在任务历史，应用没有删除入口。两个账号均已退出，浏览器会话已关闭。检查时活动 agent-browser 会话和 headless Chrome 进程均为 0。 [结果清理](../../tmp/p13/ui-a/sol/r3/cleanup-stat-results.png) · [停用词表清理](../../tmp/p13/ui-a/sol/r3/cleanup-stoplists.png)

## 第四轮回归

2026-12-09（UTC+8）。指定的 10 项检查全部通过，额外发现 1 项缺陷（B38）。在 `http://127.0.0.1:8088` 开测前和结束后请求 `/index.html`，模块入口均为 `assets/index-Dpp1v_Ht.js`。使用 Sol 浏览器测试项目的负责人、查看者账号，以 headless agent-browser 0.33.0 在 1280 × 720 视口实测。

| 检查 | 结果 | 实测证据 |
| --- | --- | --- |
| 1. 关键词提交后切换口径 | 通过 | 维基百科英文 1000 篇对 UD 英文 EWT，以 AntConc 口径、四项式 LL、Bonferroni 和最低频次 13 提交。任务排队时切换到平台口径。原任务得到 1,244 项，展开“调整参数”仍为平台口径、二项式 LL、全部显示、最低频次 13、前 200。再次提交的请求与该组参数一致，结果为 200 / 4,160 项。另以 BE06 为参照复查，在任务显示“计算中”时切到平台口径。完成后表单仍为平台口径、最低频次 23，参照保持切换后的空值。 [排队时切换](../../tmp/p13/ui-a/sol/r4/01-keywords-platform-during.png) · [任务完成后的表单](../../tmp/p13/ui-a/sol/r4/01-keywords-platform-after.png) · [平台重算结果](../../tmp/p13/ui-a/sol/r4/01-keywords-platform-recalculated.png) · [计算中切换](../../tmp/p13/ui-a/sol/r4/01-keywords-platform-running.png) · [BE06 复查](../../tmp/p13/ui-a/sol/r4/01-keywords-be06-cleared-after.png) |
| 2. 对比参数恢复 | 通过 | 两项分别填 `R4 Language` 与 `language`、`R4 Corpus` 与 `{lemma=corpus}`。切到频次，再从“更多方法”回到对比，四个值均保留。 [切换前](../../tmp/p13/ui-a/sol/r4/02-compare-before.png) · [返回后](../../tmp/p13/ui-a/sol/r4/02-compare-restored.png) |
| 3. 重开同一历史结果 | 通过 | 从抽屉打开 UD 英文 EWT 的平台口径频次历史结果（16,753 项）。最低频次从 1 改为 97，未提交。从抽屉重开同一条，展开参数后恢复为 1。 [原参数](../../tmp/p13/ui-a/sol/r4/03-history-original.png) · [修改后](../../tmp/p13/ui-a/sol/r4/03-history-edited.png) · [重开后](../../tmp/p13/ui-a/sol/r4/03-history-restored.png) |
| 4. 计算中修改最低频次 | 通过 | 维基百科英文 1000 篇以最低频次 25 提交。界面显示“计算中”时改为 29。结果按提交值返回 3,162 项，展开参数仍为 29。另以 7 提交、排队时改为 19，结果为 9,286 项，展开参数仍为 19。 [计算中编辑](../../tmp/p13/ui-a/sol/r4/04-frequency-edited-computing.png) · [结果与参数](../../tmp/p13/ui-a/sol/r4/04-frequency-computing-value-retained.png) · [排队时编辑](../../tmp/p13/ui-a/sol/r4/04-frequency-edited-running.png) · [排队用例结果](../../tmp/p13/ui-a/sol/r4/04-frequency-edited-retained.png) |
| 5. B37 删除后保留抽屉与标签 | 通过 | 查看者从关键词页的抽屉确认删除自己生成的 UD 英文 EWT 频次结果（534 项）。删除返回 204，详情复核返回 404。关键词仍选中，抽屉保持打开，该条已移除。 [删除确认](../../tmp/p13/ui-a/sol/r4/B37-confirm.png) · [删除后](../../tmp/p13/ui-a/sol/r4/B37-after.png) |
| 6. 离开统计页后收到通知 | 通过 | 提交维基百科英文 1000 篇的频次后立即进入检索页。任务完成时，检索页右下角出现“统计完成”和“查看任务”。 [检索页通知](../../tmp/p13/ui-a/sol/r4/06-stat-completed-toast.png) |
| 7a. 提交后切换标签 | 通过 | 查看者提交 UD 英文 EWT 频次后立即切到关键词。关键词未显示频次结果，返回频次后显示 534 项。 [切到关键词](../../tmp/p13/ui-a/sol/r4/07a-switch-to-keywords.png) · [返回频次](../../tmp/p13/ui-a/sol/r4/07a-frequency-result.png) |
| 7b. 关键词范围跟随顶部选择 | 通过 | 打开使用 S-HF 导出临时筛选的历史关键词结果。顶部范围切到 UD 英文 EWT 后，参数卡的只读目标随之更新。请求仅使用 UD 英文 EWT 全库，结果显示目标 858 篇、729 项。 [历史范围](../../tmp/p13/ui-a/sol/r4/07b-history-scope.png) · [切换范围](../../tmp/p13/ui-a/sol/r4/07b-scope-switch.png) · [计算结果](../../tmp/p13/ui-a/sol/r4/07b-scope-result.png) |
| 7c. 查看者删除入口 | 通过 | 查看者自己创建的 534 项频次结果有删除按钮，负责人创建的维基百科英文频次结果（9,286 项）没有删除按钮。 [抽屉权限](../../tmp/p13/ui-a/sol/r4/07c-viewer-ownership.png) |
| 7d. 散点图可点选隐藏词 | 通过 | UD 英文 EWT 对 BE06，停用词表隐藏 `s` 和 `t`。打开“显示已隐藏项”后，两点出现在散点图。悬停 `s` 显示 LL 5,182.753、Dice 0.014，点击选中表中带“停用词”标签的第 1 行。 [隐藏时](../../tmp/p13/ui-a/sol/r4/07d-hidden-off.png) · [打开开关](../../tmp/p13/ui-a/sol/r4/07d-hidden-on.png) · [悬停](../../tmp/p13/ui-a/sol/r4/07d-hidden-tooltip.png) · [点选](../../tmp/p13/ui-a/sol/r4/07d-hidden-selected.png) |

### 新问题与清理

| 编号 | 严重度 | 复现步骤 | 实际 | 期望 | 截图 |
| --- | --- | --- | --- | --- | --- |
| B38 | 一般 | 负责人在关键词参数卡打开停用词表下拉，点“新建停用词表”，填有效名称和词条并保存。两次均复现。 | 新表保存成功并自动选中，字段下方误报“该停用词表已删除，请另选词表”。等候 2 秒后提示仍在，详情请求返回 200。直接点“计算”后提示消失，结果使用了该表。 | 新建成功后自动选中词表，有效词表不显示删除提示。 [前端设计 §4.16.4](../frontend-design.md#4164-停用词表) | [保存后的误报](../../tmp/p13/ui-a/sol/r4/B38-new-stoplist-reported-deleted.png) · [使用新表的计算结果](../../tmp/p13/ui-a/sol/r4/B38-stoplist-accepted-by-calculation.png) |

已删除本轮创建的 11 份统计结果和 2 份停用词表，逐条核查详情均返回 404。已完成的计算任务仍留在任务历史，应用没有删除入口。两个账号均已退出，浏览器会话已关闭，活动 agent-browser 会话与 headless Chrome 进程均为 0。

## 第五轮回归

2026-12-09（UTC+8）。11 项检查全部通过，未发现新问题。开测前和结束后请求 `http://127.0.0.1:8088/index.html`，模块入口均为 `assets/index-DAHg0KBI.js`。在 Sol 浏览器测试项目使用负责人和查看者账号，以 headless agent-browser 0.33.0、Headless Chrome 158.0.0.0 在 1280 × 720 视口实测。

| 检查 | 结果 | 实测证据 |
| --- | --- | --- |
| 1. 重复点击同一个任务托盘链接 | 通过 | 从托盘打开维基百科英文 1000 篇的频次结果（4,447 项），最低频次为 17。改为 97 后未计算，再点同一托盘链接，展开“调整参数”后最低频次恢复为 17。 [原参数](../../tmp/p13/ui-a/sol/r5/01-original.png) · [修改后](../../tmp/p13/ui-a/sol/r5/01-edited.png) · [重开后](../../tmp/p13/ui-a/sol/r5/01-restored.png) |
| 2. 离页保留较早的结果 | 通过 | 先以最低频次 25 计算维基百科英文 1000 篇，返回 3,162 项。再从抽屉打开较早的 4,447 项结果，进入语料库后返回统计，仍显示 4,447 项，最低频次仍为 17。 [刚计算的结果](../../tmp/p13/ui-a/sol/r5/02-new-result.png) · [离开前](../../tmp/p13/ui-a/sol/r5/02-older-before-leaving.png) · [返回后](../../tmp/p13/ui-a/sol/r5/02-older-after-return.png) |
| 3. 返回后任务完成 | 通过 | 以最低频次 30 提交 Tatoeba 中英频次，随即将表单改为 40，进入语料库后返回统计。返回时结果区显示“计算中”，最低频次为 40。任务完成后显示 5,121 项，展开“调整参数”仍为 40。 [返回时计算中](../../tmp/p13/ui-a/sol/r5/03-computing-after-return.png) · [任务完成后](../../tmp/p13/ui-a/sol/r5/03-completed-with-value-40.png) |
| 4. 删除当前显示的较早结果 | 通过 | Tatoeba 中英的新计算完成后，从抽屉打开本轮较早的维基百科英文频次结果（4,447 项）并删除。抽屉保持打开，该条消失，频次页显示“选择参数后点击计算”的空态。 [删除确认](../../tmp/p13/ui-a/sol/r5/04-delete-confirm.png) · [删除后的空态和抽屉](../../tmp/p13/ui-a/sol/r5/04-empty-with-drawer.png) |
| 5. B38 新建停用词表 | 通过 | 在关键词参数卡新建一份包含 3 个词的停用词表。保存后自动选中，保存后及约两秒后均未出现“已删除”提示，随后提交的计算结果也带有该词表。 [保存后](../../tmp/p13/ui-a/sol/r5/B38-stoplist-saved.png) · [两秒后](../../tmp/p13/ui-a/sol/r5/B38-stoplist-still-selected.png) |
| 6a. 计算中切换口径 | 通过 | 维基百科英文 1000 篇对 BE06 按 AntConc 口径提交关键词计算。显示“计算中”时切到平台口径。任务完成后参数卡仍为平台口径、最低频次 23、二项式 LL、全部显示，参照保持空值。 [计算中切换](../../tmp/p13/ui-a/sol/r5/06-profile-switch-during-run.png) · [完成后的参数](../../tmp/p13/ui-a/sol/r5/06-profile-retained-after-completion.png) |
| 6b. 对比参数保留 | 通过 | 两项分别填入 `R5 Language` 与 `language`、`R5 Corpus` 与 `{lemma=corpus}`。切到频次，再从“更多方法”返回对比，四个值均保留。 [离开前](../../tmp/p13/ui-a/sol/r5/07-compare-before.png) · [返回后](../../tmp/p13/ui-a/sol/r5/07-compare-restored.png) |
| 6c. 提交后切换标签 | 通过 | 查看者提交 UD 英文 EWT 频次后立即切到关键词。频次结果未出现在关键词页，切回频次后显示 743 项。 [切到关键词](../../tmp/p13/ui-a/sol/r5/08-keywords-tab.png) · [返回频次](../../tmp/p13/ui-a/sol/r5/08-frequency-return.png) |
| 6d. 关键词范围以顶部选择为准 | 通过 | 打开使用 S-HF 导出临时筛选的历史关键词结果，顶部切为 UD 英文 EWT 后，只读目标随之更新，重算显示目标 858 篇和 729 项。 [历史范围](../../tmp/p13/ui-a/sol/r5/09-history-scope.png) · [切换范围](../../tmp/p13/ui-a/sol/r5/09-shared-scope.png) · [重算结果](../../tmp/p13/ui-a/sol/r5/09-scoped-result.png) |
| 6e. 查看者删除入口 | 通过 | 查看者自己创建的 UD 英文 EWT 频次结果（743 项）有删除按钮。负责人创建的两份维基百科英文频次结果（3,162 项和 4,447 项）无删除按钮。 [抽屉权限](../../tmp/p13/ui-a/sol/r5/10-viewer-deletion-permissions.png) |
| 6f. 离开统计页后的完成通知 | 通过 | 查看者提交维基百科英文 1000 篇的频次后立即进入检索页。任务完成时，检索页右下角出现“统计完成”和“查看任务”。 [完成通知](../../tmp/p13/ui-a/sol/r5/11-completion-toast-off-page.png) |

本轮创建的 10 份统计结果和 1 份停用词表均已删除，删除请求均返回 204，对应条目已从列表移除。已完成的计算任务仍留在任务历史，应用没有删除入口。两个账号均已退出，活动 agent-browser 会话和 headless Chrome 进程均为 0。 [负责人结果清理](../../tmp/p13/ui-a/sol/r5/cleanup-owner-results.png) · [查看者结果清理](../../tmp/p13/ui-a/sol/r5/cleanup-viewer-results.png) · [停用词表清理](../../tmp/p13/ui-a/sol/r5/cleanup-stoplist.png)
