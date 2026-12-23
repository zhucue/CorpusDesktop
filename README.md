<div align="center">

# 语料检索、分析与标注研究平台

面向高校外语、翻译和语言学研究生，在网页上检索、统计和标注语料，所有计数与 AntConc 一致。

[功能](#功能) · [界面](#界面) · [查询语法](#查询语法) · [架构](#架构) · [快速开始](#快速开始) · [文档](#文档) · [进度](#进度)

</div>

---

## 功能

| | 模块 | 能做什么 |
| :-: | --- | --- |
| 🧭 | **课题** | 每个研究课题一个工作台：概览列出保存的检索与统计、语料、标注进度和进行中的任务，顶部直接检索；左栏随时回到任一条保存的结果 |
| 🗂️ | **语料** | 导入 TXT / DOCX / PDF / CSV / TSV / XLSX / JSONL / CoNLL-U / TMX / Tatoeba 和两份按行对齐的 TXT，按正文去重；中、英、日、法、德、西、俄自动分词和标注，已分好词的中文可保留原分词，语言自动识别；文档表像 Excel 一样直接改元数据、批量改、粘贴一列，筛选后存为子库；整篇阅读，平行语料左右对照；语义索引；内置语料带许可署名 |
| 🔍 | **检索** | 查询式：词、`st*e` 通配、`词/n`、`$N` 间隔、`\|`、`+`/`-` 同句条件、`{pos= dep= lemma=}` 属性、`[标签]` 标注；按字符匹配；可选区分大小写、不跨句不跨标点；简繁通查；平行语料译文条件（对齐句含 / 不含）；结果的筛选（同句、左右窗口）、排序和随机抽样排成一行，逐项增删；语义检索（输入一句话找相近句）；KWIC、上下文、对齐句、分布条、导出、整洁数据导出；从结果一键分解命中、看每篇文档的分布、候选译法、抽样编码 |
| 📊 | **统计** | 一词概览：输入一个词，一屏看到频次、分布、搭配、n-gram 与例句；标点、数字不计入总词数；频次与离散度（DP / DPnorm / Juilland D）· n-gram · 搭配（LL / MI / MI3 / T / Z / Dice / LogDice / ΔP）· 关键词（LL 与 Bonferroni 门槛、Dice / log ratio 及 95% 区间 / %DIFF / odds ratio、负关键词、指定词、停用词表）· 命中分解 · 候选译法（Dice / LL，可选停用词表）· 每篇文档的分布 · 文本指标（TTR / STTR / MTLD / 词汇密度 / 依存距离 / Flesch）· 词汇等级（内置 NGSL，可上传 HSK 等词表）· 多项对比与历时（Wilcoxon / Mann-Whitney / Spearman）· 词汇画像与近义词对比 · 标注与对齐统计；点表中一行，旁边就是例句；论文用图（SVG 或 600 dpi PNG，整页、半页两种宽度）；整洁数据导出（每篇一行 + codebook，SPSS、R 可直接打开）；方法附录（参数、公式、文献，GB/T 7714 / APA，DOCX） |
| ✏️ | **标注** | 词性、依存、片段、关系、双语对齐五类层；Agent 预标 → 人工校对（弧线拖拽、连线对齐、全键盘）；片段与关系在整篇正文上划选打标，写改正和备注；检索结果抽样编码表，逐条选编码、写备注（占有效例句的比例、估计全库条数与 95% Wilson 区间）；多人一致性 κ / α 与仲裁；导出 CoNLL-U / Standoff（.ann）/ JSON / TMX / XLSX；片段标注与语料可导出 .qdpx，到 MAXQDA、NVivo、ATLAS.ti、QualCoder 中继续编码（单向，已用 QualCoder 4.0 核对） |
| 📚 | **资料** | 文献（PDF / DOCX / MD / URL）、可直接编辑的术语表（语料抽取、译名、批量确认、TBX）、标注规范、研究笔记；综合、按意思或按字面检索，回答带出处 |
| 🤖 | **助手** | 对话调用检索、统计、标注和资料，数字与页面相同；五个研究流程（关键词分析、近义词辨析、译法研究、学习者偏误分析、方法章节）；回答里直接给出例句表、图、依存树和对齐图；在任意页面右侧打开 |
| ⚡ | **全局** | 摘录（插入例句、表和图，导出 Word）、命令面板 `Ctrl K`、任务面板、快捷键 `?`、深色模式、首次引导、帮助页（查询语法示例一键检索、计数规则、导入格式、统计指标公式与文献、权限、常见错误） |
| 🔐 | **账号与管理** | 管理员在管理后台新建账号（一次性临时密码）或生成邀请链接、重置密码、停用 / 启用、设管理员，并查看全部课题（改派负责人、恢复）、各课题任务的状态与耗时（可取消，看不到内容）、内置语料、模型用量、审计、反馈与系统状态；临时密码登录后强制改密；每人月度模型 token 上限；删除的课题 7 天内可恢复，过期导出自动清理；头像菜单可反馈问题；"数据与隐私"列出数据存放与发送到外部模型的操作 |

## 界面

<table>
<tr>
<td width="50%"><img src="doc/screenshots/overview.png" alt="课题概览：顶部检索框，下面是保存的检索与统计、语料和标注进度"/><br/><sub>课题概览：直接检索，或从保存的检索与统计、标注进度接着做</sub></td>
<td width="50%"><img src="doc/screenshots/search.png" alt="检索：play 的各词形、同句含 role，抽样 30 条的例句表"/><br/><sub>检索：筛选、排序、抽样排成一行，可逐项增删</sub></td>
</tr>
<tr>
<td><img src="doc/screenshots/word.png" alt="一词概览：water 的频次与分布、搭配、n-gram 三张卡和例句"/><br/><sub>一词概览：输入一个词，一屏看频次、分布、搭配、n-gram 和例句</sub></td>
<td><img src="doc/screenshots/stats.png" alt="搭配：左侧为 play 右侧的搭配词表，选中 role，右侧列出它的例句"/><br/><sub>统计：点搭配表中的一行，旁边列出例句</sub></td>
</tr>
<tr>
<td><img src="doc/screenshots/documents.png" alt="文档表：学习者作文的年级、母语、年份、体裁、分数，正在改一格体裁"/><br/><sub>文档表：在格里直接改元数据，可筛选、批量改、粘贴一列</sub></td>
<td><img src="doc/screenshots/reading.png" alt="阅读页：英汉平行语料左右对照，第 14 句浅蓝底"/><br/><sub>阅读页：平行语料逐句对照，从例句的出处定位到句</sub></td>
</tr>
<tr>
<td><img src="doc/screenshots/annotate-span.png" alt="阅读编码：作文正文上的偏误片段、关系弧线、标签条带和右侧片段卡片"/><br/><sub>阅读编码：在整篇作文上标片段、连关系，写改正和备注</sub></td>
<td><img src="doc/screenshots/align.png" alt="双语词级对齐：英文词与中文词的连线，实线为已确认，虚线为建议"/><br/><sub>词级对齐：模型先连线，人工确认或改</sub></td>
</tr>
<tr>
<td><img src="doc/screenshots/agreement.png" alt="一致性：两名标注者的 κ 矩阵、按标签的 κ 和分歧列表"/><br/><sub>一致性：κ、α、按标签的 κ，逐条仲裁分歧</sub></td>
<td><img src="doc/screenshots/assistant.png" alt="助手：回答里有 water 搭配词的条形图和 water supply 的例句表"/><br/><sub>助手：回答里直接给出图和例句表，点开就是检索与统计的结果</sub></td>
</tr>
<tr>
<td><img src="doc/screenshots/excerpts.png" alt="摘录：一条双语例句、一张搭配表和一张搭配网络图"/><br/><sub>摘录：例句、表和图带着出处收在一处，勾选后导出 Word</sub></td>
<td><img src="doc/screenshots/dark.png" alt="深色模式：play 右侧搭配词的表与搭配网络图"/><br/><sub>深色模式：搭配表与搭配网络图</sub></td>
</tr>
</table>

## 查询语法

| 示例 | 含义 |
| --- | --- |
| `语言`；`language` | 一个词，不分大小写 |
| `语言/n`；`研究/vn`；`/v` | 词加词性；`/v` 为任意动词 |
| `/"v"`；`{pos="v"}` | 加引号只查 `v` 这一个标签，不含 `vn`、`vd` 等细类 |
| `自己 的 语言`；`go to` | 相邻的词，用空格隔开 |
| `语言 $3 文化`；`语言 $2-5 文化` | 中间最多隔 3 个词；隔 2 到 5 个词 |
| `语言\|文化` | 或 |
| `语言 +文化`；`语言 -文化`；`需要/v +工作` | 同句有、没有另一个词；数的是前面的词 |
| `the *`；`wom?n`；`语?` | `*` 单独写是任意一个词，写在词里是任意几个字母；`?` 是词里任意一个字符 |
| `{lemma=go}`；`{lemma=take} $3 place` | 词元：go、goes、went 一起查 |
| `people{dep=nsubj}`；`{pos=VERB,dep=root}` | 依存关系。需要有依存标注的语料或标注层 |
| `[偏误:时态]`；`go[时态]` | 片段标签。需要片段标注层 |

标点、数字和符号不是词，查不到：`well-known` 写作 `well known`。普通词和短语默认可跨句、跨标点，与 AntConc 相同；带词性、词元、标注、同句或译文条件时默认不跨，可在检索页改。

三项计数（命中 / 句 / 文档）分开返回，总数未算完显示"计算中"，不用已返回行数冒充总数。

## 架构

![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.115-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Ant%20Design](https://img.shields.io/badge/Ant%20Design-5-0170FE?logo=antdesign&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16%20%2B%20pgvector-4169E1?logo=postgresql&logoColor=white)
![CWB](https://img.shields.io/badge/CWB-3.5-555)
![Pi%20SDK](https://img.shields.io/badge/Pi%20SDK-1.4-1570EF)
![OpenUI](https://img.shields.io/badge/OpenUI-Lang-1570EF)

```mermaid
flowchart LR
  B[浏览器<br/>React 19 · Ant Design · ECharts · OpenUI] -->|/api| N[nginx]
  B -->|/agent SSE| N
  N --> A[api<br/>FastAPI]
  N --> G[agent<br/>Node · Pi SDK]
  G -->|Bearer 工具调用| A
  G --> M[(对话模型<br/>OpenAI 兼容)]
  A --> P[(PostgreSQL 16<br/>pgvector)]
  A --> C[CWB 索引]
  W[worker / worker-light<br/>PostgreSQL 队列] --> P
  W --> C
  W --> S[jieba · Stanza · MiniLM]
```

- **engine/**：解析、分词标注、CWB 建索引与检索、查询语法编译、统计、资料、对齐、一致性 — 纯 Python 包，不碰数据库
- **services/api**：权限、业务状态、接口；**services/worker**：导入、索引、统计、预标、导出、资料处理任务（心跳、分队列）
- **services/agent**：Pi SDK 会话 + customTools + OpenUI Lang 流式输出；工具与手动操作共用同一套接口
- 唯一 `jobs` 表、本地卷、单机 Compose；没有消息队列和对象存储

## 快速开始

```bash
cp deploy/.env.example deploy/.env   # 填 POSTGRES_PASSWORD、PUBLIC_ORIGIN；对话模型填 MODEL_BASE_URL / MODEL_API_KEY / MODEL_ID
npm ci --prefix apps/web && npm run web:build
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build
docker compose --env-file deploy/.env -f deploy/compose.yaml exec api python scripts/create_account.py --email you@example.edu --admin
```

打开 http://localhost:8080，引导会带你建课题、选语料、做第一次检索。内置语料用 `scripts/import_builtin.py tatoeba | ud | wiki` 导入；备份恢复用 `scripts/backup.sh` / `restore.sh`。

<details>
<summary><b>本地开发与测试</b></summary>

```bash
uv sync --frozen && npm ci --prefix apps/web && npm ci --prefix services/agent

uv run --frozen --with pytest pytest tests/engine -k "not cwb and not nlp" -q   # 纯 Python
npm run check                                                                   # 前端类型检查、构建、vitest
npm run agent:test                                                              # 助手服务（假模型）
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm test      # api + engine（真实 PostgreSQL、CWB、Stanza）
STACK_URL=http://localhost:8080 uv run pytest tests/integration -s              # 权限矩阵，对运行栈
```

`npm run web:dev` 起 5173 开发页（代理 /api、/agent），`PUBLIC_ORIGIN` 需加 `http://127.0.0.1:5173`。

</details>

<details>
<summary><b>工程结构</b></summary>

```text
apps/web/          前端
services/api/      FastAPI 接口与 Alembic 迁移
services/worker/   任务执行器
services/agent/    Pi 助手服务
engine/            语料引擎
scripts/           账号、内置语料导入、性能基线、备份恢复
contracts/         每阶段接口契约 p1–p21
deploy/            Compose、Dockerfile、nginx
doc/               设计文档（Markdown 维护源 + Word）、设计稿、审查记录
tests/             pytest · vitest · node:test
```

</details>

## 文档

| 文档 | 内容 |
| --- | --- |
| [平台重构设计](doc/语料检索分析与标注研究平台重构设计.docx) · [md](doc/platform-redesign.md) | 定位、功能、数据模型、查询语法、统计、标注、资料、Agent、架构、计划与验收 |
| [前端整体设计方案](doc/前端整体设计方案.docx) · [md](doc/frontend-design.md) | 视觉系统、页面、组件、动效、交互与各阶段实现记录；设计稿 [doc/ui-design](doc/ui-design/index.html) 可直接打开 |
| [部署手册](doc/部署手册.docx) · [md](doc/deployment.md) | 环境、服务、变量、启动、维护任务、账号管理、健康检查、升级、备份恢复、故障 |
| [验收记录](doc/验收记录.docx) · [md](doc/acceptance.md) | 干净环境两条研究流程的步骤、耗时与截图 |
| [contracts/](contracts/) | p1 语料与检索 · p2 统计与 Agent · p3 词性依存标注 · p4 资料 · p5 片段对齐一致性 · p6 收尾 · p7 正确性与上线前 · p8 研究能力 P0 · p9 多人运营 · p10 研究能力 P1 · p11 剩余缺憾与安全加固 · p12 示例与邀请 · p13 AntConc 对齐（含 p13-2、p13-3） · p14 现场保留与缺陷修复 · p15 统一计数与数字一致 · p16 新外壳 · p17 摘录与 Word 导出 · p18 .qdpx 导出 · p19 可直接编辑的表 · p20 阅读页与阅读编码页 · p21 一词概览与后处理链 |
| [doc/reviews/](doc/reviews/) · [change-log](doc/change-log.md) | 审查记录与变更原因日志；协作规范 [AGENTS.md](AGENTS.md) |

## 进度

| 阶段 | 内容 | 状态 |
| --- | --- | :-: |
| P1 | 语料导入、索引、检索、子库、导出 | ✅ |
| P2 | 五种统计、证据篮（现为摘录）、Pi 助手服务、OpenUI 组件、前端定稿 | ✅ |
| P3 | 词性与依存标注层、预标、校对、属性查询、CoNLL-U | ✅ |
| P4 | 文献、术语、规范、笔记、混合检索 | ✅ |
| P5 | 片段与关系、双语对齐、多人一致性与仲裁、brat / TMX | ✅ |
| P6 | 前端完成度审查、权限回归、备份恢复、内置语料（维基、UD、Tatoeba 第 1 批）、干净环境验收；性能基线暂停 | ✅ |
| P7 批次 1 | 检索完整计数与稳定翻页、删除影响提示、助手页面上下文、证据篮（现为摘录）清空本人条目、账号生命周期、数据与隐私、健康检查与告警 | ✅ |
| P8 批次 2 | 命中分解、离散度、效应量、平行语料译法与译文条件、抽样编码、方法附录与引用、助手 5 个新工具 | ✅ |
| P9 批次 3 | 模型用量与限额、管理员跨课题视图、审计日志、课题软删除与恢复、每日维护清理、站内反馈、任务可中断取消、索引自动重建、非中英文语料报错、安全响应头 | ✅ |
| P10 批次 4 | 文本指标、词汇等级画像、整洁数据导出、多项对比与检验、Word Sketch 与近义词对比、语义检索、PDF / XLSX / JSONL 导入与去重、日法德西俄五种语言、助手研究流程 Skills | ✅ |
| P11 批次 5a | 纯属性查询结果集与后台计数、检索导出读结果集、结果内筛选、统计合并大小写、简繁通查、按子库建层与模型调用估算、对齐目标句分页、长文献分段摘要、笔记版本冲突、证据唯一约束、帮助页、解压上限、网页导入防 DNS 重绑定、账号查找限流、上传许可与进度、模型请求重试 | ✅ |
| P12 | 示例课题（免登录浏览、现场检索）、邀请链接、窄屏布局、静态资源压缩与缓存 | ✅ |
| P13 第一期 | 频次、关键词、n-gram、搭配、命中分解与 KWIC 按 AntConc 计算，保留原分词导入、繁体词典、停用词表、内置 BE06 参照词表、方法说明 | ✅ |
| P13 第二期 | 统计结果与检索在 AntConc 中复现（步骤、复现包、语料文本下载）；上传 AntConc 导出与平台逐行核对，写出差异原因 | ✅ |
| P13 第三期 | 本机桌面助手：配对后在学生自己的电脑上批量运行 AntConc，回传截图、导出与来源清单并自动核对（`contracts/p13-3.md`）；截图加入摘录未做 | 🚧 |
| P14 | 离开再回来恢复现场、打开结果不改当前范围、结果表与网络图等缺陷修复 | ✅ |
| P15 | 全平台统一按 AntConc 计数；检索、抽样、统计、证据、方法附录与助手沿用同一份检索条件；每篇文档的分布与可在 SPSS、R 中复现的检验；按行对齐的双语导入；候选译法停用词表、帮助"计数规则"；论文图表导出 | ✅ |
| P16 | 新外壳：课题概览、左栏分区与保存的检索与统计、检索与统计工作区、结果旁看例句、最近结果、课题设置与管理后台 | ✅ |
| P17 | 摘录：各页插入例句、统计行、整张表和图，标出来源数据是否变化，按勾选导出 Word（三线表、例句编号、出处、方法附录）与例句表 | ✅ |
| P18 | 片段标注与语料导出 .qdpx | ✅ |
| P19 | 可直接编辑的文档表、抽样编码表与术语表：在格里改、批量改、粘贴一列；按条件存为子库 | ✅ |
| P20 | 整篇阅读，从例句的出处定位到句；片段与关系在整篇正文上编码，标签条带、改正、备注、待办 | ✅ |
| P21 | 一词概览；检索结果的筛选、排序与抽样排成一行，随保存的检索、链接和导出保留 | ✅ |

每个阶段：写契约 → 三方并行实现 → 整栈联调（真实 PostgreSQL、CWB、Stanza、真实模型）→ 验收 → 按功能提交。
