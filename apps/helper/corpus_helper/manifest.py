"""P13 §11.5–6. Local corpus registrations live in the task directory."""

import hashlib
import json
import platform
import re
from datetime import datetime

VERSION = "0.3.0"


def now():
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def write(path, data):
    payload = json.dumps(data, ensure_ascii=False, indent=2)
    temp = path.with_suffix(".partial")
    with temp.open("w", encoding="utf-8") as f:
        f.write(payload)
    temp.replace(path)


def identity(corpus, files):
    download = corpus["download"]
    scope = download["scope"]
    version = {k: download[k] for k in ("index_version", "doc_sig")}
    version["files"] = [(p.name, digest(p)) for p in files]
    return scope, hashlib.sha256(
        json.dumps(version, sort_keys=True).encode()
    ).hexdigest()


def library_name(corpus, version, records, existing):
    scope = corpus["download"]["scope"]
    used = {name.casefold() for name in existing}
    for item in records:
        if (
            item["scope"] == scope
            and item["version"] == version
            and len(item["name"]) <= 16
            and item["name"] in existing
            and item["name"].startswith("Platform_")
        ):
            return item["name"], item
        used.add(item["name"].casefold())
    slug = re.sub(r"[^\w-]", "_", corpus["name"])[:3]
    number = hashlib.sha256(json.dumps(scope, sort_keys=True).encode()).hexdigest()[:3]
    base = f"Platform_{slug}-{number}"
    name = base
    n = 1
    while name.casefold() in used:
        n += 1
        suffix = f"-{n}"
        name = base[: 16 - len(suffix)] + suffix
    return name, None


def manifest(
    exe, version, readback, screenshot, size, scale, export, started, captured
):
    for path, limit in ((screenshot, 10), (export, 50)):
        if path.stat().st_size > limit * 1024**2:
            raise RuntimeError("上传失败：请缩小语料范围后重新运行")
    with export.open(encoding="utf-8-sig") as f:
        rows = max(0, sum(1 for _ in f) - 1)
    return {
        "helper_version": VERSION,
        "windows_version": platform.version(),
        "antconc": {"path": str(exe), "version": version, "sha256": digest(exe)},
        "window": {
            "physical": list(size),
            "logical": [round(v / scale) for v in size],
            "scale": scale,
        },
        "readback": readback,
        "export": {"filename": export.name, "sha256": digest(export), "rows": rows},
        "screenshot": {
            "filename": screenshot.name,
            "sha256": digest(screenshot),
            "size": list(size),
        },
        "started_at": started,
        "captured_at": captured,
    }
