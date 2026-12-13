"""Run inside the QualCoder 4.0 image with --network none. See tests/fixtures/p18/README.md."""

import argparse
import ast
import builtins
import json
import sqlite3
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch
from zipfile import ZipFile

from check_qdpx import check

builtins._ = lambda text: text
from qualcoder import refi


def empty_project(directory):
    (directory / "documents").mkdir()
    db = sqlite3.connect(directory / "data.qda")
    main = Path(refi.__file__).with_name("__main__.py")
    tree = ast.parse(main.read_text("utf8"))
    new = next(
        f
        for f in ast.walk(tree)
        if isinstance(f, ast.FunctionDef) and f.name == "new_project"
    )
    for node in ast.walk(new):
        if (
            isinstance(node, ast.Constant)
            and isinstance(node.value, str)
            and node.value.upper().startswith("CREATE TABLE ")
        ):
            db.execute(node.value)
    db.execute("INSERT INTO project(databaseversion,memo) VALUES('v17','')")
    return db


def verify(archive, expected, atlas=False, windows=False):
    root, texts, rows = check(archive, expected)
    with TemporaryDirectory() as tmp:
        directory = Path(tmp)
        project = directory / "sample.qdpx"
        with ZipFile(archive) as src, ZipFile(project, "w") as copy:
            for file in src.namelist():
                data = src.read(file)
                if file == "project.qde" and atlas:
                    data = data.replace(
                        f'origin="{root.get("origin")}"'.encode(),
                        b'origin="ATLAS.ti"',
                        1,
                    )
                copy.writestr(file, data)
        db = empty_project(directory)
        app = SimpleNamespace(
            conn=db,
            settings={"codername": "tester", "directory": tmp},
            project_path=tmp,
            write_config_ini=Mock(),
            ai_models=[],
            vectorstore_update=Mock(),
        )
        with (
            patch.object(
                refi.QtWidgets.QFileDialog,
                "getOpenFileName",
                return_value=(str(project), True),
            ),
            patch.object(refi.QtWidgets, "QProgressDialog"),
            patch.object(refi, "Message"),
        ):
            imported = refi.RefiImport(app, [], "qde")
        ids = {s["id"]: s["guid"] for s in imported.sources}
        assert set(ids.values()) == set(texts)
        actual = {
            ids[i]: (name, text)
            for i, name, text in db.execute("SELECT id,name,fulltext FROM source")
        }
        variables = {v.get("guid"): v.get("name") for v in root.iter("Variable")}
        docs = {d["id"]: d for d in expected["documents"]}
        # Independent display names for the fields used by the three acceptance samples.
        fields = {"genre": "体裁", "year": "年份", "score": "分数"}
        languages = {"zh": "中文", "en": "英语"}
        notes = {}
        attrs = 0
        for src in root.iter("TextSource"):
            key = src.get("guid")
            name, text = actual[key]
            assert name == src.get("name"), (name, src.get("name"))
            wanted = texts[key]
            assert text == (wanted.replace("\n", "\n ") if windows else wanted)
            for sel in src.findall("PlainTextSelection"):
                notes[
                    key, int(sel.get("startPosition")), int(sel.get("endPosition"))
                ] = sel.findtext("Description", "")
            doc = docs[key]
            metadata = {
                fields.get(k, k): str(v)
                for k, v in doc["metadata"].items()
                if k != "行号" and v not in (None, "")
            }
            if len({d["language"] for d in docs.values()}) > 1:
                metadata.setdefault(
                    "语言", languages.get(doc["language"], doc["language"])
                )
            assert {
                variables[v[0].get("targetGUID")]: v[1].text
                for v in src.findall("VariableValue")
            } == metadata
            for val in src.findall("VariableValue"):
                field = variables[val[0].get("targetGUID")]
                doc_id = next(i for i, guid in ids.items() if guid == key)
                assert db.execute(
                    "SELECT value FROM attribute WHERE id=? AND name=?", (doc_id, field)
                ).fetchall() == [(val[1].text,)], field
                attrs += 1
        folders = set()
        codes = set()
        for parent in root.iter():
            for child in parent.findall("Code"):
                if child.get("isCodable") == "false":
                    folders.add(child.get("name"))
                else:
                    codes.add(
                        (
                            child.get("name"),
                            child.findtext("Description", ""),
                            parent.get("name"),
                        )
                    )
        assert folders == {r[0] for r in db.execute("SELECT name FROM code_cat")}
        assert codes == set(
            db.execute("""SELECT c.name,c.memo,coalesce(p.name,f.name) FROM code_name c
          LEFT JOIN code_name p ON p.cid=c.supercid LEFT JOIN code_cat f ON f.catid=c.catid""")
        )
        contents = Counter()
        shifted = 0
        for (
            fid,
            a,
            b,
            label,
            t,
            note,
        ) in db.execute("""SELECT fid,pos0,pos1,name,seltext,t.memo FROM code_text t
            JOIN code_name c ON t.cid=c.cid"""):
            key = ids[fid]
            assert note == notes[key, a, b]
            assert t == actual[key][1][a:b]
            if t != texts[key][a:b]:
                shifted += 1
            contents[key, a, b, label, texts[key][a:b]] += 1
        assert contents == rows
        assert shifted > 0 if windows else shifted == 0
        print(
            archive.name,
            "ATLAS copy" if atlas else "direct",
            len(ids),
            "documents",
            len(codes),
            "codes",
            len(folders),
            "folders",
            attrs,
            "variables",
            contents.total(),
            "codings",
            shifted,
            "shifted",
        )
        db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("expected", type=Path)
    parser.add_argument("--windows", action="store_true")
    args = parser.parse_args()
    sample = json.loads(args.expected.read_text("utf8"))
    verify(args.archive, sample, windows=args.windows)
    if args.windows:
        verify(args.archive, sample, atlas=True)
