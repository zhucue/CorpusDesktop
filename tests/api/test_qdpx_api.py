"""P18 exports through the API and worker."""

import io
import json
import re
from collections import defaultdict
from pathlib import Path
from urllib.parse import unquote
from uuid import UUID
from zipfile import ZipFile

from openpyxl import load_workbook

from tests.api.conftest import drain, upload
from tests.api.test_p5 import essay, label_set, make_layer, patch_span, span_layer, tmx  # noqa: F401
from tests.api.test_p8_samples import corpus, items, sample, span_set  # noqa: F401
from tests.api.test_p12_demo_invites import admin, demo_account, demo_project, visitor  # noqa: F401
from tests.engine.test_qdpx import validate
from tests.scripts.check_qdpx import check


def endpoint(p):
    return f"/api/projects/{p['id']}/qdpx"


def post(c, path, body, status=200):
    r = c.post(path, json=body)
    assert r.status_code == status, r.text
    return r.json()


def request(c, layers=(), documents="all"):
    return {
        "corpus_id": c["id"],
        "layer_ids": [v["id"] for v in layers],
        "documents": documents,
    }


def mark(c, l, d, a, b, label, **attrs):
    return post(
        c,
        f"/api/layers/{l['id']}/spans",
        {"document_id": d, "start_cp": a, "end_cp": b, "label": label, "attrs": attrs},
    )


def download(c, job):
    drain()
    url = "/api/jobs/" + job["id"]
    state = c.get(url).json()
    assert state["state"] == "succeeded", state
    response = c.get(url + "/download")
    assert response.status_code == 200
    return state["result"], response.content


def verify(c, p, body, expected, software="qualcoder"):
    from services.api.db import session
    from services.api.models import Document, LabelSet

    info = post(c, endpoint(p) + "/preview", body)
    result, content = download(c, post(c, endpoint(p), dict(body, software=software)))
    assert result["filename"].endswith(".qdpx")
    for key in ("segments", "codes", "documents"):
        assert result[key] == info[key]
    assert result["segments"] == sum(map(len, expected.values()))
    layers = []
    refs = defaultdict(list)
    for lid, rows in expected.items():
        layer = c.get(f"/api/layers/{lid}").json()
        with session() as db:
            labels = db.get(LabelSet, UUID(layer["label_set_id"])).labels
        layers.append({"id": lid, "name": layer["name"], "labels": labels})
        for row in rows:
            refs[row["document_id"]].append({**row, "layer_id": lid})
        xlsx, raw = download(
            c, post(c, f"/api/layers/{lid}/export", {"format": "xlsx"})
        )
        wb = load_workbook(io.BytesIO(raw), read_only=True)
        if layer["meta"].get("sample"):
            valid = next(row[1] for row in wb["汇总"].values if row[0] == "有效")
            coded = sum(
                row[5] not in (None, "", "排除")
                for row in list(wb["编码表"].values)[1:]
            )
            assert xlsx["spans"] == valid == coded == result["segments"]
        else:
            assert xlsx["spans"] == list(wb["偏误分布"].values)[-1][-1]
        if body["documents"] in ("all", "coded"):
            assert len(rows) == xlsx["spans"]
    docs = c.get(f"/api/corpora/{body['corpus_id']}/documents").json()["items"]
    if body["documents"] == "coded":
        docs = [d for d in docs if d["id"] in refs]
    with session() as db:
        for doc in docs:
            doc["text"] = Path(db.get(Document, UUID(doc["id"])).text_path).read_text(
                "utf8"
            )
    assert len(docs) == info["documents"]
    assert info["characters"] == sum(len(d["text"]) for d in docs)
    validate(io.BytesIO(content))
    root, _, _ = check(
        io.BytesIO(content), {"documents": docs, "layers": layers, "spans": refs}
    )
    assert root.find("Users/User").get("name") == "owner"
    assert len(root.findall(".//Code[@isCodable='true']")) == info["codes"]
    with ZipFile(io.BytesIO(content)) as z:
        for doc in docs:
            split = "\r\n" if software in ("maxqda", "atlas") else "\n"
            assert z.read(f"sources/{doc['id']}.txt").decode() == doc["text"].replace(
                "\n", split
            )
    return info, root


def test_export_job(owner, project, essay):  # noqa: F811
    job = post(owner, endpoint(project), dict(request(essay), software="qualcoder"))
    assert job["kind"] == "export"
    drain()
    jobs = owner.get(f"/api/projects/{project['id']}/jobs").json()["items"]
    listed = next(item for item in jobs if item["id"] == job["id"])
    assert listed["summary"] == "质性分析软件 · QDPX"
    assert listed["state"] == "succeeded"
    filename = listed["result"]["filename"]
    assert re.fullmatch(r"作文-\d{8}-\d{4}\.qdpx", filename)
    response = owner.get(f"/api/jobs/{job['id']}/download")
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    assert unquote(response.headers["content-disposition"]) == (
        f"attachment; filename*=utf-8''{filename}"
    )
    validate(io.BytesIO(response.content))


def test_essay_and_scopes(owner, project, essay):  # noqa: F811
    upload(
        owner,
        essay["id"],
        {"second.txt": "A second essay .", "other.txt": "No marks ."},
        metadata=json.dumps({"genre": "test"}),
    )
    drain()
    docs = owner.get(f"/api/corpora/{essay['id']}/documents").json()["items"]
    d = essay["document_id"]
    other = next(doc["id"] for doc in docs if doc["id"] != d)
    layer = span_layer(owner, project, essay, preannotate=False)
    lid = layer["id"]
    first = mark(owner, layer, d, 12, 14, "时态", 更正="went")
    second = mark(owner, layer, other, 0, 1, "用词")
    post(
        owner,
        f"/api/layers/{lid}/spans/suggest",
        {
            "document_id": d,
            "sentence_index": 0,
            "spans": [{"label": "用词", "start_cp": 0, "end_cp": 9}],
        },
    )
    info, root = verify(
        owner,
        project,
        request(essay, [layer], "coded"),
        {lid: [first, second]},
        "maxqda",
    )
    assert info["documents"] == 2 and info["skipped"] == {
        "suggested": 1,
        "outside": 0,
        "uncoded": 0,
    }
    assert root.get("name") == "作文 · 偏误"
    assert (
        root.find(".//PlainTextSelection[@name='go']").findtext("Description")
        == "更正：went"
    )
    sub = post(
        owner,
        f"/api/projects/{project['id']}/subcorpora",
        {"name": "子库", "corpus_id": essay["id"], "filter": {"genre": "test"}},
    )
    info = post(
        owner,
        endpoint(project) + "/preview",
        request(essay, [layer], {"subcorpus_id": sub["id"]}),
    )
    assert (info["documents"], info["segments"], info["skipped"]["outside"]) == (
        2,
        1,
        1,
    )
    exported, raw = download(
        owner,
        post(
            owner,
            endpoint(project),
            dict(
                request(essay, [layer], {"subcorpus_id": sub["id"]}), software="nvivo"
            ),
        ),
    )
    validate(io.BytesIO(raw))
    assert exported["documents"] == sub["stats"]["documents"] == 2
    assert exported["segments"] == 1
    with ZipFile(io.BytesIO(raw)) as archive:
        assert set(archive.namelist()) == {"project.qde"} | {
            f"sources/{doc['id']}.txt"
            for doc in docs
            if doc["metadata"].get("genre") == "test"
        }
    info, root = verify(owner, project, request(essay), {}, "other")
    assert info["documents"] == len(docs) == 3 and root.find("CodeBook") is None


def test_parallel_and_two_layers(owner, project, tmx, span_set):  # noqa: F811
    def make(name):
        return make_layer(
            owner,
            project,
            kind="span",
            name=name,
            corpus_id=tmx["id"],
            label_set_id=span_set["id"],
            preannotate=False,
        )

    a, b = make("翻译策略"), make("词义")
    one = mark(owner, a, tmx["zh"], 2, 4, "lit")
    two = mark(owner, b, tmx["zh"], 2, 4, "fig")
    verify(owner, project, request(tmx, [a]), {a["id"]: [one]})
    info, root = verify(
        owner, project, request(tmx, [a, b]), {a["id"]: [one], b["id"]: [two]}, "atlas"
    )
    assert (info["documents"], info["codes"], info["segments"]) == (2, 4, 2)
    assert len(root.findall(".//PlainTextSelection")) == 1
    assert len(root.findall(".//Set")) == 2


def test_multicoder(owner, member, project, essay):  # noqa: F811
    ann = member("annotator")
    layer = span_layer(
        owner,
        project,
        essay,
        mode="multi",
        annotators=[owner.user_id, ann.user_id],
        preannotate=False,
    )
    for c in (owner, ann):
        row = mark(c, layer, essay["document_id"], 12, 14, "时态")
    mark(owner, layer, essay["document_id"], 0, 9, "用词")
    verify(owner, project, request(essay, [layer]), {layer["id"]: [row]})


def test_sample(owner, project, corpus, span_set):  # noqa: F811
    lid = sample(owner, project, corpus, span_set, seed=7, n=5).json()["layer_id"]
    layer = {"id": lid}
    data = items(owner, lid)
    one = patch_span(owner, layer, data[0]["span"], action="modify", label="lit")
    patch_span(owner, layer, data[1]["span"], action="reject")
    info, _ = verify(owner, project, request(corpus, [layer]), {lid: [one]})
    assert info["skipped"] == {"suggested": 0, "uncoded": 4, "outside": 0}


def test_roles_and_validation(owner, member, project, essay, admin, make_user):  # noqa: F811
    layer = span_layer(owner, project, essay, preannotate=False)
    url = endpoint(project)
    body = request(essay, [layer])
    for c in (owner, member("editor"), member("annotator"), member("viewer"), admin):
        expected = c.post(
            f"/api/layers/{layer['id']}/export", json={"format": "xlsx"}
        ).status_code
        assert expected == (404 if c is admin else 200)
        post(c, url + "/preview", body, expected)
        job = post(c, url, dict(body, software="qualcoder"), expected)
        if expected == 200:
            _, data = download(c, job)
            validate(io.BytesIO(data))
    post(owner, url, body, 422)
    post(owner, url, dict(body, software="qualcoder", newline="lf"), 422)
    post(owner, url, dict(body, software="unknown"), 422)
    post(owner, url + "/preview", request(essay, [], "coded"), 422)
    assert (
        post(owner, url + "/preview", request(essay, [layer], "coded"), 422)["error"][
            "message"
        ]
        == "没有可导出的文档"
    )
    outsider = make_user("other@example.edu")
    other = post(outsider, "/api/projects", {"name": "另一课题"})
    post(outsider, endpoint(other) + "/preview", body, 404)
    other_corpus = post(
        outsider,
        f"/api/projects/{other['id']}/corpora",
        {"name": "其他语料", "language": "en"},
    )
    post(outsider, endpoint(other) + "/preview", request(other_corpus, [layer]), 404)
    wrong = make_layer(
        owner,
        project,
        kind="pos",
        name="词性",
        corpus_id=essay["id"],
        label_set_id=label_set(owner, "upos")["id"],
        preannotate=False,
    )
    post(owner, url + "/preview", request(essay, [wrong]), 422)
    job = post(owner, url, dict(body, software="other"))
    assert owner.delete(f"/api/layers/{layer['id']}").status_code == 204
    drain()
    failed = owner.get(f"/api/jobs/{job['id']}").json()
    assert failed["state"] == "failed" and failed["error"]["message"] == "标注层已删除"


def test_visitor(demo_account, demo_project, admin):  # noqa: F811
    demo_corpus = post(
        admin,
        f"/api/projects/{demo_project['id']}/corpora",
        {"name": "作文", "language": "en"},
    )
    guest = visitor()
    for suffix in ("/preview", ""):
        url = endpoint(demo_project) + suffix
        assert guest.post(url, json={}).status_code == 403
        body = request(demo_corpus)
        if not suffix:
            body["software"] = "qualcoder"
        assert post(guest, url, body, 403)["error"]["code"] == "DEMO_READ_ONLY"


def test_cancel_during_export(monkeypatch, owner, project, essay):  # noqa: F811
    from services.api.storage import export_path
    from services.worker.main import Run

    job = post(owner, endpoint(project), dict(request(essay), software="other"))
    url = "/api/jobs/" + job["id"]
    path = export_path(job["id"], "qdpx")
    temp = path.with_suffix(".qdpx.part")
    progress = Run.progress

    def cancel(run, done, *args):
        if done:
            assert temp.exists()
            assert owner.post(url + "/cancel").status_code == 200
        progress(run, done, *args)

    monkeypatch.setattr(Run, "progress", cancel)
    drain()
    assert owner.get(url).json()["state"] == "cancelled"
    assert not path.exists() and not temp.exists()


def test_removed_label(owner, project, essay, span_set):  # noqa: F811
    layer = make_layer(
        owner,
        project,
        kind="span",
        name="用法",
        corpus_id=essay["id"],
        label_set_id=span_set["id"],
        preannotate=False,
    )
    mark(owner, layer, essay["document_id"], 12, 14, "lit")
    response = owner.patch(
        f"/api/label-sets/{span_set['id']}",
        json={"labels": [{"id": "fig", "name": "比喻"}]},
    )
    assert response.status_code == 200
    result, raw = download(
        owner,
        post(owner, endpoint(project), dict(request(essay, [layer]), software="other")),
    )
    assert (result["codes"], result["segments"]) == (2, 1)
    validate(io.BytesIO(raw))
    from lxml import etree

    with ZipFile(io.BytesIO(raw)) as z:
        root = etree.fromstring(z.read("project.qde"))
    codes = root.findall(".//{*}Code")
    assert [code.get("name") for code in codes] == ["比喻", "lit"]
    assert root.find(".//{*}CodeRef").get("targetGUID") == codes[1].get("guid")
