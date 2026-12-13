"""P19 document and term tables, including the filters shared with saved scopes."""

import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from queue import Queue
from uuid import UUID

import pytest
from sqlalchemy import func, select

from engine.methods import filter_text
from tests.api.conftest import drain, due_indexes
from tests.api.test_p13_antconc_api import make_corpus, run_stat
from tests.api.test_stats_evidence import bearer_client

API = json.loads(
    (Path(__file__).parents[1] / "fixtures/p19/api.json").read_text("utf8")
)


def ok(response):
    assert response.status_code == 200, response.text
    return response.json()


@pytest.fixture
def docs(owner, project):
    corpus = make_corpus(
        owner,
        project,
        "报道",
        {
            "news10.txt": "Two words 1998 .",
            "News2.txt": "Three more words !",
            "letter.txt": "Dear you .",
        },
    )
    url = f"/api/corpora/{corpus['id']}/documents"
    ids = {x["title"]: x["id"] for x in ok(owner.get(url))["items"]}
    return url, [ids["letter"], ids["News2"], ids["news10"]]


def test_paste_during_index_writeback(owner, docs):
    """Hold the first row until the writer is waiting on it, then finish the paste."""
    from services.api.corpora import DocumentBatch, batch_documents
    from services.api.db import session, transaction
    from services.api.models import Corpus, Document, User
    from services.worker.tasks import _update_word_counts

    url, ids = docs
    cid = UUID(url.split("/")[3])
    low, high = sorted(map(UUID, ids))[:2]
    pid = Queue()

    def writeback():
        with transaction() as db:
            pid.put(db.scalar(select(func.pg_backend_pid())))
            # Index order can be the reverse of UUID order.
            _update_word_counts(db, {str(high): 42, str(low): 21})

    with ThreadPoolExecutor(max_workers=1) as pool, session() as db:
        db.get(Corpus, cid, with_for_update=True)
        db.get(Document, low, with_for_update=True)
        writer = pool.submit(writeback)
        blocked = pid.get(timeout=5)
        deadline = time.monotonic() + 5
        while not db.scalar(select(func.pg_blocking_pids(blocked))):
            assert time.monotonic() < deadline, "index writer did not wait on the paste"
            time.sleep(0.01)
        body = DocumentBatch(field="year", values=[(high, 2000), (low, 1999)])
        batch_documents(cid, body, db.get(User, UUID(owner.user_id)), db)
        writer.result(timeout=5)

    with session() as db:
        for doc_id, year, count in [(low, 1999, 21), (high, 2000, 42)]:
            doc = db.get(Document, doc_id)
            assert (doc.meta["year"], doc.word_count) == (year, count)


def test_metadata_order_after_import_and_edits(owner, project):
    corpus = make_corpus(
        owner,
        project,
        "列顺序",
        {
            "texts.csv": "year,text,genre,author\n,Hello world.,news,A\n2000,More words.,essay,B"
        },
    )
    root = f"/api/corpora/{corpus['id']}"
    url = root + "/documents"

    def columns():
        return [f["field"] for f in ok(owner.get(root + "/metadata-fields"))]

    assert columns() == ["year", "genre", "author"]
    doc = ok(owner.get(url))["items"][0]["id"]
    ok(owner.patch(url, json={"field": "batch", "filter": {}, "value": 1}))
    ok(owner.patch(f"{url}/{doc}", json={"set": {"area": "A"}, "base": {"area": None}}))
    due_indexes()
    drain()
    assert columns() == ["year", "genre", "author", "batch", "area"]


def test_filter_text():
    for example in API["filters"]:
        assert filter_text(example["filter"]) == example["text"]


def test_table_and_scope(owner, project, docs):
    from services.api.db import transaction
    from services.api.models import Document

    url, (a, b, c) = docs
    assert ok(owner.get(url))["words"] == 7
    assert ok(
        owner.patch(url, json={"field": "year", "values": [[b, "1998"], [c, 2001]]})
    ) == {"updated": 2, "overwrites": 0}
    batch = {"field": "genre", "value": "新闻", "q": "NEWS", "filter": {}}
    assert ok(owner.patch(url, json={**batch, "dry_run": True})) == {
        "updated": 2,
        "overwrites": 0,
    }
    assert ok(owner.get(f"{url}/{b}"))["metadata"] == {"year": 1998}
    assert ok(owner.patch(url, json=batch)) == {"updated": 2, "overwrites": 0}
    assert ok(owner.patch(url, json={**batch, "value": "小说", "dry_run": True})) == {
        "updated": 2,
        "overwrites": 2,
    }

    def page(f, sort="title"):
        return ok(owner.get(url, params={"filter": json.dumps(f), "sort": sort}))

    assert [x["id"] for x in page({"genre": {"contains": "新"}})["items"]] == [b, c]
    assert [
        x["id"] for x in page({"genre": ["新闻", None]}, "-meta:year")["items"]
    ] == [c, b, a]
    assert [x["id"] for x in page({"year": [None]})["items"]] == [a]
    assert page({}, "-tokens")["items"][0]["id"] == b
    f = API["filters"][0]["filter"]
    table = page(f)
    body = {"corpus_id": url.split("/")[3], "filter": f, "name": "新闻"}
    subs = f"/api/projects/{project['id']}/subcorpora"
    sub = ok(owner.post(subs, json=body))
    stats = run_stat(owner, "frequency", {"scope": {"subcorpus_id": sub["id"]}})
    assert table["total"] == sub["stats"]["documents"] == 1
    assert table["words"] == sub["stats"]["tokens"] == stats["totals"]["tokens"] == 3
    for bad in ({"year": [None]}, {"genre": {"contains": "新"}}):
        assert owner.post(subs, json={**body, "filter": bad}).status_code == 422
    with transaction() as db:
        db.get(Document, UUID(a)).word_count = None
    assert page({})["words"] is None and page(f)["words"] == 3
    for args in (
        {"filter": "["},
        {"sort": "meta:missing"},
        {"filter": '{"year":{"gte":"abc"}}'},
    ):
        assert owner.get(url, params=args).status_code == 422


def test_overview_while_rebuild_pending(owner, project, docs):
    from services.api.db import transaction
    from services.api.models import Job

    url, (a, b, c) = docs
    cid = url.split("/")[3]
    ok(
        owner.patch(
            url, json={"field": "year", "values": [[a, 1990], [b, 1995], [c, 2001]]}
        )
    )
    due_indexes()
    drain()
    sub = ok(
        owner.post(
            f"/api/projects/{project['id']}/subcorpora",
            json={
                "corpus_id": cid,
                "name": "九十年代",
                "filter": {"year": {"gte": 1990, "lte": 1999}},
            },
        )
    )
    definition = {"scope": {"subcorpus_id": sub["id"]}, "query": "words"}

    def submit(by="document"):
        body = {"origin": "overview", "by": by, "search": {"definition": definition}}
        return ok(owner.post("/api/stats/distribution", json=body))["id"]

    def check_totals(job_id, hits, words):
        page = ok(owner.post("/api/search", json=definition))
        drain()
        job = ok(owner.get("/api/jobs/" + job_id))
        totals = ok(owner.get("/api/stats/" + job["result"]["stat_id"]))["totals"]
        assert totals["hits"] == page["counts"]["hits"] == hits
        assert totals["tokens"] == words

    first = submit()
    check_totals(first, 1, 5)
    assert submit() == first
    running = submit("position")
    with transaction() as db:
        db.get(Job, UUID(running)).state = "running"
    assert submit("position") == running
    ok(owner.patch(f"{url}/{c}", json={"set": {"year": 1998}, "base": {"year": 2001}}))
    assert submit("position") != running
    fresh = submit()
    assert first != fresh != submit()
    check_totals(fresh, 2, 7)
    assert ok(owner.get("/api/corpora/" + cid))["status"] == "stale"


def test_saved_filter_after_type_change(owner, project, docs):
    url, (a, _, _) = docs
    item = f"{url}/{a}"
    ok(owner.patch(item, json={"set": {"year": "未知"}, "base": {"year": None}}))
    subs = f"/api/projects/{project['id']}/subcorpora"
    body = {
        "corpus_id": url.split("/")[3],
        "name": "未注明年份",
        "filter": {"year": ["未知"]},
    }
    saved = ok(owner.post(subs, json=body))
    assert saved["stats"]["documents"] == 1
    ok(owner.patch(item, json={"set": {"year": 1998}, "base": {"year": "未知"}}))
    assert ok(owner.get(subs))["items"][0]["stats"]["documents"] == 0
    stale = owner.post(
        "/api/search", json={"scope": {"subcorpus_id": saved["id"]}, "query": "you"}
    )
    assert stale.status_code == 409
    body.update(name="九十年代", filter={"year": {"gte": 1990, "lte": 1999}})
    assert ok(owner.post(subs, json=body))["stats"]["tokens"] == 2


def test_batch_validation(owner, docs):
    url, (a, b, _) = docs
    body = {"field": "year", "value": 2020, "document_ids": [a]}
    for invalid in (
        {"value": True},
        {"document_ids": [a] * 5001},
        {"filter": {}},
        {"field": "idx"},
        {"field": "year", "value": "a" * 1001},
    ):
        assert owner.patch(url, json={**body, **invalid}).status_code == 422
    assert (
        owner.patch(
            url, json={**body, "document_ids": [b, str(UUID(int=0))]}
        ).status_code
        == 404
    )
    assert ok(owner.get(f"{url}/{a}"))["metadata"] == {}
    assert ok(owner.get(f"{url}/{b}"))["metadata"] == {}


def test_document_edits(owner, member, docs):
    from services.api.db import session
    from services.api.models import Job

    url, (a, b, c) = docs
    item = f"{url}/{a}"
    root = url.removesuffix("/documents")
    editor = member("editor")
    title = ok(owner.patch(item, json={"title": "报道", "base": {"title": "letter"}}))
    assert ok(owner.get(root))["status"] == "ready"
    assert owner.patch(item, json={"metadata": {"bad": 1}}).status_code == 422
    assert owner.patch(item, json={"set": {"year": 1998}}).status_code == 422
    for key in ["index", "Idx", "Unnamed: 0", "__index_level_0__"]:
        assert (
            owner.patch(item, json={"set": {key: 1}, "base": {key: None}}).status_code
            == 422
        )

    def put(key, value, base):
        return owner.patch(item, json={"set": {key: value}, "base": {key: base}})

    assert ok(put("year", "1998", None))["metadata"] == {"year": 1998}
    merged = ok(
        editor.patch(item, json={"set": {"code": "007"}, "base": {"code": None}})
    )
    assert merged["title"] == title["title"] and merged["metadata"] == {
        "year": 1998,
        "code": "007",
    }
    conflict = put("year", 2000, None)
    assert conflict.status_code == 409
    assert conflict.json()["error"] == {
        **API["EDIT_CONFLICT"]["response"]["error"],
        "details": {"current": merged},
    }
    assert put("year", "约1990", 1998).json()["error"]["code"] == "FIELD_TYPE"
    assert put("code", "x" * 1001, "007").status_code == 422
    bad = owner.patch(url, json={"field": "year", "values": [[b, 1996], [c, "约1990"]]})
    assert bad.status_code == 422
    assert bad.json()["error"] == {
        **API["FIELD_TYPE"]["response"]["error"],
        "details": {"document_ids": [c]},
    }
    assert "year" not in ok(owner.get(f"{url}/{b}"))["metadata"]
    assert ok(put("code", "12", "007"))["metadata"]["code"] == 12
    fields = ok(owner.get(root + "/metadata-fields"))
    assert next(x for x in fields if x["field"] == "code")["type"] == "number"
    assert "code" not in ok(put("code", None, 12))["metadata"]

    def queued():
        with session() as db:
            return (
                db.scalars(
                    select(Job).where(Job.kind == "index", Job.state == "queued")
                )
                .one()
                .params
            )

    start = queued()["not_before"]
    for v in range(1999, 2009):
        ok(put("year", v, v - 1))
    assert start < queued()["not_before"] <= time.time() + 11
    assert queued()["not_before"] > time.time() + 8
    assert ok(
        owner.post(
            "/api/search",
            json={"scope": {"corpus_id": url.split("/")[3]}, "query": "words"},
        )
    )["items"]
    from services.worker.main import run_once

    assert run_once() is False
    due = queued()["not_before"]
    time.sleep(max(0, due - time.time() + 0.1))
    assert run_once() is True
    assert run_once() is False
    assert ok(owner.get(root))["status"] == "ready"
    ok(put("year", 2009, 2008))
    assert queued()["not_before"] > time.time()
    assert owner.delete(item).status_code == 204
    assert not queued().get("not_before")


def test_terms(owner, project, member):
    url = f"/api/projects/{project['id']}/kb/terms"
    author = member("annotator")
    a = ok(owner.post(url, json=API["createTerm"]["request"]))
    b = ok(
        author.post(
            url, json={"term": "river", "domain": "水利", "definition": "A river"}
        )
    )
    path = "/api/kb/terms/" + a["id"]
    body = API["editTerm"]["request"]
    saved = ok(author.patch(path, json=body))
    conflict = owner.patch(path, json=body)
    assert conflict.status_code == 409 and conflict.json()["error"]["details"] == {
        "current": saved
    }
    assert (
        ok(
            owner.patch(
                path, json={"definition": "Water", "base": {"definition": None}}
            )
        )["domain"]
        == "环境"
    )
    assert owner.patch(path, json={"status": "confirmed"}).status_code == 422
    ids = {"term_ids": [a["id"], b["id"]]}
    assert ok(author.patch(url, json={**ids, "set": {"status": "confirmed"}})) == {
        "updated": 2
    }
    assert ok(owner.patch(url, json={**ids, "set": {"status": "confirmed"}})) == {
        "updated": 0
    }
    assert ok(owner.get(path))["confirmed_by"] == author.user_id

    def listed(f, **kw):
        return ok(owner.get(url, params={"filter": json.dumps(f), **kw}))

    assert owner.get(url, params={"filter": '{"status":null}'}).status_code == 422
    rows = listed({"status": ["draft"], "language": ["en"]})
    assert rows["counts"] == {"draft": 0, "confirmed": 2} and rows["total"] == 0
    assert set(rows["domains"]) == {"水利", "环境"}
    assert (
        listed({"translation_language": ["zh"], "definition": {"contains": "WATER"}})[
            "total"
        ]
        == 1
    )
    assert listed({"translation_language": [None]})["items"][0]["id"] == b["id"]
    assert listed({}, q="水危机", sort="term")["total"] == 1
    assert listed({}, q="zh")["total"] == 0
    old = saved["translations"]
    ok(
        owner.patch(
            path,
            json={
                "base": {"translations": old},
                "translations": [*old, {"language": "fr", "text": "eau"}],
            },
        )
    )
    assert listed({"translation_language": ["fr", "zh"]}, q="EAU")["total"] == 1
    assert ok(
        owner.patch(url, json={"filter": {"domain": ["环境"]}, "set": {"domain": None}})
    ) == {"updated": 1}
    assert listed({}, sort="-domain")["items"][-1]["domain"] is None
    denied = author.post(url + "/delete", json=ids)
    assert (
        denied.status_code == 403
        and denied.json()["error"]["message"] == "其中 1 条是别人建的，不能删除"
    )
    assert listed({})["total"] == 2
    assert ok(owner.post(url + "/delete", json=ids)) == {"deleted": 2}


def test_empty_term_fields(owner, project):
    url = f"/api/projects/{project['id']}/kb/terms"
    blank = {"domain": "", "definition": ""}
    a = ok(owner.post(url, json={"term": "water", **blank}))
    assert a["domain"] is a["definition"] is None
    ok(owner.post(url, json={"term": "river"}))
    ok(owner.post(url, json={"term": "dam", "domain": "水利", "definition": "坝"}))
    path = "/api/kb/terms/" + a["id"]
    saved = ok(
        owner.patch(path, json={"base": blank, "domain": "资源", "definition": "水"})
    )
    assert saved["domain"] == "资源" and saved["definition"] == "水"
    cleared = ok(
        owner.patch(
            path, json={**blank, "base": {"domain": "资源", "definition": "水"}}
        )
    )
    assert cleared["domain"] is cleared["definition"] is None
    for field in blank:
        params = {"filter": json.dumps({field: [None]})}
        assert {t["term"] for t in ok(owner.get(url, params=params))["items"]} == {
            "water",
            "river",
        }
    for sort in ("domain", "-domain"):
        rows = ok(owner.get(url, params={"sort": sort}))
        assert [t["domain"] for t in rows["items"]] == ["水利", None, None]
        assert rows["domains"] == ["水利"]
    batch = {"filter": {"domain": [None]}, "set": {"domain": "资源"}}
    assert ok(owner.patch(url, json=batch)) == {"updated": 2}
    clear = {"filter": {"domain": ["资源", None]}, "set": {"domain": ""}}
    assert ok(owner.patch(url, json=clear)) == {"updated": 2}
    assert ok(owner.patch(url, json=clear)) == {"updated": 0}
    assert ok(owner.get(path))["domain"] is None


def test_batch_permissions(owner, project, member, docs):
    url, ids = docs
    terms = f"/api/projects/{project['id']}/kb/terms"
    token = ok(owner.post("/api/auth/agent-token", json={"project_id": project["id"]}))[
        "token"
    ]
    for denied in (bearer_client(token), member("viewer")):
        assert (
            denied.patch(
                url, json={"document_ids": ids, "field": "year", "value": 2001}
            ).status_code
            == 403
        )
        assert (
            denied.patch(
                terms, json={"filter": {}, "set": {"status": "confirmed"}}
            ).status_code
            == 403
        )
        assert denied.post(terms + "/delete", json={"filter": {}}).status_code == 403


def test_term_wording():
    root = Path(__file__).parents[2]
    for directory, pattern in (
        ("services/api", "*.py"),
        ("services/worker", "*.py"),
        ("services/agent/src", "*.ts"),
    ):
        for path in (root / directory).rglob(pattern):
            content = path.read_text("utf8")
            for phrase in ("草稿术语", "术语草稿", "条草稿"):
                assert phrase not in content, (path, phrase)
