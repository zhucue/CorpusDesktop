"""Read the AntConc ground truth in this folder.

The manifest (manifest.json) lists corpora and items. Each item names the AntConc version, tool,
settings, corpora and one or more expected tables with their provenance.

The manifest, corpora and expected tables are kept on the local machine only and are not in git
(they include course material). Without them every item is skipped. Paths outside this folder:
- Lu Xun corpora: ANTCONC_LUXUN_DIR, default C:/corpus/luxun.
- BE06 export and BE06-dependent expected tables: ANTCONC_BE06_DIR, default <repo>/tmp/antconc/be06.
  BE06 content must never be copied into the repository.

Tests in tests/engine can use it as::

    from antconc import loader
    it = loader.get("eeb.t2.wordlist_en")
    loader.skip_unless_available(it)
    table = loader.read_expected(it["expected"][0])

Run ``python tests/engine/antconc/loader.py`` to check that every file exists and row counts match.
"""

from __future__ import annotations

import csv
import hashlib
import json
import os
import sys
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parents[2]


@dataclass
class Table:
    headers: list[str]
    rows: list[list[str]]
    meta: dict = field(default_factory=dict)

    def dicts(self) -> list[dict[str, str]]:
        return [dict(zip(self.headers, r)) for r in self.rows]

    def column(self, name: str) -> list[str]:
        i = self.headers.index(name)
        return [r[i] for r in self.rows]


@cache
def manifest() -> dict:
    path = ROOT / "manifest.json"
    if not path.is_file():
        return {"items": [], "corpora": {}, "local_paths": {}}
    return json.loads(path.read_text(encoding="utf-8"))


def items(suite: str | None = None, tool: str | None = None) -> list[dict]:
    return [
        it
        for it in manifest()["items"]
        if (suite is None or it["suite"] == suite)
        and (tool is None or it["tool"] == tool)
    ]


def get(item_id: str) -> dict:
    for it in manifest()["items"]:
        if it["id"] == item_id:
            return it
    raise KeyError(item_id)


def _luxun_root() -> Path:
    return Path(
        os.environ.get(
            "ANTCONC_LUXUN_DIR", manifest()["local_paths"]["ANTCONC_LUXUN_DIR"]
        )
    )


def be06_dir() -> Path | None:
    p = Path(os.environ.get("ANTCONC_BE06_DIR", REPO / "tmp" / "antconc" / "be06"))
    return p if (p / "tokens.tsv").is_file() else None


def corpus_dir(key: str) -> Path | None:
    """Folder of a corpus, or None when a local-only corpus is missing."""
    c = manifest()["corpora"][key]
    if c["in_repo"]:
        return ROOT / c["path"]
    if key == "be06":
        return be06_dir()
    p = _luxun_root() / c["env_relative"]
    return p if p.is_dir() else None


def corpus_files(key: str) -> list[Path]:
    d = corpus_dir(key)
    if d is None:
        raise FileNotFoundError(f"local corpus {key} not found")
    return sorted(p for p in d.iterdir() if p.is_file())


def read_text(path: Path) -> str:
    """Corpus files are UTF-8, some with BOM; AntConc reads them as utf-8-sig."""
    return path.read_text(encoding="utf-8-sig")


def item_corpora(it: dict) -> list[str]:
    keys = []
    for v in it["corpus"].values():
        keys.extend(v if isinstance(v, list) else [v])
    return keys


def expected_path(entry: dict) -> Path | None:
    if "file" not in entry:
        return None
    if entry.get("local_only"):
        name = Path(entry["file"]).name
        d = be06_dir()
        p = d / "expected" / name if d else REPO / entry["file"]
        return p if p.is_file() else None
    return ROOT / entry["file"]


def available(it: dict) -> tuple[bool, str]:
    for key in item_corpora(it):
        if corpus_dir(key) is None:
            return False, f"local corpus {key} not found"
    for e in it["expected"]:
        if "file" in e and expected_path(e) is None:
            return False, f"local expected file {e['file']} not found"
    return True, ""


def skip_unless_available(it: dict) -> None:
    ok, why = available(it)
    if not ok:
        import pytest

        pytest.skip(why)


def _read_tsv(path: Path) -> Table:
    # read_text translates CRLF (AntConc exports) to LF
    lines = path.read_text(encoding="utf-8-sig").split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    rows = [line.split("\t") for line in lines]
    return Table(rows[0], rows[1:])


def _section_key(section: dict) -> str | None:
    return section["heading"].split("\u3000")[0] if section["heading"] else None


def read_expected(entry: dict) -> Table:
    """Return the expected table of one `expected` entry.

    tsv / antconc_export: header + rows as strings.
    screen_json: AntConc table view rows; meta["summary"] holds the status texts.
    ui_json: first result page; meta holds the hit counts.
    answer_sheet: the referenced table of the EEB answer sheet (meta holds the section text).
    values: inline values in meta["values"], no rows.
    """
    fmt = entry["format"]
    if fmt == "values":
        return Table([], [], {"values": entry["values"]})
    path = expected_path(entry)
    if path is None:
        raise FileNotFoundError(entry["file"])
    if fmt in ("tsv", "antconc_export"):
        return _read_tsv(path)
    data = json.loads(path.read_text(encoding="utf-8"))
    if fmt == "screen_json":
        return Table(data["headers"], data["rows"], {"summary": data.get("summary")})
    if fmt == "ui_json":
        meta = {k: v for k, v in data.items() if k not in ("ui_headers", "ui_rows")}
        return Table(data["ui_headers"], data["ui_rows"], meta)
    if fmt == "answer_sheet":
        sections = data["sections"] if "sections" in data else [data["section"]]
        sec = next(s for s in sections if _section_key(s) == entry["section"])
        meta = {"heading": sec["heading"], "paragraphs": sec["paragraphs"]}
        if entry.get("table") is None or not isinstance(sec["tables"], list):
            return Table([], [], meta)
        t = sec["tables"][entry["table"]]
        return Table(t["headers"], t["rows"], meta)
    raise ValueError(f"unknown format {fmt}")


def be06_tokens():
    """Yield BE06 token rows (dict per token) from the local export, file by file in corpus order."""
    d = be06_dir()
    if d is None:
        raise FileNotFoundError("BE06 export not found")
    with (d / "tokens.tsv").open(encoding="utf-8", newline="") as f:
        yield from csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE)


def be06_wordlist() -> dict[str, tuple[int, int]]:
    """Lower-case type -> (frequency, range in files), from the local BE06 export."""
    d = be06_dir()
    if d is None:
        raise FileNotFoundError("BE06 export not found")
    out = {}
    with (d / "wordlist_lc.tsv").open(encoding="utf-8", newline="") as f:
        for row in csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE):
            out[row["type_lc"]] = (int(row["freq"]), int(row["range"]))
    return out


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def check() -> int:
    """Check files, row counts and hashes. Returns the number of problems."""
    problems = skipped = 0
    for it in manifest()["items"]:
        ok, why = available(it)
        if not ok:
            skipped += 1
            print(f"skip  {it['id']}: {why}")
            continue
        for e in it["expected"]:
            if e["format"] == "values":
                continue
            t = read_expected(e)
            p = expected_path(e)
            if e.get("sha256") and _sha256(p) != e["sha256"]:
                problems += 1
                print(f"FAIL  {it['id']}: {e['file']} sha256 differs")
            if "rows" in e and len(t.rows) != e["rows"]:
                problems += 1
                print(
                    f"FAIL  {it['id']}: {e.get('file')} has {len(t.rows)} rows, manifest says {e['rows']}"
                )
        for key in item_corpora(it):
            c = manifest()["corpora"][key]
            if key != "be06" and len(corpus_files(key)) != c["files"]:
                problems += 1
                print(f"FAIL  {it['id']}: corpus {key} file count differs")
    print(f"{len(manifest()['items'])} items, {skipped} skipped, {problems} problems")
    return problems


if __name__ == "__main__":
    sys.exit(1 if check() else 0)
