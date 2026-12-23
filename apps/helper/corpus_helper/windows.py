"""The file picker stays on the user's desktop. UIA runs on a separate desktop."""

import ctypes
import json
import os
import sys
import types
import uuid
import warnings
from pathlib import Path

import win32api
import win32con
import win32crypt
import win32gui
import win32service

from .client import show
from .manifest import digest, write


def file_version(path):
    try:
        v = win32api.GetFileVersionInfo(str(path), "\\")
    except win32api.error:
        return "未知"
    return ".".join(
        map(
            str,
            (
                v["FileVersionMS"] >> 16,
                v["FileVersionMS"] & 65535,
                v["FileVersionLS"] >> 16,
            ),
        )
    )


def connect(client, token_file):
    entropy = client.origin.encode()
    if token_file.is_file():
        try:
            _, plain = win32crypt.CryptUnprotectData(
                token_file.read_bytes(), entropy, None, None, 1
            )
            client.token, name = json.loads(plain)
            return name
        except (win32api.error, ValueError):
            pass
    name = client.pair()
    plain = json.dumps([client.token, name]).encode()
    token_file.write_bytes(
        win32crypt.CryptProtectData(plain, None, entropy, None, None, 1)
    )
    return name


def locate(data):
    settings = data / "settings.json"
    if settings.exists():
        value = json.loads(settings.read_text(encoding="utf-8-sig")).get("antconc_path")
        if value:
            return Path(value).resolve()
    roots = [Path.home() / s for s in ("Desktop", "Downloads", "Documents")]
    roots.extend(
        Path(os.environ[k])
        for k in ("ProgramFiles", "ProgramFiles(x86)")
        if k in os.environ
    )
    roots.append(data.parent.parent)
    for root in roots:
        for pattern in (
            "AntConc.exe",
            "AntConc*/AntConc.exe",
            "AntConc*/AntConc/AntConc.exe",
        ):
            for path in root.glob(pattern):
                if path.is_file() and file_version(path) in ("4.4.1", "4.4.2"):
                    return path.resolve()


def choose(data):
    try:
        filename, _, _ = win32gui.GetOpenFileNameW(
            Title="请选择 AntConc.exe",
            Filter="AntConc.exe\0AntConc.exe\0\0",
            Flags=win32con.OFN_FILEMUSTEXIST
            | win32con.OFN_NOCHANGEDIR
            | win32con.OFN_EXPLORER,
        )
    except win32gui.error:
        return
    path = Path(filename).resolve()
    if path.name.lower() == "antconc.exe" and path.is_file():
        write(
            data / "settings.json", {"antconc_path": str(path), "sha256": digest(path)}
        )


class Installation:
    def __init__(self, data):
        self.data = data
        self.fingerprint = None
        self.info = None

    def report(self):
        path = locate(self.data)
        if not path or path.name.lower() != "antconc.exe" or not path.is_file():
            self.info = self.fingerprint = None
            return {"antconc": None, "libraries": []}
        stat = path.stat()
        key = path, stat.st_size, stat.st_mtime_ns
        if key != self.fingerprint:
            self.info = {
                "path": str(path),
                "version": file_version(path),
                "sha256": digest(path),
            }
            self.fingerprint = key
            write(
                self.data / "settings.json",
                {"antconc_path": str(path), "sha256": self.info["sha256"]},
            )
            show(f"AntConc {self.info['version']} · {path}")
        registry = self.data / "libraries.json"
        records = (
            json.loads(registry.read_text(encoding="utf8")) if registry.exists() else []
        )
        libraries = [
            {
                "name": r["name"],
                "scope_name": r["scope_name"],
                "content_version": r["version"],
                "built_at": r["created_at"],
            }
            for r in records
            if r["exe"] == str(path)
        ]
        return {"antconc": self.info, "libraries": libraries}


def prepare_desktop(data):
    # Keep the handle alive on this thread before COM creates its first HWND.
    global desktop
    desktop = win32service.CreateDesktop(
        "CorpusHelper" + uuid.uuid4().hex, 0, 0xF01FF, None
    )
    desktop.SetThreadDesktop()
    # UIA rectangles are physical pixels, even if a parent process is DPI virtualized.
    ctypes.windll.user32.SetThreadDpiAwarenessContext(-4)
    # Keep generated UI Automation bindings inside the helper data directory.
    import comtypes

    cache = data / "comtypes"
    cache.mkdir(exist_ok=True)
    comtypes.gen = sys.modules["comtypes.gen"] = types.ModuleType("comtypes.gen")
    comtypes.gen.__path__ = [str(cache)]
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)
        warnings.simplefilter("ignore", SyntaxWarning)
        from . import antconc  # noqa: F401
