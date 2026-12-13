"""P15 import §6. Real parsers, Stanza, jieba, CWB and PostgreSQL."""

import json
import os
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import func, select

from engine import nlp
from tests.api.conftest import drain
from tests.api.test_p10_import_api import IMP, _corpus, _docs, _send
from tests.api.test_p13_antconc_api import error
from tests.api.test_p13_segmented_import_api import _real_zh_pipeline
from tests.api.test_p15_search_api import sampled, search

PAIR = {
    "source": {"file": 0, "language": "en"},
    "target": {"file": 1, "language": "zh"},
}
TABLE = {
    "source": {"file": 0, "column": 0, "language": "en"},
    "target": {"file": 0, "column": 1, "language": "zh"},
}
A = (IMP / "lines-en.txt").read_text(encoding="utf8")
B = (IMP / "lines-zh.txt").read_text(encoding="utf8")
TXT = {"lines-en.txt": A.encode(), "lines-zh.txt": B.encode()}


def check(owner, files, pair=PAIR):
    return owner.post(
        "/api/imports/align-check",
        files=[("files", (name, data)) for name, data in files.items()],
        data={"pair": json.dumps(pair)},
    )


def real(monkeypatch):
    _real_zh_pipeline(monkeypatch)
    if not nlp.has_models("en", nlp.STANZA_PROCESSORS["en"]):
        if os.environ.get("ANTCONC_ACCEPTANCE") == "1":
            pytest.fail("English Stanza model missing")
        pytest.skip("English Stanza model missing")


def verify(owner, c):
    c = owner.get(f"/api/corpora/{c['id']}").json()
    assert c["status"] == "ready" and c["parallel"] and c["stats"]["pairs"] == 5, c
    assert search(owner, c, "energy")["counts"]["hits"] == 5
    for op, word, count in [("+", "能源", 4), ("-", "能源", 1), ("+", "精力", 1)]:
        assert (
            search(owner, c, "energy", aligned={"op": op, "query": word})["counts"][
                "hits"
            ]
            == count
        )
    result = search(owner, c, "能源", sort="position")
    assert result["counts"]["hits"] == 4
    assert [[s["text"] for s in hit["aligned"]] for hit in result["items"]] == [
        ["The energy plan was approved."],
        ["The energy shift needs time.", "Energy prices rose.", "We waited."],
        ["The energy shift needs time.", "Energy prices rose.", "We waited."],
        ["“Energy is precious,” she said."],
    ]
    return result["items"]


def verify_db(c, owner):
    from services.api.db import session
    from services.api.models import Corpus, Document, SentenceAlignment
    from services.worker.kb_tasks import _aligned_pairs
    from services.worker.reading import Reader

    with session() as db:
        corpus = db.get(Corpus, UUID(c["id"]))
        docs = db.scalars(select(Document).where(Document.corpus_id == corpus.id)).all()
        assert {d.language: d.sentence_count for d in docs} == {"en": 8, "zh": 7}
        assert all(d.import_settings["format"] == "lines" for d in docs)
        assert db.scalar(select(func.count()).select_from(SentenceAlignment)) == 11
        reader = Reader(db, SimpleNamespace(cancel=None, owner_id=UUID(owner.user_id)))
        pairs, info = _aligned_pairs(reader, corpus, None, [])
        rows = list(pairs)
        assert len(rows) == 5
        assert (A.splitlines()[3], B.splitlines()[3]) in [
            (info[x[2]][0], info[y[2]][0]) for x, y in rows
        ]


@pytest.mark.parametrize(
    "kind", ["pair", "txt", "tsv", "csv", "xlsx", "gb18030", "utf-16", "crlf"]
)
def test_line_formats(owner, project, monkeypatch, kind):
    real(monkeypatch)
    c = _corpus(owner, project)
    pair = PAIR
    files = TXT
    if kind in {"txt", "tsv", "csv", "xlsx"}:
        name = f"lines.{kind}"
        pair = TABLE
        files = {name: (IMP / name).read_bytes()}
    elif kind in {"gb18030", "utf-16"}:
        files = {k: v.decode().encode(kind) for k, v in TXT.items()}
    elif kind == "crlf":
        files = {k: v.replace(b"\n", b"\r\n") for k, v in TXT.items()}
    preview = check(
        owner, files, {k: {"file": v["file"]} for k, v in pair.items()}
    ).json()
    assert preview["problems"] == []
    assert preview["aligned"] == 5 and preview["nonblank"] is None
    assert (
        preview["source"]["language"] == "en" and preview["target"]["language"] == "zh"
    )
    assert preview["source"]["lines"] == preview["target"]["lines"] == 7
    line = 6 if kind == "xlsx" else 5
    assert preview["warnings"] == [
        {
            "code": "ONE_SIDED",
            "message": f"第 {line} 行只有译文，导入后没有原文",
            "lines": [line],
        }
    ]
    if pair == TABLE:
        assert preview["header"] == (kind == "xlsx")
        assert preview["sheets"] == (["Sheet1"] if kind == "xlsx" else [])
        assert len(preview["rows"]) == 5 and preview["rows"][4] == ["", "没有人说话。"]
    job = _send(owner, c, files, pairs=json.dumps([pair]))
    assert job["state"] == "succeeded", job
    result = job["result"]
    assert (
        result["documents"],
        result["sentences"],
        result["alignments"],
        result["aligned_lines"],
    ) == (2, 15, 11, 5)
    assert result["warnings"][0].endswith(preview["warnings"][0]["message"])
    verify_db(c, owner)
    hits = verify(owner, c)
    if kind == "pair":
        samples = sampled(owner, project, c, "能源")
        assert len(samples) == 4
        assert sorted([[a["text"] for a in i["aligned"]] for i in samples]) == sorted(
            [[a["text"] for a in h["aligned"]] for h in hits]
        )
        assert owner.post(f"/api/corpora/{c['id']}/reindex").status_code == 200
        drain()
        verify_db(c, owner)
        assert verify(owner, c) == hits


def test_empty_side_fails_line_import(owner, project):
    c = _corpus(owner, project)
    files = {**TXT, "lines-en.txt": b"  "}
    job = _send(owner, c, files, pairs=json.dumps([PAIR]))
    assert job["state"] == "failed"
    assert job["error"] == {
        "code": "PAIR_INVALID",
        "message": "lines-en.txt、lines-zh.txt：lines-en.txt 没有正文",
    }
    assert _docs(owner, c) == []


def test_check_and_batch_are_consistent(owner, project, monkeypatch):
    real(monkeypatch)
    c = _corpus(owner, project)
    files = {**TXT, "lines-zh.txt": B.replace(B.splitlines()[3] + "\n", "").encode()}
    bad = check(owner, files).json()
    message = "原文 7 行，译文 6 行，译文少 1 行"
    assert bad["problems"] == [
        {"code": "LINE_COUNT_MISMATCH", "message": message, "lines": []}
    ]
    first = {
        "source": {"file": 2, "language": "en"},
        "target": {"file": 3, "language": "zh"},
    }
    job = _send(
        owner,
        c,
        {**files, "a.txt": b"Hello.", "b.txt": "你好。".encode()},
        pairs=json.dumps([first, PAIR]),
    )
    assert job["state"] == "failed"
    assert job["error"] == {
        "code": "PAIR_INVALID",
        "message": f"lines-en.txt、lines-zh.txt：{message}",
    }
    assert _docs(owner, c) == []
    files = {"a.txt": b"Hello.\n\nEnergy.\n\n", "b.txt": "你好。\n能源。\n".encode()}
    assert check(owner, files).json()["nonblank"] == 2
    ignore = {**PAIR, "skip_blank": True}
    job = _send(owner, c, files, pairs=json.dumps([ignore]))
    assert job["result"]["aligned_lines"] == 2
    assert search(owner, c, "energy")["items"][0]["aligned"] == [
        {"language": "zh", "text": "能源。"}
    ]


def test_duplicate_pair_and_line_break(owner, project, monkeypatch):
    real(monkeypatch)
    c = _corpus(owner, project)
    params = json.dumps([PAIR])
    assert _send(owner, c, TXT, pairs=params)["result"]["documents"] == 2
    twice = _send(owner, c, TXT, pairs=params)["result"]
    assert (
        twice["documents"] == twice["aligned_lines"] == 0
        and twice["skipped_duplicates"] == 2
    )
    moved = B.replace("获得批准。\n他停了下来，", "获得批准。他\n停了下来，")
    updated = _send(owner, c, {**TXT, "lines-zh.txt": moved.encode()}, pairs=params)[
        "result"
    ]
    assert updated["documents"] == 2 and updated["skipped_duplicates"] == 0
    assert (
        "lines-en.txt 的正文已在语料中，检索会重复计数；要替换，请先删除旧的两篇"
        in updated["warnings"]
    )
    assert len(_docs(owner, c)) == 4


def test_same_name_and_segment_only_chinese(owner, project, monkeypatch):
    real(monkeypatch)
    c = _corpus(owner, project)
    url = f"/api/corpora/{c['id']}/documents"
    r = owner.post(
        url,
        files=[
            ("files", ("ch1.txt", b"Save energy.")),
            ("files", ("ch1.txt", "节约 能源 。".encode())),
        ],
        data={
            "pairs": json.dumps([PAIR]),
            "segmentation": "whitespace",
            "zh_script": "hans",
        },
    )
    assert r.status_code == 200, r.text
    drain()
    from services.api.db import session
    from services.api.models import Document, Sentence, Token

    with session() as db:
        docs = {d.language: d for d in db.scalars(select(Document))}
        assert docs["en"].title == docs["zh"].title == "ch1.txt"
        assert docs["zh"].word_count == 2 and docs["zh"].token_count == 3
        assert docs["zh"].import_settings == {
            "format": "lines",
            "zh_dict": "hans",
            "zh_script": "hans",
            "segmentation": "whitespace",
        }
        assert docs["en"].import_settings == {"format": "lines"}
        assert (
            db.scalar(
                select(Token.pos)
                .join(Sentence, Sentence.id == Token.sentence_id)
                .where(Sentence.document_id == docs["en"].id, Token.form == "energy")
            )
            == "NOUN"
        )
        target = docs["zh"].id
    assert owner.delete(f"{url}/{target}").status_code == 204
    drain()
    assert len(_docs(owner, c)) == 1
    assert not search(owner, c, "energy")["items"][0]["aligned"]


def test_invalid_pairs(owner, project):
    c = _corpus(owner, project)

    def submit(pairs, **form):
        return owner.post(
            f"/api/corpora/{c['id']}/documents",
            files=[("files", (name, data)) for name, data in TXT.items()],
            data={"pairs": json.dumps(pairs), **form},
        )

    for pairs in (
        [],
        [PAIR, PAIR],
        [TABLE],
        [{**PAIR, "source": {"file": 0}}],
        [{**PAIR, "target": {"file": 2, "language": "zh"}}],
        [{**PAIR, "extra": 1}],
    ):
        error(submit(pairs), 422, "INVALID_PAIRS")
    for conflict in ({"language": "auto"}, {"mapping": "{}"}):
        error(submit([PAIR], **conflict), 422, "INVALID_PAIRS")
    both = [{**PAIR, "target": {"language": "fr", "file": 1}}]
    error(submit(both, segmentation="whitespace"), 422, "SEGMENTATION_UNSUPPORTED")
    error(submit(both, zh_script="hans"), 422, "SEGMENTATION_UNSUPPORTED")
    error(
        check(owner, {"a.tmx": b"", "b.txt": b""}),
        422,
        "INVALID_PAIRS",
        "TMX 自带对齐，请改为逐个文件",
    )
    error(check(owner, {**TXT, "lines-en.txt": bytes([255])}), 422, "PARSE_ERROR")
    error(check(owner, {"bad.xlsx": b"bad"}, TABLE), 422, "PARSE_ERROR")


def test_check_limits_and_language(owner, monkeypatch):
    from engine.parsers import lines

    files = {"a.txt": b"A" * 10001, "b.txt": b"B" * 2001}
    report = check(owner, files, {"source": {"file": 0}, "target": {"file": 1}}).json()
    assert (
        report["problems"][0]["message"] == "第 1 行原文有 10,001 字，请按段或按句分行"
    )
    assert "两侧都是英语，请确认没有选错文件" in [
        w["message"] for w in report["warnings"]
    ]
    assert (
        check(owner, {**TXT, "lines-en.txt": b"  "}).json()["problems"][0]["message"]
        == "lines-en.txt 没有正文"
    )
    unknown = check(
        owner,
        {"a.txt": b"123", "b.txt": b"hello"},
        {"source": {"file": 0}, "target": {"file": 1}},
    ).json()
    assert unknown["source"]["language"] is None
    assert unknown["problems"][0]["message"] == "请选择语言"
    monkeypatch.setattr(lines, "PAIR_BYTES", 10)
    assert (
        check(owner, TXT).json()["problems"][0]["message"]
        == "一对文件不超过 50 MB，请拆成几份"
    )


def test_pair_summaries(owner, project):
    c = _corpus(owner, project)
    for n in (1, 12):
        files = [
            ("files", (name, data)) for _ in range(n) for name, data in TXT.items()
        ]
        pairs = [
            {
                "source": {"file": i * 2, "language": "en"},
                "target": {"file": i * 2 + 1, "language": "zh"},
            }
            for i in range(n)
        ]
        r = owner.post(
            f"/api/corpora/{c['id']}/documents",
            files=files,
            data={"pairs": json.dumps(pairs)},
        )
        assert r.status_code == 200, r.text
        expected = "lines-en.txt、lines-zh.txt" if n == 1 else "lines-en.txt 等 12 对"
        assert r.json()["summary"] == "导入：" + expected


def test_xlsx_selects_body_and_reports_sheets(owner):
    from io import BytesIO

    from openpyxl import Workbook

    wb = Workbook()
    wb.active.title = "空白"
    wb.create_sheet("封面").append(["书名"])
    wb.create_sheet("仅列名").append(["英语", "中文"])
    ws = wb.create_sheet("正文")
    ws.append(["英文", "中文"])
    ws.append(["Hello.", "你好。"])
    buf = BytesIO()
    wb.save(buf)
    files = {"a.xlsx": buf.getvalue()}
    r = check(owner, files, TABLE)
    assert r.status_code == 200, r.text
    report = r.json()
    assert report["sheets"] == wb.sheetnames
    assert report["sheet"] == "正文" and report["header"] and report["aligned"] == 1
    for name in ("空白", "封面", "不存在"):
        r = check(owner, files, {**TABLE, "sheet": name})
        error(r, 422, "PARSE_ERROR")
        assert r.json()["error"]["details"]["sheets"] == wb.sheetnames
    url = "/api/imports/preview"
    form = {"file": ("a.xlsx", buf.getvalue())}
    r = owner.post(url, files=form)
    assert r.status_code == 200 and r.json()["sheets"] == wb.sheetnames
    assert r.json()["defaults"]["sheet"] == "封面"
    r = owner.post(url, files=form, data={"sheet": "空白"})
    error(r, 422, "PARSE_ERROR")
    assert r.json()["error"]["details"]["sheets"] == wb.sheetnames


def test_pair_scripts_follow_chinese_side(owner, project, monkeypatch):
    from services.api.db import session
    from services.api.models import Document

    real(monkeypatch)
    c = _corpus(owner, project)
    pairs = [
        {**PAIR, "target": {**PAIR["target"], "zh_script": "hant"}},
        {
            "source": {"file": 2, "language": "zh", "zh_script": "hans"},
            "target": {"file": 3, "language": "en"},
        },
    ]
    files = {
        "a.txt": b"Energy.",
        "b.txt": "能源。".encode(),
        "c.txt": "文化。".encode(),
        "d.txt": b"Culture.",
    }
    result = _send(owner, c, files, pairs=json.dumps(pairs))
    assert result["state"] == "succeeded", result
    with session() as db:
        settings = {
            d.title: d.import_settings
            for d in db.scalars(
                select(Document).where(Document.corpus_id == UUID(c["id"]))
            )
        }
        for title, script in (("b.txt", "hant"), ("c.txt", "hans")):
            assert settings[title]["zh_script"] == settings[title]["zh_dict"] == script
        assert settings["a.txt"] == settings["d.txt"] == {"format": "lines"}
    error(
        check(owner, TXT, {**PAIR, "source": {**PAIR["source"], "zh_script": "hant"}}),
        422,
        "SEGMENTATION_UNSUPPORTED",
    )


@pytest.mark.parametrize("heading", ["英文", "英语"])
def test_english_heading_and_warning(owner, heading):
    file = {"two.csv": f"{heading},英语\nHello.,Goodbye.".encode()}
    pair = {**TABLE, "target": {**TABLE["target"], "language": "en"}}
    report = check(owner, file, pair).json()
    assert report["header"] and report["rows"] == [["Hello.", "Goodbye."]]
    assert report["warnings"][0]["message"] == "两侧都是英语，请确认没有选错文件"
