"""Build the portable Windows archive before adding the per-request origin."""

import subprocess
import sys
import zipfile
from pathlib import Path

PYTHON_VERSION = "3.12.10"
# Include the transitive Windows dependency explicitly. pip evaluates OS
# markers against the Linux build host even with --platform win_amd64.
WHEELS = (
    "pywinauto==0.6.9",
    "comtypes==1.5.0",
    "pywin32==312",
    "Pillow==13.0.0",
    "six==1.17.0",
)


def runtime(root: Path):
    url = f"https://www.python.org/ftp/python/{PYTHON_VERSION}/python-{PYTHON_VERSION}-embed-amd64.zip"
    subprocess.run(
        ["curl", "-fSL", "--retry", "5", url, "-o", "python.zip"], check=True
    )
    with zipfile.ZipFile("python.zip") as embedded:
        embedded.extractall(root / "python")
    target = ["--platform", "win_amd64", "--only-binary=:all:", "--no-deps"]
    subprocess.run(["pip", "download", *target, "-d", "wheels", *WHEELS], check=True)
    subprocess.run(
        [
            "pip",
            "install",
            *target,
            "--no-index",
            "--find-links",
            "wheels",
            "--no-compile",
            "--target",
            root / "python/Lib/site-packages",
            *WHEELS,
        ],
        check=True,
    )


def build(root: Path, output: Path):
    # Embedded Python isolates sys.path. Enable .pth processing for pywin32.
    (root / "python/python312._pth").write_bytes(
        b"python312.zip\r\n.\r\n..\r\nimport site\r\n"
    )
    (root / "启动桌面助手.cmd").write_bytes(
        b'@echo off\r\ncd /d "%~dp0"\r\npython\\python.exe -B -m corpus_helper\r\n'
    )
    with zipfile.ZipFile(
        output.with_suffix(".zip"), "w", zipfile.ZIP_DEFLATED
    ) as archive:
        for path in (root / "python").rglob("*"):
            if path.is_file():
                archive.write(path, path.relative_to(root))
        for path in (root / "corpus_helper").rglob("*.py"):
            if path.is_file() and not path.is_symlink():
                archive.write(path, path.relative_to(root))
        archive.write(root / "启动桌面助手.cmd", "启动桌面助手.cmd")


if __name__ == "__main__":
    if sys.argv[1:] == ["--runtime"]:
        runtime(Path("desktop"))
    else:
        build(Path("desktop"), Path("helper"))
