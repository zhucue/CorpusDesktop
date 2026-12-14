"""Reading pages share document ordering, visible annotations and progress with existing APIs."""

import io
import json
from pathlib import Path
from xml.etree import ElementTree
from zipfile import ZipFile

from openpyxl import load_workbook

from engine.parsers import parse as parse_files
from tests.api.conftest import drain, upload
from tests.api.test_p5 import (
    ESSAY,
    essay,  # noqa: F401
    export,
    label_set,
    make_layer,
    span_layer,
    sql,
    tmx,  # noqa: F401
)
from tests.api.test_p12_demo_invites import admin, demo_account, demo_project, visitor  # noqa: F401
from tests.api.test_p19 import docs, ok  # noqa: F401
from tests.api.test_qdpx_api import download, endpoint, request

API = json.loads(
    (Path(__file__).parents[1] / "fixtures/p20/api.json").read_text("utf8")
)


def test_neighbors(owner, docs):  # noqa: F811
    url, (a, b, c) = docs
    ok(owner.patch(url, json={"field": "year", "values": [[b, 1994], [c, 1997]]}))
    for params in (
        {},
        {
            "sort": "-meta:year",
            "filter": json.dumps({"year": {"gte": 1990}}),
            "q": "news",
        },
        {"sort": "-tokens"},
    ):
        rows = ok(owner.get(url, params=params))["items"]
        assert len(rows) == (2 if "q" in params else 3)
        ordered = [None, *[{"title": v["title"], "id": v["id"]} for v in rows], None]
        for n, row in enumerate(rows):
            one = ok(owner.get(url + "/" + row["id"], params=params))
            assert one == {**row, "prev": ordered[n], "next": ordered[n + 2]}
    outside = ok(owner.get(url + "/" + a, params={"q": "news"}))
    assert outside["prev"] is outside["next"] is None


def test_parallel(owner, tmx):  # noqa: F811
    url = f"/api/corpora/{tmx['id']}/documents/"
    path = url + tmx["en"] + "/sentences"
    for param in (
        {"page": 1},
        {"page_size": 1},
        {"from": -1},
        {"limit": 0},
        {"limit": 5001},
    ):
        assert owner.get(path, params=param).status_code == 422
    en = ok(owner.get(path))["items"]
    zh = ok(owner.get(url + tmx["zh"] + "/sentences"))["items"]
    sql(
        "delete from sentence_alignments where src_sentence_id in (:a,:b) returning src_sentence_id",
        a=en[1]["id"],
        b=en[2]["id"],
    )
    sql(
        "insert into sentence_alignments values (:a,:b) returning src_sentence_id",
        a=en[1]["id"],
        b=zh[0]["id"],
    )
    result = ok(owner.get(path))
    assert result["total"] == 3
    translation = [
        {
            "document_id": tmx["zh"],
            "sentence_index": 0,
            "language": "zh",
            "text": zh[0]["text"],
        }
    ]
    assert [x["aligned"] for x in result["items"]] == [translation, translation, []]
    assert ok(owner.get(path, params={"from": 1, "limit": 1})) == {
        "items": result["items"][1:2],
        "total": 3,
    }
    assert ok(owner.get(path, params={"from": 3})) == {"items": [], "total": 3}
    assert [
        v["sentence_index"]
        for v in ok(owner.get(url + tmx["zh"] + "/sentences"))["items"][0]["aligned"]
    ] == [0, 1]


def add(client, root, doc, word, **extra):
    start = ESSAY.index(word)
    return ok(
        client.post(
            root + "/spans",
            json={
                "document_id": doc,
                "start_cp": start,
                "end_cp": start + len(word),
                "label": "用词",
                **extra,
            },
        )
    )


def test_cards(owner, project, essay, member):  # noqa: F811
    doc = essay["document_id"]
    s = span_layer(owner, project, essay, preannotate=False, document_ids=[doc])
    rel = make_layer(
        owner,
        project,
        kind="relation",
        name="关系",
        base_layer_id=s["id"],
        label_set_id=label_set(owner, "error-correction")["id"],
        preannotate=False,
    )
    root = "/api/layers/" + s["id"]
    rr = "/api/layers/" + rel["id"]
    path = f"/documents/{doc}/spans"
    overlay = {"relation_layer_id": rel["id"]}
    x = add(owner, root, doc, "go")
    y = add(owner, root, doc, "have")
    cross = add(owner, root, doc, "friend .\nShe")
    assert cross["sentence_index"] is None
    edges = [
        ok(
            owner.post(
                rr + "/relations",
                json={"from_span_id": x["id"], "to_span_id": y["id"], "label": label},
            )
        )
        for label in ("cause", "correction")
    ]
    viewer = member("viewer")
    got = ok(viewer.get(root + path, params=overlay))
    assert got["done"] == [0, 1] and got["relations"] == edges
    assert got["spans"] == [x, {**cross, "sentence_index": 0}, y]
    assert ok(owner.get(rr + path)) == {**got, "done": [0]}
    assert ok(owner.get(root + path))["relations"] == []
    url = root + "/span-items"
    params = {
        **overlay,
        "page_size": 1,
        "status": ["confirmed", "suggested"],
        "label": "用词",
    }
    cards = []
    for i in range(3):
        page = ok(owner.get(url, params=params))
        assert page["total"] == 3
        cards.extend(page["items"])
        params["cursor"] = page["next_cursor"]
    assert params["cursor"] is None
    assert [v["span"] for v in cards] == got["spans"]
    assert [v["sentence_end_index"] for v in cards] == [0, 1, 1]
    assert cards[0]["relations"][0]["other"] == {
        "id": y["id"],
        "text": "have",
        "sentence_index": 1,
    }
    assert cards[-1]["relations"][1]["other"]["id"] == x["id"]
    assert ok(owner.get(root + "/stats"))["labels"][0]["count"] == len(cards)
    assert len(
        sql(
            "select id from span_annotations where layer_id=:id and status!='rejected'",
            id=s["id"],
        )
    ) == len(cards)
    assert owner.get(url, params={"cursor": "bad"}).status_code == 422
    assert owner.get(url, params={"page_size": 101}).status_code == 422
    assert ok(owner.get(rr + "/span-items"))["total"] == 2
    ok(owner.patch(rr + f"/relations/{edges[0]['id']}", json={"action": "reject"}))
    assert ok(owner.get(rr + "/span-items", params={"label": "cause"}))["total"] == 0
    selected = ok(
        owner.get(rr + "/span-items", params={"label": "cause", "status": "rejected"})
    )
    assert selected["total"] == 2 and all(
        len(v["relations"]) == 1 for v in selected["items"]
    )
    ok(owner.post(root + f"/sentences/{doc}/2/confirm", json={}))
    assert ok(owner.get(root + path))["done"] == [0, 1, 2]
    assert ok(owner.get(root + "/documents"))["items"][0]["done"] == 3
    assert [
        v["sentence_index"]
        for v in ok(owner.get(root + "/spans?status=pending"))["items"]
    ] == [3, 4]
    layers = f"/api/projects/{project['id']}/layers"
    assert ok(owner.get(layers, params={"document_id": doc}))["total"] == 2
    assert ok(owner.get(layers, params={"document_id": project["id"]}))["total"] == 0
    for response, code in [
        (owner.get(rr + path, params=overlay), "INVALID_LAYER"),
        (owner.get(url, params={"relation_layer_id": s["id"]}), "INVALID_LAYER"),
        (owner.get(root + f"/documents/{project['id']}/spans"), "INVALID_DOCUMENTS"),
    ]:
        assert response.status_code == 422 and response.json() == API[code]["response"]


def check_sentences(client, project, layer, done):
    root = "/api/layers/" + layer["id"]
    rows = ok(client.get(root + "/documents"))["items"]
    progress = {
        "total": sum(r["sentences"] for r in rows),
        "done": sum(r["done"] for r in rows),
    }
    assert progress["done"] == done
    assert ok(client.get(root))["sentences"] == progress
    layers = ok(client.get(f"/api/projects/{project['id']}/layers"))["items"]
    assert next(r for r in layers if r["id"] == layer["id"])["sentences"] == progress


def _batch(owner, project, files):
    corpus = ok(
        owner.post(
            f"/api/projects/{project['id']}/corpora",
            json={"name": "作文", "language": "en"},
        )
    )
    ok(upload(owner, corpus["id"], files))
    drain()
    return corpus


def _pages(owner, path, **params):
    params["page_size"] = 5
    items = []
    while True:
        page = ok(owner.get(path, params=params))
        items.extend(page["items"])
        if not page["next_cursor"]:
            return items
        assert params.get("cursor") != page["next_cursor"]
        params["cursor"] = page["next_cursor"]


def test_batch_order(owner, project):
    corpus = _batch(
        owner,
        project,
        {f"essay_{i}.txt": f"Yesterday I go to school {i} ." for i in range(12, 0, -1)},
    )
    url = f"/api/corpora/{corpus['id']}/documents"
    table = ok(owner.get(url))["items"]
    ids = [row["id"] for row in table]
    titles = [row["title"] for row in table]
    assert titles == [f"essay_{i}" for i in range(1, 13)]
    neighbors = [
        None,
        *[{"id": d, "title": t} for d, t in zip(ids, titles, strict=True)],
        None,
    ]
    for i, doc in enumerate(ids):
        detail = ok(owner.get(f"{url}/{doc}"))
        assert (detail["prev"], detail["next"]) == (neighbors[i], neighbors[i + 2])

    layer = span_layer(owner, project, corpus, preannotate=False)
    root = "/api/layers/" + layer["id"]
    assert layer["sentences"] == {"done": 0, "total": 12}
    assert [
        d["document_id"] for d in ok(owner.get(root + "/documents"))["items"]
    ] == ids
    assert [
        d["document_id"] for d in _pages(owner, root + "/spans", status="pending")
    ] == ids
    for doc in reversed(ids):
        add(owner, root, doc, "go")
    check_sentences(owner, project, layer, 12)
    assert [
        d["span"]["document_id"] for d in _pages(owner, root + "/span-items")
    ] == ids

    data = export(owner, layer, "json")[1].json()
    assert [d["id"] for d in data["documents"]] == ids
    assert [s["document_id"] for s in data["layers"][0]["spans"]] == ids
    with ZipFile(io.BytesIO(export(owner, layer, "brat")[1].content)) as z:
        assert [n for n in z.namelist() if n.endswith(".txt")] == [
            f"{i:03}-{t}.txt" for i, t in enumerate(titles, 1)
        ]
    book = load_workbook(io.BytesIO(export(owner, layer, "xlsx")[1].content))
    assert [c.value for c in book["偏误分布"][1][1:-1]] == titles
    assert [c.value for c in book["片段"]["A"][1:]] == titles
    job = ok(
        owner.post(
            endpoint(project), json=dict(request(corpus, [layer]), software="qualcoder")
        )
    )
    with ZipFile(io.BytesIO(download(owner, job)[1])) as archive:
        xml = ElementTree.fromstring(archive.read("project.qde"))
        assert [s.get("name") for s in xml.findall(".//{*}TextSource")] == titles

    pos = make_layer(
        owner,
        project,
        corpus_id=corpus["id"],
        kind="pos",
        name="词性",
        label_set_id=label_set(owner, "upos")["id"],
    )
    assert "sentences" not in pos
    root = "/api/layers/" + pos["id"]
    assert [
        d["document_id"] for d in ok(owner.get(root + "/documents"))["items"]
    ] == ids
    assert [
        d["document_id"] for d in _pages(owner, root + "/sentences", status="pending")
    ] == ids
    conllu = export(owner, pos, "conllu")[1].text
    assert [line for line in conllu.splitlines() if line.startswith("# sent_id")] == [
        f"# sent_id = {title}-1" for title in titles
    ]


def test_disagreement_order(owner, project, member):
    corpus = _batch(
        owner,
        project,
        {f"essay_{i}.txt": f"Yesterday I go to school {i} ." for i in range(12, 0, -1)},
    )
    table = ok(owner.get(f"/api/corpora/{corpus['id']}/documents"))["items"]
    ann = member("annotator")
    layer = span_layer(
        owner,
        project,
        corpus,
        preannotate=False,
        mode="multi",
        annotators=[owner.user_id, ann.user_id],
    )
    root = "/api/layers/" + layer["id"]
    for row in reversed(table):
        add(owner, root, row["id"], "go", label="时态")
        add(ann, root, row["id"], "go", label="用词")
        for client in (owner, ann):
            ok(client.post(f"{root}/sentences/{row['id']}/0/confirm", json={}))
    items = ok(owner.get(root + "/disagreements"))["items"]
    assert [x["document_id"] for x in items] == [row["id"] for row in table]


def test_batch_alignment_order(owner, project, monkeypatch):
    # The real parser qualifies sentence ids by file; the single-file fake repeats en0/zh0.
    monkeypatch.setattr("engine.parsers.parse", parse_files)
    corpus = _batch(
        owner,
        project,
        {
            f"essay_{i}.tmx": (
                '<tmx version="1.4"><header srclang="en"/><body><tu>'
                f'<tuv xml:lang="en"><seg>Sentence {i} .</seg></tuv>'
                f'<tuv xml:lang="zh"><seg>句子 {i} 。</seg></tuv></tu></body></tmx>'
            )
            for i in range(12, 0, -1)
        },
    )
    layer = make_layer(
        owner,
        project,
        corpus_id=corpus["id"],
        kind="alignment",
        name="句对齐",
        level="sentence",
    )
    assert "sentences" not in layer
    xml = ElementTree.fromstring(export(owner, layer, "tmx")[1].content)
    assert [tu.findtext("tuv/seg") for tu in xml.findall(".//tu")] == [
        f"Sentence {i} ." for i in range(1, 13)
    ]


def test_scoped_sentence_progress(owner, project):
    from tests.api.test_p8_samples import sample

    corpus = _batch(
        owner,
        project,
        {"one.txt": "Yesterday I go .", "two.txt": "I go .\nI go again ."},
    )
    table = ok(owner.get(f"/api/corpora/{corpus['id']}/documents"))["items"]
    doc = next(d["id"] for d in table if d["title"] == "one")
    layer = span_layer(owner, project, corpus, document_ids=[doc], preannotate=False)
    assert layer["sentences"] == {"total": 1, "done": 0}
    add(owner, "/api/layers/" + layer["id"], doc, "go")
    sampled = ok(
        sample(
            owner,
            project,
            corpus,
            label_set(owner, "learner-errors"),
            query="go",
            n=2,
            seed=7,
        )
    )
    assert "sentences" not in sampled["layer"]
    layers = ok(owner.get(f"/api/projects/{project['id']}/layers"))["items"]
    assert "sentences" not in next(v for v in layers if v["id"] == sampled["layer_id"])
    check_sentences(owner, project, layer, 1)


def test_preannotate_queued(owner, project, essay):  # noqa: F811
    layer = span_layer(owner, project, essay, preannotate=False)
    root = "/api/layers/" + layer["id"]
    job = ok(owner.post(root + "/preannotate", json={}))
    assert job["state"] == "queued"
    queued = ok(owner.get(root))
    assert queued["status"] == "preannotating" and queued["job_id"] == job["id"]
    ok(owner.post(f"/api/jobs/{job['id']}/cancel"))
    restored = ok(owner.get(root))
    assert restored["status"] == "ready" and restored["error"] is None


def test_multi(owner, project, essay, member):  # noqa: F811
    doc = essay["document_id"]
    ann = member("annotator")
    editor = member("editor")
    layer = span_layer(
        owner,
        project,
        essay,
        mode="multi",
        annotators=[owner.user_id, ann.user_id],
        preannotate=False,
    )
    root = "/api/layers/" + layer["id"]
    path = f"{root}/documents/{doc}/spans"
    x = add(owner, root, doc, "go", note="甲")
    assert ok(owner.get(path))["done"] == [0]
    assert ok(editor.get(path))["done"] == []
    check_sentences(owner, project, layer, 1)
    check_sentences(editor, project, layer, 0)
    check_sentences(ann, project, layer, 0)
    assert ok(ann.get(path))["spans"] == []
    rel = make_layer(
        owner,
        project,
        kind="relation",
        name="关系",
        base_layer_id=layer["id"],
        label_set_id=label_set(owner, "error-correction")["id"],
        preannotate=False,
    )
    relation_path = f"/api/layers/{rel['id']}/documents/{doc}/spans"
    assert ok(ann.get(relation_path))["spans"] == []
    assert (
        ann.patch(
            root + f"/spans/{x['id']}", json={"action": "note", "note": "乙"}
        ).status_code
        == 404
    )
    add(ann, root, doc, "go", note="乙")
    assert ok(editor.get(path))["done"] == [0]
    check_sentences(editor, project, layer, 1)
    for route in (path, root + "/span-items"):
        assert ann.get(route, params={"annotator_id": owner.user_id}).status_code == 403
    assert ok(editor.get(root + "/span-items"))["total"] == 2
    assert (
        ok(editor.get(root + "/span-items", params={"annotator_id": ann.user_id}))[
            "items"
        ][0]["span"]["note"]
        == "乙"
    )
    job = ok(owner.post(root + "/export", json={"format": "json", "annotators": True}))
    _, content = download(owner, job)
    data = json.loads(content)["layers"][0]
    assert {g["rows"][0]["note"] for g in data["annotators"]} == {"甲", "乙"}
    assert data["spans"] and not data["spans"][0].get("note")
    own_job = ok(
        ann.post(root + "/export", json={"format": "json", "annotators": True})
    )
    _, own_content = download(ann, own_job)
    raw = json.loads(own_content)["layers"][0]["annotators"]
    assert [g["annotator_id"] for g in raw] == [ann.user_id]
    assert raw[0]["rows"][0]["note"] == "乙"


def check_raw_export(owner, ann, layer):
    def raw(client):
        job = ok(
            client.post(
                f"/api/layers/{layer['id']}/export",
                json={"format": "json", "annotators": True},
            )
        )
        content = download(client, job)[1]
        if client is ann:
            assert b"owner@example.edu" not in content
        return json.loads(content)["layers"][0]["annotators"]

    groups = {g["annotator_id"]: g for g in raw(owner)}
    assert set(groups) == {owner.user_id, ann.user_id}
    assert groups[owner.user_id]["rows"] and groups[ann.user_id]["rows"]
    assert groups[ann.user_id]["email"] == "annotator@example.edu"
    assert raw(ann) == [groups[ann.user_id]]


def test_raw_relations(owner, project, essay, member):  # noqa: F811
    ann = member("annotator")
    base = span_layer(owner, project, essay, preannotate=False)
    root = "/api/layers/" + base["id"]
    x, y = (add(owner, root, essay["document_id"], w) for w in ("go", "have"))
    layer = make_layer(
        owner,
        project,
        kind="relation",
        name="关系",
        base_layer_id=base["id"],
        label_set_id=label_set(owner, "error-correction")["id"],
        preannotate=False,
        mode="multi",
        annotators=[owner.user_id, ann.user_id],
    )
    for client, a, b in [(owner, x, y), (ann, y, x)]:
        ok(
            client.post(
                f"/api/layers/{layer['id']}/relations",
                json={"from_span_id": a["id"], "to_span_id": b["id"], "label": "cause"},
            )
        )
    check_sentences(owner, project, layer, 1)
    check_sentences(ann, project, layer, 1)
    check_raw_export(owner, ann, layer)


def test_raw_alignments(owner, project, tmx, member):  # noqa: F811
    ann = member("annotator")
    layer = make_layer(
        owner,
        project,
        kind="alignment",
        name="对齐",
        corpus_id=tmx["id"],
        tgt_corpus_id=tmx["id"],
        level="word",
        mode="multi",
        annotators=[owner.user_id, ann.user_id],
        preannotate=False,
    )
    for client, token in [(owner, 1), (ann, 2)]:
        ok(
            client.post(
                f"/api/layers/{layer['id']}/alignments",
                json={
                    "src_document_id": tmx["en"],
                    "src_sentence_index": 1,
                    "tgt_document_id": tmx["zh"],
                    "tgt_sentence_index": 1,
                    "src_tokens": [token],
                    "tgt_tokens": [1],
                },
            )
        )
    check_raw_export(owner, ann, layer)


def test_notes(owner, project, essay):  # noqa: F811
    doc = essay["document_id"]
    layer = span_layer(owner, project, essay, preannotate=False)
    root = "/api/layers/" + layer["id"]
    x = add(owner, root, doc, "go", note="初记", attrs={"改正": "went"})
    assert x["note"] == "初记"
    path = root + f"/spans/{x['id']}"

    def standoff():
        with ZipFile(io.BytesIO(export(owner, layer, "brat")[1].content)) as f:
            return {name: f.read(name) for name in f.namelist()}

    original = standoff()
    note = "=复核\n过去时"
    assert (
        owner.patch(path, json={"action": "note", "note": "甲" * 5001}).status_code
        == 422
    )
    result = ok(owner.patch(path, json={"action": "note", "note": note}))
    assert result == {
        **x,
        "note": note,
        "updated_at": result["updated_at"],
        "revision": 2,
    }
    assert ok(owner.get(root + "/spans"))["items"][0]["spans"][0] == result
    assert standoff() == original
    exported = export(owner, layer, "json")[1].json()["layers"][0]["spans"][0]
    assert exported["note"] == note and exported["attrs"] == {"改正": "went"}
    sheet = load_workbook(io.BytesIO(export(owner, layer, "xlsx")[1].content))["片段"]
    assert sheet[1][-1].value == "备注" and sheet[2][-1].value == "'" + note
    assert "went" in sheet[2][6].value and all(c.font.name == "宋体" for c in sheet[1])
    assert all(
        not c.fill.fill_type and c.data_type != "f" for row in sheet for c in row
    )
    job = ok(
        owner.post(
            endpoint(project), json=dict(request(essay, [layer]), software="qualcoder")
        )
    )
    _, raw = download(owner, job)
    with ZipFile(io.BytesIO(raw)) as archive:
        xml = ElementTree.fromstring(archive.read("project.qde"))
        assert (
            xml.findtext(".//{*}PlainTextSelection/{*}Description")
            == "改正：went；备注：" + note
        )


def test_read_as_guest(admin, demo_account, demo_project):  # noqa: F811
    project = demo_project
    pid = project["id"]
    corpus = ok(
        admin.post(
            f"/api/projects/{pid}/corpora", json={"name": "试读", "language": "en"}
        )
    )
    url = f"/api/corpora/{corpus['id']}/documents"
    text = "读😀 e\u0301. Hello!\nNext."
    upload(admin, corpus["id"], {"story.txt": text})
    drain()
    doc = ok(admin.get(url))["items"][0]["id"]
    # Keep two sentences in the same paragraph across a segment boundary.
    second = text.index("Hello")
    end = text.index("\n")
    sql(
        "update sentences set end_cp=:end, text=:text where document_id=:doc and idx=0 returning id",
        end=second - 1,
        text=text[: second - 1],
        doc=doc,
    )
    sql(
        "update sentences set idx=2 where document_id=:doc and idx=1 returning id",
        doc=doc,
    )
    sql(
        "insert into sentences(document_id,idx,start_cp,end_cp,text) values (:doc,1,:start,:end,:text) returning id",
        doc=doc,
        start=second,
        end=end,
        text=text[second:end],
    )
    sql("update documents set sentence_count=3 where id=:doc returning id", doc=doc)
    layer = span_layer(admin, project, corpus, preannotate=False)
    root = "/api/layers/" + layer["id"]
    url += "/" + doc
    guest = visitor()
    assert ok(guest.get(url))["title"] == "story"
    assert (
        ok(guest.get(f"/api/projects/{pid}/layers", params={"document_id": doc}))[
            "total"
        ]
        == 1
    )
    lines = ok(guest.get(url + "/sentences", params={"from": 1, "limit": 2}))["items"]
    assert [s["paragraph"] for s in lines] == [False, True]
    for a, b in [(0, 5), (1, 5), (3, 9)]:
        row = ok(
            admin.post(
                root + "/spans",
                json={"document_id": doc, "start_cp": a, "end_cp": b, "label": "用词"},
            )
        )
        assert row["text"] == text[a:b]
    path = root + f"/spans/{row['id']}"
    ok(admin.patch(path, json={"action": "modify", "start_cp": 1, "end_cp": len(text)}))
    assert (
        guest.patch(path, json={"action": "note", "note": "不可写"}).status_code == 403
    )
    cards = ok(guest.get(root + "/span-items"))["items"]
    assert [c["span"]["text"] for c in cards] == [text[:5], text[1:5], text[1:]]
    assert cards[-1]["sentence_end_index"] == 2
    assert ok(guest.get(root + f"/documents/{doc}/spans"))["spans"] == [
        c["span"] for c in cards
    ]


def assert_new_suggestions(response):
    assert response.status_code == 409, response.text
    assert response.json()["error"] == {
        "code": "SUGGESTIONS_CHANGED",
        "message": "这一句有新的建议，看过再完成",
    }


def test_confirm_visible_suggestions(owner, project, essay, member):  # noqa: F811
    doc = essay["document_id"]
    ann = member("annotator")
    options = {
        "mode": "multi",
        "annotators": [owner.user_id, ann.user_id],
        "preannotate": False,
    }
    span = span_layer(owner, project, essay, **options)
    relation = make_layer(
        owner,
        project,
        kind="relation",
        name="关系",
        base_layer_id=span["id"],
        label_set_id=label_set(owner, "error-correction")["id"],
        **options,
    )
    root = "/api/layers/" + span["id"]
    target = add(owner, root, doc, "friend")

    def suggest(client, word, index=0):
        start = ESSAY.index(word)
        return ok(
            client.post(
                root + "/spans/suggest",
                json={
                    "document_id": doc,
                    "sentence_index": index,
                    "spans": [
                        {
                            "start_cp": start,
                            "end_cp": start + len(word),
                            "label": "用词",
                        }
                    ],
                    "relations": [
                        {"from": 0, "to": str(target["id"]), "label": "cause"}
                    ]
                    if client is owner
                    else [],
                },
            )
        )

    seen = suggest(owner, "go")
    new = suggest(owner, "school")
    other = suggest(owner, "have", 1)
    theirs = suggest(ann, "go")["spans"][0]
    for layer, key in [(span, "spans"), (relation, "relations")]:
        url = "/api/layers/" + layer["id"]
        path = url + f"/documents/{doc}/spans"
        confirm = url + f"/sentences/{doc}/0/confirm"
        before = ok(owner.get(path))
        progress = ok(owner.get(url))["progress"]
        first, second, elsewhere = [r[key][0]["id"] for r in (seen, new, other)]
        for ids in ([], [first]):
            assert_new_suggestions(owner.post(confirm, json={"suggestions": ids}))
            assert ok(owner.get(path)) == before
            assert ok(owner.get(url))["progress"] == progress
        # A review on another tab removed the first suggestion from the pending set.
        ok(owner.patch(f"{url}/{key}/{first}", json={"action": "reject"}))
        ids = [first, second, elsewhere, 9999999]
        if key == "spans":
            ids.append(theirs["id"])
        assert ok(owner.post(confirm, json={"suggestions": ids}))["done"]
        after = ok(owner.get(path))
        statuses = {row["id"]: row["status"] for row in after[key]}
        assert [statuses[i] for i in (first, second, elsewhere)] == [
            "rejected",
            "confirmed",
            "suggested",
        ]
        assert after["done"] == [0]
        assert ok(
            owner.post(url + f"/sentences/{doc}/2/confirm", json={"suggestions": []})
        )["done"]
        legacy = ok(owner.post(url + f"/sentences/{doc}/1/confirm"))
        assert legacy["done"] and legacy[key][0]["status"] == "confirmed"
    assert ok(ann.get(root + f"/documents/{doc}/spans"))["spans"] == [theirs]


def test_confirm_alignment_suggestions(owner, project, tmx):  # noqa: F811
    layer = make_layer(
        owner,
        project,
        kind="alignment",
        name="词对齐",
        corpus_id=tmx["id"],
        level="word",
        preannotate=False,
    )
    root = "/api/layers/" + layer["id"]
    confirm = root + f"/sentences/{tmx['en']}/0/confirm"
    ok(
        owner.post(
            root + "/alignments/suggest",
            json={
                "src_document_id": tmx["en"],
                "src_sentence_index": 0,
                "tgt_document_id": tmx["zh"],
                "tgt_sentence_index": 0,
                "links": [{"src": [1], "tgt": [1]}],
            },
        )
    )
    before = ok(owner.get(root + "/alignments"))["items"][0]["alignments"]
    ids = [a["id"] for a in before]
    assert len(ids) == 2
    assert_new_suggestions(owner.post(confirm, json={"suggestions": ids[:1]}))
    assert ok(owner.get(root + "/alignments"))["items"][0]["alignments"] == before
    after = ok(owner.post(confirm, json={"suggestions": ids}))["items"][0]["alignments"]
    assert [a["status"] for a in after] == ["confirmed", "confirmed"]


def test_suggestions(owner, project, essay):  # noqa: F811
    layer = span_layer(owner, project, essay, preannotate=False)
    doc = essay["document_id"]
    root = "/api/layers/" + layer["id"]
    ok(
        owner.post(
            root + "/spans/suggest",
            json={
                "document_id": doc,
                "sentence_index": 0,
                "spans": [{"label": "用词", "start_cp": 0, "end_cp": 9}],
            },
        )
    )
    add(owner, root, doc, "go")
    path = root + f"/documents/{doc}/spans"
    assert not ok(owner.get(path))["done"]
    check_sentences(owner, project, layer, 0)
    assert (
        ok(owner.get(root + "/span-items"))["total"]
        == ok(owner.get(root + "/stats"))["labels"][0]["count"]
        == 2
    )
    assert (
        ok(owner.get(root + "/span-items?status=modified&status=confirmed"))["total"]
        == 1
    )
    item = ok(owner.get(root + "/span-items?status=suggested"))["items"][0]["span"]
    updated = ok(
        owner.patch(
            root + f"/spans/{item['id']}", json={"action": "note", "note": "待核对"}
        )
    )
    assert updated["status"] == "suggested" and not ok(owner.get(path))["done"]
    ok(owner.post(root + f"/sentences/{doc}/0/confirm", json={}))
    assert ok(owner.get(path))["done"] == [0]
    assert ok(owner.get(root + "/span-items?status=suggested"))["total"] == 0
    check_sentences(owner, project, layer, 1)
    ok(owner.post(root + f"/sentences/{doc}/4/confirm", json={}))
    check_sentences(owner, project, layer, 2)
