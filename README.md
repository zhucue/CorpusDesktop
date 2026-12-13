<div align="center">

# 语料检索、分析与标注研究平台

**类 CCL 检索 · 统计分析 · Agent 预标 + 可视化校对 · 知识库 · 内置研究助手**

面向高校外语、翻译和语言学研究生的一体化语料研究平台

![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.115-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Ant%20Design](https://img.shields.io/badge/Ant%20Design-5-0170FE?logo=antdesign&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16%20%2B%20pgvector-4169E1?logo=postgresql&logoColor=white)
![CWB](https://img.shields.io/badge/CWB-3.5-555)
![Pi%20SDK](https://img.shields.io/badge/Pi%20SDK-1.4-1570EF)
![OpenUI](https://img.shields.io/badge/OpenUI-Lang-1570EF)
![Tests](https://img.shields.io/badge/tests-511%20py%20%7C%20188%20web%20%7C%2058%20agent-2E7D5A)

[功能](#功能) · [界面](#界面) · [查询语法](#查询语法) · [架构](#架构) · [快速开始](#快速开始) · [文档](#文档) · [进度](#进度)

</div>

---

## 功能

| | 模块 | 能做什么 |
| :-: | --- | --- |
| 🗂️ | **语料库** | 导入 TXT / DOCX / PDF / CSV / TSV / XLSX / JSONL / CoNLL-U / TMX / Tatoeba，按正文去重；中文 jieba，英日法德西俄 Stanza 自动分词词性依存，语言自动识别；元数据子库；语义索引；内置语料带许可署名 |
| 🔍 | **检索** | 类 CCL 查询式：词、`st*e` 通配、`词/n`、`$N` 间隔、`\|`、`+`/`-` 同句条件、`{pos= dep= lemma=}` 属性、`[标签]` 标注；中文可整词或按字符匹配；可选不跨句、不跨标点；简繁通查（默认关）；平行语料译文条件（对齐句含 / 不含）；结果内筛选（追加同句条件重新检索）；语义检索（输入一句话找相近句）；KWIC、上下文、对齐句、分布条、导出、整洁数据导出；从结果一键分解命中、统计译法、抽样编码 |
| 📊 | **统计** | 词与总词数按 AntConc 的规则，不含标点和数字；频次与离散度（DP / DPnorm / Juilland D）· n-gram · 搭配（LL / MI / MI3 / T / Z / Dice / LogDice / ΔP）· 关键词（LL 与 Bonferroni 门槛、Dice / log ratio 及 95% 区间 / %DIFF / odds ratio、负关键词、指定词、停用词表）· 命中分解 · 平行语料译法（Dice / LL）· 分布 · 文本指标（TTR / STTR / MTLD / 词汇密度 / 依存距离 / Flesch）· 词汇等级（内置 NGSL，可上传 HSK 等词表）· 多项对比与历时（Mann-Whitney / Spearman）· Word Sketch 与近义词对比 · 标注与对齐统计；每个数字都能回到例句；整洁数据导出（每篇一行 + codebook，R / pandas 直读）；方法附录（参数、公式、文献，GB/T 7714 / APA，DOCX） |
| ✏️ | **标注** | 词性、依存、片段、关系、双语对齐五类层；Agent 预标 → 人工校对（弧线拖拽、拖选打标、连线对齐、全键盘）；检索结果抽样编码（比例、95% Wilson 区间、估计命中数）；多人一致性 κ / α 与仲裁；导出 CoNLL-U / brat / JSON / TMX / XLSX |
| 📚 | **知识库** | 文献（PDF / DOCX / MD / URL）、术语表（语料抽取、译名、TBX）、标注规范、研究笔记；向量 + 关键词混合检索，回答带出处 |
| 🤖 | **助手** | 基于 Pi SDK 的内置 Agent，53 个业务工具与五个研究流程（关键词分析、近义词辨析、译法研究、学习者偏误分析、方法章节）；回答内嵌 KWIC 表、频次图、依存树、对齐图、术语卡、知识引用、命中分解表、译法表、Word Sketch、近义词对比、对比图等 19 种 OpenUI 组件；独立页 + 任意页面右侧抽屉 |
| ⚡ | **全局** | 证据篮（钉住任何命中或数字）、命令面板 `Ctrl K`、任务托盘、快捷键 `?`、深色模式、首次引导页、帮助页（查询语法示例一键检索、导入格式、统计指标公式与文献、权限、常见错误） |
| 🔐 | **账号与管理** | 管理员在设置 › 管理中新建账号（一次性临时密码）、重置密码、停用 / 启用、设管理员，并查看全部项目（改派负责人、恢复）、全部任务（取消）、模型用量、审计、反馈与系统状态；临时密码登录后强制改密；每人月度模型 token 上限；删除的项目 7 天内可恢复，过期导出自动清理；顶栏反馈；"数据与隐私"列出数据存放与发送到外部模型的操作 |

## 界面

<table>
<tr>
<td width="50%"><img src="doc/screenshots/search.png" alt="检索：查询式、三项计数、分布条、KWIC 与上下文"/><br/><sub>检索 — 查询式辅助、计数、分布条、KWIC、上下文与对齐句</sub></td>
<td width="50%"><img src="doc/screenshots/assistant.png" alt="助手：工具调用与 OpenUI 组件"/><br/><sub>助手 — 真实模型调用工具后渲染 KWIC 表与频次图</sub></td>
</tr>
<tr>
<td><img src="doc/screenshots/annotate-dep.png" alt="依存标注校对"/><br/><sub>标注 — 依存弧线拖拽改中心词，键盘流校对</sub></td>
<td><img src="doc/screenshots/annotate-span.png" alt="片段标注"/><br/><sub>标注 — 学习者偏误片段标注，Agent 预标后人工确认</sub></td>
</tr>
<tr>
<td><img src="doc/screenshots/align.png" alt="双语对齐"/><br/><sub>标注 — 双语词级对齐连线编辑</sub></td>
<td><img src="doc/screenshots/agreement.png" alt="多人一致性"/><br/><sub>标注 — 多人一致性 κ 矩阵、分歧与仲裁</sub></td>
</tr>
<tr>
<td><img src="doc/screenshots/knowledge.png" alt="知识库"/><br/><sub>知识库 — 混合检索、片段高亮与出处</sub></td>
<td><img src="doc/screenshots/dark.png" alt="深色模式"/><br/><sub>深色模式</sub></td>
</tr>
</table>

## 查询语法

| 写法 | 含义 |
| --- | --- |
| `语言` `language` | 整个词，不分大小写；单个中文词可改为按字符匹配 |
| `语言/n` `/v` | 词 + 词性（UPOS 或 ICTCLAS 短标签） |
| `语言 文化` | 相邻，中间的标点和数字不占位 |
| `语言 $3 文化` `$2-5` | 词距 |
| `语言\|语法` | 或 |
| `翻译/v +文化` `-文化` | 同句含 / 不含（以主查询为锚计数） |
| `st*e` `th??` `*` | 词内零或多个字符、一个字符、任意一个词 |
| `"语言"` | 同 `语言`，打开简繁通查时不转换 |
| `{dep=nsubj}` `学生{dep=nsubj}` `{pos=VERB,dep=root}` | 依存、词性、词元属性（系统层或指定标注层） |
| `[偏误:时态]` `go[时态]` | 片段标签 |

标点、数字和符号不是词，查不到：`well-known` 写作 `well known`。普通词和短语默认可跨句、跨标点，与 AntConc 相同；带词性、属性、标签、同句或译文条件时默认不跨，可在检索页改。

三项计数（命中 / 句 / 文档）分开返回，总数未算完显示"计算中"，不用已返回行数冒充总数。

## 架构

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

- **engine/**：解析、分词标注、CWB 建索引与检索、查询语法编译、统计、知识库、对齐、一致性 — 纯 Python 包，不碰数据库
- **services/api**：权限、业务状态、接口；**services/worker**：导入、索引、统计、预标、导出、知识库任务（心跳、分队列）
- **services/agent**：Pi SDK 会话 + customTools + OpenUI Lang 流式输出；工具与手动操作共用同一套接口
- 唯一 `jobs` 表、本地卷、单机 Compose；没有消息队列和对象存储

## 快速开始

```bash
cp deploy/.env.example deploy/.env   # 填 POSTGRES_PASSWORD、PUBLIC_ORIGIN；对话模型填 MODEL_BASE_URL / MODEL_API_KEY / MODEL_ID
npm ci --prefix apps/web && npm run web:build
docker compose --env-file deploy/.env -f deploy/compose.yaml up -d --build
docker compose --env-file deploy/.env -f deploy/compose.yaml exec api python scripts/create_account.py --email you@example.edu --admin
```

打开 http://localhost:8080 → 引导页会带你建项目、导入语料、第一次检索、试试助手。内置语料用 `scripts/import_builtin.py tatoeba | ud | wiki` 导入；备份恢复用 `scripts/backup.sh` / `restore.sh`。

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
contracts/         每阶段接口契约 p1–p11
deploy/            Compose、Dockerfile、nginx
doc/               设计文档（Markdown 维护源 + Word）、设计稿、审查记录
tests/             pytest · vitest · node:test
```

</details>

## 文档

| 文档 | 内容 |
| --- | --- |
| [平台重构设计](doc/语料检索分析与标注研究平台重构设计.docx) · [md](doc/platform-redesign.md) | 定位、功能、数据模型、查询语法、统计、标注、知识库、Agent、架构、计划与验收 |
| [前端整体设计方案](doc/前端整体设计方案.docx) · [md](doc/frontend-design.md) | 视觉系统、页面、组件、动效、交互与各阶段实现记录；设计稿 [doc/ui-design](doc/ui-design/index.html) 可直接打开 |
| [部署手册](doc/部署手册.docx) · [md](doc/deployment.md) | 环境、服务、变量、启动、维护任务、账号管理、健康检查、升级、备份恢复、故障 |
| [验收记录](doc/验收记录.docx) · [md](doc/acceptance.md) | 干净环境两条研究流程的步骤、耗时与截图 |
| [contracts/](contracts/) | p1 语料与检索 · p2 统计与 Agent · p3 词性依存标注 · p4 知识库 · p5 片段对齐一致性 · p6 收尾 · p7 正确性与上线前 · p8 研究能力 P0 · p9 多人运营 · p10 研究能力 P1 · p11 剩余缺憾与安全加固 |
| [doc/reviews/](doc/reviews/) · [change-log](doc/change-log.md) | 审查记录与变更原因日志；协作规范 [AGENTS.md](AGENTS.md) |

## 进度

| 阶段 | 内容 | 状态 |
| --- | --- | :-: |
| P1 | 语料导入、索引、类 CCL 检索、子库、导出 | ✅ |
| P2 | 五种统计、证据篮、Pi 助手服务、OpenUI 组件、前端定稿 | ✅ |
| P3 | 词性与依存标注层、预标、校对、属性查询、CoNLL-U | ✅ |
| P4 | 知识库：文献、术语、规范、笔记、混合检索 | ✅ |
| P5 | 片段与关系、双语对齐、多人一致性与仲裁、brat / TMX | ✅ |
| P6 | 前端完成度审查 ✅ · 权限回归 ✅ · 备份恢复 ✅ · 内置语料（维基、UD、Tatoeba 第 1 批）✅ · 性能基线 ⏸ · 干净环境验收 ✅ | 🔄 |
| P7 批次 1 | 检索完整计数与稳定翻页、删除影响提示、助手页面上下文、证据篮清空本人条目、账号生命周期、数据与隐私、健康检查与告警 | ✅ |
| P8 批次 2 | 命中分解、离散度、效应量、平行语料译法与译文条件、抽样编码、方法附录与引用、助手 5 个新工具 | ✅ |
| P9 批次 3 | 模型用量与限额、管理员跨项目视图、审计日志、项目软删除与恢复、每日维护清理、站内反馈、任务可中断取消、索引自动重建、非中英文语料报错、安全响应头 | ✅ |
| P10 批次 4 | 文本指标、词汇等级画像、整洁数据导出、多项对比与检验、Word Sketch 与近义词对比、语义检索、PDF / XLSX / JSONL 导入与去重、日法德西俄五种语言、助手研究流程 Skills | ✅ |
| P11 批次 5a | 纯属性查询结果集与后台计数、检索导出读结果集、结果内筛选、统计合并大小写、简繁通查、按子库建层与模型调用估算、对齐目标句分页、长文献分段摘要、笔记版本冲突、证据唯一约束、帮助页、解压上限、网页导入防 DNS 重绑定、账号查找限流、上传许可与进度、模型请求重试 | ✅ |

每个阶段：写契约 → 三方并行实现 → 整栈联调（真实 PostgreSQL、CWB、Stanza、真实模型）→ 验收 → 按功能提交。
