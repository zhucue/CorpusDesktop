"""S1 corpus text exports, membership changes and private jobs."""

import csv
import io
import zipfile
from types import SimpleNamespace
from uuid import UUID

from sqlalchemy import select

from engine import antconc, nlp, parsers
from services.api.db import transaction
from services.api.models import Document
from services.api.storage import export_path
from services.worker import tasks
from tests.api.conftest import drain, upload
from tests.api.test_operations import bearer
from tests.api.test_p12_demo_invites import admin, demo_account, demo_project, visitor  # noqa: F401
from tests.api.test_p13_2_recipe import recipe
from tests.api.test_p13_antconc_api import (
    REAL_PARSE,
    ca,  # noqa: F401
    error,
    job_of,
    make_corpus,
    run_stat,
    scope,
    set_corpus,
)
from tests.api.test_p13_segmented_import_api import (
    REAL_NLP_ANNOTATE,
    REAL_NLP_ANNOTATE_MANY,
)

CONLLU = """# sent_id = one
# text = I can't swim.
1	I	I	PRON	_	_	4	nsubj	_	_
2-3	can't	_	_	_	_	_	_	_	_
2	ca	can	AUX	_	_	4	aux	_	_
3	n't	not	PART	_	_	4	advmod	_	_
4	swim	swim	VERB	_	_	0	root	_	SpaceAfter=No
5	.	.	PUNCT	_	_	4	punct	_	_

# sent_id = two
# text = Go!
1	Go	go	VERB	_	_	0	root	_	SpaceAfter=No
2	!	!	PUNCT	_	_	1	punct	_	_

"""


def _request(client, project, selected):
    sid = run_stat(client, "frequency", {"scope": selected})["id"]
    data = recipe(client, sid)
    return (
        f"/api/projects/{project['id']}/corpus-text",
        data["corpora"][0]["download"],
        sid,
    )


def _download(client, url, payload):
    job = job_of(client, client.post(url, json=payload))
    assert job["state"] == "succeeded", job
    assert job["result"]["filename"].startswith(payload["name"] + "-文本-")
    response = client.get(f"/api/jobs/{job['id']}/download")
    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as z:
        assert z.read("对照表.csv").startswith(b"\xef\xbb\xbf")
        rows = list(csv.reader(io.StringIO(z.read("对照表.csv").decode("utf-8-sig"))))
        assert rows[0] == ["文件名", "文档标题", "词数"]
        assert len(rows) - 1 == job["result"]["rows"]
        files = {
            name: z.read(f"{payload['name']}/{name}").decode()
            for name, _, _ in rows[1:]
        }
        assert len(z.namelist()) == len(files) + 1 == len(rows)
        assert all(
            name.endswith(".txt") and not text.startswith("\ufeff")
            for name, text in files.items()
        )
        return rows[1:], files


def test_import_sources(owner, project, monkeypatch):
    """The production parser, upload jobs, Chinese segmentation, Japanese Stanza tokenizer and index.
    Only token boundaries are needed, so avoid loading the Stanza taggers and dependency models."""
    import stanza
    from stanza.pipeline.core import DownloadMethod

    monkeypatch.setattr(parsers, "parse", REAL_PARSE)
    monkeypatch.setattr(nlp, "annotate", REAL_NLP_ANNOTATE)
    monkeypatch.setattr(nlp, "annotate_many", REAL_NLP_ANNOTATE_MANY)
    monkeypatch.setattr(
        nlp,
        "pipeline",
        lambda lang: stanza.Pipeline(
            lang,
            processors="tokenize",
            dir=nlp.resources_dir(),
            download_method=DownloadMethod.NONE,
            logging_level="WARN",
            use_gpu=False,
        ),
    )
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "混合", "language": "auto"},
    ).json()
    samples = [
        ("a.txt", "Don't   stop!\nWater, please.", "en", "text", "重名"),
        ("b.txt", "我爱北京天安门。  语言学研究", "zh", "tokens", "重名"),
        ("c.txt", "私は東京で日本語を勉強しています。", "ja", "tokens", "CON"),
        ("d.conllu", CONLLU, "en", "conllu", "甲:乙?/丙"),
        ("e.txt", "保留 原有  分词。", "zh", "text", "=公式"),
    ]
    for fname, body, lang, source, _ in samples:
        form = (
            {"segmentation": "whitespace"} if (lang, source) == ("zh", "text") else {}
        )
        job = job_of(
            owner, upload(owner, c["id"], {fname: body}, language=lang, **form)
        )
        assert job["state"] == "succeeded", job
    with transaction() as db:
        docs = db.scalars(
            select(Document)
            .where(Document.corpus_id == UUID(c["id"]))
            .order_by(Document.created_at, Document.id)
        ).all()
        for d, spec in zip(docs, samples, strict=True):
            d.title = spec[-1]
    url, body, sid = _request(owner, project, scope(c))
    assert recipe(owner, sid)["corpora"][0]["text"] == "segmented"
    rows, files = _download(owner, url, body)
    assert list(files) == [
        "0001_重名.txt",
        "0002_重名.txt",
        "0003_CON_.txt",
        "0004_甲_乙__丙.txt",
        "0005_=公式.txt",
    ]
    assert rows[-1][1] == "'=公式"
    loaded = tasks._load_documents(
        [(d.id, d.token_count) for d in docs],
        SimpleNamespace(progress=lambda *args: None),
    )
    for d, spec, (doc_id, doc), (name, _, count) in zip(
        docs, samples, loaded, rows, strict=True
    ):
        assert doc_id == str(d.id)
        source = tasks.source_of(doc)
        assert source == spec[3]
        text = files[name]
        words = antconc.words(text)
        assert words == [w for w, _, _ in antconc.document_words(doc, source)]
        assert len(words) == d.word_count == int(count)
        if source == "text":
            assert text == doc.text
        elif source == "tokens":
            assert len(words) > 1 and text.count(" ") > doc.text.count(" ")
            assert text.replace(" ", "") == doc.text.replace(" ", "")
        else:
            assert text.splitlines() == ["I ca n't swim .", "Go !"]
        _, one, one_id = _request(owner, project, {**scope(c), "document_id": doc_id})
        assert (
            recipe(owner, one_id)["corpora"][0]["text"]
            == {"text": "plain", "tokens": "segmented", "conllu": "conllu"}[source]
        )
        single, single_files = _download(owner, url, one)
        assert len(single) == 1 and list(single_files.values()) == [text]


def test_private_jobs(owner, project, member, make_user, ca):  # noqa: F811
    viewer, editor, annotator = (
        member(role) for role in ("viewer", "editor", "annotator")
    )
    url, payload, sid = _request(viewer, project, scope(ca))
    outsider = make_user("other@example.edu")
    token = bearer(viewer, project["id"])
    path = f"/api/stats/{sid}/recipe"
    assert (
        token.get(path).status_code == token.get(path + "/package").status_code == 200
    )
    error(outsider.get(path), 404, "NOT_FOUND")
    error(outsider.post(url, json=payload), 404, "NOT_FOUND")
    error(token.post(url, json=payload), 403, "FORBIDDEN")
    listing = f"/api/projects/{project['id']}/jobs?page_size=1"
    before = owner.get(listing).json()
    post = viewer.post(url, json=payload)
    assert post.status_code == 200, post.text
    job = post.json()
    assert job["kind"] == "export" and job["summary"] == "语料文本 · 语料甲 · ZIP"
    detail = f"/api/jobs/{job['id']}"
    assert viewer.get(listing).json()["total"] == before["total"] + 1
    for client in (owner, editor, annotator, token):
        page = client.get(listing).json()
        assert page["total"] == before["total"] and page["counts"] == before["counts"]
        assert page["items"][0]["id"] == before["items"][0]["id"]
        expected = (403, "FORBIDDEN") if client is token else (404, "NOT_FOUND")
        error(client.get(detail), *expected)
        error(client.post(detail + "/cancel"), *expected)
        error(client.post(detail + "/retry"), *expected)
    drain()
    assert viewer.get(detail + "/download").status_code == 200
    for client in (owner, editor, annotator, outsider):
        error(client.get(detail + "/download"), 404, "NOT_FOUND")
    error(token.get(detail + "/download"), 403, "FORBIDDEN")
    assert (
        token.get(listing + "&mine=true").json()["total"]
        == viewer.get(listing + "&mine=true").json()["total"] - 1
    )
    for client in (editor, owner, annotator):
        assert client.post(url, json=payload).status_code == 200


def test_demo_download(admin, demo_project):  # noqa: F811
    c = make_corpus(admin, demo_project, "示例", {"d.txt": "first example"})
    url, body, sid = _request(admin, demo_project, scope(c))
    guest = visitor()
    path = f"/api/stats/{sid}/recipe"
    assert (
        guest.get(path).status_code == guest.get(path + "/package").status_code == 200
    )
    error(guest.post(url, json=body), 403, "DEMO_READ_ONLY")


def test_refuse_changes(owner, project, ca):  # noqa: F811
    url, body, sid = _request(owner, project, scope(ca))
    for invalid in (
        {"extra": 1},
        {"scope": {**scope(ca), "position": {"bin": 0, "bins": 2}}},
    ):
        error(owner.post(url, json={**body, **invalid}), 422, "VALIDATION_ERROR")
    for key in ("index_version", "doc_sig"):
        error(owner.post(url, json={**body, key: "changed"}), 409, "CORPUS_CHANGED")
    job = owner.post(url, json=body).json()
    set_corpus(ca["id"], index_version="changed")
    drain()
    failed = owner.get(f"/api/jobs/{job['id']}").json()
    assert failed["state"] == "failed" and failed["error"] == {
        "code": "CORPUS_CHANGED",
        "message": "语料已更新，请关闭后重新打开复现步骤",
    }
    other = owner.post("/api/projects", json={"name": "其他"}).json()
    error(
        owner.post(f"/api/projects/{other['id']}/corpus-text", json=body),
        403,
        "CORPUS_TEXT_BUILTIN",
    )
    set_corpus(ca["id"], project_id=None)
    error(owner.post(url, json=body), 403, "CORPUS_TEXT_BUILTIN")
    assert (
        recipe(owner, sid)["reason"]
        == "内置语料不提供文本下载，无法在 AntConc 中建同样的库。"
    )


def test_missing_after_start(owner, project, ca, monkeypatch):  # noqa: F811
    url, body, _ = _request(owner, project, scope(ca))
    load = tasks._load_documents

    def partial(docs, run, **kw):
        yield from load(docs[:-1], run, **kw)

    monkeypatch.setattr(tasks, "_load_documents", partial)
    failed = job_of(owner, owner.post(url, json=body))
    assert failed["error"]["code"] == "CORPUS_CHANGED"
    assert not export_path(UUID(failed["id"]), "zip").exists()
    monkeypatch.setattr(tasks, "_load_documents", load)
    retry = job_of(owner, owner.post(f"/api/jobs/{failed['id']}/retry"))
    assert retry["state"] == "succeeded" and retry["result"]["rows"] == 2
