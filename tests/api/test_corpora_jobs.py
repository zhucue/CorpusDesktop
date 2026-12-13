import json
from datetime import timedelta

import pytest

from tests.api.conftest import drain, due_indexes, upload

TEXT_A = "Language is a system.\nThe language of science."
TEXT_B = "Grammar rules apply.\nNo match here."


@pytest.fixture
def corpus(owner, project):
    r = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "作文", "language": "en"},
    )
    assert r.status_code == 200, r.text
    return r.json()


def test_import_index_ready(owner, project, corpus):
    r = upload(
        owner,
        corpus["id"],
        {"a.txt": TEXT_A},
        metadata=json.dumps({"year": 2001, "genre": "news"}),
    )
    assert r.status_code == 200, r.text
    job = r.json()
    assert job["kind"] == "import" and job["state"] == "queued"
    assert job["corpus_id"] == corpus["id"]
    assert owner.get(f"/api/corpora/{corpus['id']}").json()["status"] == "importing"

    upload(
        owner,
        corpus["id"],
        {"b.txt": TEXT_B},
        metadata=json.dumps({"year": 2010, "genre": "fiction"}),
    )
    drain()

    c = owner.get(f"/api/corpora/{corpus['id']}").json()
    assert c["status"] == "ready", c
    assert c["stats"] == {
        "documents": 2,
        "sentences": 4,
        "tokens": 14,
        "word_sources": {"text": 2},
    }
    assert c["index_version"]

    jobs = owner.get(f"/api/projects/{project['id']}/jobs").json()
    kinds = sorted((j["kind"], j["state"]) for j in jobs["items"])
    # the second import found an index job already queued and did not add another
    assert kinds == [
        ("import", "succeeded"),
        ("import", "succeeded"),
        ("index", "succeeded"),
    ]
    first = owner.get(f"/api/jobs/{job['id']}").json()
    assert first["result"] == {
        "documents": 1,
        "sentences": 2,
        "tokens": 8,
        "alignments": 0,
        "skipped_duplicates": 0,
        "duplicates": [],
    }
    assert first["finished_at"]

    docs = owner.get(f"/api/corpora/{corpus['id']}/documents").json()
    assert docs["total"] == 2
    a = next(d for d in docs["items"] if d["title"] == "a")
    assert (
        a["metadata"] == {"year": 2001, "genre": "news"}
        and a["sentences"] == 2
        and a["tokens"] == 8
    )
    assert (
        owner.get(f"/api/corpora/{corpus['id']}/documents", params={"q": "B"}).json()[
            "total"
        ]
        == 1
    )

    fields = owner.get(f"/api/corpora/{corpus['id']}/metadata-fields").json()
    assert fields == [
        {"field": "genre", "type": "string", "values": ["fiction", "news"]},
        {"field": "year", "type": "number", "values": [2001, 2010]},
    ]

    r = owner.patch(
        f"/api/corpora/{corpus['id']}/documents/{a['id']}",
        json={
            "title": "A 篇",
            "set": {"year": 2002, "genre": None},
            "base": {"title": a["title"], "year": 2001, "genre": "news"},
        },
    )
    assert r.json()["title"] == "A 篇" and r.json()["metadata"] == {"year": 2002}
    c = owner.get(f"/api/corpora/{corpus['id']}").json()
    # metadata changes queue an index build (contracts/p9.md §八); a manual one then conflicts
    assert c["status"] == "stale" and c["index_pending"] is True
    assert owner.post(f"/api/corpora/{corpus['id']}/reindex").status_code == 409
    due_indexes()
    drain()
    c = owner.get(f"/api/corpora/{corpus['id']}").json()
    assert c["status"] == "ready" and c["index_pending"] is False
    assert owner.post(f"/api/corpora/{corpus['id']}/reindex").json()["kind"] == "index"
    drain()

    assert (
        owner.delete(f"/api/corpora/{corpus['id']}/documents/{a['id']}").status_code
        == 204
    )
    assert owner.get(f"/api/corpora/{corpus['id']}").json()["status"] == "stale"
    assert owner.get(f"/api/corpora/{corpus['id']}/documents").json()["total"] == 1

    assert owner.delete(f"/api/corpora/{corpus['id']}").status_code == 204
    assert owner.get(f"/api/corpora/{corpus['id']}").status_code == 404


def test_upload_validation(owner, corpus, member):
    assert (
        upload(owner, corpus["id"], {"a.odt": "x"}).json()["error"]["code"]
        == "UNSUPPORTED_FORMAT"
    )
    assert (
        upload(owner, corpus["id"], {"a.txt": "x"}, metadata="[1]").status_code == 422
    )
    assert upload(member("viewer"), corpus["id"], {"a.txt": "x"}).status_code == 403
    editor = member("editor")
    assert upload(editor, corpus["id"], {"a.txt": TEXT_A}).status_code == 200


def test_failed_import_and_retry(owner, corpus):
    job = upload(owner, corpus["id"], {"bad.txt": "FAIL here"}).json()
    drain()
    failed = owner.get(f"/api/jobs/{job['id']}").json()
    assert failed["state"] == "failed"
    assert failed["error"] == {"code": "PARSE_ERROR", "message": "bad.txt 无法解析"}
    c = owner.get(f"/api/corpora/{corpus['id']}").json()
    assert c["status"] == "failed" and c["error"] == "bad.txt 无法解析"

    retry = owner.post(f"/api/jobs/{job['id']}/retry").json()
    assert (
        retry["id"] != job["id"]
        and retry["state"] == "queued"
        and retry["kind"] == "import"
    )
    assert owner.get(f"/api/corpora/{corpus['id']}").json()["status"] == "importing"
    assert (
        owner.post(f"/api/jobs/{job['id']}/retry").status_code == 409
    )  # same batch already queued
    assert (
        owner.post(f"/api/jobs/{retry['id']}/retry").status_code == 409
    )  # not failed yet


def test_import_of_a_vanished_upload_names_no_server_path(owner, corpus):
    """The uploaded files are gone before the job runs (cleaned up, restored data volume): the job and the
    corpus say so in Chinese; the server path and the Python errno text stay in the log."""
    import shutil

    from services.api.storage import upload_dir

    job = upload(owner, corpus["id"], {"a.txt": TEXT_A}).json()
    shutil.rmtree(upload_dir(job["id"]))
    drain()
    failed = owner.get(f"/api/jobs/{job['id']}").json()
    assert failed["state"] == "failed"
    assert failed["error"] == {
        "code": "FILE_MISSING",
        "message": "原上传文件已不存在，请重新上传",
    }
    c = owner.get(f"/api/corpora/{corpus['id']}").json()
    assert c["status"] == "failed" and c["error"] == "原上传文件已不存在，请重新上传"


def test_job_list_filters_before_paging(owner, corpus, member):
    """失败 / 我发起的 on the jobs page: the filter applies before paging, so total counts the matches only."""
    upload(owner, corpus["id"], {"bad.txt": "FAIL here"})
    drain()
    upload(owner, corpus["id"], {"a.txt": TEXT_A})
    drain()
    jobs = f"/api/projects/{corpus['project_id']}/jobs"
    assert owner.get(jobs).json()["total"] >= 3  # two imports and the index build
    failed = owner.get(jobs, params={"state": "failed", "page_size": 1}).json()
    assert failed["total"] == 1 and failed["items"][0]["state"] == "failed"
    editor = member("editor")
    assert editor.get(jobs, params={"mine": 1}).json()["total"] == 0
    assert owner.get(jobs, params={"mine": 1, "state": "failed"}).json()["total"] == 1
    assert owner.get(jobs, params={"state": "lost"}).status_code == 422
    # 概况 counts every job of the project whatever the view and page, so 失败 equals the 失败 view's total
    counts = owner.get(jobs, params={"mine": 1, "page_size": 1}).json()["counts"]
    assert counts["failed"] == failed["total"] == 1
    assert counts["running"] == counts["queued"] == 0
    assert counts["succeeded_today"] == owner.get(jobs, params={"state": "succeeded"}).json()["total"] >= 2


def test_job_list_unfinished_first(owner, corpus):
    """A long import stays on the first page however many short jobs follow it."""
    from services.worker.main import claim

    long = upload(owner, corpus["id"], {"a.txt": TEXT_A}).json()
    assert str(claim().id) == long["id"]
    later = upload(owner, corpus["id"], {"b.txt": "later"}).json()
    owner.post(f"/api/jobs/{later['id']}/cancel")
    jobs = f"/api/projects/{corpus['project_id']}/jobs"
    assert [j["id"] for j in owner.get(jobs).json()["items"]] == [long["id"], later["id"]]


def test_system_failure_messages():
    """Other OS-level errors map the same way; any other exception is left to its own message."""
    import errno

    from services.worker.errors import system_failure

    assert system_failure(FileNotFoundError(2, "No such file", "/data/x"), "export") == (
        "FILE_MISSING",
        "所需文件已不存在，请重试",
    )
    assert system_failure(OSError(errno.ENOSPC, "No space left", "/data/x"))[0] == "DISK_FULL"
    assert "/data" not in system_failure(PermissionError(13, "denied", "/data/x"))[1]
    assert system_failure(ValueError("命中超过 10000，请缩小范围或加条件")) is None


def test_cancel_queued_and_finished(owner, corpus, member):
    job = upload(owner, corpus["id"], {"a.txt": TEXT_A}).json()
    assert member("viewer").post(f"/api/jobs/{job['id']}/cancel").status_code == 403
    r = owner.post(f"/api/jobs/{job['id']}/cancel").json()
    assert r["state"] == "cancelled" and r["finished_at"]
    assert owner.get(f"/api/corpora/{corpus['id']}").json()["status"] == "empty"
    drain()
    assert owner.get(f"/api/corpora/{corpus['id']}/documents").json()["total"] == 0
    assert owner.post(f"/api/jobs/{job['id']}/cancel").status_code == 409


def test_cancel_running_import_rolls_back(owner, corpus):
    from services.worker.main import claim, execute

    job = upload(owner, corpus["id"], {"a.txt": TEXT_A}).json()
    run = claim()
    assert str(run.id) == job["id"]
    assert owner.get(f"/api/jobs/{job['id']}").json()["state"] == "running"
    assert owner.post(f"/api/jobs/{job['id']}/cancel").json()["state"] == "cancelled"
    execute(run)
    assert owner.get(f"/api/jobs/{job['id']}").json()["state"] == "cancelled"
    assert owner.get(f"/api/corpora/{corpus['id']}/documents").json()["total"] == 0
    assert owner.get(f"/api/corpora/{corpus['id']}").json()["status"] == "empty"
    drain()  # nothing else was queued
    assert owner.get(f"/api/projects/{corpus['project_id']}/jobs").json()["total"] == 1


def _set_running(job_id, heartbeat_ago, started_ago, worker_id=None):
    """Backdate a running job: heartbeat/started ages as timedelta, heartbeat None = no heartbeat.
    worker_id: reassign the job to another worker."""
    from sqlalchemy import func, update

    from services.api.db import transaction
    from services.api.models import Job

    values = {
        "heartbeat_at": None if heartbeat_ago is None else func.now() - heartbeat_ago,
        "started_at": func.now() - started_ago,
    }
    if worker_id:
        values["worker_id"] = worker_id
    with transaction() as db:
        db.execute(update(Job).where(Job.id == job_id).values(**values))


def test_worker_restart_fails_stale_running_jobs(owner, corpus):
    from services.worker.main import claim, recover

    job = upload(owner, corpus["id"], {"a.txt": TEXT_A}).json()
    claim()
    recover()  # fresh heartbeat: another worker is still on it
    assert owner.get(f"/api/jobs/{job['id']}").json()["state"] == "running"
    _set_running(job["id"], timedelta(minutes=11), timedelta(minutes=30))
    recover()
    j = owner.get(f"/api/jobs/{job['id']}").json()
    assert j["state"] == "failed" and j["error"]["code"] == "WORKER_RESTARTED"
    assert owner.get(f"/api/corpora/{corpus['id']}").json()["status"] == "failed"


def test_worker_startup_fails_own_running_jobs(owner, project):
    """A restarted container reuses its hostname: its old running jobs are dead despite a fresh heartbeat."""
    from services.worker.main import claim, recover

    jobs = []
    for name in ("own", "other"):
        r = owner.post(
            f"/api/projects/{project['id']}/corpora",
            json={"name": name, "language": "en"},
        )
        assert r.status_code == 200, r.text
        jobs.append(
            (r.json()["id"], upload(owner, r.json()["id"], {"a.txt": TEXT_A}).json())
        )
    claim()
    claim()
    _set_running(
        jobs[1][1]["id"], timedelta(minutes=1), timedelta(minutes=5), "other-worker"
    )
    recover()  # periodic reaper: fresh heartbeats are kept
    states = [owner.get(f"/api/jobs/{j['id']}").json()["state"] for _, j in jobs]
    assert states == ["running", "running"]
    recover(own=True)
    own = owner.get(f"/api/jobs/{jobs[0][1]['id']}").json()
    assert own["state"] == "failed" and own["error"]["code"] == "WORKER_RESTARTED"
    assert owner.get(f"/api/corpora/{jobs[0][0]}").json()["status"] == "failed"
    assert owner.get(f"/api/jobs/{jobs[1][1]['id']}").json()["state"] == "running"


def test_recover_legacy_jobs_without_heartbeat(owner, project):
    from services.worker.main import claim, recover

    jobs = []
    for _ in range(3):
        r = owner.post(
            f"/api/projects/{project['id']}/corpora",
            json={"name": f"c{len(jobs)}", "language": "en"},
        )
        assert r.status_code == 200, r.text
        jobs.append(upload(owner, r.json()["id"], {"a.txt": TEXT_A}).json())
    for _ in jobs:
        claim()
    _set_running(jobs[0]["id"], None, timedelta(hours=25))  # legacy, old: failed
    _set_running(jobs[1]["id"], None, timedelta(hours=2))  # legacy, recent: kept
    _set_running(
        jobs[2]["id"], timedelta(minutes=9), timedelta(hours=30)
    )  # fresh: kept
    recover()
    states = [owner.get(f"/api/jobs/{j['id']}").json()["state"] for j in jobs]
    assert states == ["failed", "running", "running"]


def test_claim_filters_kinds(owner, corpus, monkeypatch):
    from services.worker.main import claim

    job = upload(owner, corpus["id"], {"a.txt": TEXT_A}).json()
    assert claim(["stats", "export"]) is None
    monkeypatch.setenv("WORKER_HEAVY", "0")
    assert claim() is None
    monkeypatch.setenv("WORKER_HEAVY", "1")
    monkeypatch.setenv("WORKER_KINDS", "stats, import")
    run = claim()
    assert str(run.id) == job["id"] and run.kind == "import"
    j = owner.get(f"/api/jobs/{job['id']}").json()
    assert j["state"] == "running"


def test_subcorpora(owner, project, corpus, member):
    upload(
        owner,
        corpus["id"],
        {"a.txt": TEXT_A},
        metadata=json.dumps({"year": 2001, "genre": "news"}),
    )
    upload(
        owner,
        corpus["id"],
        {"b.txt": TEXT_B},
        metadata=json.dumps({"year": 2010, "genre": "fiction"}),
    )
    drain()
    pid = project["id"]
    body = {
        "name": "新闻 2000-2005",
        "corpus_id": corpus["id"],
        "filter": {"year": {"gte": 2000, "lte": 2005}},
    }
    assert (
        member("annotator")
        .post(f"/api/projects/{pid}/subcorpora", json=body)
        .status_code
        == 403
    )
    sub = owner.post(f"/api/projects/{pid}/subcorpora", json=body).json()
    assert sub["stats"] == {"documents": 1, "sentences": 2, "tokens": 8}
    assert sub["filter"] == {"year": {"gte": 2000, "lte": 2005}}

    lst = owner.post(
        f"/api/projects/{pid}/subcorpora",
        json={**body, "filter": {"genre": ["news", "fiction"]}},
    ).json()
    assert lst["stats"]["documents"] == 2
    impact = owner.get(f"/api/corpora/{corpus['id']}/delete-impact").json()
    assert impact["subcorpora"] == 2
    one = owner.post(
        f"/api/projects/{pid}/subcorpora", json={**body, "filter": {"genre": "fiction"}}
    ).json()
    assert one["stats"] == {"documents": 1, "sentences": 2, "tokens": 6}

    for bad in (
        {"author": "x"},
        {"genre": {"gte": "a"}},
        {"year": "2001"},
        {"year": []},
    ):
        r = owner.post(f"/api/projects/{pid}/subcorpora", json={**body, "filter": bad})
        assert r.status_code == 422, bad
        assert r.json()["error"]["code"] == "INVALID_FILTER"

    listing = member("viewer").get(f"/api/projects/{pid}/subcorpora").json()
    assert listing["total"] == 3
    assert owner.get(f"/api/subcorpora/{sub['id']}").json()["stats"]["documents"] == 1
    assert owner.delete(f"/api/subcorpora/{sub['id']}").status_code == 204
    assert owner.get(f"/api/subcorpora/{sub['id']}").status_code == 404


def test_subcorpus_rejects_other_project_corpus(owner, make_user, corpus):
    other = make_user("x@example.edu")
    other_project = other.post("/api/projects", json={"name": "别人的"}).json()
    r = other.post(
        f"/api/projects/{other_project['id']}/subcorpora",
        json={"name": "x", "corpus_id": corpus["id"], "filter": {}},
    )
    assert r.status_code == 404


def test_builtin_jobs_for_admins(owner, project, corpus, make_user):
    admin = make_user("admin@example.edu", admin=True)
    builtin = admin.post("/api/corpora", json={"name": "Tatoeba", "language": "en"})
    files = {f"{n}.txt": TEXT_A for n in "abcd"}
    job = upload(admin, builtin.json()["id"], files).json()
    assert job["owner_email"] == "admin@example.edu"
    assert job["summary"] == "Tatoeba：a.txt、b.txt、c.txt 等 4 个文件"
    upload(owner, corpus["id"], {"x.txt": TEXT_B})  # project job: not listed

    r = admin.get("/api/jobs", params={"builtin": 1})
    assert r.status_code == 200, r.text
    assert r.json()["total"] == 1 and r.json()["items"][0]["id"] == job["id"]
    assert admin.get("/api/jobs").status_code == 422
    assert owner.get("/api/jobs", params={"builtin": 1}).status_code == 403
    assert owner.get(f"/api/jobs/{job['id']}").status_code == 404


CSV = (
    "record_key,headline,abstract,pub_date\r\n"
    'k1,"States, Fixes",Climate series.,2026-01-02\r\n'
    "k2,Heat,,2025-07-01\r\n"
)


def _params(job_id):
    from services.api.db import transaction
    from services.api.models import Job

    with transaction() as db:
        return db.get(Job, job_id).params


def test_table_preview(owner):
    def preview(name, body):
        return owner.post(
            "/api/imports/preview", files={"file": (name, body, "text/csv")}
        )

    r = preview("nyt.csv", (chr(0xFEFF) + CSV).encode())
    assert r.status_code == 200, r.text
    assert r.json() == {
        "columns": ["record_key", "headline", "abstract", "pub_date"],
        "rows": [
            ["k1", "States, Fixes", "Climate series.", "2026-01-02"],
            ["k2", "Heat", "", "2025-07-01"],
        ],
        "defaults": {
            "text": ["abstract"],
            "title": "headline",
            "language": None,
            "metadata": None,
        },
    }
    assert preview("a.txt", b"x").json()["error"]["code"] == "UNSUPPORTED_FORMAT"
    assert preview("e.csv", b"").json()["error"]["code"] == "PARSE_ERROR"


def test_table_mapping_import_and_retry(owner, corpus):
    mapping = {"text": ["headline", "abstract"], "title": "record_key"}
    job = upload(owner, corpus["id"], {"nyt.csv": CSV}, mapping=json.dumps(mapping))
    assert job.status_code == 200, job.text
    drain()
    assert owner.get(f"/api/jobs/{job.json()['id']}").json()["state"] == "succeeded"
    docs = owner.get(f"/api/corpora/{corpus['id']}/documents").json()["items"]
    assert all(d["metadata"].keys() == {"pub_date"} for d in docs)
    assert sorted((d["title"], d["metadata"]["pub_date"]) for d in docs) == [
        ("k1", "2026-01-02"),
        ("k2", "2025-07-01"),
    ]

    # a column missing from the file: PARSE_ERROR naming the file; retry keeps the mapping
    bad = {"text": ["body"]}
    job = upload(owner, corpus["id"], {"x.csv": CSV}, mapping=json.dumps(bad)).json()
    assert _params(job["id"])["mapping"]["text"] == ["body"]
    drain()
    failed = owner.get(f"/api/jobs/{job['id']}").json()
    assert failed["error"] == {"code": "PARSE_ERROR", "message": "x.csv 缺少列：body"}
    retry = owner.post(f"/api/jobs/{job['id']}/retry").json()
    assert _params(retry["id"])["mapping"] == _params(job["id"])["mapping"]
    drain()  # fails again; the corpus page retries its latest failed import
    c = owner.get(f"/api/corpora/{corpus['id']}").json()
    # the corpus already had an index: it stays searchable and shows the error
    assert c["status"] == "ready" and c["error"] == "x.csv 缺少列：body"
    again = owner.post(f"/api/corpora/{corpus['id']}/retry")
    assert again.status_code == 200, again.text
    assert _params(again.json()["id"])["files"] == ["x.csv"]
    assert owner.post(f"/api/corpora/{corpus['id']}/retry").status_code == 409

    for invalid in ('{"text": []}', '{"text": ["a", "b", "c"]}', "[1]", "x"):
        r = upload(owner, corpus["id"], {"y.csv": CSV}, mapping=invalid)
        assert r.json()["error"]["code"] == "INVALID_MAPPING", invalid
