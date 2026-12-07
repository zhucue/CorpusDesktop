# P12 浏览器实测

26 条用例，21 通过、3 失败、2 阻塞。示例项目已恢复开放，保留检索例句和译法两段演示对话、自定义获取账号说明及本轮测试数据。

## 环境

| 项目 | 实际环境 |
| --- | --- |
| 实测日期 | 2026-12-06（UTC+8） |
| 测试地址 | http://127.0.0.1:8088 |
| 部署 | 开测前请求 `/index.html`，模块入口为 `/assets/index-6KK2b48A.js`，与派发一致。迁移 0014 由主执行者确认。 |
| 浏览器 | agent-browser 0.33.0，HeadlessChrome 158.0.0.0，Windows。管理员、访客、邀请开通使用独立会话。 |
| 视口 | 常规 1440 × 900；窄屏 1024、1100、1280、1366、1440 × 800；开通页另测 390、360 × 800。 |
| 账号 | sol-admin@example.edu；访客使用示例会话；邀请开通使用本轮测试邮箱。 |
| 服务 | `/api/health` 返回 `ok=true, db=true`；`/agent/health` 返回 `ok=true, model_id=deepseek-flash`。两段公开对话均由模型实际生成。 |
| 截图 | `tmp/p12-browser/shots/`。 |

## 用例结果

| 用例 | 结果 | 备注与截图 |
| --- | --- | --- |
| DM-01 | 通过 | 示例未开放时登录页无入口。直接打开 `/demo`，显示“示例项目暂未开放”和“去登录”。DM-01-1-login.png、DM-01-2-closed.png。 |
| DM-02 | 通过 | “确认公开”正文列出公开的语料、统计、标注、知识库、选中对话、成员姓名与邮箱。项目表中由该管理员负责的使用中项目可设为示例，其他负责人行只有“改派负责人”。选择第 3 段后其余未选项禁用。另用本轮邀请开通账号在同项目完成一段对话，管理员列表未出现该对话。保存自定义说明后公开接口读到原文，“恢复默认”再保存读到默认说明。字数与按钮叠压见 B22。DM-02-1-confirm.png、DM-02-2-config.png、DM-02-3-three-cap.png。 |
| DM-03 | 通过 | 从登录页点“浏览示例项目”直达检索，范围为 Tatoeba 中英，打开保存的 `翻译/v`，结果为 38 次、34 句，与管理员检索一致。顶部显示“示例项目，只能浏览和检索”，左栏有同一真实项目名称、底部“未登录”和“登录”，无“设置”或“反馈问题”。DM-03-1-landing.png。 |
| DM-04 | 通过 | `我` 可重检索，点“下一页”后可见“上一页”启用。Tatoeba 的第一句依存展开显示“该句无依存标注”；切到 UD 英文 EWT 重检 `the`，同一入口可展开真实依存树。术语入口能展开并选择本项目的“翻译 / translation”。DM-04-1-dependency.png 至 DM-04-3-term-popover.png、DM-06-9-term-add.png。 |
| DM-05 | 通过 | 第一次进入统计异步打开最新保存的译法结果 `7a0ff6d7`，恢复 Tatoeba 范围。抽屉可切到频次 `408f2224`；点 94,135 回到 Tatoeba 例句页。抽屉暴露参数值，见 B19。DM-05-2-saved-drawer.png、DM-05-3-drilldown.png。 |
| DM-06 | 失败 | 实测可操作的保存查询、切换项目、抽样、CSV/XLSX、整洁数据、分解、统计译法、计算分布、钉住、上传语料、新建子库、统计计算、SVG/PNG、方法说明、标注层导出、标注确认与拒绝、新建层、新建笔记、笔记 DOCX/Markdown、术语表导出、例句加入术语均有就地拦截。抽样编码工作区 Enter、X、Delete 均弹出“登录后可标注”。重开“获取账号”读到自定义说明。分段清空网络日志后，拦截阶段未捕获写请求或 403。文献导入空态无可点上传控件，笔记只有预览，见 B20。证据篮为空，需有证据的操作禁用。方法说明先被拦截，内部下载或保存未执行。抽样页无独立“修改”按钮，对齐统计计算和独立修改未执行。DM-06-1-save-query.png、DM-06-4-pin.png 至 DM-06-9-term-add.png、DM-06-10-key-Enter.png、DM-06-10-key-x.png、DM-06-10-key-Delete.png、DM-06-11-literature.png 至 DM-06-14-custom-hint.png。 |
| DM-07 | 通过 | 助手抽屉显示两段公开对话，芯片可切换；助手页会话列表只列选中对话，无“新对话”，输入框禁用。“在统计中打开”进入对应译法统计，“打开完整结果”进入对应查询，点“保存为笔记”出现“登录后可编辑知识库”。DM-07-3-drawer.png 至 DM-07-7-page.png。 |
| DM-08 | 通过 | 示例顶部点“登录”，浏览器发出 `POST /api/auth/logout` 并得到 204，回到 `/login`。DM-08-1-login-return.png。 |
| DM-09 | 通过 | 用实际示例会话 Cookie 和同源头发出 curl 请求。保存查询、钉住证据、建频次、`/api/auth/agent-token`、`POST /agent/sessions` 均返回 403 `DEMO_READ_ONLY`。查询式和知识库检索 200；语义检索进入业务接口并返回 409 `SEMANTIC_NOT_READY`（该语料尚未建语义索引）。语义结果召回未执行。HTTP 证据见下方，无截图。 |
| DM-10 | 阻塞 | 两个独立示例会话并行用 Tatoeba 宽析取检索，分别完成 430,678 和 159,207 次命中，耗时约 6.3、2.4 秒，未转后台。用 `* +the`、`* +I` 触发后台轮询，先后达到 200 万上限。维基英文 `* +the` 也超上限，维基中文 `* +的` 8.5 秒完成 468,214 次。双会话后台完整计数均成功的情形未复现。DM-10-1-parallel-search.png 至 DM-10-8-wiki.png。 |
| DM-11 | 通过 | “删除项目”“改派负责人”两个确认框均提示操作后将不再公开，均取消。停用后登录入口消失，`/demo` 显示空态，旧会话刷新回登录页。再确认公开，恢复两段对话，自定义说明仍在，访客可再进入。实际删除和改派按测试范围未执行。DM-11-1-delete-warning.png 至 DM-11-8-open-visitor.png。 |
| IV-01 | 通过 | 备注空时“生成”禁用。可选 1、7、30 天，自定义次数输入 0 或 201 后失焦分别限制为 1、200。实建了 30 天、6 名额和 1 天、1 名额等链接。列表无网址或令牌，“复制”提示“已复制”；有“名单”“作废”。IV-01-1-form.png、IV-01-2-list.png。 |
| IV-02 | 通过 | 1280 宽显示“来自「P12 翻译对等研究 开通实测」邀请 · 剩余 6 个名额”。开通后直达 `/onboarding` 的五步引导，账号 `must_change_password=false`。IV-02-1-source.png、IV-02-2-onboarding.png。 |
| IV-03 | 通过 | 390 与 360 宽均能提交开通，随后显示“账号已开通”、平台网址和“继续在当前设备进入”。两种宽度表单及完成卡的 `scrollWidth` 均与视口同宽。IV-03-1-form-390.png 至 IV-03-4-complete-360.png。 |
| IV-04 | 阻塞 | 实测“邀请名额已用完”“邀请链接已作废”“邀请链接无效”，三种均有各自正文、“去登录”和示例入口。新建了 1 天链接，测试时有效期尚未结束。未执行过期文案子项。IV-04-1-revoke-confirm.png 至 IV-04-4-invalid.png。 |
| IV-05 | 通过 | 8 位密码显示“密码长度须为 12 到 1024 位”；两次不同显示“两次输入的密码不一致”，两者均无开通请求。重复邮箱实际返回 409，卡片显示“该邮箱已注册，请直接登录”和“去登录”。IV-05-1-short.png 至 IV-05-3-email-conflict.png。 |
| IV-06 | 通过 | 同一时点用两个 curl 请求争抢 1 个名额，分别为 200、410 `INVITE_USED_UP`。用完页显示“该链接的 1 个名额已全部使用”。IV-04-2-used-up.png。 |
| IV-07 | 通过 | “名单”显示 3 个开通姓名、邮箱和时间；审计显示管理员的“生成邀请链接”、新账号的“通过邀请开通账号”。IV-07-1-list.png、IV-07-2-audit.png。 |
| NW-01 | 失败 | 新会话默认布局的 15 个状态均无页面横向滚动，助手输入框可以输入，检索框和结果保留。手动展开左栏后，1024 宽的顶栏溢出，`clientWidth=1024, scrollWidth=1059`，见 B21。各宽度和检查器实测值见下表。NW-01-1-1024-before.png 至 NW-01-18-1024-expanded-detail.png。 |
| NW-02 | 通过 | 1280 宽、未聚焦输入框按 `[`，左栏 232 → 60，刷新后保持；在查询框内按键只输入字符。再按键展开，开助手临时收为 60，关后恢复 232，期间保存的偏好仍为展开。NW-02-1-collapsed.png、NW-02-2-restored.png。 |
| NW-03 | 通过 | 收起时悬停“检索”图标约 340 ms 后出现名称，正常账号“更多”菜单依次为反馈问题、帮助、快捷键、切换深色模式。NW-03-1-menu.png、NW-03-2-tooltip.png。 |
| NW-04 | 通过 | 在 1280 视口、实际 360 宽的助手抽屉检查四种真实卡片。检索例句命中列可读，译文换行，表体可内滚；译法词项和数值可读；近义词对比三组单列竖排；词对齐卡两侧词元可读，内图宽 297。该真实 Tatoeba 句对卡显示 0 组词级连线，有连线子项未执行。NW-04-1-kwic-drawer.png 至 NW-04-4-alignment.png。 |
| NW-05 | 通过 | 1024 宽开助手时主区 604，计数 28 → 24 px，两枚胶囊宽 40，证据篮保留数量徽标。悬停显示“证据篮（0 条）”“任务”。运行中进度环的百分比悬停文案未执行。NW-05-1-compact.png、NW-05-2-task-tooltip.png。 |
| NW-06 | 通过 | 1280 宽示例开助手时，横条为 1280 × 36，左栏、顶栏和抽屉上沿均为 y=36，抽屉为 360 × 764。横条左右均未被遮挡，菜单无“反馈问题”。NW-06-1-banner-and-menu.png。 |
| DP-01 | 通过 | 首屏入口脚本返回 `Content-Encoding: gzip`、`Vary: Accept-Encoding`、`Cache-Control: public, max-age=31536000, immutable`；`/index.html` 为 `no-cache`。同一构建用 identity 和压缩各请求入口 HTML 及其中 5 个哈希资源，响应体传输量从 1,727,722 到 543,272 字节，减少 68.6%。curl 头和下载体积为证据，无截图。 |
| DP-02 | 失败 | 所有浏览器用例结束后分别连续发 25 次请求。示例会话前 21 次为 200，已作废邀请的注册前 21 次为 410 `INVITE_REVOKED`，两个接口均第 22 次起为 429。文案和错误码正确。见 B23，curl 证据见下方，无截图。 |

### 窄屏测量

| 视口宽 | 左栏 未开 → 开 → 再关 | 助手宽 | 开助手主区宽 | 胶囊距右 未开 → 开 → 再关 | 关闭助手后打开检查器 |
| --- | --- | --- | --- | --- | --- |
| 1024 | 60 → 60 → 60 | 360 | 604 | 24 → 380 → 24 | 360，覆盖式，可按 Esc 关闭 |
| 1100 | 60 → 60 → 60 | 360 | 680 | 24 → 380 → 24 | 360，覆盖式，可按 Esc 关闭 |
| 1280 | 232 → 60 → 232 | 360 | 860 | 24 → 380 → 24 | 360，覆盖式，可按 Esc 关闭 |
| 1366 | 232 → 60 → 232 | 420 | 886 | 24 → 444 → 24 | 360，覆盖式，可按 Esc 关闭 |
| 1440 | 232 → 232 → 232 | 420 | 788 | 24 → 444 → 24 | 360，右侧固定区 |

单位均为 px。五种宽度打开助手时主区与抽屉相邻，检查器隐藏。B21 是在 1024 宽手动展开左栏后的复测。

### 示例接口核对

| 使用示例 Cookie 的 POST 请求 | 实际响应 |
| --- | --- |
| `/api/projects/{id}/queries`、`/api/projects/{id}/evidence`、`/api/stats/frequency` | 403 `DEMO_READ_ONLY`，“示例项目只能浏览和检索” |
| `/api/auth/agent-token`、`/agent/sessions` | 同上 |
| `/api/search` | 200，Tatoeba `the` 命中 94,135，74,806 句 |
| `/api/search/semantic` | 409 `SEMANTIC_NOT_READY`，“该语料尚未建语义索引” |
| `/api/projects/{id}/kb/search` | 200，响应含 `items`、`terms`、`mode` |

### 限流接口核对

| 连续 POST 25 次 | 第 1–21 次 | 第 22–25 次 | 整批耗时 |
| --- | --- | --- | --- |
| `/api/demo/session` | 200 | 429 `RATE_LIMITED` | 391 ms |
| `/api/invites/{token}/register`（已作废链接） | 410 `INVITE_REVOKED` | 429 `RATE_LIMITED` | 266 ms |

两处 429 正文均为“请求过于频繁，请 1 分钟后再试”。

## 新问题

| 编号 | 严重程度 | 复现步骤 | 期望 | 实际 | 截图 |
| --- | --- | --- | --- | --- | --- |
| B19 | 轻微 | 访客打开示例统计，点“统计结果”。 | 用界面已有的“词形”和“Dice”写出统计参数。 | 抽屉直接显示 `word` 和 `dice`，同屏表单则显示“词形”和“Dice”。 | DM-05-2-saved-drawer.png |
| B20 | 一般 | 进入示例知识库的“文献 0”，再切到已有笔记。 | 点上传或编辑入口时弹出“登录后可编辑知识库”。 | 文献页仍显示“拖入文件或粘贴网页链接导入”，页面只有“导入”标题和空态，没有上传或网页输入控件；笔记仅有“预览”和导出入口，无编辑入口。访客无法从这两处查看开通说明。 | DM-06-11-literature.png、DM-06-12-note-export.png |
| B21 | 一般 | 正式会话在 1024 × 800 打开检索，手动展开左栏，保持助手关闭。 | 左栏展开后页面仍不横向滚动，顶栏按钮都可见。 | 左栏 232，顶栏右侧超出 35 px，主题切换按钮移出视口，`scrollWidth=1059`。收回 60 后恢复 `scrollWidth=1024`。是否打开上下文检查器均可复现。 | NW-01-16-inspector-1024.png、NW-01-18-1024-expanded-detail.png |
| B22 | 轻微 | 1440 × 900 打开“设置 › 管理 › 项目”，查看“获取账号说明”。 | 字数与“保存”按钮分别完整可读。 | 字数 `22 / 500` 与“保存”按钮的边界重叠 12 px，按钮盖住字数下半。 | DM-02-3-three-cap.png、DM-11-7-open-again.png |
| B23 | 一般 | 在空闲限流窗口内，分别对示例会话和注册接口快速连续发 25 次同源 POST。 | 按本次 DP-02 的口径，从第 21 次起返回 429。 | 两个接口第 21 次仍到业务层，第 22 次起返回 429。返回码和文案符合契约第四节。 | curl 序列见“限流接口核对” |

## 复核数据

| 数据 | 名称或用途 | ID |
| --- | --- | --- |
| 示例项目 | 示例：翻译对等研究 | `cbb0239a-f0c5-4919-b622-aba473b3e0f3` |
| 内置语料 | Tatoeba 中英 | `d707bcde-974a-4bda-95e2-a31d9f7fa8c4` |
| 保存查询 | 翻译/v | `82da9362-12fd-4530-be9b-3d9038714b1c` |
| 保存统计 | 频次 | `408f2224-f079-4b2b-9c1e-0c3c6a9f9d85` |
| 保存统计 | 译法 | `7a0ff6d7-320c-491b-99d9-69b6d46aac27` |
| 助手生成的统计 | 演示译法对话跳转所用结果 | `ff56e2cb-c294-49a7-91b0-f69263cf4160` |
| 助手生成的统计 | 窄屏近义词对话的两条结果 | `264216d5-50a0-4da9-aa73-896e273ec11f`、`f8232702-20fd-494e-9eda-7d5e45daef12` |
| 笔记 | 翻译对等研究笔记 | `15e06e23-d5d8-45cb-8f49-b2d7ac8924e5` |
| 公开对话 | 检索例句 | `14272932-29e4-471d-a535-def28c1498ba` |
| 公开对话 | 译法 | `4be99a4e-680c-44ca-9e90-ff638fe01f4d` |
| 测试对话 | 管理员的近义词、查询解释、词对齐 | `156cbf3c-ddec-4329-b1a7-438468f00995`、`5bad79fc-2b82-40db-9ce7-7e9a1525b0f7`、`e6686a65-188b-481a-a6f6-a1d0af7b1738` |
| 测试对话 | 受邀账号的私有对话 | `14276e4c-667a-4a59-9d5f-caffbe1994da` |
| 术语 | 翻译 / translation | `7b08db22-647b-419b-a601-266c47d6717d` |
| 标注层 | P12 翻译例句校对（3 条抽样） | `79abc9f6-bb00-432c-b7e5-f839bdc7c42e` |
| 上传尝试 | P12 中英对齐复核样本，建库返回 ID，后续上传提示“服务暂时不可用，本次修改未保存，请重试”。按 ID 复查为 404。 | `63da3457-5e89-488b-a5f5-a6a6a3eeda69` |
| 邀请链接 | P12 翻译对等研究 开通实测 | `ad7275d3-ca96-41f4-9f45-d9d3deba1b0a` |
| 邀请链接 | P12 单名额并发 | `ba0f1f31-5717-4619-aade-0868861c6367` |
| 邀请链接 | P12 作废实测 | `39012036-4789-46c8-bbb2-2da01e63cd31` |
| 开通账号 | sol-p12-244-desktop@example.edu，加入示例项目为查看者 | `86ef9d1e-14eb-4f93-a03d-95809994227a` |
| 开通账号 | sol-p12-244-mobile390@example.edu | `182cf6a1-3794-45ea-9c1c-18dbb211860e` |
| 开通账号 | sol-p12-244-mobile360@example.edu | `ba31004d-5382-4812-a59d-be1732afff19` |
| 开通账号 | sol-p12-244-race1@example.edu | `cb603c1a-0d61-4e6d-b586-49ff6f1b3564` |

## 第二轮回归

2026-12-06（UTC+8），`http://127.0.0.1:8088/index.html` 引用 `/assets/index-HV6Gwk0Z.js`。按契约 7.1 执行，共 17 条，16 通过、0 失败、1 阻塞。另记录 2 项界面问题。

使用 Windows 上的 agent-browser 0.33.0 和 HeadlessChrome 158.0.0.0。RV-02 在同一配置内切换账号。上一轮受邀查看者的测试密码不可复用，本轮改用已有测试查看者 `sol-viewer@example.edu`，临时加入同一个示例项目，核对后移除，成员数恢复为 2。上传使用正式负责人 `sol-owner@example.edu` 的「Sol 浏览器测试」项目。截图位于 `tmp/p12-browser/shots/`。

| 用例 | 结果 | 实际现象 | 截图 |
| --- | --- | --- | --- |
| B19 | 通过 | 抽屉内频次显示“词形”，译法显示“翻译/v · 词形 · Dice”，近义词对比显示“big 对 large · 形容词 ADJ”。三条均未出现 `word`、`dice`。 | R2-B19-stats-drawer.png |
| B20 / DM-06 | 通过 | 访客点文献“导入”、拖放区、填入网址后的“添加”、笔记“编辑”、术语“新建术语”和“抽取”、规范“新建规范”，均显示“登录后可编辑知识库”。向文献拖放区派发含 TXT 文件的拖放事件也显示同一提示，网络记录无文献写请求。普通查看者没有这七处操作入口，文献区显示“查看者不能导入文献”。 | R2-B20-literature-import.png、R2-B20-literature-dropzone.png、R2-B20-literature-drop-event.png、R2-B20-literature-url.png、R2-B20-note-edit.png、R2-B20-term-new.png、R2-B20-term-extract.png、R2-B20-new-guideline.png、R2-B20-viewer-literature.png、R2-B20-viewer-terms.png、R2-B20-viewer-guidelines.png、R2-B20-viewer-notes.png |
| B21 / NW-01 | 通过 | 正式账号在 1024 × 800 展开 232 px 左栏后，关闭助手、打开助手自动收栏、打开时手动展开三种状态均为 `scrollWidth=1024`。访客在 1024、1100、1280 × 800 下展开 232 px 左栏，各测助手关闭和打开，`scrollWidth` 分别等于 1024、1100、1280。各次顶栏可见按钮均在视口内且中心可点，紧凑状态使用“更多”。 | R2-B21-formal-1024-closed.png、R2-B21-formal-1024-open.png、R2-B21-formal-1024-open-expanded.png、R2-B21-demo-1024-closed.png、R2-B21-demo-1024-open-expanded.png、R2-B21-demo-1100-closed.png、R2-B21-demo-1100-open-expanded.png、R2-B21-demo-1280-closed.png、R2-B21-demo-1280-open-expanded.png |
| B22 | 通过 | 1440 × 900 下，从视口顶边量起，“22 / 500”计数器底边为 `y=519.84 px`，“保存”按钮顶边为 `y=530.84 px`。两者相距 11 px，无交叠。 | R2-B22-hint-counter.png |
| RV-01 | 通过 | 正式账号打开统计结果抽屉，加载列表后在同一页面打开旧结果的 `?stat=408f2224-f079-4b2b-9c1e-0c3c6a9f9d85` 深链接。正式账号和访客都显示 Tatoeba 中英频次 49,011 项，地址保留指定 ID。 | R2-RV-01-formal-older-stat.png、R2-RV-01-demo-older-stat.png |
| RV-02 | 通过 | 管理员的“文化 +翻译”“学生 +语言”均写入历史。退出后在同一浏览器进入示例，历史只见落地查询“翻译/v”，无管理员的两条查询。访客执行“茶 +咖啡”后在自己的历史可见。重新登录管理员仍可见原两条，看不到“茶 +咖啡”。换普通查看者登录同一项目，历史为 0 条。 | R2-RV-02-admin-history.png、R2-RV-02-demo-initial.png、R2-RV-02-demo-own-history.png、R2-RV-02-admin-return.png、R2-RV-02-viewer-isolated.png |
| RV-03 | 通过 | 访客直接访问项目 `/settings` 和 `/password`，两次均回到项目 `/search`；帮助页 DOM 中无设置链接。 | R2-RV-03-settings-redirect.png、R2-RV-03-password-redirect.png、R2-RV-03-help.png |
| RV-04 | 通过 | 任务页和任务托盘对同一个已完成整洁数据导出 `4c40c04f-ec09-4459-b969-10e6861c9ae4` 均提示“登录后可导出”。两次点击前清空网络记录，均未捕获 `/download` 请求。curl 带访客 Cookie 直调下载地址返回 403 `DEMO_READ_ONLY`。 | R2-RV-04-jobs-download.png、R2-RV-04-tray-download.png |
| RV-05 | 通过 | 管理员只改“获取账号说明”并保存。公开 `GET /api/demo` 返回新说明，原两段演示对话的 ID 与顺序均相同。随后恢复原说明并从公开接口复核。 | R2-RV-05-hint-saved.png |
| RV-06 | 通过 | 邀请列表点“复制”提示“已复制”。在同一页面让浏览器剪贴板写入返回 `NotAllowedError`，再次点“复制”弹出手动复制对话框。实测邀请链接输入框全选，截图遮去链接，测试后恢复剪贴板方法。 | R2-RV-06-copied.png、R2-RV-06-copy-fallback-redacted.png |
| RV-07 | 通过 | 删除确认列出受影响的内容及 7 天恢复期限；删除、改派均提示“该项目是示例项目，操作后将不再公开”。改派框选中候选人后“改派”可用。另一个候选项目的“确认公开”可用，正文列出数据范围并说明原示例将停止公开。打开并取消三个确认框，未提交确认。 | R2-RV-07-delete-confirm.png、R2-RV-07-reassign-confirm.png、R2-RV-07-publish-confirm.png |
| RV-08 | 通过 | 浏览器打开既有邀请，curl 带邀请页 Referer 请求邀请接口。只读查看近 5 分钟 web/API 日志，实际令牌出现 0 次。web 有 `/invite/<token>` 和 `/api/invites/<token>` 共 4 条，带路径的 Referer 也用 `<token>`；API 有 2 条 `/api/invites/<token>`。 | R2-RV-08-invite-page.png |
| RV-09 | 通过 | 同一邀请页 HTTP 200，响应头为 `Referrer-Policy: no-referrer`。 | R2-RV-08-invite-page.png（响应头由 curl 读取） |
| UP-01 | 通过 | 同一样本对照复现后确定，上一轮使用的相对路径让浏览器取得不可读文件。用绝对路径选取 `parallel-zh-en-tags.tmx` 后，新建语料库与 multipart 上传均返回 200，12 个句对入库，状态为“可检索”。浏览器控制台和页面错误记录无条目。见下方对照。 | R2-UP-01-file-selected.png、R2-UP-01-upload-result.png、R2-UP-01-corpus-searchable.png、R2-UP-01-relative-file.png、R2-UP-01-relative-failure.png |
| IV-04 | 阻塞 | 上一轮 1 天的“P12 单名额并发”邀请在复查时仍是 `used_up`，到期时间为 2026-12-07 02:50:04（UTC+8）。过期文案尚无法核对。 | 无，管理员邀请接口记录状态与到期时间 |
| NW-07 | 通过 | 视口 1280 × 800，助手抽屉实测 360 px。助手调用词频统计工具，为维基百科中文 1000 篇生成前 10 词频次卡片。“的”显示原始频次 26,909、每百万词 34,308.4。10 行文字和柱条均清楚可见，数值无裁切。柱条比例另见 B24。 | R2-NW-07-freq-chart-1280.png |
| DP-02 | 通过 | 最后对示例会话和注册接口分别连续 POST 25 次。示例会话前 21 次为 200；已作废邀请的注册前 21 次为业务层 410 `INVITE_REVOKED`。两个接口第 22–25 次均返回 429 `RATE_LIMITED`，正文为“请求过于频繁，请 1 分钟后再试”。整批分别 419 ms、203 ms。B23 的第 21 次起限流口径在本轮修正。 | 无，HTTP 响应序列为证 |

### 上传对照

| 选取方式 | 文件与请求记录 | 结果 |
| --- | --- | --- |
| agent-browser 使用绝对路径 | 样本 3,866 字节。`POST /api/projects/{id}/corpora` 和 `POST /api/corpora/{id}/documents` 均为 200。 | 测试语料库 `b032e1d8-5db8-462d-be4c-83b3f18c5a3f` 可检索，含 12 个句对、24 句、211 词。 |
| agent-browser 使用上一轮的相对路径 | 文件名显示正常，浏览器的 `File.size` 为 0，读取返回 `NotReadableError`。浏览器捕获到上传 XHR，但无 HTTP 状态；web/API 日志均只有建库 200 和回滚删除 204。浏览器控制台和页面错误记录无条目。 | 复现上一轮“服务暂时不可用，本次修改未保存，请重试”。请求未到服务端，由测试工具选入的相对路径文件不可读引起。 |

### 本轮新问题

| 编号 | 严重程度 | 复现与实际 | 期望 | 截图 |
| --- | --- | --- | --- | --- |
| B24 | 轻微 | 1280 宽打开助手，在 360 px 抽屉内查看同时带原始频次和每百万词的频次卡片。数值宽度依行变化，柱条轨道随之在约 91–105 px 变化。“与”的频次是“的”的 12.4%，其显示柱长约 13 px，相当于“的”91 px 的约 14%。 | 同一张图的柱条使用相同长度标尺。 | R2-NW-07-freq-chart-1280.png |
| B25 | 轻微 | 示例项目的任务页中，两条既有译法任务 `#98ab3cd8`、`#e9850371` 的“对象与参数”显示 `translations · Tatoeba 中英`。 | 显示与统计页一致的“译法 · Tatoeba 中英”。 | R2-B25-job-translations-label.png |

结束时公开接口确认示例项目仍开放，原有 2 段演示对话与获取账号说明均已保留。已对本轮访问的 agent-browser 会话逐一执行 `close`。会话列表为空，Windows 进程列表中 `agent-browser-chrome-*` 对应 Chrome 进程为 0。

## 第三轮回归

2026-12-06（UTC+8），开测前确认 `http://127.0.0.1:8088/` 入口引用 `/assets/index-DGpZyXD8.js`。按契约 7.2 执行，**10 通过、0 失败、1 阻塞**。浏览器为 Windows 上的 agent-browser 0.33.0 与 HeadlessChrome 158.0.0.0。截图位于 `tmp/p12-browser/shots/`。

| 用例 | 结果 | 实际现象 | 截图 |
| --- | --- | --- | --- |
| R3-01 | 通过 | 管理员和示例访客均先打开 Tatoeba 中英频次结果（49,011 项），在同一页面将 `stat` 改为全零 UUID。详情接口返回 404，原频次结果消失，结果区显示“统计结果不存在或已删除”和“统计结果”按钮。随后改为有效译法结果 ID，两种会话均显示 Tatoeba 中英译法（46 项）。 | R3-01-formal-valid-before.png、R3-01-formal-invalid.png、R3-01-formal-valid-after.png、R3-01-demo-valid-before.png、R3-01-demo-invalid.png、R3-01-demo-valid-after.png |
| R3-02 | 通过 | 访客首次无参数进入统计页后显示列表首项 UD 英文 EWT 的近义词对比 big 对 large（31 项）。切到“关键词”后显示目标、参照等参数和空结果区，未出现持续加载骨架。点“计算”弹出“登录后可重新计算”，未发送统计请求。 | R3-02-guest-latest.png、R3-02-keyword-empty.png、R3-02-calculate-guard.png |
| R3-03 | 通过 | 初次落地查询 A 为 Tatoeba 中英的“翻译/v”。管理员在同一项目保存 B“语言 +文化”，访客保留原会话，从统计页点无查询参数的“检索”入口后重新读取保存查询，落地到维基百科中文 1000 篇的 B，显示 14 次命中。管理员通过应用接口删除本轮创建的 B（204），复查保存列表只剩 A。 | R3-03-guest-A.png、R3-03-admin-save-B.png、R3-03-guest-B.png |
| R3-04 | 通过 | 勾选一段此前未选的对话后再取消，保存按钮恢复禁用。只修改账号说明并保存，公开接口返回新说明，两段对话 ID 与顺序均保持一致。随后恢复原说明并用公开接口复核。 | R3-04-hint-saved.png、R3-04-hint-restored.png |
| R3-05 | 通过 | 三个确认框分别打开两次。每次打开均记录到一次示例状态 GET，删除请求走 `/api/demo`，改派与设为示例请求走 `/api/admin/demo`，均返回 200。测试在浏览器内暂缓将真实响应交给页面，读取期间三个确认按钮均禁用，改派框选中候选人后仍禁用。释放响应后按钮可用。各次均取消。 | R3-05-delete-pending.png、R3-05-delete-ready.png、R3-05-owner-pending.png、R3-05-owner-ready.png、R3-05-set-pending.png、R3-05-set-ready.png |
| R3-06 | 通过 | 复用上一轮的“维基百科中文 1000 篇”词频卡片。1280 × 800 下抽屉实测 360 px。动画结束后，抽屉内 10 行轨道均为 90.594 px，助手页均为 167.594 px；按同图最高频次 26,909 换算，柱长最大误差分别为 0.058 px、0.082 px。每行均同时显示频次和每百万词。 | R3-06-drawer-1280.png、R3-06-assistant-page.png |
| R3-07 | 通过 | 示例项目任务页两条既有任务显示“译法 · Tatoeba 中英”，正式负责人项目任务页五条既有任务显示“命中分解”。管理 › 任务筛选“统计”后，“对象”列显示“译法”“命中分解”等名称。另分页核对管理端接口的 1,021 条统计任务摘要，未出现以 `translations` 或 `breakdown` 为方法名的记录。 | R3-07-guest-jobs.png、R3-07-owner-breakdown.png、R3-07-admin-stats.png、R3-07-admin-breakdown.png |
| R3-08 | 通过 | `/invite/abc` 与 32 个零组成的未知令牌均显示“邀请链接无效”。curl 请求 `GET /api/invites/%00%00` 由 nginx 直接返回 HTTP 400；`GET /api/invites/abc` 返回 HTTP 404 和 `INVITE_INVALID`。 | R3-08-invite-abc.png、R3-08-invite-32.png |
| R3-09 | 通过 | 从登录页点“浏览示例项目”，落到“翻译/v”。改查“语言”，翻到第 2 页，显示第 51–100 条，共 183 条。进入统计页，打开助手抽屉并往返切换检索例句、译法两段演示对话。点“登录”后退出示例并返回登录页。示例会话和对话读取均为 200，退出为 204，全程未见报错或 HTTP 403。 | R3-09-login-entry.png、R3-09-search-landing.png、R3-09-search-page2.png、R3-09-stats.png、R3-09-assistant-search.png、R3-09-assistant-translations.png、R3-09-login-ended.png |
| R3-10 | 通过 | 管理员的查询历史显示刚执行的“语言 +文化”和 14 次命中，重新进入检索页后从历史点选可恢复查询式并执行。在无参数的统计页打开“统计结果”抽屉，先选频次（49,011 项），再选译法（46 项），方法标签、参数、图表和结果表均随之改变。 | R3-10-search-history.png、R3-10-stats-drawer.png、R3-10-stats-switched.png、R3-10-stats-translations.png |
| IV-04 | 阻塞 | 复查时为 2026-12-06 05:07（UTC+8）。“P12 单名额并发”仍显示“已用完”，管理员接口确认到期时间为 2026-12-07 02:50:04（UTC+8），尚无法验证过期文案。 | R3-IV-04-invite-not-expired.png |

### 频次卡片测量

| 词 | 频次 | 抽屉柱长（px） | 助手页柱长（px） |
| --- | ---: | ---: | ---: |
| 的 | 26,909 | 90.594 | 167.594 |
| 年 | 10,794 | 36.313 | 67.203 |
| 在 | 8,139 | 27.344 | 50.609 |
| 月 | 5,582 | 18.750 | 34.688 |
| 和 | 4,905 | 16.484 | 30.500 |
| 为 | 4,636 | 15.578 | 28.813 |
| 是 | 4,538 | 15.297 | 28.313 |
| 日 | 4,221 | 14.219 | 26.297 |
| 了 | 3,702 | 12.500 | 23.125 |
| 与 | 3,343 | 11.219 | 20.781 |

本轮未发现新问题，无新增缺陷编号。结束时确认示例项目仍开放，账号说明已恢复，两段演示对话 ID 和顺序与测试前一致。已对本轮每个 agent-browser 会话执行 `close`，会话列表为空，匹配 `agent-browser-chrome-*` 的 Chrome 进程为 0。

## 第四轮核对

2026-12-06（UTC+8），开测前确认 `http://127.0.0.1:8088/` 引用 `/assets/index-v6f5LX_y.js`。使用 Windows 上的 agent-browser 0.33.0 和 HeadlessChrome 158.0.0.0，视口 1440 × 900。截图位于 `tmp/p12-browser/shots/`。

| 用例 | 结果 | 实际现象 | 截图 |
| --- | --- | --- | --- |
| R4-01 | 通过 | 管理员打开设置 › 管理 › 项目，原示例项目卡数量行末尾显示“1 条保存的检索”。该项目的 `GET /api/projects/{id}/queries` 返回 200、`total: 1`，唯一一条为“翻译/v”。 | R4-01-saved-query-count.png |
| R4-02 | 新打开的登录页通过，切换前已打开的登录页失败 | 新建“P12 无查询示例”（`58fc3461-4ff2-48ce-9b18-75343f549cd6`），在引导中选择内置 Tatoeba 中英，跳过后续步骤，保存查询列表为 0 条。设为示例后，项目卡数量行末尾为“0 条保存的检索”，下一行显示“还没有保存的检索，访客进入时检索框为空”。在切换后新打开的未登录会话中，点击“浏览示例项目”进入该项目普通检索页，查询框为空，无错误提示。网络记录只有 `/api/search/parse` 语法解析，没有发出 `/api/search` 检索请求。访客切换到 Tatoeba 中英并手动检索“翻译/v”，`/api/search` 返回 200，显示 38 次命中、34 句、34 对。切换前已打开的登录页复现 B26。 | R4-02-zero-query-count.png、R4-02-guest-fresh-empty.png、R4-02-guest-manual-search.png |
| R4-03 | 通过 | 重新公开“示例：翻译对等研究”，按切换前接口记录的顺序勾选两段演示对话并保存。账号说明与切换前逐字一致。新访客从登录页进入后打开 Tatoeba 中英的“翻译/v”，显示 38 次命中、34 句、34 对。“获取账号”弹窗显示原说明。临时项目保留。 | R4-03-admin-restored.png、R4-03-guest-restored.png、R4-03-signup-hint-restored.png |

### 本轮新问题

| 编号 | 严重程度 | 复现与实际 | 期望 | 截图 |
| --- | --- | --- | --- | --- |
| B26 | 一般 | 未登录会话先打开登录页，管理员随后将原示例换成“P12 无查询示例”。在已打开的登录页点击“浏览示例项目”，`POST /api/demo/session` 返回 200，浏览器却进入原项目检索地址。原项目接口返回 404，页面显示“你已不是该项目成员”。切换后新打开登录页可正常进入新示例。 | 从已打开的登录页进入时，访问刚建立的示例会话所属项目。 | R4-B26-stale-login-page.png |

### 恢复证据

公开 `GET /api/demo` 返回 HTTP 200、`open: true`，项目为“示例：翻译对等研究”（`cbb0239a-f0c5-4919-b622-aba473b3e0f3`）。对话顺序与切换前的接口响应一致，依次为译法（`4be99a4e-680c-44ca-9e90-ff638fe01f4d`）、检索例句（`14272932-29e4-471d-a535-def28c1498ba`）。获取账号说明为“请联系翻译对等研究课题组管理员领取邀请链接。”。

已对本轮所有 agent-browser 会话执行 `close`，匹配 `agent-browser-chrome-*` 的浏览器进程为 0。

## 第五轮核对

2026-12-06（UTC+8），在 `http://127.0.0.1:8088/login` 确认入口引用 `/assets/index-JIIFYXbi.js`。使用 Windows 上的 agent-browser 0.33.0 和 HeadlessChrome 158.0.0.0，视口 1440 × 900。管理员与两次访客验证分别使用独立会话。

| 用例 | 结果 | 实际现象 |
| --- | --- | --- |
| R5-01 | 通过 | 未登录访客先打开登录页并停留。管理员将示例换成“P12 无查询示例”（`58fc3461-4ff2-48ce-9b18-75343f549cd6`）后，访客从原登录页点击“浏览示例项目”，进入 `/p/58fc3461-4ff2-48ce-9b18-75343f549cd6/search`。查询式值为空，页面未显示“你已不是该项目成员”等错误。示例会话请求、新项目详情和查询列表均返回 200，页面只发出查询式解析请求，未自动检索。 |
| R5-02 | 通过 | 第二个未登录访客在“P12 无查询示例”公开时先打开登录页。管理员重新公开“示例：翻译对等研究”，先勾选译法，再勾选检索例句，保存时保留账号说明原文。第二个访客从原登录页点击入口，进入原示例的 Tatoeba 中英检索页，自动打开“翻译/v”，显示 38 次命中、34 句、34 对。“获取账号”弹窗显示原说明。 |

两次点击后均记录到 `POST /api/demo/session` 返回 200，随后重新请求 `GET /api/demo` 并返回 200。B26 在双向切换中均未复现。

### 恢复证据

公开 `GET /api/demo` 返回 HTTP 200、`open: true`，完整响应与测试前一致。示例项目为“示例：翻译对等研究”（`cbb0239a-f0c5-4919-b622-aba473b3e0f3`），演示对话依次为译法（`4be99a4e-680c-44ca-9e90-ff638fe01f4d`）、检索例句（`14272932-29e4-471d-a535-def28c1498ba`），获取账号说明为“请联系翻译对等研究课题组管理员领取邀请链接。”。

已关闭本轮全部 3 个浏览器会话，`agent-browser session list` 无活动会话，匹配 `agent-browser-chrome-*` 的 Chrome 进程为 0。

## 第六轮核对

2026-12-06（UTC+8），在未登录浏览器中确认 `http://127.0.0.1:8088/login` 引用 `/assets/index-JIIFYXbi.js`。使用 Windows 上的 headless agent-browser 0.33.0 和 HeadlessChrome 158.0.0.0，视口 1440 × 900。执行 6 项，2 项通过、4 项失败。空白问题记为 B27。

测试项目为“示例：翻译对等研究”。A 为“译法”（`4be99a4e-680c-44ca-9e90-ff638fe01f4d`），B 为“检索例句”（`14272932-29e4-471d-a535-def28c1498ba`）。下表的请求计数为 `GET /agent/demo/sessions/{会话 ID}`。

| 用例 | 结果 | 实际现象 | 网络请求 | 控制台 | 截图 |
| --- | --- | --- | --- | --- | --- |
| R6-01 检索页抽屉慢速切换 | 失败 | 从登录页进入示例，首次打开默认显示 A 的译法结果卡。切到 B 显示例句和“打开完整结果”。切回 A 后，立即及约 2、5、10 秒的截图均为空白。再按 B → A → B → A 切换，每次停留至少 5 秒，四次均空白，选中项随点击变化。 | 共 7 次，A 4 次、B 3 次，均为 200。 | 无报错 | [默认 A](../../tmp/p12-browser/shots/R6-01-default-A.png)、[B](../../tmp/p12-browser/shots/R6-01-B.png)、[0 秒](../../tmp/p12-browser/shots/R6-01-A-0s.png)、[2 秒](../../tmp/p12-browser/shots/R6-01-A-2s.png)、[5 秒](../../tmp/p12-browser/shots/R6-01-A-5s.png)、[10 秒](../../tmp/p12-browser/shots/R6-01-A-10s.png)、[慢速第 1 次](../../tmp/p12-browser/shots/R6-01-slow-1.png)、[慢速第 2 次](../../tmp/p12-browser/shots/R6-01-slow-2.png)、[慢速第 3 次](../../tmp/p12-browser/shots/R6-01-slow-3.png)、[慢速第 4 次](../../tmp/p12-browser/shots/R6-01-slow-4.png) |
| R6-02 检索页抽屉快速连点 | 失败 | 从可见的 A 开始，按 B → A → B → A → B → A 点击 6 次，相邻间隔 132–152 毫秒。停下 5 秒后，A 仍选中，对话区空白。 | 共 6 次，A、B 各 3 次，均为 200。 | 无报错 | [连点前](../../tmp/p12-browser/shots/R6-02-start.png)、[连点后](../../tmp/p12-browser/shots/R6-02-final.png) |
| R6-03 统计页抽屉慢速切换 | 失败 | 从独立未登录会话进入示例，转到统计页再打开助手。默认 A 有内容，切到 B 有内容。切回 A 后，立即及约 2、5、10 秒的截图均为空白。 | 共 3 次，A 2 次、B 1 次，均为 200。切回 A 后的 10 秒观察期内无额外会话请求。 | 无报错 | [默认 A](../../tmp/p12-browser/shots/R6-03-default-A.png)、[B](../../tmp/p12-browser/shots/R6-03-B.png)、[0 秒](../../tmp/p12-browser/shots/R6-03-A-0s.png)、[2 秒](../../tmp/p12-browser/shots/R6-03-A-2s.png)、[5 秒](../../tmp/p12-browser/shots/R6-03-A-5s.png)、[10 秒](../../tmp/p12-browser/shots/R6-03-A-10s.png) |
| R6-04 独立助手页 | 失败 | 从左导航打开“助手”。A → B → A，每次停留至少 5 秒。第一次 A 和 B 分别显示对应结果，返回 A 后列表选中 A，对话区空白，引用结果显示“暂无”。 | 共 3 次，A 2 次、B 1 次，均为 200。 | 无报错 | [首次 A](../../tmp/p12-browser/shots/R6-04-A-first.png)、[B](../../tmp/p12-browser/shots/R6-04-B.png)、[返回 A](../../tmp/p12-browser/shots/R6-04-A-return.png)、[稍后仍空白](../../tmp/p12-browser/shots/R6-04-A-still-blank.png) |
| R6-05 空白恢复 | 通过 | 在统计页复现空白后，关闭再打开抽屉，A 的译法内容恢复。再次复现后刷新，抽屉关闭，重新打开后 A 的内容恢复。 | 恢复阶段，关闭再打开时 A 请求 1 次、200。刷新本身 0 次，刷新后打开抽屉时 A 请求 1 次、200。 | 无报错 | [重开前](../../tmp/p12-browser/shots/R6-05-blank-before-close.png)、[重开后](../../tmp/p12-browser/shots/R6-05-reopen.png)、[刷新前](../../tmp/p12-browser/shots/R6-05-blank-before-refresh.png)、[刷新后](../../tmp/p12-browser/shots/R6-05-refresh.png)、[刷新后打开抽屉](../../tmp/p12-browser/shots/R6-05-refresh-open.png) |
| R6-06 邀请链接列表补图 | 通过 | 管理员打开“设置 › 管理 › 用户”，等待列表加载完成。默认筛选显示 1 条有效链接，备注为“P12 翻译对等研究 开通实测”，已用／上限为 3／6。本次只查看列表。 | 会话请求 0 次。邀请列表 `GET /api/admin/invites?status=valid` 1 次、200。 | 无报错 | [邀请链接列表](../../tmp/p12-browser/shots/R6-IV-01-list.png) |

### B27 演示对话切回后持续空白

严重程度为一般。最少复现步骤是在未登录状态从登录页进入示例，在检索页或统计页打开助手抽屉。等默认的“译法”内容出现后，点击“检索例句”，等内容出现，再点击“译法”。预期显示选中会话的消息和结果卡。实际选中项切回“译法”，对话区清空，10 秒内未自行恢复。独立助手页也能复现。

切回时发出 1 次“译法”会话 GET，请求返回 200，空白期间没有额外会话请求，控制台和页面错误记录均为空。补测在两处以浏览器计时在点击后约 2、5、10 秒读取对话区，可见文本长度均为 0。点击后最早一次 DOM 读取短暂保留上一段例句文本，随后清空，首张截图已拍到空白。第三轮 R3-09 的截图现象在本轮复现，并持续至 10 秒观察结束。

已关闭本轮 4 个浏览器会话，进程核对结果为 `agent-browser-chrome-*` 0 个。

## 第七轮核对

2026-12-06（UTC+8），在 `http://127.0.0.1:8088/login` 的浏览器页面确认模块入口为 `/assets/index-DlMW5ZVb.js`。使用 Windows 上的 agent-browser 0.33.0 和 HeadlessChrome 158.0.0.0，视口 1440 × 900。**5 项通过、1 项失败。B27 未复现，新增 B28。**

R7-01 至 R7-04 在“示例：翻译对等研究”测试。A 为译法（`4be99a4e-680c-44ca-9e90-ff638fe01f4d`），B 为检索例句（`14272932-29e4-471d-a535-def28c1498ba`）。下表计数为会话详情 GET。访客使用 `/agent/demo/sessions/{id}`，管理员使用 `/agent/sessions/{id}`。

| 用例 | 结果 | 实际现象 | 会话详情请求 | 控制台 | 截图 |
| --- | --- | --- | --- | --- | --- |
| R7-01 检索页抽屉慢速切换 | 通过 | A → B → A 分别显示译法、例句和译法。切回 A 后，从点击命令开始计时，在约 0.06、2.02、5.01 秒启动截图。首张已出现 A 的正文，译法表仍在淡入，后两张可见表格和“在统计中打开”。再做 B → A → B → A，每次停留 5 秒，选中项、正文和结果卡一致。 | 7 次，A 4 次、B 3 次，均为 200。 | 无报错 | [默认 A](../../tmp/p12-browser/shots/R7-01-default-A.png)、[B](../../tmp/p12-browser/shots/R7-01-B.png)、[立即](../../tmp/p12-browser/shots/R7-01-A-0s.png)、[2 秒](../../tmp/p12-browser/shots/R7-01-A-2s.png)、[5 秒](../../tmp/p12-browser/shots/R7-01-A-5s.png)、[慢速 1](../../tmp/p12-browser/shots/R7-01-slow-1.png)、[慢速 2](../../tmp/p12-browser/shots/R7-01-slow-2.png)、[慢速 3](../../tmp/p12-browser/shots/R7-01-slow-3.png)、[慢速 4](../../tmp/p12-browser/shots/R7-01-slow-4.png) |
| R7-02 检索页抽屉快速连点 | 通过 | 从可见的 A 开始，按 B → A → B → A → B → A 点击 6 次，点击命令间隔约 100–140 毫秒。停下 5 秒后仍选中 A，显示译法正文和结果卡。 | 6 次，A、B 各 3 次，均为 200。 | 无报错 | [连点前](../../tmp/p12-browser/shots/R7-02-start.png)、[5 秒后](../../tmp/p12-browser/shots/R7-02-final.png) |
| R7-03 统计页抽屉和独立助手页 | 通过 | 两处各做 A → B → A。三次都能看到选中会话的正文，链接依次为“在统计中打开”“打开完整结果”“在统计中打开”。独立助手页的译法表在动画结束后可见。 | 各 3 次，共 6 次。每处 A 2 次、B 1 次，均为 200。 | 无报错 | [统计 A](../../tmp/p12-browser/shots/R7-03-stats-A-first.png)、[统计 B](../../tmp/p12-browser/shots/R7-03-stats-B.png)、[统计切回 A](../../tmp/p12-browser/shots/R7-03-stats-A-return.png)、[助手 A](../../tmp/p12-browser/shots/R7-03-page-A-first.png)、[助手 B](../../tmp/p12-browser/shots/R7-03-page-B.png)、[助手切回 A](../../tmp/p12-browser/shots/R7-03-page-A-settled.png) |
| R7-04 管理员切换示例项目历史会话 | 通过 | 在会话列表依次做 A → B → A 和 B → A → B。两个方向切回都显示所选会话的正文和对应结果卡。全程未发送消息。 | 6 次，A、B 各 3 次，均为 200。 | 无报错 | [首轮 A](../../tmp/p12-browser/shots/R7-04-A-first.png)、[首轮 B](../../tmp/p12-browser/shots/R7-04-B-first.png)、[切回 A](../../tmp/p12-browser/shots/R7-04-A-return-1.png)、[反向 B](../../tmp/p12-browser/shots/R7-04-B-reverse-start.png)、[反向 A](../../tmp/p12-browser/shots/R7-04-A-reverse.png)、[切回 B](../../tmp/p12-browser/shots/R7-04-B-return.png) |
| R7-05 管理员新建对话 | 通过 | “Sol 管理员项目”原无会话。先建词频问答，再新建 KWIC 问答。KWIC 在“停止”按钮可见时逐步出现，约 1.5 秒后显示完整定义并恢复“发送”。切到词频问答再切回 KWIC，两段问题和回复均可见。 | 4 次，两段各 2 次（首次完成和切回），均为 200。另有 2 次创建请求 201、2 次消息流请求 200。 | 无报错 | [空列表](../../tmp/p12-browser/shots/R7-05-empty-project.png)、[KWIC 生成中](../../tmp/p12-browser/shots/R7-05-KWIC-stream.png)、[KWIC 完成](../../tmp/p12-browser/shots/R7-05-KWIC-complete.png)、[切到词频](../../tmp/p12-browser/shots/R7-05-baseline-return.png)、[切回 KWIC](../../tmp/p12-browser/shots/R7-05-KWIC-return.png) |
| R7-06 工具调用中切换会话 | 失败 | 在“Sol 管理员项目”新建对话，请助手检索维基百科中文的五个词、取例句并做词频统计。当界面显示“正在检索语料…”和“停止”时切到 KWIC，其历史回复正常显示。约 30 秒后切回，原会话有开场白和 5 条检索引用，缺少例句汇总和词频统计，界面已恢复“发送”。刷新后仍一样。见 B28。 | 切换阶段 2 次，KWIC 和工具会话各 1 次，均为 200。刷新补查工具会话 1 次、200。另有 1 次创建请求 201、1 次消息流请求 200。 | 无报错 | [切出前](../../tmp/p12-browser/shots/R7-06-running-before-switch.png)、[另一会话](../../tmp/p12-browser/shots/R7-06-other-conversation.png)、[30 秒后切回](../../tmp/p12-browser/shots/R7-06-return-30s.png)、[工具记录](../../tmp/p12-browser/shots/R7-06-return-tool-details.png)、[刷新后](../../tmp/p12-browser/shots/R7-06-after-reload.png) |

### 本轮新问题

| 编号 | 严重程度 | 复现与实际 | 期望 |
| --- | --- | --- | --- |
| B28 | 一般 | 在独立助手页发起多步工具查询，工具运行时切到已有会话，约 30 秒后切回。原会话（`58ef1735-5ea9-479a-8b90-5261e9af57b6`）保留了“我先分别检索这五个词，并查看语料库概况。”及五条检索引用。页面显示“已思考 1.7 秒 · 5 次工具调用 · 103 字”，可重新生成。例句汇总及词频统计缺失，刷新后仍只有开场白。 | 切换时后台继续生成。切回时显示完整回复，或显示回复仍在进行。 |

本轮新增的 3 段对话均保留在“Sol 管理员项目”。已关闭全部 agent-browser 会话，会话列表为空，匹配 `agent-browser-chrome-*` 的进程为 0。

## 第八轮核对

2026-12-06（UTC+8），在 `http://127.0.0.1:8088/login` 确认入口引用 `/assets/index-DHLGRh-D.js`。使用 Windows 上的 headless agent-browser 0.33.0 和 HeadlessChrome 158.0.0.0，视口 1440 × 900。B28 核对通过，新增 B29。

R8-01 和 R8-02 沿用 R7-06 原题 `请在维基百科中文 1000 篇实际调用工具，分别检索“翻译”“语言”“文化”“教育”“研究”，每个检索取 3 条上下文，再做一次词频统计，用表格列出各检索的正式命中数和例句。` 两条用例实际显示的报错文字均为“模型服务的内容审核拒绝了这次请求，请换个问法或缩小语料范围后重试”。

| 用例 | 结果 | 实测 | 截图 |
| --- | --- | --- | --- |
| R8-01 工具运行中切换 | 通过 | 在“Sol 管理员项目”发出原题，看到“正在检索语料…”时切到已有 KWIC 对话，30.1 秒后切回 `68b25ed1-0da9-44c1-bf0b-98573b09f117`。页面显示一句开场白、五条检索引用、“出错 · 5 次工具调用”、内容审核提示和“重新生成”。刷新前后对话文字逐字一致。此前一次因测试工具定位延误，约 55 秒后才切回 `d9a117fd-a645-483d-9869-e952d9265c2f`。该次没有答复正文，仍显示相同出错状态、提示和“重新生成”，刷新后也一致。 | [检索运行中](../../tmp/p12-browser/shots/R8-01-timed-running.png)、[切到 KWIC](../../tmp/p12-browser/shots/R8-01-timed-other.png)、[30 秒后切回](../../tmp/p12-browser/shots/R8-01-timed-return.png)、[刷新后](../../tmp/p12-browser/shots/R8-01-timed-reload.png)、[无正文的失败回复](../../tmp/p12-browser/shots/R8-01-reload.png) |
| R8-02 停留在当前会话 | 通过 | 新建对话 `8080e2a5-2386-4843-9ac3-bb0197409a3f`，全程停留。生成结束后，开场白下显示“出错 · 6 次工具调用”、内容审核提示和“重新生成”。刷新前后对话文字逐字一致，五条检索引用和一条词频结果引用仍可见。 | [刷新前](../../tmp/p12-browser/shots/R8-02-before-reload.png)、[刷新后](../../tmp/p12-browser/shots/R8-02-after-reload.png) |
| R8-03 修复前的旧会话 | 符合预期 | `58ef1735-5ea9-479a-8b90-5261e9af57b6` 显示“已思考 1.7 秒 · 5 次工具调用 · 103 字”、原开场白和五条检索引用，提供“重新生成”，没有出错状态或报错文字。 | [旧会话](../../tmp/p12-browser/shots/R8-03-legacy.png) |
| R8-04 切换及普通问答 | 通过 | 新建对话询问“用一句话说明 KWIC 是什么”，完整返回一句定义。以该对话为 A、已有的词频对话为 B，执行 A → B → A。两段对话内容均正常显示，KWIC 问题和回答正文在切出前后相同。 | [KWIC 完成](../../tmp/p12-browser/shots/R8-04-kwic-complete-A.png)、[切到词频](../../tmp/p12-browser/shots/R8-04-word-frequency-B.png)、[切回 KWIC](../../tmp/p12-browser/shots/R8-04-kwic-return-A.png) |

### 本轮新问题

| 编号 | 严重程度 | 复现与实际 | 期望 | 截图 |
| --- | --- | --- | --- | --- |
| B29 | 轻微 | 助手触发内容审核拒绝时，中文提示下方另显示 `MODEL_CONTENT_REJECTED`。停留时、切回时及刷新后均可见。 | 按[前端设计的错误显示约定](../frontend-design.md#错误显示)，中文提示不附错误码。 | [现场](../../tmp/p12-browser/shots/R8-02-before-reload.png)、[刷新后](../../tmp/p12-browser/shots/R8-02-after-reload.png) |

本轮新增的 4 段对话均保留在“Sol 管理员项目”。结束后 `agent-browser session list` 无活动会话，匹配 `agent-browser-chrome-*` 的 Chrome 进程为 0。

## 第九轮核对

2026-12-06（UTC+8），在 `http://127.0.0.1:8088/login` 通过浏览器确认入口引用 `/assets/index-GeOW4VmI.js`。使用 Windows 上的 headless agent-browser 0.33.0 和 HeadlessChrome 158.0.0.0，视口 1440 × 900。3 项通过，B29 核对通过。

| 用例 | 结果 | 实测 | 截图 |
| --- | --- | --- | --- |
| R9-01 历史失败对话 | 通过 | 管理员在“Sol 管理员项目”打开 R8-02（`8080e2a5-2386-4843-9ac3-bb0197409a3f`）和 R8-01（`68b25ed1-0da9-44c1-bf0b-98573b09f117`）。两段都显示“出错”“模型服务的内容审核拒绝了这次请求，请换个问法或缩小语料范围后重试”和“重新生成”，提示下方均未显示 `MODEL_CONTENT_REJECTED`。 | [R8-02](../../tmp/p12-browser/shots/R9-01-R8-02.png)、[R8-01](../../tmp/p12-browser/shots/R9-01-R8-01.png) |
| R9-02 切回与刷新 | 通过 | 对两段对话分别切到另一段、切回，再刷新页面。切回与刷新后的出错状态、中文提示和“重新生成”都正常显示，提示下方均未显示错误码。 | [R8-02 切回](../../tmp/p12-browser/shots/R9-02-R8-02-return.png)、[R8-02 刷新](../../tmp/p12-browser/shots/R9-02-R8-02-reload.png)、[R8-01 切回](../../tmp/p12-browser/shots/R9-02-R8-01-return.png)、[R8-01 刷新](../../tmp/p12-browser/shots/R9-02-R8-01-reload.png) |
| R9-03 普通提问 | 通过 | 新建对话并发送一次“用一句话说明 KWIC 是什么”。回复正常完成，给出 KWIC 定义和用途，回复下方无报错框，页面恢复“发送”。新对话 `001ec082-1a36-4109-be04-7fe971ae6feb` 保留在测试项目。 | [KWIC 回复](../../tmp/p12-browser/shots/R9-03-KWIC-complete.png) |

新问题清单为空。历史失败对话仅回放，本轮未重新触发失败。已关闭所有 agent-browser 会话，活动会话为 0，匹配 `agent-browser-chrome-*` 的 Chrome 进程为 0。

## 第十轮核对

2026-12-07（UTC+8），在 `http://127.0.0.1:8088/` 确认入口引用 `/assets/index-DVnos0OU.js`。使用 Windows 上的 headless agent-browser 0.33.0 与 HeadlessChrome 158.0.0.0。助手与邀请使用 1440 × 900，前端精致化覆盖 1440 × 900 和 1280 × 800 的浅色与深色模式。15 项中 11 项通过、4 项不通过，新增 B30–B33。

### 研究助手

| 用例 | 结果 | 实测 | 截图 |
| --- | --- | --- | --- |
| R10-A1 新对话首问 | 通过 | 在“Sol 管理员项目”新建对话，发送“请用一句话解释 KWIC 的用途。”，助手完整返回定义。会话 `5b05ed88-18ee-4608-87ca-fb2212411a5f` 在列表中出现一次，刷新前后保留同一段回复，刷新后列表标题与对话内的问题各出现一次。 | [完成](../../tmp/p12-browser/shots/R10-A1-before.png)、[刷新](../../tmp/p12-browser/shots/R10-A1-reload.png) |
| R10-A2 回答中途切换对话 | 通过 | 长答会话 `c5eb8a46-1c0a-4894-a432-2b0e42abb901` 显示“停止”时切到 A1。A1 保留原答复，无长答文字与报错。切回后长答仍显示“思考中”，随后正常结束。 | [长答生成中](../../tmp/p12-browser/shots/R10-A2-X-running.png)、[切到 A1](../../tmp/p12-browser/shots/R10-A2-Y.png)、[切回](../../tmp/p12-browser/shots/R10-A2-X-return.png) |
| R10-A3 抽屉跨项目 | 通过 | 在“Sol 管理员项目”的语料库页打开助手抽屉，长答生成中切到“P12 无查询示例”。抽屉保持打开，输入框为空，无甲项目提问或回答。乙项目在抽屉完成一条独立问答。切回甲项目后，从抽屉进入助手页打开原对话，甲项目长答已完成，未混入乙项目内容。会话列表分别保存甲 `46b6b180-02f3-4b3d-94e0-261f48b38f93` 和乙 `0bbf4d72-7681-4ffc-9ffe-4a8f41c5334e`。 | [甲生成中](../../tmp/p12-browser/shots/R10-A3-project-A-running.png)、[切到乙](../../tmp/p12-browser/shots/R10-A3-project-B-empty.png)、[乙回复](../../tmp/p12-browser/shots/R10-A3-project-B-complete.png)、[回到甲](../../tmp/p12-browser/shots/R10-A3-project-A-return.png) |
| R10-A4 确认卡 | 不通过 | 单项新建笔记选择“执行”，卡片显示“已执行”，刷新后仍保留。另一次同一张卡有两条新建笔记，只能整卡“执行”或“取消”。整卡取消后显示“已取消”，刷新后仍保留。逐项确认入口缺失，实际“部分执行”及逐项标记未测，见 B30。初次执行遇到并发上限，等其他对话结束后通过同一张卡执行成功。 | [执行后](../../tmp/p12-browser/shots/R10-A4-executed-reload.png)、[两项待确认](../../tmp/p12-browser/shots/R10-A4-multi-pending.png)、[取消后](../../tmp/p12-browser/shots/R10-A4-cancelled-reload.png) |
| R10-A5 历史失败 | 通过 | 打开第八轮 R8-02。`8080e2a5-2386-4843-9ac3-bb0197409a3f` 显示“出错 · 6 次工具调用”、中文内容审核提示及“重新生成”，页面未显示 `MODEL_CONTENT_REJECTED`。 | [历史失败](../../tmp/p12-browser/shots/R10-A5-old-error.png) |
| R10-A6 工具行字体 | 不通过 | 工具标题、关键参数和结果摘要使用界面字体，摘要数字启用 `tabular-nums`。展开后，同一条工具记录的参数行整体仍用等宽字体栈，包括中文标签“查询式”“前”“单位”，见 B31。 | [展开工具行](../../tmp/p12-browser/shots/R10-A6-tool-font.png) |
| R10-A 发送时网络中断 | 通过 | 用 agent-browser 中止新会话首问 POST。页面显示“连接中断，发送结果未确认，请在对话列表中查看”，输入框为空，未添加该会话。请求记录为 1 次 POST、1 次会话列表 GET，无重发。 | [断线提示](../../tmp/p12-browser/shots/R10-A-network-interrupted.png) |

### 前端精致化

| 用例 | 结果 | 实测 | 截图 |
| --- | --- | --- | --- |
| R10-P1 任务页 | 通过 | “Sol 浏览器测试”首屏 4 条任务可重试，表格有 7 列，右侧固定列为 0。1280 下抽查的开始时间均完整落在可见表宽内。“Sol 管理员项目”的 9 条任务无可执行操作，表格只有 6 列。已完成的进度格显示“查看结果 · 2.1 秒”“2 篇 · 211 词 · 0.2 秒”或单独耗时，未重复“已完成”。实际触发操作列的是“重试”，无取消或下载样本。 | [1280 有操作](../../tmp/p12-browser/shots/R10-P1-jobs-actions-1280-dark.png)、[1280 无操作](../../tmp/p12-browser/shots/R10-P1-jobs-no-actions-1280-dark.png) |
| R10-P2 横向滚动阴影 | 通过 | 语料库 1280 下表格可见宽 990 px，内容宽 1164 px，渐隐贯穿透明表头。标注长句依存图 1280 下为 690 / 2242 px，KWIC 展开依存图为 958 / 1802 px，右缘渐隐在深浅主题均可见。 | [语料库](../../tmp/p12-browser/shots/R10-P2-corpora-1280-dark.png)、[标注](../../tmp/p12-browser/shots/R10-P2-annot-1280-dark.png)、[KWIC](../../tmp/p12-browser/shots/R10-P2-kwic-1280-dark.png) |
| R10-P3 搭配网络图 | 通过 | “翻译”的 12 个外围搭配节点可辨。深色下强搭配“奥德赛”的填充／边线为 `#354d5a`／`#6e97ae`，弱搭配“香港”为 `#17252d`／`#3a5361`，节点与连线可区分。 | [1440 深色](../../tmp/p12-browser/shots/R10-P3-network-1440-dark.png)、[1280 深色](../../tmp/p12-browser/shots/R10-P3-network-1280-dark.png) |
| R10-P4 词性图例 | 通过 | UD 英文 EWT 检索 `the`，两种视口和主题下图例按钮均为 30 px，高度和工具栏小控件一致，与相邻词性开关的垂直中心差低于 0.02 px。 | [1440 浅色](../../tmp/p12-browser/shots/R10-P4-legend-1440-light.png)、[1280 深色](../../tmp/p12-browser/shots/R10-P4-legend-1280-dark.png) |
| R10-P5 已删除词表 | 通过 | 词表列表已无“自编中文词表”。打开保存结果 `d8ff0904-504f-4b51-bbe1-565af7776239` 后，词表控件显示“自编中文词表 · zh”，四种组合均未显示词表内部编号。 | [1440 浅色](../../tmp/p12-browser/shots/R10-P5-vocab-1440-light.png)、[1280 深色](../../tmp/p12-browser/shots/R10-P5-vocab-1280-dark.png) |
| R10-P6 图表与表格数字 | 不通过 | 搭配条形图“奥德赛”的 `10.61 · 3` 与表格一致。双向关键词散点提示 `I · LL 8,645.18 · LR −4.74` 与表格一致，负号为 U+2212。位置分布图的 `0–10%` 柱标签和提示均为 `126.8`，表格为 `126.78`，四种组合均复现柱标签差异，见 B32。 | [搭配](../../tmp/p12-browser/shots/R10-P6-colloc-bars-1280-dark.png)、[负值悬停](../../tmp/p12-browser/shots/R10-P6-keywords-tip-1280-dark.png)、[分布悬停](../../tmp/p12-browser/shots/R10-P6-distribution-tip-1280-dark.png) |
| R10-P7 回归 | 不通过 | 表格 LL、MI、logDice 固定 2 位，ΔP 固定 4 位；抽查 46 条已完成任务，进度格粗进度条为 0；标注面板前 8 项用 8 种颜色；语料库“句对”和标注标签说明使用界面字体。语料库行尾删除常态中性、悬停变红；标注层行尾删除悬停后仍呈中性色，见 B33。中文字体另有助手参数行例外，见 B31。 | [语料库删除悬停](../../tmp/p12-browser/shots/R10-P7-corpus-danger-1280-dark.png)、[标注层删除悬停](../../tmp/p12-browser/shots/R10-P7-danger-1280-dark.png)、[已完成任务](../../tmp/p12-browser/shots/R10-P1-jobs-actions-1280-dark.png) |

### IV-04 邀请过期优先

通过。管理 › 用户 › 邀请链接 › 全部中，“P12 单名额并发”显示 `1 / 1`、“已于 12-07 02:50 过期”和“已过期”。在独立未登录会话打开该邀请，标题为“邀请链接已过期”，正文为“该链接已于 2026-12-07 02:50 过期，请联系管理员获取新链接。”，页面同时提供“去登录”和“浏览示例项目”。[管理列表](../../tmp/p12-browser/shots/R10-IV-04-admin.png)、[未登录邀请页](../../tmp/p12-browser/shots/R10-IV-04-public.png)

### 本轮新问题

| 编号 | 严重程度 | 复现与实际 | 期望 | 截图 |
| --- | --- | --- | --- | --- |
| B30 | 一般 | 请求助手在一轮中分别新建两篇笔记。两项显示在同一张确认卡，没有选择项或单项操作，只有卡片底部的“执行”和“取消”。 | 可仅确认选中项，完成后显示“部分执行”和逐项状态。 | [确认卡](../../tmp/p12-browser/shots/R10-A4-multi-pending.png) |
| B31 | 轻微 | 在 R8-02 展开“出错 · 6 次工具调用”。工具标题与结果摘要已使用界面字体，参数说明“查询式”“前”“单位”的 CSS 仍继承 JetBrains Mono 字体栈。 | 参数名称与中文单位采用界面字体，数字、查询式和代码可保持等宽。 | [参数行](../../tmp/p12-browser/shots/R10-A6-tool-font.png) |
| B32 | 轻微 | 统计 › 分布，打开维基百科中文“翻译”的 10 段位置分布结果 `e2a75af5-e6b8-45f9-b65a-7e51b733ded7`。首段在表格“每百万”列显示 `126.78`，柱顶与悬停均显示 `126.8`。 | 柱顶与悬停使用与表格同列相同的两位小数。 | [分布图](../../tmp/p12-browser/shots/R10-P6-distribution-tip-1280-dark.png) |
| B33 | 轻微 | “Sol 浏览器测试” › 标注，将鼠标移至“偏误关系”标注层行尾删除按钮。删除图标在悬停时仍为中性色，深色 `rgb(180, 188, 200)`、浅色 `rgb(71, 84, 103)`。 | 行尾删除按钮悬停时显示危险色。 | [深色](../../tmp/p12-browser/shots/R10-P7-danger-1280-dark.png)、[浅色](../../tmp/p12-browser/shots/R10-P7-danger-1280-light.png) |

本轮的测试对话和执行成功的测试笔记“第十轮确认测试”保留在测试项目。已关闭本轮 7 个浏览器会话，复查活动会话为 0，匹配 `agent-browser-chrome-*` 的 Windows Chrome 进程为 0。

## 第十一轮核对

2026-12-07（UTC+8），在 `http://127.0.0.1:8088/` 确认入口引用 `/assets/index-gvPCBGmF.js`。使用 headless agent-browser 0.33.0，视口 1440 × 900。5 项中 4 项通过、1 项不通过。B30 按设计保留整卡执行或取消，本轮未复测。

| 用例 | 结果 | 实测 | 截图 |
| --- | --- | --- | --- |
| R11-01 助手工具行字体（B31） | 不通过 | 展开历史检索工具行，“查询式”“前”“单位”使用界面字体，检索式 `"翻译"`、数值 `20` 和代码 `word` 使用 JetBrains Mono。另实际调用“读取句子”，展开后“句 第 2 句”“文档 第 1 篇”整段使用界面字体，数字 `2` 和 `1` 未用等宽字体，见 B34。 | [检索和词频](../../tmp/p12-browser/shots/R11-B31-tool-args.png)、[句号与篇号](../../tmp/p12-browser/shots/R11-B31-number-units.png) |
| R11-02 位置分布图数字（B32） | 通过 | 复用维基百科中文“翻译”的 10 段位置分布结果，实际结果 ID 为 `e2a75af5-e6b8-45f9-b65a-7e51b733ded7`。10 个柱顶标签与表格“每百万”列逐项一致，均保留两位小数。悬停首段显示“0–10% · 126.78 每百万词”，与柱顶和表格的 `126.78` 一致。 | [柱顶、悬停和表格](../../tmp/p12-browser/shots/R11-B32-distribution.png) |
| R11-03 删除按钮颜色（B33） | 通过 | 浅色和深色均核对标注层“偏误关系”、该层“用词”片段，以及助手对话。删除按钮常态分别为中性色 `rgb(107, 114, 128)` 和 `rgb(140, 149, 163)`，悬停分别为危险色 `rgb(180, 35, 24)` 和 `rgb(249, 112, 102)`。统计 › 对比新增一项，未保存行的“删除第 3 项”悬停后保持中性色，点击只移除新增行，表单回到两项。 | [标注层浅色](../../tmp/p12-browser/shots/R11-B33-layer-light.png)、[深色](../../tmp/p12-browser/shots/R11-B33-layer-dark.png)、[片段浅色](../../tmp/p12-browser/shots/R11-B33-fragment-light.png)、[深色](../../tmp/p12-browser/shots/R11-B33-fragment-dark.png)、[对话浅色](../../tmp/p12-browser/shots/R11-B33-conversation-light.png)、[深色](../../tmp/p12-browser/shots/R11-B33-conversation-dark.png)、[未保存表单行浅色](../../tmp/p12-browser/shots/R11-B33-unsaved-row-light.png)、[深色](../../tmp/p12-browser/shots/R11-B33-unsaved-row-dark.png) |
| R11-04 已删除词表 | 通过 | 打开词汇等级结果 `d8ff0904-504f-4b51-bbe1-565af7776239`，字段显示保存的“自编中文词表 · zh”。展开只列 NGSL 1.2、P08编辑者词表和 P08负责人词表，页面无已删除词表的内部编号。清空网络记录后点“计算”，显示“词表「自编中文词表」已删除，请另选词表”，未捕获到请求。 | [已保存名称](../../tmp/p12-browser/shots/R11-vocab-closed.png)、[下拉选项](../../tmp/p12-browser/shots/R11-vocab-options.png)、[计算提示](../../tmp/p12-browser/shots/R11-vocab-recalculate.png) |
| R11-05 任务页排队和操作列 | 通过 | 在“Sol 浏览器测试”通过应用接口发起 3 份现有频次结果的 CSV 导出，任务页实测进度列依次显示“前面还有 2 个任务”“前面还有 1 个任务”“下一个执行”，无进度条或百分比。排队时这三行可取消，完成后在“我发起的”中均显示“下载”，表格有 7 列。“Sol 管理员项目”在“我发起的”显示 9 条无可执行操作的任务，表格只有 6 列。 | [实际排队](../../tmp/p12-browser/shots/R11-jobs-real-current.png)、[筛选后有操作](../../tmp/p12-browser/shots/R11-jobs-mine-actions.png)、[筛选后无操作](../../tmp/p12-browser/shots/R11-jobs-mine-no-actions.png) |

### 本轮新问题

| 编号 | 严重程度 | 复现与实际 | 期望 | 截图 |
| --- | --- | --- | --- | --- |
| B34 | 轻微 | 在助手对话 `3d5246c2-45f5-44e8-80b2-1b29daca2051` 展开“读取句子”工具行。“句 第 2 句”“文档 第 1 篇”中的数字与汉字共用 Inter 界面字体栈。 | 数字 `2`、`1` 用等宽字体，参数名和中文单位“句”“篇”用界面字体。 | [工具参数](../../tmp/p12-browser/shots/R11-B31-number-units.png) |

本轮发起的 1 段只读测试对话和 3 份已完成的导出任务保留在测试项目。4 个浏览器会话均已关闭，复查活动会话为 0，匹配 `agent-browser-chrome-*` 的 Windows Chrome 进程为 0。

## 第十二轮核对

2026-12-07（UTC+8），在 `http://127.0.0.1:8088/` 确认入口引用 `/assets/index-DT29jPSh.js`。使用 headless agent-browser 0.33.0，视口 1440 × 900。

| 用例 | 结果 | 实测 | 截图 |
| --- | --- | --- | --- |
| B34 读取句子工具参数字体 | 通过 | 在助手对话 `3d5246c2-45f5-44e8-80b2-1b29daca2051` 展开“读取句子”。浏览器计算样式显示，“句 第 2 句”和“文档 第 1 篇”中的 `2`、`1` 均为 JetBrains Mono，参数名“句”“文档”、序数前缀“第”和中文单位“句”“篇”均为界面字体。 | [读取句子](../../tmp/p12-browser/shots/R12-B34-sentence-document.png) |
| 同类数字参数回归 | 通过 | 在既有搭配对话 `3e03e805-f98f-4d2d-aab9-6ad7d157d5df` 展开“计算搭配”。两条工具记录均显示“前 10”“窗口 5”，数字 `10`、`5` 为 JetBrains Mono，参数名“前”“窗口”为界面字体。在既有词频工具行复核“前 20”，数字 `20` 同样为 JetBrains Mono。 | [计算搭配](../../tmp/p12-browser/shots/R12-B34-window.png)、[词频](../../tmp/p12-browser/shots/R12-B34-top-n.png) |

本轮未发现新问题。复用了既有对话，已关闭全部浏览器会话。复查活动会话和匹配 `agent-browser-chrome-*` 的 Windows Chrome 进程均为 0。
