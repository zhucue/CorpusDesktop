"""P16: cross-page results, counted searches and private job administration."""

from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from tests.api.conftest import drain, upload
from tests.api.test_stats_evidence import bearer_client, corpus, run_stat  # noqa: F401


def agent(owner, project):
    return bearer_client(
        owner.post("/api/auth/agent-token", json={"project_id": project["id"]}).json()[
            "token"
        ]
    )


def test_saved_results(owner, project, corpus, member):  # noqa: F811
    from services.api.db import transaction
    from services.api.models import StatResult

    root = f"/api/projects/{project['id']}"
    scope = {"corpus_id": corpus["id"]}
    viewer = member("viewer")
    editor = member("editor")
    proxy = agent(owner, project)
    body = {"scope": scope, "min_range": 2}
    assert (
        owner.post("/api/stats/frequency", json={**body, "origin": "agent"}).status_code
        == 422
    )
    sid = run_stat(owner, "frequency", {**body, "origin": "search"})
    url = "/api/stats/" + sid
    assert viewer.patch(url, json={"name": "test"}).status_code == 403
    assert viewer.delete(url).status_code == 403
    assert viewer.get(url).json()["actions"] == []
    for name in ["  ", "a" * 201]:
        assert owner.patch(url, json={"name": name}).status_code == 422
    result = editor.patch(url, json={"name": "  跨篇词  "}).json()
    assert result["name"] == "跨篇词" and result["saved_by"] == editor.user_id
    assert result["summary"] == "2 个词" and result["created_by_name"] == "owner"
    assert result["origin"] == "search" and "origin" not in result["params"]
    assert result["actions"] == ["save", "delete"]
    assert owner.get(root + "/stats?mine=1&saved=1&method=frequency").json() == {
        "items": [result],
        "total": 1,
    }
    assert owner.get(root + "/stats?method=keywords").json()["total"] == 0
    assert editor.get(root + "/stats?mine=1").json()["total"] == 0
    assert (
        owner.patch(url, json={"name": "词表"}).json()["saved_at"] == result["saved_at"]
    )
    own = run_stat(viewer, "frequency", body)
    assert (
        viewer.patch("/api/stats/" + own, json={"name": "词表"}).json()["origin"]
        == "stats"
    )
    aid = run_stat(proxy, "frequency", {**body, "origin": "search"})
    assert (
        proxy.patch("/api/stats/" + aid, json={"name": "助手词表"}).json()["origin"]
        == "agent"
    )
    assert proxy.delete("/api/stats/" + aid).status_code == 403
    assert viewer.get(root + "/stats?mine=1").json()["total"] == 1
    rows = owner.get(root + "/saved?kind=stat").json()["items"]
    assert [r["id"] for r in rows] == [aid, own, sid]
    assert all(r["summary"] == result["summary"] for r in rows)
    with transaction() as db:
        old = db.get(StatResult, UUID(sid))
        old.params = {}
        old.origin = None
    stale = owner.get(url).json()
    assert (
        stale["outdated"] and stale["actions"] == ["delete"] and stale["origin"] is None
    )
    assert owner.patch(url, json={"name": "旧"}).status_code == 409
    assert owner.delete(url).status_code == 204
    assert owner.get(root + "/saved").json()["total"] == 2


def test_saved_searches(owner, project, corpus, member):  # noqa: F811
    from services.api.db import session
    from services.api.models import SavedQuery

    root = f"/api/projects/{project['id']}"
    body = {"scope": {"corpus_id": corpus["id"]}, "query": "language"}
    page = owner.post("/api/search", json=body).json()
    new = {
        "name": "用法",
        "definition": page["definition"],
        "sort": "random",
        "seed": 7,
    }
    raw = owner.post(root + "/queries", json=new).json()
    assert raw["summary"] == "未计数" and raw["index_version"] is None
    saved = owner.post(
        root + "/queries", json={**new, "search_id": page["search_id"]}
    ).json()
    assert saved["summary"] == "3 次 · 2 篇" and saved["seed"] == 7
    with session() as db:
        record = db.get(SavedQuery, UUID(saved["id"])).params["record"]
        assert record["counts"] == {
            "complete": True,
            "hits": 3,
            "sentences": 3,
            "documents": 2,
        }
        assert record["definition"] == page["definition"]
    url = "/api/queries/" + saved["id"]
    assert member("viewer").patch(url, json={"name": "x"}).status_code == 403
    assert owner.patch(url, json={"name": " 用法二 "}).json()["name"] == "用法二"
    assert (
        owner.patch(url, json={"name": "x", "search_id": page["search_id"]}).status_code
        == 422
    )
    other = owner.post("/api/search", json={**body, "query": "science"}).json()
    assert owner.patch(url, json={"search_id": other["search_id"]}).status_code == 409
    upload(owner, corpus["id"], {"extra.txt": "language again."})
    drain()
    assert (
        owner.get(root + "/saved?kind=query").json()["items"][0]["summary"]
        == "语料已更新"
    )
    fresh = owner.post("/api/search", json=body).json()
    updated = owner.patch(url, json={"search_id": fresh["search_id"]}).json()
    assert (
        updated["summary"] == "4 次 · 3 篇"
        and updated["index_version"] == fresh["index_version"]
    )
    assert updated["seed"] == 7 and updated["name"] == "用法二"
    assert owner.delete(url).status_code == 204
    assert owner.get(root + "/saved").json()["total"] == 1


def test_saved_order(owner, project, corpus, member):  # noqa: F811
    editor = member("editor")
    root = f"/api/projects/{project['id']}"
    body = {"scope": {"corpus_id": corpus["id"]}, "query": "language"}
    for i in range(5):
        for client in (editor, owner):
            assert (
                client.post(
                    root + "/queries", json={"name": str(i), "definition": body}
                ).status_code
                == 200
            )
    for client in (editor, owner):
        sid = run_stat(
            client, "collocations", {"search": {"definition": body}, "threshold": "all"}
        )
        assert (
            client.patch("/api/stats/" + sid, json={"name": "搭配"}).status_code == 200
        )
    for client, other in [(editor, owner), (owner, editor)]:
        first = client.get(root + "/saved?page_size=8").json()
        assert first["total"] == 12
        assert [r["saved_by"] for r in first["items"]] == [client.user_id] * 6 + [
            other.user_id
        ] * 2
        assert [r["name"] for r in first["items"]] == [
            "搭配",
            "4",
            "3",
            "2",
            "1",
            "0",
            "搭配",
            "4",
        ]
        assert (
            client.get(root + "/saved?kind=query&user=" + other.user_id).json()["total"]
            == 5
        )
        assert len(client.get(root + "/saved?page_size=8&page=2").json()["items"]) == 4


def test_private_jobs(owner, project, corpus, make_user):  # noqa: F811
    admin = make_user("admin@example.edu", admin=True)
    proxy = agent(admin, admin.post("/api/projects", json={"name": "别处"}).json())
    page = owner.get("/api/corpora?project_id=" + project["id"]).json()
    last = page["items"][0]["last_import"]
    assert last["skipped"] == last["warnings"] == 0
    assert owner.get("/api/jobs/" + last["job_id"]).json()["kind"] == "import"
    j = upload(owner, corpus["id"], {"私人文件.txt": "秘密"}).json()
    url = f"/api/admin/jobs/{j['id']}/cancel"
    assert owner.post(url).status_code == 403
    assert proxy.post(url).status_code == 403
    assert admin.post(f"/api/jobs/{j['id']}/cancel").status_code == 404
    listed = admin.get("/api/admin/jobs?state=queued&kind=import").json()
    cancelled = admin.post(url).json()
    keys = {
        "id",
        "project_id",
        "project_name",
        "kind",
        "state",
        "owner_email",
        "owner_name",
        "created_at",
        "duration_s",
        "done",
        "total",
    }
    assert len(listed["items"]) == 1
    assert set(listed["items"][0]) == set(cancelled) == keys
    assert (
        cancelled["state"] == "cancelled"
        and cancelled["project_name"] == project["name"]
    )
    assert cancelled["owner_email"] == "owner@example.edu"
    assert (
        listed["items"][0]["owner_name"]
        == cancelled["owner_name"]
        == j["owner_name"]
        == "owner"
    )
    assert admin.post(url).status_code == 409
    audit = admin.get("/api/admin/audit?action=job_cancel_admin").json()["items"][0]
    assert audit["target_name"] == "任务 #" + j["id"] and audit["detail"] == {}
    assert "私人文件" not in str([listed, cancelled, audit])


def test_retry_preserves_origin(owner, corpus):  # noqa: F811
    body = {"scope": {"corpus_id": corpus["id"]}, "origin": "search"}
    job = owner.post("/api/stats/frequency", json=body).json()
    url = "/api/jobs/" + job["id"]
    assert owner.post(url + "/cancel").json()["state"] == "cancelled"
    again = owner.post(url + "/retry").json()
    drain()
    sid = owner.get("/api/jobs/" + again["id"]).json()["result"]["stat_id"]
    assert owner.get("/api/stats/" + sid).json()["origin"] == "search"


def test_summaries():
    from services.api.views import SCHEMA, query_summary, stat_summary

    def summary(method, n, **params):
        return stat_summary(
            SimpleNamespace(
                method=method,
                row_count=n,
                params=params,
                totals={"r1": 90}
                if method == "collocations"
                else {"hits": 86, "documents_hit": 5},
            )
        )

    assert summary("frequency", 48205, unit="lemma") == "48,205 个词元"
    assert summary("ngrams", 1204) == "1,204 个 n-gram"
    assert (
        summary(
            "collocations",
            820,
            schema=SCHEMA,
            search={"definition": {"query": "water"}},
        )
        == "820 个搭配词"
    )
    assert summary("keywords", 312) == "312 个关键词"
    assert summary("distribution", 10, by="position") == "命中 86 · 10 段"
    assert summary("distribution", 4, by="meta:year") == "命中 86 · 4 组"
    assert summary("distribution", 5, by="document") == "命中 86 · 5 篇有命中"
    assert summary("breakdown", 12) == "命中 86 · 12 项"
    assert summary("translations", 41) == "命中 86 · 41 个译词"
    assert summary("compare", 2) == "2 项"
    assert summary("compare", 10, items=[], item_scopes=["甲", "乙"]) == "10 项"
    record = {
        "index_version": "v",
        "counts": {"complete": True, "hits": 84, "sentences": 79},
    }
    assert (
        query_summary(record, SimpleNamespace(index_version="v", parallel=True))
        == "84 次 · 79 句"
    )


def test_migration_roundtrip(database, monkeypatch):
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, inspect
    from sqlalchemy.engine import make_url
    from sqlalchemy.pool import NullPool

    config = Config("services/api/alembic.ini")
    fields = {"name", "saved_by", "saved_at", "origin"}
    url = make_url(database).set(database=f"p17_roundtrip_{uuid4().hex}")
    admin = create_engine(
        url.set(database="postgres"), isolation_level="AUTOCOMMIT", poolclass=NullPool
    )
    engine = create_engine(url, poolclass=NullPool)

    def columns():
        return {c["name"] for c in inspect(engine).get_columns("stat_results")}

    with admin.connect() as conn:
        conn.exec_driver_sql(f'CREATE DATABASE "{url.database}"')
        try:
            monkeypatch.setenv(
                "DATABASE_URL", url.render_as_string(hide_password=False)
            )
            command.upgrade(config, "0018")
            assert fields <= columns()
            command.downgrade(config, "0017")
            assert fields.isdisjoint(columns())
            command.upgrade(config, "0018")
            assert fields <= columns()
            command.upgrade(config, "head")
            with pytest.raises(
                RuntimeError, match="^旧版无法保存表和图，请还原升级前的备份$"
            ):
                command.downgrade(config, "0018")
        finally:
            conn.exec_driver_sql(f'DROP DATABASE "{url.database}"')
