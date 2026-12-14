"""P17 requests and display data are shared with the web fixtures."""

import csv
import io
import json
import struct
import uuid
import zlib
from pathlib import Path

import pytest
from docx import Document
from docx.shared import Cm
from openpyxl import load_workbook

from tests.api import test_p8_samples, test_stats_evidence, test_stats_p10_api
from tests.api.conftest import drain, upload
from tests.api.test_p8_samples import items, sample
from tests.api.test_stats_evidence import bearer_client, run_stat

span_set = test_p8_samples.span_set
corpus = test_stats_evidence.corpus
real = test_stats_p10_api.real
en = test_stats_p10_api.en

API = json.loads(
    (Path(__file__).parents[1] / "fixtures/p17/api.json").read_text("utf8")
)


def request(case, **values):
    return {**API[case]["request"], **values}


def ok(r):
    assert r.status_code == 200, r.text
    return r.json()


def add(client, url, case, **values):
    result = ok(client.post(url, json=request(case, **values)))
    expected = API[case]["response"]
    assert result.keys() == expected.keys()
    assert result["kind"] == expected["kind"]
    assert result["existing"] is False
    return result


def png(width):
    def chunk(kind, raw):
        return (
            struct.pack(">I", len(raw))
            + kind
            + raw
            + struct.pack(">I", zlib.crc32(kind + raw))
        )

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">2I5B", width, 40, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress((b"\x00" + b"\x31\x5a\xb2" * width) * 40))
        + chunk(b"IEND", b"")
    )


def upload_chart(owner, url, sid, width, data):
    return owner.post(
        url + "/figure",
        data={"width": width, "stat_id": sid, "title": "词频图"},
        files={"file": ("chart.png", data, "image/png")},
    )


def export(client, url, fmt, ids, *, mine=False):
    job = ok(
        client.post(
            url + "/export",
            json=request("export", format=fmt, mine=mine, excerpt_ids=ids),
        )
    )
    drain()
    response = client.get(f"/api/jobs/{job['id']}/download")
    assert response.status_code == 200, client.get(f"/api/jobs/{job['id']}").json()
    return response.content


@pytest.fixture
def url(project):
    return f"/api/projects/{project['id']}/excerpts"


def hit(owner, corpus):
    definition = {
        **request("example")["ref"]["search"]["definition"],
        "scope": {"corpus_id": corpus["id"]},
    }
    result = ok(owner.post("/api/search", json={**definition, "sort": "position"}))
    ref = {
        "definition": definition,
        "search_id": result["search_id"],
        "index_version": result["index_version"],
    }
    return result["items"], ref


def test_post_lookup_and_frozen_appendix(owner, project, corpus, member, url):
    hits, ref = hit(owner, corpus)
    key = hits[0]["hit_id"]
    first = add(owner, url, "example", ref={"hit_id": key, "search": ref})
    assert first["content"] == API["example"]["response"]["content"]
    assert first["state"] is None
    assert ok(owner.get(f"/api/projects/{project['id']}/usage"))["excerpts"] == 1
    other = member("annotator")
    duplicate = ok(other.post(url, json=request("example", ref={"hit_id": key})))
    assert duplicate["existing"] and duplicate["id"] == first["id"]
    assert duplicate["actions"] == [] and duplicate["created_by_name"] == "owner"
    kwic = add(
        owner, url, "kwic", search={**request("kwic")["search"], **ref}, hit_ids=[key]
    )
    expected = API["kwic"]["response"]["content"]
    assert kwic["content"]["columns"] == expected["columns"]
    assert kwic["content"]["rows"] == [
        [1, "", "Language", " is a system.\nThe language of science.", "a · 句 1"]
    ]
    assert kwic["ref"]["search"] == first["ref"]["search"]
    assert (
        ok(owner.get(f"/api/documents/{hits[0]['document_id']}/delete-impact"))[
            "excerpts"
        ]
        == 2
    )
    expired = owner.post(
        url, json=request("kwic", search={**ref, "search_id": "expired"}, hit_ids=[key])
    )
    assert expired.status_code == 409 and expired.json() == API["errors"][3]["response"]
    sid = run_stat(owner, "frequency", {"scope": ref["definition"]["scope"]})
    table = add(owner, url, "table", stat_id=sid)
    assert ok(owner.get(f"/api/corpora/{corpus['id']}/delete-impact"))["excerpts"] == 3
    assert table["state"] == API["table"]["response"]["state"]
    assert table["content"]["columns"] == API["table"]["response"]["content"]["columns"]
    assert table["content"]["rows"] == [["language", 3], ["system", 1]]
    assert (
        table["detail"][-1].startswith("计算时间：") and "T" not in table["detail"][-1]
    )
    row = add(owner, url, "row", stat_id=sid)
    assert row["content"]["rows"] == [["language", 3]]
    assert ok(other.post(url, json=request("row", stat_id=sid)))["id"] == row["id"]
    assert add(owner, url, "table", stat_id=sid)["id"] != table["id"]
    for extra in (
        {"columns": ["freq", "per_million"]},
        {"row_keys": ["a"] * 51},
        {"rows": [[1]]},
    ):
        assert (
            owner.post(url, json=request("table", stat_id=sid, **extra)).status_code
            == 422
        )
    lookup = ok(
        owner.post(
            url + "/lookup",
            json=request(
                "lookup",
                hit_ids=[key],
                stat_rows=[{"stat_id": sid, "row_key": "language"}],
            ),
        )
    )
    assert {e["id"] for e in lookup["items"]} == {first["id"], row["id"]}
    patched = ok(owner.patch("/api/excerpts/" + table["id"], json=request("patch")))
    assert patched["title"] == "词频表" and patched["note"] == "第三章用"
    assert patched["text"].startswith("词频表")
    assert owner.delete("/api/stats/" + sid).status_code == 204
    appendix = ok(
        owner.post(
            f"/api/projects/{project['id']}/method-appendix", json=request("appendix")
        )
    )
    assert "频次" in appendix["markdown"] and "language" in appendix["markdown"]
    assert ok(owner.get(url))["items"][0]["content"] == table["content"]


@pytest.mark.parametrize("n,case", [(2, "sampleInterval"), (3, "sample")])
def test_sample_snapshot(owner, project, corpus, span_set, url, n, case):
    lid = ok(sample(owner, project, corpus, span_set, n=n, seed=7))["layer_id"]
    for it in items(owner, lid):
        path = f"/api/layers/{lid}/spans/{it['span']['id']}"
        ok(owner.patch(path, json={"action": "modify", "label": "lit"}))
    data = add(owner, url, case, layer_id=lid)
    assert data["state"] == "current"
    assert data["source"].endswith(f"占有效例句（共 {n} 条）")
    assert data["content"]["columns"] == API[case]["response"]["content"]["columns"]
    assert data["content"]["rows"][0][:3] == ["字面", n, 1]
    assert data["content"]["rows"][0][5 if n == 2 else 3] == 3
    ok(owner.patch(path, json={"action": "modify", "label": "fig"}))
    current = ok(owner.get(url))["items"][0]
    assert current["state"] == "changed" and current["content"] == data["content"]
    assert "随机种子：7" in current["detail"][1]
    appendix = ok(
        owner.post(
            f"/api/projects/{project['id']}/method-appendix", json=request("appendix")
        )
    )
    assert "抽样" in appendix["markdown"] and "language" in appendix["markdown"]


def test_selected_exports_and_images(owner, member, url, corpus):
    upload(owner, corpus["id"], {"formula.txt": "=language formula."})
    drain()
    hits, ref = hit(owner, corpus)
    first = add(owner, url, "example", ref={"hit_id": hits[0]["hit_id"], "search": ref})
    for i in range(51):
        add(owner, url, "text", ref={}, text=f"不导出 {i}")
    last = add(owner, url, "example", ref={"hit_id": hits[-1]["hit_id"], "search": ref})
    assert last["content"]["sentence"] == "=language formula."
    sid = run_stat(owner, "frequency", {"scope": ref["definition"]["scope"]})
    table = add(owner, url, "table", stat_id=sid)
    raw = png(3543)
    for bad in (raw[:32], png(1772), raw + b"0" * (5 * 1024**2)):
        assert upload_chart(owner, url, sid, "full", bad).status_code == 422
    image = ok(upload_chart(owner, url, sid, "full", raw))
    assert image["content"] == API["figure"]["response"]["content"]
    viewer = member("viewer")
    path = "/api/excerpts/" + image["id"]
    assert viewer.get(path + "/image").content == raw
    assert first["id"] not in [
        x["id"] for x in ok(viewer.get(url, params={"page_size": 50}))["items"]
    ]
    ids = [image["id"], str(uuid.uuid4()), last["id"], table["id"], first["id"]]
    doc = Document(io.BytesIO(export(viewer, url, "docx", ids)))
    text = "\n".join(p.text for p in doc.paragraphs)
    assert "不导出" not in text
    assert (
        text.index("（1）Language")
        < text.index("（2）=language")
        < text.index("表 1  词频")
        < text.index("图 1  词频图")
        < text.index("方法附录")
    )
    assert len(doc.inline_shapes) == len(doc.tables) == 1
    assert doc.inline_shapes[0].width == Cm(15)
    assert abs(doc.sections[0].left_margin.cm - 3) < 0.01
    xml = doc.tables[0]._tbl.xml
    assert xml.count("w:cantSplit") == 3 and "w:tblHeader" in xml and "w:shd" not in xml
    assert xml.count('w:sz="12"') == 2 and xml.count('w:sz="6"') == 2
    assert doc.tables[0].cell(1, 1).text == "4"
    for row in doc.tables[0].rows:
        for cell in row.cells:
            fmt = cell.paragraphs[0].paragraph_format
            assert fmt.space_before == fmt.space_after == 0
            assert fmt.line_spacing == 1.0
            assert cell.vertical_alignment == 1
    csv_rows = list(
        csv.reader(io.StringIO(export(viewer, url, "csv", ids).decode("utf-8-sig")))
    )
    sheet = load_workbook(
        io.BytesIO(export(viewer, url, "xlsx", ids)), read_only=True
    ).active
    assert sheet["A1"].font.name == "宋体" and sheet["A1"].fill.patternType is None
    assert len(csv_rows) == 3 and csv_rows[2][0] == "'=language formula."
    assert [
        [str(v) if v is not None else "" for v in row]
        for row in sheet.iter_rows(max_col=len(csv_rows[0]), values_only=True)
    ] == csv_rows
    assert "总词数 16" in text and "w:insideV" not in xml
    assert owner.delete(path).status_code == 204
    assert viewer.get(path + "/image").status_code == 404
    r = viewer.post(
        url + "/export", json={"format": "docx", "excerpt_ids": [image["id"]]}
    )
    assert r.status_code == 422 and r.json() == API["errors"][6]["response"]


def test_member_actions(owner, url, member, make_user, project):
    editor, annotator, viewer = map(member, ("editor", "annotator", "viewer"))
    admin = make_user("admin@example.edu", admin=True)
    agent = bearer_client(
        ok(owner.post("/api/auth/agent-token", json={"project_id": project["id"]}))[
            "token"
        ]
    )
    for client in (owner, editor, annotator):
        item = add(client, url, "text", ref={})
        assert item["actions"] == ["edit", "delete"]
        path = "/api/excerpts/" + item["id"]
        assert ok(client.patch(path, json={"note": "新备注"}))["note"] == "新备注"
        assert ok(client.get(url, params={"mine": 1}))["total"] == 1
        for other in (owner, editor, annotator, viewer, agent, admin):
            if client == other:
                continue
            denied = 404 if other == admin else 403
            assert other.patch(path, json={"note": "不允许"}).status_code == denied
            if other not in (owner, editor):
                assert other.delete(path).status_code == denied
        assert ok(client.delete(url + "?mine=true")) == {"deleted": 1}
    for client in (owner, editor):
        item = add(annotator, url, "text", ref={})
        assert ok(client.delete(url + "?mine=true")) == {"deleted": 0}
        assert client.delete("/api/excerpts/" + item["id"]).status_code == 204
    assert viewer.post(url, json=request("text", ref={})).status_code == 403
    assert admin.post(url, json=request("text", ref={})).status_code == 404
    assert admin.delete(url + "?mine=true").status_code == 404
    assert admin.post(url + "/export", json=request("export")).status_code == 404
    assert admin.get(url).status_code == 404
    assert agent.delete(url + "?mine=true").status_code == 403
    assert owner.delete(url).status_code == 422


def test_versions_by_scope(owner, project, corpus, url):
    a = {"corpus_id": corpus["id"]}
    other = ok(
        owner.post(
            f"/api/projects/{project['id']}/corpora",
            json={"name": "参照", "language": "en"},
        )
    )
    b = {"corpus_id": other["id"]}
    upload(owner, other["id"], {"en.txt": "Language varies."})
    drain()
    sub = ok(
        owner.post(
            f"/api/projects/{project['id']}/subcorpora",
            json={"name": "新闻", **a, "filter": {"genre": "news"}},
        )
    )
    cases = [
        ("frequency", {"scope": a}),
        ("keywords", {"target": a, "reference": b, "items": ["language"]}),
        (
            "compare",
            {
                "items": [
                    {"label": "甲", "scope": a, "query": "language"},
                    {"label": "乙", "scope": b, "query": "language"},
                ]
            },
        ),
        ("frequency", {"scope": {"subcorpus_id": sub["id"]}}),
    ]
    saved = []
    for method, params in cases:
        sid = run_stat(owner, method, params)
        stat = ok(owner.get("/api/stats/" + sid))
        result = add(
            owner,
            url,
            "table",
            stat_id=sid,
            row_keys=[stat["rows"][0]["key"]],
            columns=None,
        )
        assert result["state"] == "current"
        if method != "frequency":
            assert set(result["ref"]["index_versions"]) == {corpus["id"], other["id"]}
        saved.append(result)

    check_sources(
        owner,
        url,
        [
            (saved[1], "作文（14 词）；参照：参照（2 词）"),
            (saved[2], "作文、参照"),
        ],
    )

    def states():
        current = {x["id"]: x for x in ok(owner.get(url))["items"]}
        for item in saved:
            assert current[item["id"]]["content"] == item["content"]
        return [current[x["id"]]["state"] for x in saved]

    ok(owner.post(f"/api/corpora/{other['id']}/reindex"))
    drain()
    assert states() == ["current"] * 4
    upload(owner, other["id"], {"more.txt": "Language in a book."})
    drain()
    assert states() == ["current", "changed", "changed", "current"]
    assert owner.delete("/api/subcorpora/" + sub["id"]).status_code == 204
    upload(owner, corpus["id"], {"c.txt": "A new language."})
    drain()
    assert states() == ["changed", "changed", "changed", "deleted"]


def test_mine_half_width_and_word_characters(owner, member, url, corpus):
    hits, ref = hit(owner, corpus)
    editor = member("editor")
    add(owner, url, "text", ref={}, text="只在全部导出中出现")
    example = add(
        editor, url, "example", ref={"hit_id": hits[0]["hit_id"], "search": ref}
    )
    # Simulate a legacy sentence containing an XML control character.
    from services.api.db import transaction
    from services.api.models import Excerpt

    with transaction() as db:
        e = db.get(Excerpt, uuid.UUID(example["id"]))
        e.content = {**e.content, "sentence": "Language \x01& 语料😀"}
    sid = run_stat(owner, "frequency", {"scope": ref["definition"]["scope"]})
    chart = ok(upload_chart(editor, url, sid, "half", png(1772)))
    doc = Document(io.BytesIO(export(editor, url, "docx", None, mine=True)))
    assert doc.inline_shapes[0].width == Cm(7.5)
    text = "\n".join(p.text for p in doc.paragraphs)
    assert "只在全部导出中出现" not in text
    assert "Language & 语料😀" in text
    assert ok(editor.delete(url + "?mine=true")) == {"deleted": 2}
    assert owner.get(f"/api/excerpts/{chart['id']}/image").status_code == 404


@pytest.mark.parametrize(
    "case",
    json.loads(
        (Path(__file__).parents[1] / "fixtures/p17/labels.json").read_text("utf8")
    ),
)
def test_column_label(case):
    from services.api.excerpts import column_label

    assert (
        column_label(
            case["method"], case["key"], case["label"], case["params"], case["totals"]
        )
        == case["expected"]
    )


def stat_excerpt(owner, url, stat, columns):
    return add(
        owner,
        url,
        "table",
        stat_id=stat["id"],
        columns=columns,
        row_keys=[r["key"] for r in stat["rows"]],
    )


def test_document_decimals(owner, corpus, url):
    stat = test_stats_p10_api.run_stat(
        owner,
        "distribution",
        {"scope": {"corpus_id": corpus["id"]}, "query": "language", "by": "document"},
    )
    keys = ["document", "per_million", "dispersion"]
    item = stat_excerpt(owner, url, stat, keys)
    doc = Document(io.BytesIO(export(owner, url, "docx", [item["id"]])))
    expected = [
        [r["values"]["document"], *(f"{r['values'][k]:,.3f}" for k in keys[1:])]
        for r in stat["rows"]
    ]
    assert expected
    assert [[c.text for c in row.cells] for row in doc.tables[0].rows[1:]] == expected


def sheet_rows(raw, fmt):
    if fmt == "csv":
        return list(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
    return list(load_workbook(io.BytesIO(raw), read_only=True).active.values)


def test_sketch_side_exports(owner, en, url):
    from tests.api.test_p15_stats_api import download

    stat = test_stats_p10_api.run_stat(
        owner,
        "sketch_diff",
        {
            "scope": {"corpus_id": en["id"]},
            "lemma_a": "make",
            "lemma_b": "take",
            "min_freq": 1,
        },
    )
    labels = {"a": "make", "b": "take", "common": "共同"}
    expected = [labels[r["values"]["group"]] for r in stat["rows"]]
    assert set(expected) == set(labels.values())
    item = stat_excerpt(owner, url, stat, ["relation_label", "collocate", "group"])
    doc = Document(io.BytesIO(export(owner, url, "docx", [item["id"]])))
    assert [c.text for c in doc.tables[0].columns[2].cells] == ["偏向", *expected]
    for fmt in ("csv", "xlsx"):
        raw = download(
            owner, owner.post(f"/api/stats/{stat['id']}/export", json={"format": fmt})
        )
        rows = sheet_rows(raw, fmt)
        header = next(i for i, row in enumerate(rows) if "偏向" in row)
        index = rows[header].index("偏向")
        assert [row[index] for row in rows[header + 1 :]] == expected


def test_sampled_conditions(owner, project, url, corpus):
    from tests.api.test_kb import create_note
    from tests.api.test_p15_consistency import appendix

    definition = {
        **request("example")["ref"]["search"]["definition"],
        "scope": {"corpus_id": corpus["id"]},
    }
    page = ok(
        owner.post(
            "/api/search", json={**definition, "sample": {"size": 2, "seed": 42}}
        )
    )
    ref = {
        "search_id": page["search_id"],
        "definition": definition,
        "index_version": page["index_version"],
    }
    desc = "抽样 2 条 · 种子 42"
    md = appendix(owner, project, searches=[{"definition": definition}, ref])
    assert md.count(". 查询式：") == 2 and md.count(desc) == 1
    item = add(
        owner, url, "example", ref={"hit_id": page["items"][0]["hit_id"], "search": ref}
    )
    assert desc in item["detail"][1]
    note = create_note(owner, project, "抽样记录")
    saved = ok(
        owner.post(
            f"/api/kb/documents/{note['id']}/refs",
            json={"kind": "search", "ref": {"search": ref}},
        )
    )
    assert desc in saved["ref"]["conditions"]
    ids = [item["id"]]
    doc = Document(io.BytesIO(export(owner, url, "docx", ids)))
    assert any(desc in p.text for p in doc.paragraphs)
    for fmt in ("csv", "xlsx"):
        rows = sheet_rows(export(owner, url, fmt, ids), fmt)
        assert desc in rows[1][rows[0].index("检索条件")]


def test_short_sample_conditions(owner, project, url):
    from tests.api.test_p13_antconc_api import make_corpus
    from tests.api.test_p15_consistency import appendix, reference
    from tests.api.test_p15_stats_api import download

    corpus = make_corpus(owner, project, "例句", {"a.txt": "language matters.\n" * 4})
    definition = {"scope": {"corpus_id": corpus["id"]}, "query": "language"}
    sample = {"size": 10, "seed": 7}
    ref, page = reference(owner, definition, sample=sample)
    assert page["sampled"] == len(page["items"]) == 4
    desc = "抽样 10 条（命中不足，实得 4 条） · 种子 7"
    assert desc in appendix(owner, project, searches=[ref])
    item = add(
        owner, url, "example", ref={"hit_id": page["items"][0]["hit_id"], "search": ref}
    )
    assert desc in item["detail"][1]
    doc = Document(io.BytesIO(export(owner, url, "docx", [item["id"]])))
    assert any(desc in p.text for p in doc.paragraphs)
    for fmt in ("csv", "xlsx"):
        rows = sheet_rows(export(owner, url, fmt, [item["id"]]), fmt)
        assert desc in rows[1][rows[0].index("检索条件")]
        body = {
            **definition,
            "sample": sample,
            "search_id": ref["search_id"],
            "format": fmt,
        }
        raw = download(owner, owner.post("/api/search/export", json=body))
        head = sheet_rows(raw, fmt)[0][0]
        assert "抽样：10 条（命中不足，实得 4 条），种子 7，全部命中 4" in head


def test_snapshot_headers(owner, corpus, url):
    from tests.api.test_p15_stats_api import exported

    stat = test_stats_p10_api.run_stat(
        owner,
        "collocations",
        {
            "scope": {"corpus_id": corpus["id"]},
            "node": "language",
            "threshold": "all",
            "effect": "t",
        },
    )
    item = stat_excerpt(owner, url, stat, ["collocate", "likelihood", "effect"])
    expected = ["搭配词", "LL", "T"]
    assert [c["label"] for c in item["content"]["columns"]] == expected
    doc = Document(io.BytesIO(export(owner, url, "docx", [item["id"]])))
    assert [c.text for c in doc.tables[0].rows[0].cells] == expected
    note = next(p.text for p in doc.paragraphs if p.text.startswith("数据来源："))
    assert "查询式：" + stat["params"]["search"]["definition"]["query"] in note
    assert [c["label"] for c in stat["columns"]] in exported(owner, stat)


def check_sources(owner, url, cases):
    doc = Document(io.BytesIO(export(owner, url, "docx", [e["id"] for e, _ in cases])))
    notes = [p.text for p in doc.paragraphs if p.text.startswith("数据来源：")]
    for (e, expected), note in zip(cases, notes, strict=True):
        assert expected in e["source"]
        assert expected in "\n".join(e["detail"])
        assert expected in note


def test_scoped_tables(owner, corpus, url):
    scope = {"corpus_id": corpus["id"], "filter": {"genre": "news"}}
    sid = run_stat(owner, "frequency", {"scope": scope})
    table = add(owner, url, "table", stat_id=sid, note="第三章")
    assert table["note"] == "第三章"
    bad = owner.post(url, json=request("table", stat_id=sid, note="长" * 5001))
    assert bad.status_code == 422
    assert bad.json()["error"]["details"]["field"] == "table.note"
    figure = ok(
        owner.post(
            url + "/figure",
            data={"stat_id": sid, "title": "图", "width": "half", "note": "图注"},
            files={"file": ("plot.png", png(1772), "image/png")},
        )
    )
    assert figure["note"] == "图注"
    doc = ok(owner.get(f"/api/corpora/{corpus['id']}/documents"))["items"][0]
    scope = {"corpus_id": corpus["id"], "document_id": doc["id"]}
    stat = test_stats_p10_api.run_stat(owner, "frequency", {"scope": scope})
    single = stat_excerpt(owner, url, stat, ["item", "freq"])
    definition = {
        "scope": {**scope, "position": {"bin": 0, "bins": 1}},
        "query": "language",
    }
    page = ok(owner.post("/api/search", json=definition))
    ref = {k: page[k] for k in ("definition", "search_id", "index_version")}
    kwic = add(
        owner,
        url,
        "kwic",
        search=ref,
        hit_ids=[page["items"][0]["hit_id"]],
        note="索引行备注",
    )
    assert kwic["note"] == "索引行备注"
    name = f"作文（文档 {doc['title']}）"
    check_sources(
        owner,
        url,
        [
            (table, "作文（临时筛选：体裁 news）"),
            (figure, "作文（临时筛选：体裁 news）"),
            (single, name),
            (kwic, name + "（文档位置 0–100%）"),
        ],
    )


def test_example_preview(owner, corpus, member, project, url):
    hits, ref = hit(owner, corpus)
    preview = url + "/preview"
    where = {"hit_id": hits[0]["hit_id"]}
    token = ok(owner.post("/api/auth/agent-token", json={"project_id": project["id"]}))[
        "token"
    ]
    agent = bearer_client(token)
    assert ok(agent.post(preview, json=where)) == {"sentence": "Language is a system."}
    assert ok(owner.post(preview, json={**where, "search": ref})) == {
        "sentence": "Language is a system."
    }
    assert member("viewer").post(preview, json=where).status_code == 403
    assert not ok(owner.get(url))["items"]


def test_numeric_text_in_word(owner, corpus, url):
    upload(
        owner,
        corpus["id"],
        {"2001.txt": "Language matters."},
        metadata=json.dumps({"year": 2001}),
    )
    drain()
    scope = {"corpus_id": corpus["id"]}
    for method, params, key in [
        ("distribution", {"query": "language", "field": "year"}, "bin"),
        ("distribution", {"query": "language", "by": "document"}, "document"),
        ("text_metrics", {"group_by": "year", "metrics": ["ttr"]}, "group"),
    ]:
        stat = test_stats_p10_api.run_stat(owner, method, {"scope": scope, **params})
        item = stat_excerpt(owner, url, stat, None)
        columns = item["content"]["columns"]
        index = next(j for j, c in enumerate(columns) if c["key"] == key)
        assert columns[index]["type"] == "string"
        assert "2001" in item["text"] and "2,001.00" not in item["text"]
        doc = Document(io.BytesIO(export(owner, url, "docx", [item["id"]])))
        assert "2001" in [c.text for c in doc.tables[0].columns[index].cells]


def test_old_table_display(owner, corpus, url):
    from services.api.db import transaction
    from services.api.models import Excerpt

    sid = run_stat(owner, "frequency", {"scope": {"corpus_id": corpus["id"]}})
    item = add(owner, url, "table", stat_id=sid)
    with transaction() as db:
        saved = db.get(Excerpt, uuid.UUID(item["id"]))
        columns = [
            {"key": c["key"], "label": c["label"]} for c in saved.content["columns"]
        ]
        saved.content = {"columns": columns, "rows": [["2001", 2001]]}
    old = ok(owner.get(url))["items"][0]
    assert old["content"]["columns"] == item["content"]["columns"]
    assert old["text"].endswith("2001\t2,001")
    doc = Document(io.BytesIO(export(owner, url, "docx", [item["id"]])))
    assert [c.text for c in doc.tables[0].rows[1].cells] == ["2001", "2,001"]


def test_partial_sample_source(owner, project, corpus, span_set, url):
    lid = ok(sample(owner, project, corpus, span_set, n=3, seed=7))["layer_id"]
    it = items(owner, lid)[0]
    path = f"/api/layers/{lid}/spans/{it['span']['id']}"
    ok(owner.patch(path, json={"action": "modify", "label": "lit"}))
    item = add(owner, url, "sample", layer_id=lid)
    assert item["source"].endswith("占有效例句（共 1 条，基于已审阅 1 / 3 条）")
    doc = Document(io.BytesIO(export(owner, url, "docx", [item["id"]])))
    note = next(p.text for p in doc.paragraphs if p.text.startswith("数据来源："))
    assert item["source"] in note and "语料：作文；查询式：language" in note


def test_semantic_sentence_and_kwic_notes(owner, corpus, url):
    hits, ref = hit(owner, corpus)
    h = hits[0]
    whole = f"{h['document_id']}:0-{len('Language is a system.')}"
    example = add(owner, url, "example", ref={"hit_id": whole})
    kwic = add(
        owner, url, "kwic", search={**ref, "sort": "position"}, hit_ids=[h["hit_id"]]
    )
    doc = Document(io.BytesIO(export(owner, url, "docx", [example["id"], kwic["id"]])))
    sentence = next(p for p in doc.paragraphs if p.text.startswith("（1）"))
    assert "Language is a system." in sentence.text
    assert not any(r.bold for r in sentence.runs)
    text = "\n".join(p.text for p in doc.paragraphs)
    assert "语义检索" in text and "数据来源：范围：作文；查询式：language" in text
    widths = {
        c["key"]: col.width
        for c, col in zip(kwic["content"]["columns"], doc.tables[0].columns)
    }
    assert widths["n"] < widths["left"] == widths["right"]


def test_missing_metrics(owner, en, url):
    stat = test_stats_p10_api.run_stat(
        owner, "text_metrics", {"scope": {"corpus_id": en["id"]}}
    )
    item = stat_excerpt(owner, url, stat, None)
    doc = Document(io.BytesIO(export(owner, url, "docx", [item["id"]])))
    index = next(
        j for j, c in enumerate(item["content"]["columns"]) if c["key"] == "sttr"
    )
    assert item["content"]["rows"][0][index] is None
    assert "—" in item["text"] and doc.tables[0].cell(1, index).text == "—"

    from tests.api.test_p15_stats_api import download

    raw = download(
        owner, owner.post(f"/api/stats/{stat['id']}/export", json={"format": "xlsx"})
    )
    sheet = sheet_rows(raw, "xlsx")
    header = next(i for i, row in enumerate(sheet) if "STTR" in row)
    assert sheet[header + 1][sheet[header].index("STTR")] is None


def test_wide_table_sections():
    from types import SimpleNamespace

    from docx.enum.section import WD_ORIENT

    from services.worker.excerpt_export import write_word

    def item(count):
        columns = [
            {"key": f"rate_{i}", "label": "每百万词", "type": "number"}
            for i in range(count)
        ]
        return SimpleNamespace(
            kind="table",
            title="各组频次",
            source="对比",
            ref={"method": "frequency"},
            note=None,
            content={"columns": columns, "rows": [[150000.0] * count]},
        )

    out = io.BytesIO()
    write_word(out, "课题", [item(8), item(12), item(3)], [None] * 3, [], "方法附录")
    doc = Document(out)
    assert [s.orientation for s in doc.sections] == [
        WD_ORIENT.PORTRAIT,
        WD_ORIENT.LANDSCAPE,
        WD_ORIENT.PORTRAIT,
    ]
    assert [t.cell(1, 0).paragraphs[0].runs[0].font.size.pt for t in doc.tables] == [
        7.5,
        7.5,
        9,
    ]
    for t, s in zip(doc.tables, doc.sections):
        assert abs(sum(c.width for c in t.columns) - (s.page_width - Cm(6))) < Cm(0.01)
