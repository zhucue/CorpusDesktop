"""P19 sample-only edits, coding and export of the same hits."""

import io

from openpyxl import load_workbook

from tests.api.conftest import drain, upload
from tests.api.test_p8_samples import corpus, items, parallel, sample, span_set  # noqa: F401
from tests.api.test_p13_antconc_api import run_stat
from tests.api.test_p15_stats_api import download
from tests.api.test_p19 import API, ok


def test_owner_edits(owner, project, member, corpus, span_set):  # noqa: F811
    lid = ok(sample(owner, project, corpus, span_set, seed=7, n=3))["layer_id"]
    root = f"/api/layers/{lid}"
    row = items(owner, lid)[0]["span"]
    assert row["note"] is None
    path = f"{root}/spans/{row['id']}"
    for role in ("editor", "annotator", "viewer"):
        client = member(role)
        assert items(client, lid) == items(owner, lid)
        for key in ("note", "modify", "clear"):
            assert client.patch(path, json=API[key]["request"]).status_code == 403

    def action(key):
        return ok(owner.patch(path, json=API[key]["request"]))

    before = ok(owner.get(root + "/sample-summary"))
    excerpts = f"/api/projects/{project['id']}/excerpts"
    ok(owner.post(excerpts, json={"kind": "table", "title": "汇总", "layer_id": lid}))
    note = action("note")
    assert note["status"] == "suggested" and note["note"] == "像固定搭配"
    assert ok(owner.get(root + "/sample-summary")) == before
    assert ok(owner.get(excerpts))["items"][0]["state"] == "current"
    assert action("modify")["note"] == note["note"]
    assert ok(owner.get(root))["progress"]["modified"] == 1
    assert action("reject")["status"] == "rejected"
    cleared = action("clear")
    assert (cleared["label"], cleared["status"], cleared["note"]) == (
        "",
        "suggested",
        note["note"],
    )
    assert ok(owner.get(root))["progress"]["suggested"] == 3
    assert ok(owner.get(root + "/sample-summary")) == before
    assert (
        owner.patch(path, json={"action": "note", "note": "n" * 5001}).status_code
        == 422
    )
    assert ok(owner.patch(path, json={"action": "note", "note": None}))["note"] is None
    normal = ok(
        owner.post(
            f"/api/projects/{project['id']}/layers",
            json={
                "name": "普通",
                "kind": "span",
                "corpus_id": corpus["id"],
                "label_set_id": span_set["id"],
                "preannotate": False,
            },
        )
    )
    url = f"/api/layers/{normal['id']}/spans"
    span = ok(
        owner.post(
            url,
            json={
                "document_id": row["document_id"],
                "label": "lit",
                "start_cp": 0,
                "end_cp": 1,
            },
        )
    )
    item = url + "/" + str(span["id"])
    saved = ok(owner.patch(item, json=API["note"]["request"]))
    assert (saved["note"], saved["status"]) == ("像固定搭配", span["status"])
    assert owner.patch(item, json=API["clear"]["request"]).status_code == 422


def export(owner, root, fmt):
    job = ok(owner.post(root + "/export", json={"format": fmt}))
    drain()
    state = ok(owner.get("/api/jobs/" + job["id"]))
    assert state["state"] == "succeeded", state
    return owner.get("/api/jobs/" + job["id"] + "/download")


def test_exports(owner, project, corpus, span_set):  # noqa: F811
    lid = ok(sample(owner, project, corpus, span_set, seed=7, n=3))["layer_id"]
    root = f"/api/layers/{lid}"
    rows = items(owner, lid)
    for n, row in enumerate(rows):
        path = f"{root}/spans/{row['span']['id']}"
        if n < 2:
            ok(owner.patch(path, json=API["modify" if n == 0 else "reject"]["request"]))
        ok(owner.patch(path, json={"action": "note", "note": f"=A{n}"}))

    wb = load_workbook(io.BytesIO(export(owner, root, "xlsx").content))
    assert wb.sheetnames == ["汇总", "编码表"]
    sheet = wb["编码表"]
    assert next(iter(sheet.values)) == (
        "序号",
        "左语境",
        "命中",
        "右语境",
        "译文",
        "编码",
        "备注",
        "文档",
        "句号",
    )
    assert sheet.max_row == 4
    for ws in wb:
        assert all(c.font.name == "宋体" for c in ws[1])
        assert all(
            c.fill.patternType is None and c.data_type != "f" for row in ws for c in row
        )
    for n, (row, line) in enumerate(zip(rows, list(sheet.values)[1:], strict=True)):
        assert line[0] == n + 1 and line[2] == "language"
        assert "".join(x or "" for x in line[1:4]) == row["sentence"]["text"]
        assert line[5] == ["比喻", "排除", None][n]
        assert line[6] == f"'=A{n}"
        assert (
            line[7] == row["document_title"]
            and line[8] == row["span"]["sentence_index"] + 1
        )
    spans = export(owner, root, "json").json()["layers"][0]["spans"]
    assert len(spans) == 1 and spans[0]["note"] == "=A0"


def test_export_context(owner, project, corpus, parallel, span_set):  # noqa: F811
    for source, query in ((corpus, "language line"), (parallel, "书")):
        lid = ok(sample(owner, project, source, span_set, n=1, seed=4, query=query))[
            "layer_id"
        ]
        (row,) = items(owner, lid)
        root = f"/api/layers/{lid}"
        ok(
            owner.patch(
                f"{root}/spans/{row['span']['id']}", json=API["modify"]["request"]
            )
        )
        wb = load_workbook(io.BytesIO(export(owner, root, "xlsx").content))
        _, line = wb["编码表"].values
        assert "".join(v or "" for v in line[1:4]) == row["sentence"]["text"]
        if source == corpus:
            assert "language" in line[2] and "Line" in line[2]
            assert (
                line[8]
                == f"{row['span']['sentence_index'] + 1}–{row['sentence_end_index'] + 1}"
            )
        else:
            assert row["aligned"] and line[4] == "\n".join(
                a["text"] for a in row["aligned"]
            )
        assert "估计全库条数" in next(iter(wb["汇总"].values))


def test_layer_uses_full_search(owner, project, corpus, span_set):  # noqa: F811
    url = f"/api/projects/{project['id']}"
    page = ok(
        owner.post(
            "/api/search",
            json={
                "scope": {"corpus_id": corpus["id"]},
                "query": "language",
                "sample": {"size": 3, "seed": 42},
            },
        )
    )
    ref = {k: page[k] for k in ("definition", "index_version", "search_id")}
    layer = ok(
        owner.post(
            url + "/samples",
            json={
                "search": ref,
                "n": 7,
                "seed": 5,
                "layer": {"name": "抽样", "label_set_id": span_set["id"]},
            },
        )
    )

    def appendix(**body):
        return ok(owner.post(url + "/method-appendix", json=body))["markdown"]

    md = appendix(layer_ids=[layer["layer_id"]])
    assert "全部 30 条命中中按随机种子 5 等概率无放回抽取 7 条" in md
    assert "抽样 3 条" not in md and "种子 42" not in md
    assert "抽样 3 条 · 种子 42" in appendix(searches=[ref])


def test_xlsx_control_characters(owner, project, corpus, span_set):  # noqa: F811
    upload(
        owner, corpus["id"], {"page.txt": "Page one.\fPaper on page two\vends here."}
    )
    drain()
    definition = {"scope": {"corpus_id": corpus["id"]}, "query": "paper"}
    page = ok(owner.post("/api/search", json=definition))
    assert page["counts"]["hits"] == 1
    doc = page["items"][0]["document_id"]
    ok(
        owner.patch(
            f"/api/corpora/{corpus['id']}/documents/{doc}",
            json={"title": "甲\f乙", "base": {"title": "page"}},
        )
    )

    def cells(url, **params):
        raw = download(owner, owner.post(url, json={**params, "format": "xlsx"}))
        return [
            v
            for row in load_workbook(io.BytesIO(raw)).active.values
            for v in row
            if isinstance(v, str)
        ]

    layer = ok(sample(owner, project, corpus, span_set, query="paper", n=1))
    root = "/api/layers/" + layer["layer_id"]
    (row,) = items(owner, layer["layer_id"])
    note = "\x01=第一行\v第二行\f第三行\x1f"
    ok(
        owner.patch(
            f"{root}/spans/{row['span']['id']}", json={"action": "note", "note": note}
        )
    )
    wb = load_workbook(io.BytesIO(export(owner, root, "xlsx").content))
    assert wb["编码表"]["G2"].value == "'=第一行\n第二行\n第三行"
    assert wb["编码表"]["G2"].data_type == "s"
    assert any("甲\n乙" in v for v in cells("/api/search/export", **definition))
    stat = run_stat(owner, "distribution", definition)
    assert "甲\n乙" in cells(f"/api/stats/{stat['id']}/export")
    terms = f"/api/projects/{project['id']}/kb/terms"
    ok(owner.post(terms, json={"term": "paper", "definition": note}))
    assert "'=第一行\n第二行\n第三行" in cells(terms + "/export")
