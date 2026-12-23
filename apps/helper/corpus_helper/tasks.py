"""Per-claim inputs, library reuse and evidence collection."""

import io
import json
import re
import shutil
import tempfile
import zipfile
from pathlib import Path
from uuid import UUID

from .client import process
from .manifest import library_name
from .runner import execute


def cached(data, corpus, version, lease):
    if not re.fullmatch("[0-9a-f]{16}", version):
        raise RuntimeError("语料文本不可用：内容版本无效")
    folder = data / "corpora" / version
    if folder.is_dir():
        if folder.is_symlink() or folder.is_junction():
            raise RuntimeError("语料文本不可用：缓存路径无效")
        return folder
    payload = lease.download(corpus["role"])
    folder.parent.mkdir(exist_ok=True)
    try:
        with (
            zipfile.ZipFile(io.BytesIO(payload)) as archive,
            tempfile.TemporaryDirectory(dir=folder.parent) as temp,
        ):
            files = [i for i in archive.infolist() if i.filename.endswith(".txt")]
            if len(files) != corpus["files"]:
                raise ValueError()
            for info in files:
                lease.wait()
                parts = info.filename.split("/")
                if (
                    len(parts) != 2
                    or parts[0] in ("", ".", "..")
                    or ":" in info.filename
                    or "\\" in info.filename
                ):
                    raise ValueError()
                with (
                    archive.open(info) as src,
                    (Path(temp) / parts[1]).open("xb") as dst,
                ):
                    shutil.copyfileobj(src, dst)
            Path(temp).rename(folder)
    except (ValueError, OSError, zipfile.BadZipFile) as exc:
        raise RuntimeError("语料文本不可用：请检查语料压缩包与磁盘空间") from exc
    return folder


def process_item(client, data, claim, execute):
    """Only keep the three artifacts accepted for this attempt."""
    task = data / "tasks" / str(UUID(claim["item_id"]))
    task.mkdir(parents=True, exist_ok=True)
    if not task.resolve().is_relative_to(data.resolve()):
        raise RuntimeError("任务目录无效")
    with tempfile.TemporaryDirectory(dir=task) as temp:
        work = Path(temp)
        meta = None

        def attempt(current, lease):
            nonlocal meta
            meta = execute(current, lease, work)
            return meta

        item = process(client, claim, attempt)
        if meta and item and item["state"] == "succeeded":
            for ext in (".png", ".txt", ".json"):
                path = meta.with_suffix(ext)
                path.rename(task / path.name)
        return item


def run(data, info, claim, lease, task):
    from .antconc import AntConc, sleep

    if not info:
        raise RuntimeError("AntConc 未找到")
    lease.wait()
    ac = AntConc(info["path"], installed=True)
    ac.check_available()
    registry = data / "libraries.json"
    records = (
        json.loads(registry.read_text(encoding="utf8")) if registry.is_file() else []
    )
    records = [r for r in records if r["exe"] == str(ac.exe)]
    versions = {c["role"]: c["content_version"] for c in claim["corpora"]}
    recipe = claim["recipe"]
    folders = {}
    for corpus in recipe["corpora"]:
        if corpus["get"] != "download":
            raise RuntimeError("语料文本不可用：本机没有对应的在线库")
        role = corpus["role"]
        _, item = library_name(
            corpus, versions[role], records, {p.stem for p in ac.user.glob("*.db")}
        )
        if not item:
            folders[role] = cached(data, corpus, versions[role], lease)
    interrupt = sleep.set(lease.wait)
    try:
        return execute(
            ac,
            recipe,
            folders,
            None,
            task,
            registry=registry,
            versions=versions,
            progress=lease.progress,
        )
    finally:
        sleep.reset(interrupt)
        ac.close()
