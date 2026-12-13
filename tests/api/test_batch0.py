"""P14 batch 0 (contracts/p14.md 第 0 批): layers without pre-annotation, note DOCX with Markdown formatting,
translations of sampled hits, guideline save conflicts, table imports with a pandas row index."""

import io
import json
from datetime import datetime, timedelta

from docx import Document as DocxDocument
from docx.oxml.ns import qn
from sqlalchemy import text

from engine.docx_markdown import to_docx
from tests.api import test_kb, test_p5, test_p8_samples, test_p10_import_api
from tests.api.conftest import drain, upload
from tests.api.test_kb import create_note
from tests.api.test_p5 import label_set
from tests.api.test_p8_samples import items, needs_cwb

# fixtures of the suites these cases extend (fake_embed and reindex_now are autouse there and here)
fake_embed, reindex_now = test_kb.fake_embed, test_kb.reindex_now
essay, fake_llm = test_p5.essay, test_p5.fake_llm
parallel, span_set = test_p8_samples.parallel, test_p8_samples.span_set
real_parsers = test_p10_import_api.real_parsers

# ---- 1 single-annotator layers without pre-annotation ----


def test_single_span_layer_without_preannotation(owner, project, essay, fake_llm):
    pid = project["id"]
    errors = label_set(owner, "learner-errors")["id"]
    r = owner.post(
        f"/api/projects/{pid}/layers",
        json={
            "corpus_id": essay["id"],
            "kind": "span",
            "name": "手工",
            "label_set_id": errors,
            "mode": "single",
            "preannotate": False,
        },
    )
    assert r.status_code == 200, r.text
    layer = r.json()
    assert layer["status"] == "ready" and layer["source_model"] == "human"
    assert not layer["job_id"]
    drain()
    assert fake_llm["calls"] == []  # nothing sent to the model
    # spans are made by hand
    r = owner.post(
        f"/api/layers/{layer['id']}/spans",
        json={
            "document_id": essay["document_id"],
            "start_cp": 12,
            "end_cp": 14,
            "label": "时态",
        },
    )
    assert r.status_code == 200, r.text
    # pre-annotation stays available later, on request
    r = owner.post(f"/api/layers/{layer['id']}/preannotate", json={})
    assert r.status_code == 200 and r.json()["kind"] == "preannotate"
    drain()
    assert fake_llm["calls"]


# ---- 2 note DOCX keeps the Markdown formatting ----

NOTE = """# 译法研究

初步结论：**直译**占多数，*意译*较少，~~旧说法~~。

## 比例

| 标签 | 条数 | 比例 |
| --- | ---: | ---: |
| 直译 | 12 | 40.0% |
| 意译 | 18 | 60.0% |

> 原文：I translate books.
>
> —— 双语 / pair.tmx #1

- 第一点
  - 细分
- 第二点

1. 抽样
2. 编码
"""


def test_note_docx_keeps_headings_lists_quotes_and_tables(owner, project):
    note = create_note(owner, project, NOTE, title="译法笔记")
    job = owner.post(
        f"/api/kb/documents/{note['id']}/export", json={"format": "docx"}
    ).json()
    drain()
    r = owner.get(f"/api/jobs/{job['id']}/download")
    assert r.status_code == 200, r.text
    doc = DocxDocument(io.BytesIO(r.content))
    paras = [(p.style.name, p.text) for p in doc.paragraphs]
    assert paras[0] == ("Heading 1", "译法笔记")
    assert ("Heading 1", "译法研究") in paras and ("Heading 2", "比例") in paras
    assert not any("|" in t or "**" in t or t.startswith("• ") for _, t in paras)
    body = next(p for p in doc.paragraphs if p.text.startswith("初步结论"))
    runs = {r.text: r for r in body.runs}
    assert runs["直译"].bold and runs["意译"].italic and runs["旧说法"].font.strike
    quote = next(p for p in doc.paragraphs if p.text == "原文：I translate books.")
    assert quote.paragraph_format.left_indent
    assert ("List Bullet", "第一点") in paras and ("List Bullet 2", "细分") in paras
    assert ("Normal", "1. 抽样") in paras and ("Normal", "2. 编码") in paras
    # the table: as the method appendix writes it (grid, bold header, columns kept)
    (table,) = doc.tables
    assert [[c.text for c in row.cells] for row in table.rows] == [
        ["标签", "条数", "比例"],
        ["直译", "12", "40.0%"],
        ["意译", "18", "60.0%"],
    ]
    appendix = DocxDocument(io.BytesIO(to_docx(NOTE))).tables[0]
    assert table.style.name == appendix.style.name == "Table Grid"
    assert all(r.bold for c in table.rows[0].cells for r in c.paragraphs[0].runs)
    assert not any(r.bold for c in table.rows[1].cells for r in c.paragraphs[0].runs)
    assert table.cell(1, 1).paragraphs[0].alignment == 2  # right, as `---:`


# ---- 3 sampled hits carry their translation ----


@needs_cwb
def test_sample_items_carry_the_aligned_sentence(owner, project, parallel, span_set):
    r = owner.post(
        f"/api/projects/{project['id']}/samples",
        json={
            "search": {
                "definition": {"scope": {"corpus_id": parallel["id"]}, "query": "书"}
            },
            "n": 10,
            "seed": 3,
            "layer": {"name": "译法抽样", "label_set_id": span_set["id"]},
        },
    )
    assert r.status_code == 200, r.text
    its = items(owner, r.json()["layer_id"])
    assert len(its) == 5
    by_sentence = {
        i["sentence"]["text"]: [a["text"] for a in i["aligned"]] for i in its
    }
    assert by_sentence["我 翻译 书 。"] == ["I translate books."]
    assert by_sentence["书 很 旧 。"] == ["The book is old."]
    assert all(a["language"] for i in its for a in i["aligned"])


def test_sample_items_without_parallel_text(owner, project, span_set):
    c = owner.post(
        f"/api/projects/{project['id']}/corpora", json={"name": "c", "language": "en"}
    ).json()
    upload(owner, c["id"], {"a.txt": "Line on language."})
    drain()
    r = owner.post(
        f"/api/projects/{project['id']}/samples",
        json={
            "search": {
                "definition": {"scope": {"corpus_id": c["id"]}, "query": "language"}
            },
            "n": 5,
            "layer": {"name": "抽样", "label_set_id": span_set["id"]},
        },
    )
    assert r.status_code == 200, r.text
    assert [i["aligned"] for i in items(owner, r.json()["layer_id"])] == [[]]


# ---- 6 guideline saves check the version ----


def test_guideline_save_conflict(owner, project, member):
    g = create_note(owner, project, "规则一", title="偏误规范", kind="guideline")
    base = g["updated_at"]
    editor = member("editor")
    r = editor.patch(
        f"/api/kb/documents/{g['id']}",
        json={"body": "规则一\n规则二", "base_updated_at": base},
    )
    assert r.status_code == 200, r.text
    # the owner still edits the version read before: refused, nothing written
    r = owner.patch(
        f"/api/kb/documents/{g['id']}",
        json={"title": "改名", "body": "我的规则", "base_updated_at": base},
    )
    assert r.status_code == 409
    assert r.json()["error"] == {
        "code": "GUIDELINE_CONFLICT",
        "message": "规范已被他人更新，请载入最新版本后合并",
    }
    latest = owner.get(f"/api/kb/documents/{g['id']}").json()
    assert latest["title"] == "偏误规范" and latest["body"] == "规则一\n规则二"
    # saving on the latest version goes through
    r = owner.patch(
        f"/api/kb/documents/{g['id']}",
        json={
            "body": "规则一\n规则二\n规则三",
            "base_updated_at": latest["updated_at"],
        },
    )
    assert r.status_code == 200 and r.json()["body"] == "规则一\n规则二\n规则三"
    # an older timestamp in another form is still a conflict; notes keep their own code
    old = (
        datetime.fromisoformat(latest["updated_at"]) - timedelta(seconds=1)
    ).isoformat()
    r = owner.patch(
        f"/api/kb/documents/{g['id']}", json={"body": "x", "base_updated_at": old}
    )
    assert r.json()["error"]["code"] == "GUIDELINE_CONFLICT"
    note = create_note(owner, project, "笔记")
    r = owner.patch(
        f"/api/kb/documents/{note['id']}", json={"body": "y", "base_updated_at": old}
    )
    assert r.json()["error"]["code"] == "NOTE_CONFLICT"


def test_note_docx_with_control_characters(owner, project):
    """Text pasted from PDF pages carries form feeds: a page break in Word, never a failed export."""
    note = create_note(owner, project, "第一页\f第二页\x0b续行\x01", title="抽取\f笔记")
    job = owner.post(
        f"/api/kb/documents/{note['id']}/export", json={"format": "docx"}
    ).json()
    drain()
    assert owner.get(f"/api/jobs/{job['id']}").json()["state"] == "succeeded"
    doc = DocxDocument(io.BytesIO(owner.get(f"/api/jobs/{job['id']}/download").content))
    assert doc.paragraphs[0].text == "抽取\n笔记"
    body = doc.paragraphs[1]
    assert body.text == "第一页第二页\n续行"
    assert body._p.xpath('.//w:br[@w:type="page"]')
    assert qn("w:hyperlink") not in body._p.xml


# ---- 7 table imports: the automatic metadata choice is made per file, as it is read ----


def _metadata(corpus_id):
    from services.api.db import transaction

    with transaction() as db:
        return dict(
            db.execute(
                text("select title, metadata from documents where corpus_id = :c"),
                {"c": corpus_id},
            ).all()
        )


def test_jsonl_field_beyond_the_preview_is_imported(owner, project, real_parsers):
    """The page previews the first 256 KiB; a field met only on line 301 is still imported."""
    rows = [
        {"text": f"Row {i} " + "x" * 1100, "__index_level_0__": i}
        | ({"year": 2021} if i == 300 else {})
        for i in range(301)
    ]
    raw = "".join(json.dumps(r) + "\n" for r in rows).encode()
    r = owner.post(
        "/api/imports/preview", files={"file": ("all.jsonl", raw[: 256 * 1024])}
    )
    assert r.status_code == 200, r.text
    mapping = r.json()["defaults"]
    assert mapping["metadata"] is None
    c = test_p10_import_api._corpus(owner, project, "en")
    job = test_p10_import_api._send(
        owner, c, {"all.jsonl": raw}, mapping=json.dumps(mapping)
    )
    assert job["state"] == "succeeded", job
    meta = _metadata(c["id"])
    assert len(meta) == 301
    assert meta["all #301"] == {"year": 2021} and meta["all #1"] == {}


def test_csv_batch_reads_each_file_columns(owner, project, real_parsers):
    """One mapping for the batch, previewed on the first file; the second file's own year column is imported."""
    first = b"Unnamed: 0,text,genre\n1,First text.,memo\n"
    second = b"Unnamed: 0,text,genre,year\n0,Second text.,memo,2021\n"
    mapping = owner.post(
        "/api/imports/preview", files={"file": ("a.csv", first)}
    ).json()["defaults"]
    c = test_p10_import_api._corpus(owner, project, "en")
    job = test_p10_import_api._send(
        owner, c, {"a.csv": first, "b.csv": second}, mapping=json.dumps(mapping)
    )
    assert job["state"] == "succeeded", job
    assert _metadata(c["id"]) == {
        "a #1": {"genre": "memo"},
        "b #1": {"genre": "memo", "year": 2021},
    }


def test_csv_batch_with_the_row_index_in_the_first_file_only(
    owner, project, real_parsers
):
    """The first file carries a pandas row index, the second does not: automatic and no metadata both import."""
    first = b"Unnamed: 0,text\n0,First text.\n"
    second = b"text,year\nSecond text.,2021\n"
    mapping = owner.post(
        "/api/imports/preview", files={"file": ("a.csv", first)}
    ).json()["defaults"]
    files = {"a.csv": first, "b.csv": second}
    for metadata, expected in [
        (None, {"a #1": {}, "b #1": {"year": 2021}}),
        ([], {"a #1": {}, "b #1": {}}),
    ]:
        c = owner.post(
            f"/api/projects/{project['id']}/corpora",
            json={"name": f"导入 {metadata}", "language": "en"},
        ).json()
        job = test_p10_import_api._send(
            owner, c, files, mapping=json.dumps(mapping | {"metadata": metadata})
        )
        assert job["state"] == "succeeded", job
        assert _metadata(c["id"]) == expected
