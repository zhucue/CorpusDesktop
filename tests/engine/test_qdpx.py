"""P18 §4.1: XSD, structural checks, reference text and negative controls."""

import json
from datetime import UTC, datetime
from pathlib import Path
from zipfile import ZipFile

import pytest
from lxml import etree

from engine.qdpx import write_project
from tests.scripts.check_qdpx import check

FIX = Path(__file__).parents[1] / "fixtures" / "p18"


def validate(path):
    with ZipFile(path) as z:
        root = etree.fromstring(z.read("project.qde"))
    etree.XMLSchema(etree.parse(str(FIX / "Project.xsd"))).assertValid(root)


def test_exchange(tmp_path):
    data = json.loads((FIX / "sample.json").read_text("utf8"))
    projects = []
    for i, newline in enumerate(("\n", "\r\n")):
        path = tmp_path / f"{i}.qdpx"
        write_project(
            path,
            **data,
            read_text=lambda doc: doc["text"],
            newline=newline,
            created=datetime(2026, 12, 13, tzinfo=UTC),
        )
        validate(path)
        root, texts, rows = check(path, data)
        with ZipFile(path) as z:
            projects.append(z.read("project.qde"))
            for key, text in texts.items():
                assert (
                    z.read(f"sources/{key}.txt") == text.replace("\n", newline).encode()
                )
        assert rows.total() == 9
        assert len(list(root.iter("PlainTextSelection"))) == 7
        assert len(root.findall(".//Code[@isCodable='false']")) == 2
        assert root.find(".//Code[@name='语言偏误']").get("color") == "#ff9900"
        assert (
            root.find(".//Code[@name='时态']").findtext("Description")
            == "时间与动词形式不一致"
        )
        assert (
            root.find(".//PlainTextSelection[@name='goed']").findtext("Description")
            == '时态：更正：went\n用词 &<>"（2）：释义：去'
        )
        assert {
            v.get("name"): v.get("typeOfVariable") for v in root.iter("Variable")
        } == {"年份": "Integer", "分数": "Float", "体裁": "Text", "语言": "Text"}
        assert len(list(root.iter("Set"))) == 2
    assert projects[0] == projects[1]
    with ZipFile(path) as z:
        files = {f: z.read(f) for f in z.namelist()}
    for issue in ("position", "missing file", "invalid reference"):
        damaged = tmp_path / (issue + ".qdpx")
        with ZipFile(damaged, "w") as out:
            for filename, raw in files.items():
                if issue == "missing file" and filename.startswith("sources/"):
                    continue
                if filename == "project.qde":
                    if issue == "position":
                        raw = raw.replace(b'startPosition="2"', b'startPosition="1"', 1)
                    if issue == "invalid reference":
                        raw = raw.replace(b'targetGUID="', b'targetGUID="broken', 1)
                out.writestr(filename, raw)
        with pytest.raises(AssertionError, match=issue):
            check(damaged, data)


def test_controls_only_removed_in_xml(tmp_path):
    path = tmp_path / "text.qdpx"
    data = json.loads((FIX / "sample.json").read_text("utf8"))
    data["documents"][0]["title"] += "\x02"
    data["documents"][0]["metadata"].update(
        {"genre": "文\x07本", "index": 4, "Unnamed: 0": 4, "语言": "原文"}
    )
    data["layers"][0]["labels"][0]["description"] += "\x01"
    write_project(path, **data, read_text=lambda d: d["text"] + "\x00")
    validate(path)
    with ZipFile(path) as z:
        root = etree.fromstring(z.read("project.qde"))
        assert all(
            z.read(f).endswith(b"\x00") for f in z.namelist() if f.endswith(".txt")
        )
        assert len(root.findall(".//{*}Variable")) == 4
        assert root.find(".//{*}TextValue").text == "文本"
        assert "原文" in [v.text for v in root.findall(".//{*}TextValue")]


def test_distinct_fields_with_same_title(tmp_path):
    sample = json.loads((FIX / "sample.json").read_text("utf8"))
    sample["documents"][0]["metadata"] = {"l1": "法语", "native_language": "汉语"}
    path = tmp_path / "names.qdpx"
    write_project(path, **sample, read_text=lambda d: d["text"])
    validate(path)
    root, _, _ = check(path, sample)
    assert [v.get("name") for v in root.iter("Variable")][:2] == ["母语", "母语（2）"]
    assert [v.text for v in root.iter("TextValue")][:2] == ["法语", "汉语"]
