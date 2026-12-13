"""Independent check: python tests/scripts/check_qdpx.py ARCHIVE EXPECTED.json.

Expected is a snapshot of documents, layers with labels and per-document API spans
(including the selected text). See tests/fixtures/p18/sample.json.
"""

import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


def unique(value, seen):
    name = value
    i = 1
    while name in seen:
        i += 1
        name = f"{value}（{i}）"
    seen.add(name)
    return name


def check(path, expected):
    with ZipFile(path) as z:
        root = ET.fromstring(z.read("project.qde"))
        assert root.tag == "{urn:QDA-XML:project:1.0}Project"
        ids = {}
        for e in root.iter():
            e.tag = e.tag.split("}")[-1]
            if key := e.get("guid"):
                assert key not in ids, f"duplicate GUID {key}"
                ids[key] = e.tag
        for e in root.iter():
            for field in ("creatingUserGUID", "creatingUser", "targetGUID"):
                if ref := e.get(field):
                    target = (
                        {
                            "VariableRef": "Variable",
                            "MemberSource": "TextSource",
                            "CodeRef": "Code",
                        }.get(e.tag, "User")
                        if field == "targetGUID"
                        else "User"
                    )
                    assert ids.get(ref) == target, f"invalid reference {ref}"
        names = {}
        used = set()
        for layer in expected["layers"]:
            for label in layer["labels"]:
                names[layer["id"], label["id"]] = unique(label["name"], used)
        codes = {
            n.get("guid"): n.get("name")
            for n in root.iter("Code")
            if n.get("isCodable") == "true"
        }
        assert Counter(codes.values()) == Counter(names.values()), "codebook"
        folders = set()
        hierarchy = set()
        for layer in expected["layers"]:
            folder = (
                unique(layer["name"], folders) if len(expected["layers"]) > 1 else None
            )
            for label in layer["labels"]:
                parent = names.get((layer["id"], label.get("parent")), folder)
                hierarchy.add(
                    (
                        names[layer["id"], label["id"]],
                        parent,
                        label.get("description") or "",
                    )
                )
        assert folders == {
            c.get("name") for c in root.iter("Code") if c.get("isCodable") == "false"
        }
        assert hierarchy == {
            (c.get("name"), parent.get("name"), c.findtext("Description", ""))
            for parent in root.iter()
            for c in parent.findall("Code")
            if c.get("isCodable") == "true"
        }
        actual = Counter()
        texts = {}
        docs = {doc["id"]: doc for doc in expected["documents"]}
        assert len(docs) == len(list(root.iter("TextSource")))
        files = ["project.qde"]
        titles = set()
        for src in root.iter("TextSource"):
            key = src.get("guid")
            assert (
                src.get("plainTextPath") == f"internal://{key}.txt"
                and "richTextPath" not in src.attrib
            )
            assert src.get("name") == unique(docs[key]["title"], titles)
            file = f"sources/{key}.txt"
            files.append(file)
            assert file in z.namelist(), f"missing file {file}"
            raw = z.read(file).decode("utf8")
            text = texts[key] = raw.replace("\r\n", "\n")
            assert text == docs[key]["text"], f"source text {key}"
            grouped = defaultdict(list)
            for item in expected["spans"].get(key, []):
                grouped[item["start_cp"], item["end_cp"]].append(item)
            selections = src.findall("PlainTextSelection")
            assert len(selections) == len(grouped), f"selection count {key}"
            for selection in selections:
                a, b = [int(selection.get(k)) for k in ("startPosition", "endPosition")]
                assert (
                    0 <= a < b <= len(text) and selection.get("name") == text[a:b][:60]
                ), f"position {key} {a}:{b}"
                annotations = grouped[a, b]
                notes = []
                for item in annotations:
                    if item.get("attrs") or item.get("note"):
                        prefix = (
                            names[item["layer_id"], item["label"]] + "："
                            if len(annotations) > 1
                            else ""
                        )
                        notes.append(
                            prefix
                            + "；".join(
                                [
                                    f"{k}：{v}"
                                    for k, v in (item.get("attrs") or {}).items()
                                ]
                                + (
                                    ["备注：" + item["note"]]
                                    if item.get("note")
                                    else []
                                )
                            )
                        )
                assert selection.findtext("Description", "") == "\n".join(notes), (
                    f"description {key} {a}:{b}"
                )
                for coding in selection.findall("Coding"):
                    name = codes[coding.find("CodeRef").get("targetGUID")]
                    actual[key, a, b, name, text[a:b]] += 1
        assert sorted(files) == sorted(z.namelist()), "unexpected files"
    wanted = Counter(
        (key, s["start_cp"], s["end_cp"], names[s["layer_id"], s["label"]], s["text"])
        for key, rows in expected["spans"].items()
        for s in rows
    )
    assert actual == wanted, (actual - wanted, wanted - actual)
    for i in (0, 3):
        assert Counter(r[i] for r in actual.elements()) == Counter(
            r[i] for r in wanted.elements()
        )
    return root, texts, actual


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("expected", type=Path)
    args = parser.parse_args()
    root, texts, rows = check(args.archive, json.loads(args.expected.read_text("utf8")))
    print(
        len(texts),
        "documents",
        len(root.findall(".//Code[@isCodable='true']")),
        "codes",
        rows.total(),
        "codings",
    )
