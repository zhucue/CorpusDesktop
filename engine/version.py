"""Release information shared by the API, reports and feedback."""

import tomllib
from pathlib import Path

PROJECT_FILE = Path(__file__).resolve().parents[1] / "pyproject.toml"


def platform_version() -> str:
    with PROJECT_FILE.open("rb") as f:
        return tomllib.load(f)["project"]["version"]
