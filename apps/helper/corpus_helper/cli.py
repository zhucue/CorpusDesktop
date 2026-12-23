import argparse
import json
import sys
import uuid
from _ctypes import COMError
from pathlib import Path

import pywintypes

from .runner import execute


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--exe", required=True, type=Path)
    parser.add_argument("--recipe", required=True, type=Path)
    parser.add_argument(
        "--corpus", required=True, action="append", metavar="ROLE=FOLDER"
    )
    parser.add_argument("--stoplist", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    folders = {}
    for spec in args.corpus:
        role, _, path = spec.partition("=")
        if role not in ("target", "reference") or role in folders or not path:
            parser.error(f"语料文本不可用：{spec}")
        folders[role] = Path(path).resolve()
    try:
        recipe = json.loads(args.recipe.read_text(encoding="utf-8-sig"))
        # pywinauto initializes COM windows on import. Bind the thread before that.
        import win32service

        desktop = win32service.CreateDesktop(
            "CorpusHelper" + uuid.uuid4().hex, 0, 0xF01FF, None
        )
        desktop.SetThreadDesktop()
        from pywinauto.uia_defines import NoPatternInterfaceError

        from .antconc import AntConc

        ac = AntConc(args.exe)
        try:
            path = execute(ac, recipe, folders, args.stoplist, args.out.resolve())
        except NoPatternInterfaceError as exc:
            raise RuntimeError("界面与预期不同：控件不支持要求的操作") from exc
        finally:
            ac.close()
        print(path)
        return 0
    except (
        ValueError,
        TypeError,
        LookupError,
        StopIteration,
        RuntimeError,
        OSError,
        COMError,
        pywintypes.error,
    ) as exc:
        message = str(exc)
        if not message.startswith(
            (
                "AntConc 未找到",
                "版本不支持",
                "AntConc 已在运行",
                "等待许可协议",
                "界面与预期不同",
                "对话框超时",
                "设置不一致",
                "语料文本不可用",
                "产物不全",
            )
        ):
            message = "界面与预期不同：" + (message or type(exc).__name__)
        print(message, file=sys.stderr)
        return 1
