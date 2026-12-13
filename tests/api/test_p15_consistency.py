"""Interrupted index builds, reads while a build is queued and mutable annotation layers."""

import pytest

from engine import cwb
from services.api.storage import index_dir
from services.worker import main, tasks
from tests.api import test_kb, test_p15_layers
from tests.api.conftest import drain, upload
from tests.api.test_annotations import act, label_set, make_layer
from tests.api.test_kb import TMX_LINES
from tests.api.test_p13_antconc_api import job_of, make_corpus, run_stat, scope
from tests.api.test_p15_layers import document

parallel = test_kb.parallel
english = test_p15_layers.english


@pytest.fixture
def indexed(owner, project):
    return make_corpus(
        owner, project, "甲", {"a.txt": "one two three", "b.txt": "four five"}
    )


@pytest.mark.parametrize("first", [False, True])
def test_deleted_after_encoding(owner, project, indexed, monkeypatch, first):
    if first:
        indexed = owner.post(
            f"/api/projects/{project['id']}/corpora",
            json={"name": "乙", "language": "en"},
        ).json()
        import_only(
            owner,
            indexed,
            {"a.txt": "one two three", "b.txt": "four five"},
            monkeypatch,
        )
    url = f"/api/corpora/{indexed['id']}"
    gone = document(owner, indexed, "b")
    build = cwb.build

    def delete_after_build(*args):
        info = build(*args)
        monkeypatch.setattr(cwb, "build", build)
        assert owner.delete(f"{url}/documents/{gone}").status_code == 204
        return info

    monkeypatch.setattr(cwb, "build", delete_after_build)
    if not first:
        assert owner.post(f"{url}/reindex").status_code == 200
    run = main.claim()
    assert run.kind == "index"
    main.execute(run)
    job = owner.get(f"/api/jobs/{run.id}").json()
    assert job["state"] == "succeeded", job["error"]
    drain()
    assert owner.get(url).json()["stats"]["tokens"] == 3
    assert (
        run_stat(owner, "frequency", {"scope": scope(indexed)})["totals"]["tokens"] == 3
    )


def import_only(owner, corpus, files, monkeypatch):
    assert upload(owner, corpus["id"], files).status_code == 200
    with monkeypatch.context() as m:
        m.setenv("WORKER_KINDS", "import")
        drain()


def test_profile_failure_before_publish(owner, indexed, monkeypatch):
    import_only(owner, indexed, {"c.txt": "six seven"}, monkeypatch)

    def fail(*args):
        raise RuntimeError("profile failed")

    monkeypatch.setattr(tasks, "corpus_profile", fail)
    drain()
    body = {"scope": scope(indexed)}
    assert (
        owner.post("/api/search", json={**body, "query": "six"}).json()["counts"][
            "hits"
        ]
        == 0
    )
    assert run_stat(owner, "frequency", body)["totals"]["tokens"] == 5
    assert (
        "profile failed"
        not in owner.get(f"/api/corpora/{indexed['id']}").json()["error"]
    )


@pytest.mark.parametrize("stop", ["exception", "restart", "cancel", "first"])
def test_interrupted_publish(owner, project, indexed, monkeypatch, stop):
    corpus = indexed
    if stop == "first":
        corpus = owner.post(
            f"/api/projects/{project['id']}/corpora",
            json={"name": "乙", "language": "en"},
        ).json()
    import_only(owner, corpus, {"c.txt": "six seven"}, monkeypatch)
    publish = cwb._write_registry
    run = main.claim()
    assert run.kind == "index"

    def interrupt(root, key, home):
        publish(root, key, home)
        if root == index_dir(corpus["id"]):
            monkeypatch.setattr(cwb, "_write_registry", publish)
            if stop == "exception":
                raise RuntimeError("publication failed")
            raise SystemExit

    monkeypatch.setattr(cwb, "_write_registry", interrupt)
    if stop == "exception":
        main.execute(run)
        assert owner.get(f"/api/jobs/{run.id}").json()["state"] == "failed"
    else:
        with pytest.raises(SystemExit):
            main.execute(run)
        if stop == "cancel":
            assert (
                owner.post(f"/api/jobs/{run.id}/cancel").json()["state"] == "cancelled"
            )
        else:
            main.recover(own=True)
    drain()
    body = {"scope": scope(corpus)}
    total = run_stat(owner, "frequency", body)["totals"]["tokens"]
    assert total == (2 if stop == "first" else 5)
    hits = owner.post("/api/search", json={**body, "query": "six"}).json()["counts"][
        "hits"
    ]
    assert hits == (1 if stop == "first" else 0)


@pytest.fixture
def pending(owner, parallel, monkeypatch):
    import_only(
        owner,
        parallel,
        {"u.tmx": "\n".join(line + " 新" for line in TMX_LINES)},
        monkeypatch,
    )
    return parallel


def test_pending_terms(owner, project, pending, monkeypatch):
    monkeypatch.setenv("WORKER_KINDS", "kb_extract")
    body = {
        "source": "corpus",
        "scope": scope(pending),
        "method": "pos_pattern",
        "top": 10,
    }
    job = job_of(
        owner, owner.post(f"/api/projects/{project['id']}/kb/terms/extract", json=body)
    )
    assert job["state"] == "succeeded", job["error"]


def test_pending_search_snapshot(owner, parallel, monkeypatch):
    body = {
        "scope": scope(parallel),
        "query": "translation",
        "aligned": {"op": "+", "query": "翻译"},
    }
    first = owner.post("/api/search", json=body).json()
    assert first["counts"]["hits"] == 4
    import_only(
        owner, parallel, {"u.tmx": "another translation\t另一 翻译"}, monkeypatch
    )
    page = owner.post("/api/search", json={**body, "search_id": first["search_id"]})
    assert page.status_code == 200, page.text
    assert page.json()["items"] == first["items"]


def test_pending_translations(owner, pending, monkeypatch):
    body = {"scope": scope(pending), "query": "translation", "min_freq": 1}
    with monkeypatch.context() as m:
        m.setenv("WORKER_KINDS", "stats")
        before = run_stat(owner, "translations", body)["totals"]
    assert before["hits"] == before["scope_aligned_sentences"] == 4
    drain()
    after = run_stat(owner, "translations", body)["totals"]
    assert after["hits"] == after["scope_aligned_sentences"] == 8


@pytest.fixture
def edited_layer(owner, project, english):
    pos = make_layer(owner, project, english, "pos")
    pos["_doc"] = document(owner, english, "a")
    body = {
        "scope": scope(english),
        "query": "{pos=INTJ}",
        "layers": {"pos": pos["id"]},
    }
    assert act(owner, pos, 0, 4, "modify", label="INTJ").status_code == 200
    first = owner.post("/api/search", json=body).json()
    assert first["counts"]["hits"] == 1
    pinned = {**body, "search_id": first["search_id"]}
    assert act(owner, pos, 0, 1, "modify", label="INTJ").status_code == 200
    return body, first, pinned


def test_evicted_layer_export(owner, edited_layer):
    from services.api.search import searches

    _, _, pinned = edited_layer
    job = owner.post("/api/search/export", json={**pinned, "format": "csv"})
    searches.clear()
    finished = job_of(owner, job)
    assert finished["state"] == "failed"
    assert finished["error"]["code"] == "SEARCH_EXPIRED"


def test_edited_layer_snapshots(owner, project, edited_layer):
    body, first, pinned = edited_layer
    sample = owner.post(
        f"/api/projects/{project['id']}/samples",
        json={
            **body,
            "n": 50,
            "seed": 1,
            "layer": {
                "name": "抽样",
                "label_set_id": label_set(owner, "learner-errors")["id"],
            },
        },
    ).json()

    def export(query):
        job = job_of(
            owner, owner.post("/api/search/export", json={**query, "format": "csv"})
        )
        assert job["state"] == "succeeded", job["error"]
        return job["result"]["hits"]

    fresh = export(body)
    assert owner.post("/api/search", json=body).json()["counts"]["hits"] == 2
    assert owner.post("/api/search", json=pinned).json()["items"] == first["items"]
    assert export(pinned) == 1
    assert (sample["total"], fresh) == (2, 2)


@pytest.mark.parametrize("field", ["query", "aligned.query"])
def test_parse_error_field(owner, field):
    body = {"query": "the c+t"}
    if field == "aligned.query":
        body = {"query": "translation", "aligned": {"op": "+", **body}}
    view = owner.post("/api/search/parse", json=body).json()
    assert view["ok"] is False
    assert view["error"]["field"] == field
