"""Line numbers, literal TSV text and the paragraph-length check (P15 import §6)."""

import os
import random
from pathlib import Path

import pytest

from engine.parsers.lines import check, shifts

BASE = Path(__file__).parents[1] / "fixtures" / "import"
PAIR = {"source": {"file": 0}, "target": {"file": 1}}


def test_shift_warnings():
    data = {
        i: (p.name, p.read_bytes())
        for i, p in enumerate((BASE / "journey-en.txt", BASE / "journey-zh.txt"))
    }
    good, docs = check(PAIR, data)
    assert good["aligned"] == 60 and not good["warnings"] and not good["shifts"]
    zh = docs[1].text.splitlines()
    zh[28] += zh.pop(29)
    bad, _ = check(PAIR, {**data, 1: ("missing.txt", "\n".join(zh).encode())})
    assert bad["target"]["lines"] == 59
    [shift] = bad["shifts"]
    assert abs(shift["from"] - 30) <= 5 and shift["to"] is None
    assert not shifts([1] * 50, [1] * 39)
    a = [10, 100, 8, 130] * 10
    b = a.copy()
    b.pop(8)
    b.insert(31, 130)
    [interval] = shifts(a, b)
    assert abs(interval["from"] - 9) <= 1 and abs(interval["to"] - 32) <= 1


@pytest.mark.parametrize("ext", ["txt", "tsv", "csv"])
def test_columns_and_quotes(ext):
    text = '"Save energy," she said.'
    data = (
        'id,source,target\n1,"""Save\nenergy,"" she said.",她说要节约能源。'
        if ext == "csv"
        else f"id\tsource\ttarget\n1\t{text}\t她说要节约能源。"
    )
    report, docs = check(
        {"source": {"file": 0}, "target": {"file": 0}},
        {0: (f"two.{ext}", data.encode())},
    )
    assert report["header"] and report["rows"] == [["1", text, "她说要节约能源。"]]
    assert report["source"]["column"] == 1 and report["target"]["column"] == 2
    assert docs[0].text == text and docs[1].text == "她说要节约能源。"
    assert docs[0].title == "two (en)" and docs[1].title == "two (zh)"


@pytest.mark.skipif(
    os.environ.get("ANTCONC_ACCEPTANCE") != "1", reason="local parallel paragraphs"
)
def test_real_paragraphs():
    root = Path("tmp/antconc/src")
    pool = []
    for name in ("lcq", "eeb"):
        for en in sorted((root / f"{name}_en").glob("*.txt")):
            zh = root / f"{name}_zh_raw" / en.name
            if not zh.exists():
                continue
            a, b = (
                [
                    len(t.strip())
                    for t in p.read_text(encoding="utf-8-sig").splitlines()
                    if t.strip()
                ]
                for p in (en, zh)
            )
            if len(a) == len(b):
                pool.extend(zip(a, b))
    assert len(pool) >= 200
    rng = random.Random(20261212)
    correct = 0
    for _ in range(100):
        x, y = zip(*rng.sample(pool, 200))
        b = list(y)
        line = rng.randrange(1, 200)
        removed = b.pop(line)
        if rng.choice([True, False]):
            b[line - 1] += removed
        [where] = shifts(x, b)
        correct += abs(where["from"] - (line + 1)) <= 10
    print(f"{correct}/100 within ten lines ({len(pool)} parallel paragraphs)")
    assert correct >= 85
