[Project.xsd](https://github.com/openqda/refi-tools/blob/main/docs/schemas/project/v1.0/Project.xsd) 来自 REFI-QDA 标准镜像，QDA-XML 1.0，2019-03-18。原文件仅用于校验。

`sample.json` 保存两篇正文、两层标签和九处编码。结构检查只用标准库。给 `check_qdpx.py` 传入导出文件和对应的 JSON 快照即可逐条比对。

在仓库根目录构建 [QualCoder 4.0](https://github.com/ccbogel/QualCoder/tree/4.0) 核对镜像。把待核对的三份文件和作文快照放在 `tmp/p18/`，用 PowerShell 执行以下命令。

```powershell
docker build -t p18-qualcoder:4.0 -f tests/scripts/qualcoder.Dockerfile tests/scripts
$mounts = @("--network", "none", "--rm", "-v", "${PWD}/tests/scripts:/work:ro", "-v", "${PWD}/tests/fixtures/p18:/fixtures:ro", "-v", "${PWD}/tmp/p18:/data:ro")
docker run @mounts p18-qualcoder:4.0 /data/甲.qdpx /fixtures/sample.json
docker run @mounts p18-qualcoder:4.0 /data/乙.qdpx /fixtures/sample.json --windows
docker run @mounts p18-qualcoder:4.0 /data/真实语料.qdpx /data/真实语料.json
```

每次先回读，再用 QualCoder 导入到临时 SQLite 项目。`--windows` 会另外导入一份只改了项目来源的副本，核对换行对片段位置的影响。
