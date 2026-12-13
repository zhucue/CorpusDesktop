"""Word counts and the states of an index (contracts/p15.md §7.1, §7.3): a document has its number of words as soon
as it is imported, a corpus without an index says what it waits for wherever it is used, and the upgrade queues one
build for every corpus."""

import uuid

import pytest
from sqlalchemy import select, text

from tests.api.conftest import drain, due_indexes, upload
from tests.api.test_annotations import label_set
from tests.api.test_p13_antconc_api import (
    add_job,
    error,
    make_corpus,
    scope,
    set_corpus,
    submit,
)
from tests.api.test_p15_stats_api import sql, view

TEXT = "A well-known 2019 result , really .\nFine , it works ."  # 8 words, 12 tokens
MORE = "More text ."


@pytest.fixture
def waiting(owner, project):
    """A corpus whose index was taken away, without a job."""
    c = make_corpus(owner, project, "EEB 英文", {"a.txt": TEXT})
    set_corpus(c["id"], index_version=None, status="indexing")
    return c


def job_state(job_id, state, **progress):
    from services.api.db import transaction
    from services.api.models import Job

    with transaction() as db:
        job = db.get(Job, uuid.UUID(job_id))
        job.state, job.progress = state, {"message": "建索引", **progress}


def documents(client, c):
    items = client.get(f"/api/corpora/{c['id']}/documents").json()["items"]
    return {d["title"]: d["tokens"] for d in items}


def test_words_are_counted_at_import(owner, project, monkeypatch):
    """Acceptance 14: a new document shows its words before its index is built."""
    r = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "新语料", "language": "en"},
    )
    c = r.json()
    job = upload(owner, c["id"], {"a.txt": TEXT, "b.txt": MORE}).json()["id"]
    monkeypatch.setenv("WORKER_KINDS", "import")
    drain()
    monkeypatch.delenv("WORKER_KINDS")
    assert owner.get(f"/api/jobs/{job}").json()["result"]["tokens"] == 10
    assert documents(owner, c) == {"a": 8, "b": 2}
    waits = {"state": "queued", "done": 0, "total": None, "unit": None}
    now = view(owner, c)
    assert now["index_version"] is None and now["index_progress"] == waits
    drain()
    now = view(owner, c)
    assert now["stats"]["tokens"] == 10 and now["index_progress"] is None
    assert documents(owner, c) == {"a": 8, "b": 2}


def test_a_document_not_counted_yet_shows_no_number(owner, project):
    c = make_corpus(owner, project, "旧语料", {"a.txt": TEXT, "b.txt": MORE})
    for name in ("a", "b"):
        items = owner.get(f"/api/corpora/{c['id']}/documents").json()["items"]
        [d] = [d["id"] for d in items if d["title"] == name]
        url = f"/api/corpora/{c['id']}/documents/{d}"
        assert (
            owner.patch(
                url, json={"set": {"part": name}, "base": {"part": None}}
            ).status_code
            == 200
        )
    due_indexes()
    drain()
    subcorpus = {"name": "甲", "corpus_id": c["id"], "filter": {"part": "a"}}
    r = owner.post(f"/api/projects/{project['id']}/subcorpora", json=subcorpus)
    part = f"/api/subcorpora/{r.json()['id']}"
    assert owner.get(part).json()["stats"]["tokens"] == 8
    sql("UPDATE documents SET word_count = NULL WHERE title = 'a'")
    assert documents(owner, c) == {"a": None, "b": 2}
    assert owner.get(part).json()["stats"]["tokens"] is None
    # an index build counts them
    owner.post(f"/api/corpora/{c['id']}/reindex")
    drain()
    assert documents(owner, c) == {"a": 8, "b": 2}
    assert owner.get(part).json()["stats"]["tokens"] == 8


def test_a_corpus_says_what_it_waits_for(owner, project, waiting):
    later = "，完成后可检索和计算"

    def refused(reason):
        r = owner.post("/api/search", json={"scope": scope(waiting), "query": "it"})
        message = error(r, 409, "CORPUS_NOT_READY")
        assert message == f"「EEB 英文」{reason}"

    refused("还没有索引，请重建索引")  # a cancelled build
    job = add_job("index", {"corpus_id": waiting["id"]}, None, project["id"])
    refused("等待建索引" + later)
    job_state(job, "running", done=0, total=None)
    refused("正在建索引" + later)
    job_state(job, "running", done=28, total=50, unit="篇")
    refused("正在建索引（28 / 50 篇）" + later)
    assert view(owner, waiting)["index_progress"] == {
        "state": "running",
        "done": 28,
        "total": 50,
        "unit": "篇",
    }
    # a system job is in nobody's list, nor in its counts
    listed = owner.get(f"/api/projects/{project['id']}/jobs").json()
    assert job not in {j["id"] for j in listed["items"]}
    assert listed["counts"]["running"] == 0
    job_state(job, "failed")
    set_corpus(waiting["id"], status="failed", error="磁盘已满")
    refused("建索引失败：磁盘已满")
    assert view(owner, waiting)["index_progress"] is None
    set_corpus(waiting["id"], status="importing", error=None)
    refused("正在导入" + later)


def test_every_use_of_a_corpus_without_an_index_gives_the_reason(
    owner, project, waiting
):
    add_job("index", {"corpus_id": waiting["id"]}, None)
    here, p = {"scope": scope(waiting)}, f"/api/projects/{project['id']}"
    labels = label_set(owner, "learner-errors")["id"]
    at = {**here, "query": "it"}
    item = {**at, "label": "一"}
    layer = {"name": "抽样", "label_set_id": labels}
    uses = {
        "search": owner.post("/api/search", json=at),
        "parse": owner.post("/api/search/parse", json=at),
        "export": owner.post("/api/search/export", json={**at, "format": "csv"}),
        "semantic": owner.post("/api/search/semantic", json={**here, "text": "it"}),
        "semantic index": owner.post(
            f"/api/corpora/{waiting['id']}/semantic-index", json={}
        ),
        "sample": owner.post(
            f"{p}/samples", json={"search": {"definition": at}, "n": 5, "layer": layer}
        ),
        "layer": owner.post(
            f"{p}/layers",
            json={
                "corpus_id": waiting["id"],
                "kind": "span",
                "name": "偏误",
                "label_set_id": labels,
            },
        ),
        "terms": owner.post(
            f"{p}/kb/terms/extract",
            json={"source": "corpus", "method": "pos_pattern", **here},
        ),
        "frequency": submit(owner, "frequency", here),
        "keywords": submit(
            owner, "keywords", {"target": here["scope"], "reference": here["scope"]}
        ),
        "compare": submit(owner, "compare", {"items": [item, {**item, "label": "二"}]}),
        "tidy": submit(owner, "tidy_export", {**here, "queries": ["it"]}),
    }
    for name, r in uses.items():
        assert r.status_code == 409, (name, r.text)
        message = error(r, 409, "CORPUS_NOT_READY")
        assert message == "「EEB 英文」等待建索引，完成后可检索和计算", name


def test_a_failed_first_build_and_a_failed_rebuild(owner, project, monkeypatch):
    from engine import cwb

    built = cwb.build

    def fails(*args):
        raise RuntimeError("磁盘已满")

    monkeypatch.setattr(cwb, "build", fails)
    r = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "新语料", "language": "en"},
    )
    c = r.json()
    upload(owner, c["id"], {"a.txt": TEXT})
    drain()
    at = {"scope": scope(c), "query": "it"}
    message = error(owner.post("/api/search", json=at), 409, "CORPUS_NOT_READY")
    assert message == f"「新语料」建索引失败：{view(owner, c)['error']}"
    assert documents(owner, c) == {"a": 8}  # counted at import

    monkeypatch.setattr(cwb, "build", built)
    owner.post(f"/api/corpora/{c['id']}/reindex")
    drain()
    version = view(owner, c)["index_version"]
    assert version and owner.post("/api/search", json=at).status_code == 200
    # a later rebuild that fails leaves the index of before in use
    monkeypatch.setattr(cwb, "build", fails)
    owner.post(f"/api/corpora/{c['id']}/reindex")
    drain()
    assert view(owner, c)["index_version"] == version
    assert owner.post("/api/search", json=at).status_code == 200


def test_a_build_removes_the_former_word_index(owner, project):
    """§7.4: versions before kept a second index <key>_ac next to this one."""
    from services.api.storage import corpus_key, index_dir

    c = make_corpus(owner, project, "旧索引", {"a.txt": TEXT})
    root, key = index_dir(c["id"]), corpus_key(c["id"]).lower()
    (root / f"{key}_ac" / "0123" / "data").mkdir(parents=True)
    (root / "registry" / f"{key}_ac").write_text("HOME x")
    owner.post(f"/api/corpora/{c['id']}/reindex")
    drain()
    assert {p.name for p in root.iterdir()} == {"registry", key}
    assert [p.name for p in (root / "registry").iterdir()] == [key]


def test_the_upgrade_queues_one_build_for_every_corpus(owner, project, database):
    """0017 on a database of the version before: project corpora first, system jobs, no second job for a corpus that
    has one queued; the jobs of the separate index go."""
    from alembic import command
    from alembic.config import Config

    from services.api.db import engine, session, transaction
    from services.api.models import Document, Job

    def upgrade(direction, revision):
        engine().dispose()
        direction(Config("services/api/alembic.ini"), revision)
        engine().dispose()

    built_in = make_corpus(owner, project, "内置", {"a.txt": TEXT})
    set_corpus(built_in["id"], project_id=None)
    old, queued, stopped = (
        make_corpus(owner, project, name, {"a.txt": TEXT})
        for name in ("先建", "已排队", "运行中")
    )
    r = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "空语料", "language": "en"},
    )
    empty = r.json()["id"]
    before = {
        add_job("index", {"corpus_id": queued["id"]}, owner.user_id, project["id"]),
        add_job(
            "index",
            {"corpus_id": stopped["id"]},
            owner.user_id,
            project["id"],
            "running",
        ),
    }
    try:
        # 0019 has no way back of its own (evidence cannot hold tables and figures); no excerpt exists here
        upgrade(command.downgrade, "0019")
        with transaction() as db:
            db.execute(
                text("""
                ALTER TABLE excerpts RENAME TO evidence;
                ALTER TABLE evidence DROP CONSTRAINT ck_excerpts_kind, DROP COLUMN title, DROP COLUMN content,
                    DROP COLUMN updated_at, ADD CONSTRAINT ck_evidence_kind CHECK (kind IN ('hit','stat_row','text'));
                ALTER INDEX ix_excerpts_project_id RENAME TO ix_evidence_project_id;
                ALTER INDEX uq_excerpts_example RENAME TO uq_evidence_hit;
                ALTER INDEX uq_excerpts_row RENAME TO uq_evidence_stat_row;
                UPDATE alembic_version SET version_num = '0018';
                """)
            )
        upgrade(command.downgrade, "0016")
        with transaction() as db:
            db.execute(
                text(
                    "INSERT INTO jobs (id, kind, params, state)"
                    " SELECT gen_random_uuid(), 'antconc_index',"
                    " jsonb_build_object('corpus_id', id::text), s"
                    " FROM corpora, unnest(array['queued', 'succeeded']) s"
                )
            )
            db.execute(text("UPDATE projects SET stat_profile = 'platform'"))
            db.execute(
                text(
                    "INSERT INTO jobs (id, kind, params, state) VALUES (gen_random_uuid(), 'export',"
                    " '{\"source\": \"evidence\", \"format\": \"docx\"}', 'failed')"
                )
            )
    finally:
        upgrade(command.upgrade, "head")
    with session() as db:
        # an export of the former evidence basket can be tried again (0019)
        assert [
            j.params for j in db.scalars(select(Job).where(Job.kind == "export"))
        ] == [{"source": "excerpts", "format": "docx"}]
        new = [
            j
            for j in db.scalars(
                select(Job).where(Job.state == "queued").order_by(Job.created_at)
            )
            if str(j.id) not in before
        ]
        counts = set(db.scalars(select(Document.word_count)))
        kinds = set(db.scalars(select(Job.kind)))
    assert [j.params["corpus_id"] for j in new] == [
        old["id"],
        stopped["id"],
        built_in["id"],
    ]
    assert {(j.kind, j.owner_id, j.params["tokens"]) for j in new} == {
        ("index", None, 12)
    }
    assert counts == {None} and "antconc_index" not in kinds
    for c in (old, queued, stopped, built_in):
        now = view(owner, c)
        assert (now["index_version"], now["status"]) == (None, "indexing")
        assert now["stats"]["tokens"] is None and now["stats"]["documents"] == 1
    assert view(owner, {"id": empty})["status"] == "empty"

    sql("DELETE FROM jobs WHERE state = 'running'")  # it stops with the old worker
    drain()
    for c in (old, queued, stopped, built_in):
        now = view(owner, c)
        assert now["status"] == "ready" and now["stats"]["tokens"] == 8
        assert documents(owner, c) == {"a": 8}
