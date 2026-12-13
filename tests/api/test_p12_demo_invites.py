"""Demo project and invite links (contracts/p12.md §一.4, §二.4)."""

import json
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from tests.api.conftest import ORIGIN, PASSWORD, drain, upload

DEMO_EMAIL = "demo@corpus.invalid"
NEW_PASSWORD = "a long enough passphrase"


@pytest.fixture(autouse=True)
def demo_account(clean):
    """What migration 0014 inserts; the per-test TRUNCATE ... CASCADE removes it."""
    from services.api.db import transaction

    with transaction() as db:
        db.execute(text("INSERT INTO demo_config (id) VALUES (1)"))
        db.execute(
            text(
                "INSERT INTO users (id, email, display_name, password_hash, is_demo)"
                " VALUES (gen_random_uuid(), :e, '示例访客', '!', true)"
            ),
            {"e": DEMO_EMAIL},
        )


def anon():
    from services.api.main import app

    return TestClient(app, headers={"Origin": ORIGIN})


def visitor():
    c = anon()
    r = c.post("/api/demo/session")
    assert r.status_code == 200, r.text
    return c


def error(r, status, code):
    assert r.status_code == status, r.text
    assert r.json()["error"]["code"] == code, r.text
    return r.json()["error"]["message"]


def conversation(project_id, owner_id, title="对话"):
    from services.api.db import transaction
    from services.api.models import AgentSession

    with transaction() as db:
        s = AgentSession(
            project_id=uuid.UUID(project_id), owner_id=uuid.UUID(owner_id), title=title
        )
        db.add(s)
        db.flush()
        return str(s.id)


def actions(admin, action):
    return admin.get("/api/admin/audit", params={"action": action}).json()["items"]


@pytest.fixture
def admin(make_user):
    return make_user("admin@example.edu", admin=True)


@pytest.fixture
def demo_project(admin):
    p = admin.post("/api/projects", json={"name": "示例项目"}).json()
    r = admin.put("/api/admin/demo", json={"project_id": p["id"]})
    assert r.status_code == 200, r.text
    return p


# ---- demo session and the write gate ----


def test_demo_closed_then_open_session(admin, make_user):
    info = anon().get("/api/demo").json()
    assert info["open"] is False and info["project_id"] is None
    assert info["conversations"] == []
    assert info["signup_hint"].startswith("本平台采用邀请制")
    error(anon().post("/api/demo/session"), 404, "DEMO_CLOSED")

    p = admin.post("/api/projects", json={"name": "示例项目"}).json()
    assert admin.put("/api/admin/demo", json={"project_id": p["id"]}).status_code == 200
    info = anon().get("/api/demo").json()
    assert info["open"] is True and info["project_name"] == "示例项目"

    # a real account keeps its session
    error(admin.post("/api/demo/session"), 409, "ALREADY_SIGNED_IN")
    assert admin.get("/api/auth/me").json()["is_demo"] is False

    c = anon()
    r = c.post("/api/demo/session")
    assert r.status_code == 200, r.text
    me = r.json()
    assert me["is_demo"] is True and me["email"] == DEMO_EMAIL
    assert "max-age=86400" in r.headers["set-cookie"].lower()
    assert c.get("/api/auth/me").json()["is_demo"] is True
    projects = c.get("/api/projects").json()["items"]
    assert [(x["id"], x["role"]) for x in projects] == [(p["id"], "viewer")]
    # an earlier demo session of the browser is replaced, not refused
    assert c.post("/api/demo/session").status_code == 200
    # no password login, whatever the password
    for password in ("!", PASSWORD):
        r = anon().post(
            "/api/auth/login", json={"email": DEMO_EMAIL, "password": password}
        )
        error(r, 401, "INVALID_CREDENTIALS")


def test_demo_writes_refused_except_read_posts(admin, demo_project):
    pid = demo_project["id"]
    corpus = admin.post(
        f"/api/projects/{pid}/corpora", json={"name": "作文", "language": "en"}
    ).json()
    upload(admin, corpus["id"], {"a.txt": "Language is a system."})
    drain()
    admin.post("/api/projects", json={"name": "管理员的其他项目"})
    c = visitor()

    # only the demo project, as a viewer; no semantic index build for viewers
    listing = c.get("/api/projects").json()
    assert listing["total"] == 1
    assert [(p["id"], p["role"]) for p in listing["items"]] == [(pid, "viewer")]
    index = f"/api/corpora/{corpus['id']}/semantic-index"
    assert admin.get(index).json()["can_build"] is True
    assert c.get(index).json()["can_build"] is False

    scope = {"corpus_id": corpus["id"]}
    r = c.post("/api/search", json={"scope": scope, "query": "language"})
    assert r.status_code == 200 and r.json()["counts"]["hits"] == 1
    assert c.post("/api/search/parse", json={"query": "language"}).status_code == 200
    r = c.post(f"/api/projects/{pid}/evidence/lookup", json={"hit_ids": []})
    assert r.status_code == 200
    r = c.post(
        "/api/search/span-marks",
        json={
            "layer_id": str(uuid.uuid4()),
            "sentences": [{"document_id": str(uuid.uuid4()), "sentence_index": 0}],
        },
    )
    assert r.status_code == 404  # passed the gate; no such layer
    r = c.post("/api/search/semantic", json={"scope": scope, "text": "a system"})
    error(
        r, 409, "SEMANTIC_NOT_READY"
    )  # passed the gate; the corpus has no semantic index
    r = c.post(f"/api/projects/{pid}/kb/search", json={"q": "语料", "mode": "keyword"})
    assert r.status_code == 200, r.text

    refused = [
        ("post", f"/api/corpora/{corpus['id']}/semantic-index", {}),
        ("post", f"/api/projects/{pid}/kb/terms", {"term": "x", "language": "en"}),
        ("post", "/api/projects", {"name": "x"}),
        ("patch", f"/api/projects/{pid}", {"name": "x"}),
        ("delete", f"/api/projects/{pid}", None),
        (
            "post",
            f"/api/projects/{pid}/queries",
            {"name": "q", "definition": {"query": "a", "scope": scope}},
        ),
        ("post", "/api/search/export", {"scope": scope, "query": "a", "format": "csv"}),
        ("post", f"/api/projects/{pid}/evidence", {"kind": "text", "text": "a"}),
        ("post", "/api/auth/agent-token", {"project_id": pid}),
        ("post", "/api/auth/password", {"old_password": "x", "new_password": "y" * 12}),
        ("post", "/api/stats/frequency", {"scope": scope}),
        ("post", f"/api/corpora/{corpus['id']}/reindex", {}),
        ("post", "/api/feedback", {"text": "x"}),
        ("put", f"/api/projects/{pid}/members/{admin.user_id}", {"role": "viewer"}),
    ]
    for method, path, body in refused:
        r = c.request(method.upper(), path, json=body)
        msg = error(r, 403, "DEMO_READ_ONLY")
        assert msg == "示例课题只能浏览和检索", path
    assert c.get(f"/api/corpora/{corpus['id']}/documents").status_code == 200

    assert c.post("/api/auth/logout").status_code == 204
    error(c.get("/api/auth/me"), 401, "AUTH_REQUIRED")


def test_demo_visitor_cannot_download_exports(admin, demo_project):
    """Export files may predate deletions or edits in the project: the job shows, the file does not."""
    pid = demo_project["id"]
    corpus = admin.post(
        f"/api/projects/{pid}/corpora", json={"name": "作文", "language": "en"}
    ).json()
    upload(admin, corpus["id"], {"a.txt": "Language is a system."})
    drain()
    body = {"scope": {"corpus_id": corpus["id"]}, "query": "language", "format": "csv"}
    job = admin.post("/api/search/export", json=body).json()
    drain()
    assert admin.get(f"/api/jobs/{job['id']}/download").status_code == 200
    c = visitor()
    assert c.get(f"/api/jobs/{job['id']}").json()["state"] == "succeeded"
    listed = c.get(f"/api/projects/{pid}/jobs").json()["items"]
    assert job["id"] in [j["id"] for j in listed]
    r = c.get(f"/api/jobs/{job['id']}/download")
    assert error(r, 403, "DEMO_READ_ONLY") == "示例课题只能浏览和检索"


# ---- admin settings ----


def test_demo_settings_permissions(admin, make_user, member, fake_engine):
    other = make_user("other@example.edu")
    theirs = other.post("/api/projects", json={"name": "别人的项目"}).json()
    error(
        admin.put("/api/admin/demo", json={"project_id": theirs["id"]}),
        409,
        "DEMO_PROJECT_INVALID",
    )
    error(
        admin.put("/api/admin/demo", json={"project_id": str(uuid.uuid4())}),
        409,
        "DEMO_PROJECT_INVALID",
    )
    gone = admin.post("/api/projects", json={"name": "已删除"}).json()
    assert admin.delete(f"/api/projects/{gone['id']}").status_code == 204
    error(
        admin.put("/api/admin/demo", json={"project_id": gone["id"]}),
        409,
        "DEMO_PROJECT_INVALID",
    )
    # not an admin; an agent token of an admin
    mine = other.post("/api/projects", json={"name": "我的"}).json()
    assert (
        other.put("/api/admin/demo", json={"project_id": mine["id"]}).status_code == 403
    )
    p = admin.post("/api/projects", json={"name": "示例项目"}).json()
    token = admin.post("/api/auth/agent-token", json={"project_id": p["id"]}).json()
    bearer = anon()
    bearer.headers["Authorization"] = f"Bearer {token['token']}"
    assert bearer.get("/api/admin/demo").status_code == 403

    r = admin.put("/api/admin/demo", json={"project_id": p["id"]})
    assert r.status_code == 200, r.text
    view = r.json()
    assert view["project"] == {
        "id": p["id"],
        "name": "示例项目",
        "owner_email": "admin@example.edu",
        "owner_name": "admin",
        "corpora": 0,
        "layers": 0,
        "documents": 0,
        "queries": 0,
        "members": 1,  # the admin; not the demo visitor
    }
    assert view["conversation_ids"] == [] and view["signup_hint"] is None
    corpus = admin.post(
        f"/api/projects/{p['id']}/corpora", json={"name": "作文", "language": "en"}
    ).json()
    upload(admin, corpus["id"], {"a.txt": "a"})
    drain()
    query = {
        "name": "q",
        "definition": {"query": "a", "scope": {"corpus_id": corpus["id"]}},
    }
    r = admin.post(f"/api/projects/{p['id']}/queries", json=query)
    assert r.status_code == 200, r.text
    summary = admin.get("/api/admin/demo").json()["project"]
    assert (summary["corpora"], summary["queries"]) == (1, 1)
    assert actions(admin, "demo.set")[0]["target_id"] == p["id"]

    # conversations: the admin's own, in the demo project, at most 3
    own = [conversation(p["id"], admin.user_id, f"对话 {i}") for i in range(4)]
    mine_elsewhere = conversation(mine["id"], admin.user_id)
    not_mine = conversation(p["id"], other.user_id)
    for ids in (own, [own[0], not_mine], [mine_elsewhere], [str(uuid.uuid4())]):
        error(
            admin.patch("/api/admin/demo", json={"conversation_ids": ids}),
            422,
            "DEMO_CONVERSATION_INVALID",
        )
    r = admin.patch("/api/admin/demo", json={"conversation_ids": [own[2], own[0]]})
    assert r.status_code == 200 and r.json()["conversation_ids"] == [own[2], own[0]]
    assert r.json()["project"]["queries"] == 1
    info = anon().get("/api/demo").json()
    assert info["conversations"] == [
        {"id": own[2], "title": "对话 2"},
        {"id": own[0], "title": "对话 0"},
    ]

    # signup hint: at most 500 characters, empty = default
    error(
        admin.patch("/api/admin/demo", json={"signup_hint": "字" * 501}),
        422,
        "VALIDATION_ERROR",
    )
    r = admin.patch("/api/admin/demo", json={"signup_hint": " 发邮件给导师 "})
    assert r.json()["signup_hint"] == "发邮件给导师"
    assert r.json()["conversation_ids"] == [own[2], own[0]]  # untouched
    assert anon().get("/api/demo").json()["signup_hint"] == "发邮件给导师"
    assert (
        admin.patch("/api/admin/demo", json={"signup_hint": ""}).json()["signup_hint"]
        is None
    )
    assert anon().get("/api/demo").json()["signup_hint"].startswith("本平台采用邀请制")

    # moving the demo: the visitor leaves the old project, conversations are cleared
    c = visitor()
    second = admin.post("/api/projects", json={"name": "第二个"}).json()
    r = admin.put("/api/admin/demo", json={"project_id": second["id"]})
    assert (
        r.json()["conversation_ids"] == [] and r.json()["project"]["id"] == second["id"]
    )
    assert c.get(f"/api/projects/{p['id']}").status_code == 404
    assert c.get(f"/api/projects/{second['id']}").json()["role"] == "viewer"


def test_can_set_demo_in_admin_project_list(admin, make_user):
    """True where the admin's own role is owner (co-owners too) and the project is in use: as PUT checks."""
    other = make_user("other@example.edu")
    admin.post("/api/projects", json={"name": "我的"})
    gone = admin.post("/api/projects", json={"name": "已删除"}).json()
    assert admin.delete(f"/api/projects/{gone['id']}").status_code == 204
    for name, role in (("共同负责", "owner"), ("参与编辑", "editor"), ("别人的", None)):
        p = other.post("/api/projects", json={"name": name}).json()
        if role:
            r = other.put(
                f"/api/projects/{p['id']}/members/{admin.user_id}", json={"role": role}
            )
            assert r.status_code == 200, r.text
    rows = {x["name"]: x for x in admin.get("/api/admin/projects").json()["items"]}
    expected = {
        "我的": True,
        "共同负责": True,
        "参与编辑": False,
        "别人的": False,
        "已删除": False,
    }
    assert {name: rows[name]["can_set_demo"] for name in expected} == expected
    # the owner shown for the co-owned project is its creator, not the admin
    assert rows["共同负责"]["owner"]["email"] == "other@example.edu"
    for name, can in expected.items():
        r = admin.put("/api/admin/demo", json={"project_id": rows[name]["id"]})
        assert r.status_code == (200 if can else 409), (name, r.text)


def test_demo_visitor_hidden_from_users_and_members(admin, demo_project, make_user):
    pid = demo_project["id"]
    users = admin.get("/api/admin/users").json()
    assert users["total"] == 1 and [u["email"] for u in users["items"]] == [
        "admin@example.edu"
    ]
    assert admin.get("/api/admin/users", params={"q": "demo"}).json()["total"] == 0
    members = admin.get(f"/api/projects/{pid}/members").json()
    assert [m["email"] for m in members["items"]] == ["admin@example.edu"]
    assert members["total"] == 1
    assert admin.get(f"/api/projects/{pid}/usage").json()["members"] == 1
    row = next(
        x for x in admin.get("/api/admin/projects").json()["items"] if x["id"] == pid
    )
    assert row["members"] == 1
    r = admin.get("/api/users", params={"email": DEMO_EMAIL, "project_id": pid})
    assert r.json() == {"items": []}
    demo_id = visitor().get("/api/auth/me").json()["id"]
    r = admin.put(f"/api/projects/{pid}/members/{demo_id}", json={"role": "editor"})
    assert r.status_code == 404
    assert admin.delete(f"/api/projects/{pid}/members/{demo_id}").status_code == 404
    assert admin.post(f"/api/admin/users/{demo_id}/reset-password").status_code == 404


def test_stop_and_automatic_stop(admin, make_user, demo_project):
    c = visitor()
    r = admin.delete("/api/admin/demo")
    assert r.status_code == 200 and r.json()["project"] is None
    assert anon().get("/api/demo").json()["open"] is False
    error(c.get("/api/auth/me"), 401, "AUTH_REQUIRED")  # demo sessions end
    error(anon().post("/api/demo/session"), 404, "DEMO_CLOSED")
    assert len(actions(admin, "demo.stop")) == 1
    assert admin.delete("/api/admin/demo").status_code == 200  # again: nothing to do
    assert len(actions(admin, "demo.stop")) == 1

    # deleting the demo project stops the demo in the same request
    pid = demo_project["id"]
    assert admin.put("/api/admin/demo", json={"project_id": pid}).status_code == 200
    c = visitor()
    assert admin.delete(f"/api/projects/{pid}").status_code == 204
    assert anon().get("/api/demo").json()["open"] is False
    error(c.get("/api/auth/me"), 401, "AUTH_REQUIRED")
    stop = actions(admin, "demo.stop")[0]
    assert stop["target_id"] == pid and stop["detail"] == {"reason": "project_delete"}
    # restoring the project does not reopen the demo
    assert admin.post(f"/api/projects/{pid}/restore").status_code == 200
    assert anon().get("/api/demo").json()["open"] is False

    # changing the owner of the demo project stops it too
    assert admin.put("/api/admin/demo", json={"project_id": pid}).status_code == 200
    other = make_user("other@example.edu")
    r = admin.post(f"/api/admin/projects/{pid}/owner", json={"user_id": other.user_id})
    assert r.status_code == 200, r.text
    assert r.json()["members"] == 2
    assert anon().get("/api/demo").json()["open"] is False
    assert actions(admin, "demo.stop")[0]["detail"] == {"reason": "project_owner"}
    assert admin.get("/api/admin/demo").json()["project"] is None

    # other projects do not touch the demo
    assert admin.put("/api/admin/demo", json={"project_id": pid}).status_code == 409
    mine = admin.post("/api/projects", json={"name": "新的"}).json()
    assert (
        admin.put("/api/admin/demo", json={"project_id": mine["id"]}).status_code == 200
    )
    spare = admin.post("/api/projects", json={"name": "无关"}).json()
    assert admin.delete(f"/api/projects/{spare['id']}").status_code == 204
    assert anon().get("/api/demo").json()["open"] is True


def live_demo_sessions():
    from services.api.db import transaction

    with transaction() as db:
        return db.scalar(
            text(
                "SELECT count(*) FROM login_sessions s JOIN users u ON u.id = s.user_id"
                " WHERE u.is_demo AND s.expires_at > now()"
            )
        )


def test_issue_and_stop_race_leaves_no_session(admin, demo_project, monkeypatch):
    """Issuing a demo session and stopping the demo lock the one config row: the second waits for the first,
    and either way no valid demo session is left."""
    from services.api import demo

    real = demo.demo_user
    entered = threading.Event()
    slow = {"left": 0}

    def slow_demo_user(
        db,
    ):  # both run it right after locking the config row; only the first is slowed
        if slow["left"]:
            slow["left"] -= 1
            entered.set()
            time.sleep(0.5)
        return real(db)

    monkeypatch.setattr(demo, "demo_user", slow_demo_user)

    def race(first, second):
        entered.clear()
        slow["left"] = 1
        results = {}

        def run(name, call, wait):
            if wait:
                entered.wait(10)
            results[name] = call()

        threads = [
            threading.Thread(target=run, args=("first", first, False)),
            threading.Thread(target=run, args=("second", second, True)),
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(30)
        return results["first"], results["second"]

    # issuing first: stopping waits for it, then ends the new session as well
    c = anon()
    issued, stopped = race(
        lambda: c.post("/api/demo/session"), lambda: admin.delete("/api/admin/demo")
    )
    assert issued.status_code == 200 and stopped.status_code == 200, stopped.text
    assert stopped.json()["project"] is None
    error(c.get("/api/auth/me"), 401, "AUTH_REQUIRED")
    assert live_demo_sessions() == 0

    # stopping first: issuing waits for it and finds the demo closed
    r = admin.put("/api/admin/demo", json={"project_id": demo_project["id"]})
    assert r.status_code == 200, r.text
    c = anon()
    stopped, issued = race(
        lambda: admin.delete("/api/admin/demo"), lambda: c.post("/api/demo/session")
    )
    assert stopped.status_code == 200
    error(issued, 404, "DEMO_CLOSED")
    assert live_demo_sessions() == 0


def test_demo_counts_per_session_and_one_worker(admin, demo_project, fake_engine):
    from services.api.search import searches

    corpus = admin.post(
        f"/api/projects/{demo_project['id']}/corpora",
        json={"name": "作文", "language": "en"},
    ).json()
    upload(admin, corpus["id"], {"a.txt": "Language one.\nA language two."})
    drain()
    fake_engine.delay = (
        50  # foreground count times out, background count waits for the gate
    )
    fake_engine.gate = threading.Event()
    req = {"scope": {"corpus_id": corpus["id"]}, "query": "language"}
    a, b = visitor(), visitor()
    first_a = a.post("/api/search", json=req).json()
    first_b = b.post("/api/search", json=req).json()
    assert (
        first_a["counts"]["complete"] is False
        and first_b["counts"]["complete"] is False
    )
    with searches.lock:
        assert searches.demo_busy and len(searches.demo_waiting) == 1
    # a real user still gets a worker while a demo count holds the other
    owner_req = {**req, "sort": "left3"}
    first_o = admin.post("/api/search", json=owner_req).json()
    deadline = time.monotonic() + 5
    while not any(
        c["timeout"] == 300 and c["sort"] == "left3" for c in fake_engine.calls
    ):
        assert time.monotonic() < deadline, "owner count did not start"
        time.sleep(0.02)
    fake_engine.gate.set()
    for client, first, body in (
        (a, first_a, req),
        (b, first_b, req),
        (admin, first_o, owner_req),
    ):
        body = {**body, "search_id": first["search_id"]}
        deadline = time.monotonic() + 10
        while True:
            counts = client.post("/api/search", json=body).json()["counts"]
            if counts["complete"] or counts.get("failed"):
                break
            assert time.monotonic() < deadline
            time.sleep(0.02)
        assert (
            counts["complete"] is True and counts["hits"] == 2
        )  # visitors did not cancel each other
    with searches.lock:
        assert not searches.demo_busy and not searches.demo_waiting


# ---- invite links ----


def make_invite(admin, note="2026 秋翻译研一", days=7, max_uses=30):
    r = admin.post(
        "/api/admin/invites", json={"note": note, "days": days, "max_uses": max_uses}
    )
    assert r.status_code == 200, r.text
    return r.json()


def set_invite(invite_id, **values):
    from services.api.db import transaction
    from services.api.models import Invite

    with transaction() as db:
        invite = db.get(Invite, uuid.UUID(invite_id))
        for k, v in values.items():
            setattr(invite, k, v)


def register(
    token, email="new@example.edu", name="新同学", password=NEW_PASSWORD, c=None
):
    c = c or anon()
    r = c.post(
        f"/api/invites/{token}/register",
        json={"email": email, "display_name": name, "password": password},
    )
    return c, r


def test_admin_invites(admin, make_user):
    for body, message in (
        ({"note": " ", "days": 7, "max_uses": 3}, "备注须为 1 到 60 字"),
        ({"note": "字" * 61, "days": 7, "max_uses": 3}, "备注须为 1 到 60 字"),
        ({"note": "x", "days": 2, "max_uses": 3}, "有效期只能选 1、7 或 30 天"),
        ({"note": "x", "days": 7, "max_uses": 0}, "可用次数须为 1 到 200"),
        ({"note": "x", "days": 7, "max_uses": 201}, "可用次数须为 1 到 200"),
    ):
        r = admin.post("/api/admin/invites", json=body)
        assert error(r, 422, "VALIDATION_ERROR") == message, body
    plain = make_user("plain@example.edu")
    assert (
        plain.post(
            "/api/admin/invites", json={"note": "x", "days": 1, "max_uses": 1}
        ).status_code
        == 403
    )
    assert plain.get("/api/admin/invites").status_code == 403

    old = make_invite(admin, "旧链接", days=1, max_uses=200)
    new = make_invite(admin, "新链接")
    assert new["status"] == "valid" and new["used"] == 0 and new["max_uses"] == 30
    assert len(new["token"]) >= 32
    expires = datetime.fromisoformat(new["expires_at"])
    assert (
        timedelta(days=6, hours=23) < expires - datetime.now(UTC) <= timedelta(days=7)
    )
    listing = admin.get("/api/admin/invites").json()
    assert [i["note"] for i in listing["items"]] == ["新链接", "旧链接"]
    assert listing["valid_count"] == 2

    r = admin.post(f"/api/admin/invites/{old['id']}/revoke")
    assert r.status_code == 200 and r.json()["status"] == "revoked"
    assert admin.post(f"/api/admin/invites/{old['id']}/revoke").status_code == 200
    assert len(actions(admin, "invite.revoke")) == 1
    assert len(actions(admin, "invite.create")) == 2
    listing = admin.get("/api/admin/invites").json()
    assert [i["note"] for i in listing["items"]] == ["新链接"] and listing[
        "valid_count"
    ] == 1
    every = admin.get("/api/admin/invites", params={"status": "all"}).json()
    assert [i["status"] for i in every["items"]] == ["valid", "revoked"]
    assert every["valid_count"] == 1

    assert admin.get(f"/api/admin/invites/{new['id']}/users").json() == {"items": []}
    register(new["token"])
    users = admin.get(f"/api/admin/invites/{new['id']}/users").json()["items"]
    assert [(u["display_name"], u["email"]) for u in users] == [
        ("新同学", "new@example.edu")
    ]
    assert admin.get(f"/api/admin/invites/{uuid.uuid4()}/users").status_code == 404


def test_invite_status_order_and_gone_codes(admin):
    invite = make_invite(admin, max_uses=2)
    token = invite["token"]
    info = anon().get(f"/api/invites/{token}").json()
    assert info == {
        "status": "valid",
        "note": "2026 秋翻译研一",
        "remaining": 2,
        "max_uses": 2,
        "expires_at": info["expires_at"],
    }
    # unknown, and not in the issued format (32 of [A-Za-z0-9_-]): not looked up
    for bad in (
        "A" * 32,
        "nope",
        token[:-1],
        token + "A",
        token[:-1] + ".",
        "%00" * 32,
    ):
        msg = error(anon().get(f"/api/invites/{bad}"), 404, "INVITE_INVALID")
        assert msg == "邀请链接无效"
        error(register(bad)[1], 404, "INVITE_INVALID")

    set_invite(invite["id"], used_count=2)
    assert anon().get(f"/api/invites/{token}").json()["status"] == "used_up"
    assert anon().get(f"/api/invites/{token}").json()["remaining"] == 0
    msg = error(register(token)[1], 410, "INVITE_USED_UP")
    assert msg == "该链接的 2 个名额已全部使用，请联系管理员获取新链接。"

    past = datetime(2026, 1, 2, 3, 4, tzinfo=UTC)
    set_invite(invite["id"], expires_at=past)  # expired wins over used up
    assert anon().get(f"/api/invites/{token}").json()["status"] == "expired"
    msg = error(register(token)[1], 410, "INVITE_EXPIRED")
    local = past.astimezone().strftime("%Y-%m-%d %H:%M")
    assert msg == f"该链接已于 {local} 过期，请联系管理员获取新链接。"

    set_invite(invite["id"], revoked_at=datetime.now(UTC))  # revoked wins over both
    assert anon().get(f"/api/invites/{token}").json()["status"] == "revoked"
    msg = error(register(token)[1], 410, "INVITE_REVOKED")
    assert msg == "管理员已停用此链接，请联系管理员获取新链接。"


def test_register_opens_account_and_signs_in(admin, make_user):
    invite = make_invite(admin, max_uses=5)
    token = invite["token"]
    for email, name, password in (
        ("not-an-email", "甲", NEW_PASSWORD),
        ("a@example.edu", "  ", NEW_PASSWORD),
        ("a@example.edu", "名" * 61, NEW_PASSWORD),
        ("a@example.edu", "甲", "short"),
    ):
        error(register(token, email, name, password)[1], 422, "VALIDATION_ERROR")

    c, r = register(token, " New@Example.edu ", " 新同学 ")
    assert r.status_code == 200, r.text
    me = r.json()
    assert me["email"] == "new@example.edu" and me["display_name"] == "新同学"
    assert me["must_change_password"] is False and me["is_demo"] is False
    assert "max-age=1209600" in r.headers["set-cookie"].lower()
    assert c.get("/api/auth/me").json()["id"] == me["id"]
    assert c.post("/api/projects", json={"name": "我的论文"}).status_code == 200
    assert anon().get(f"/api/invites/{token}").json()["remaining"] == 4
    entry = actions(admin, "user.register")[0]
    assert entry["actor_email"] == "new@example.edu"
    assert (
        entry["target_name"] == "2026 秋翻译研一" and entry["target_id"] == invite["id"]
    )
    # the new account can log in with its password
    login = anon().post(
        "/api/auth/login", json={"email": "new@example.edu", "password": NEW_PASSWORD}
    )
    assert login.status_code == 200 and login.json()["must_change_password"] is False

    # an email already registered, by link or by an admin
    make_user("taken@example.edu")
    for email in ("new@example.edu", "TAKEN@example.edu"):
        msg = error(register(token, email)[1], 409, "EMAIL_TAKEN")
        assert msg == "该邮箱已注册，请直接登录"
    assert anon().get(f"/api/invites/{token}").json()["remaining"] == 4


def test_concurrent_register_for_last_use(admin, monkeypatch):
    """The invite row is locked: the slower request sees the used-up link."""
    from services.api import invites

    invite = make_invite(admin, max_uses=1)
    real_hash = invites.HASHER.hash
    gate = threading.Barrier(2)

    class SlowHasher:
        def hash(
            self, password
        ):  # widen the window between the status check and the insert
            time.sleep(0.5)
            return real_hash(password)

    monkeypatch.setattr(invites, "HASHER", SlowHasher())
    results = {}

    def attempt(email):
        c = anon()
        gate.wait()
        results[email] = register(invite["token"], email, c=c)[1]

    threads = [
        threading.Thread(target=attempt, args=(f"s{i}@example.edu",)) for i in range(2)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    codes = sorted(r.status_code for r in results.values())
    assert codes == [200, 410], [r.text for r in results.values()]
    loser = next(r for r in results.values() if r.status_code == 410)
    assert loser.json()["error"]["code"] == "INVITE_USED_UP"
    users = admin.get(f"/api/admin/invites/{invite['id']}/users").json()["items"]
    assert len(users) == 1
    listing = admin.get("/api/admin/invites", params={"status": "all"}).json()
    assert (
        listing["items"][0]["used"] == 1 and listing["items"][0]["status"] == "used_up"
    )


def test_demo_visitor_can_open_account_by_invite(admin, demo_project):
    """The invite page signs a demo visitor out first; the api answers the same either way."""
    invite = make_invite(admin)
    c = visitor()
    c, r = register(invite["token"], c=c)
    assert r.status_code == 200 and r.json()["is_demo"] is False
    assert c.get("/api/auth/me").json()["email"] == "new@example.edu"
    assert json.dumps(c.get("/api/projects").json()["items"]) == "[]"


def test_access_log_masks_invite_tokens():
    import logging

    from services.api.main import MaskInviteTokens

    assert any(
        isinstance(f, MaskInviteTokens)
        for f in logging.getLogger("uvicorn.access").filters
    )
    for path, logged in (
        ("/api/invites/Tok3n-x_y", "/api/invites/<token>"),
        (
            "/api/invites/Tok3n/register?from=page",
            "/api/invites/<token>/register?from=page",
        ),
        ("/invite/Tok3n", "/invite/<token>"),
        ("/api/admin/invites/1234/users", "/api/admin/invites/1234/users"),
    ):
        record = logging.LogRecord(
            "uvicorn.access",
            logging.INFO,
            "",
            0,
            '%s - "%s %s HTTP/%s" %d',
            ("127.0.0.1:5000", "GET", path, "1.1", 200),
            None,
        )
        assert MaskInviteTokens().filter(record)
        assert record.getMessage() == f'127.0.0.1:5000 - "GET {logged} HTTP/1.1" 200'


def test_database_errors_log_no_parameters(caplog, monkeypatch):
    """A failed query logs its SQL, not the bound values: here the invite token of the request."""
    from sqlalchemy import text as sql

    from services.api import invites
    from services.api.main import app

    def failing_find(
        db, token, lock=False
    ):  # a database error on a query that binds the token
        db.execute(
            sql("SELECT 1 / (length(:token) - length(:token))"), {"token": token}
        )

    monkeypatch.setattr(invites, "_find", failing_find)
    token = "Secr3tTok3n" + "x" * 21  # the issued format
    c = TestClient(app, headers={"Origin": ORIGIN}, raise_server_exceptions=False)
    with caplog.at_level("ERROR", logger="api"):
        r = c.get(f"/api/invites/{token}")
    assert error(r, 500, "INTERNAL") == "服务器内部错误"
    logged = caplog.text  # message and traceback, as the log handler writes them
    assert "division by zero" in logged and "SQL parameters hidden" in logged
    assert "Secr3tTok3n" not in logged
