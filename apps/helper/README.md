# 桌面助手

1. 在 Windows 电脑上准备好 AntConc 4.4.1 或 4.4.2。先自行打开，阅读许可协议，接受后关闭 AntConc。
2. 在平台的“设置 › 桌面助手”下载压缩包，完整解压到自己的可写文件夹。双击 `启动桌面助手.cmd`，保持窗口打开。
3. 在网页输入窗口里的配对码，10 分钟内有效。窗口显示“已连接”后，在“已保存”或复现抽屉选择“用桌面助手运行”。
4. 在批次页查看进度、截图、导出和核对结果。若暂停，按提示选择正确的 `AntConc.exe`、关闭正在使用的 AntConc 或自行处理许可协议，然后在网页点“继续”。网络中断后助手会自动重试。想结束本批次请在网页点“停止”。

助手在后台启动 AntConc，下载本次语料、建库或载入已登记的库，按复现步骤设置和运行。它会更改 AntConc 设置，在本机保留语料和结果，向平台回传程序路径、版本、库登记、AntConc 主窗口截图、文本导出和来源清单。助手不会接管已打开的 AntConc、代为同意许可、下载更新、操作真实鼠标键盘、截取整个桌面或删除语料库。

配对凭据由 Windows 加密，和语料等文件一起保存在 `data/`。请勿把已使用的助手文件夹发给别人。不再使用时在“设置 › 桌面助手”断开设备。

## 开发与验证

联网入口为 `python -B -m corpus_helper`。`corpus_helper/` 的同级目录放 `config.json`，其中 `base_url` 为平台来源，不含 `/api`。联调先在 `data/settings.json` 中把 `antconc_path` 指向任务专用的 AntConc 复制件。联网模式按内容版本缓存文本到 `data/corpora/`，按项保存产物到 `data/tasks/`，跨项使用 `data/libraries.json`。已登记的库仍在且范围与版本相符时不下载文本。在线参照库暂不支持。

### 离线执行与单元测试

在 Windows 上从仓库根目录运行。离线入口只接受任务专用的两处复制件目录，即 `tmp/antconc/portable-copy/` 和 `tmp/p13-3/h1/`。

```powershell
$env:PYTHONPATH = 'apps/helper'
$python = 'C:\tools\antconc-venv\Scripts\python.exe'
& $python -m corpus_helper.run --exe tmp/antconc/portable-copy/AntConc/AntConc.exe --recipe r.json --corpus target=target --out task
& $python -m unittest discover -s apps/helper/tests
```

复现步骤使用 P13 第二期 4.1 的 JSON。每个语料文件夹只放该侧下载的文本。Keyword 增加 `--corpus reference=reference`。停用词表默认取步骤中的词，可用 `--stoplist 停用词表.txt` 核对 UTF-8 文件。离线执行不下载 BE06。

每次执行在新建的独立 Windows 桌面启动一个进程，不切换桌面。遇到许可协议即退出，需本人先在该复制件接受协议。已运行的复制件不能接管。关闭更新提示时只选 Close。

任务目录中的 libraries.json 按程序路径、范围、版本和文本内容登记库。复用同一任务目录可复用已登记的库。库名控制在左栏能完整读出的 16 个字符内。内容改变或遇到同名库时用新名字建库，保留旧库。建库选项在 Create 前核对并登记，复用时核对左栏库名。库列表不能唯一定位时停止。

运行前和截图前分别重新打开设置、读取工具和左栏，设置或库名不符时中止。Stoplist 通过文件载入，核对词表文件、启用状态和列表可见区域。Qt 未逐词公开该列表。文件数和词数的比较写入清单，数值差异单独由平台核对。

成功后控制台输出清单路径。相同文件名前缀的 PNG、TXT、JSON 分别是含标题栏的原始主窗口、全部结果和来源清单。若空结果导出为零字节，按产物不全处理。
