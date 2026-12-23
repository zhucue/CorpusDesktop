"""Desktop pairing, browser permissions, leases and publication (P13 §11)."""

import asyncio
import hashlib
import io
import json
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from urllib.parse import quote
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from services.api import auth, helper
from services.api.db import data_dir, transaction
from services.api.main import app
from services.api.models import (
    AntconcCheck,
    Document,
    HelperBatch,
    HelperDevice,
    HelperItem,
    HelperPair,
    Job,
    StatResult,
    User,
)
from services.worker import maintenance
from tests.api.conftest import drain
from tests.api.test_operations import bearer
from tests.api.test_p12_demo_invites import admin, demo_account, demo_project, visitor  # noqa: F401
from tests.api.test_p13_antconc_api import (  # noqa: F401
    ca,
    error,
    import_be06,
    make_corpus,
    run_stat,
    scope,
    set_corpus,
    small_be06,
)

H = "/api/helper"
VERSION = {"helper_version": "0.1.0", "windows": "Windows 11"}
PAIR = {**VERSION, "device_name": "DESKTOP-3F2"}
AC = {"path": r"C:\tools\AntConc.exe", "version": "4.4.1", "sha256": "a" * 64}
REPORT = {**VERSION, "antconc": AC, "libraries": []}
PNG = b"\x89PNG\r\n\x1a\nimage"
# First two rows of the LCQ Word export.
WORD = b"Type\tHeadword\tRank\tFreq\tRange\tNormFreq\tNormRange\r\nthe\t\t1\t4449\t50\t85982.645\t1.000\r\nof\t\t2\t2088\t50\t40353.285\t1.000\r\n"
KWIC = b"File\tLeft Context\tHit\tRight Context\tKPF\n"


def ok(r):
    assert r.status_code == 200, r.text
    return r.json()


def connect(client):
    agent = TestClient(app)
    codes = ok(agent.post(H + "/pair", json=PAIR))
    device = ok(client.post(H + "/devices", json={"pair_code": codes["pair_code"]}))
    token = ok(agent.post(H + "/token", json={"device_code": codes["device_code"]}))[
        "token"
    ]
    agent.headers["Authorization"] = "Bearer " + token
    return agent, device["id"]


def files(tool="Word", export=WORD):
    now = datetime.now(UTC).isoformat()
    manifest = {
        "helper_version": "0.1.0",
        "windows_version": "11",
        "antconc": AC,
        "window": {"physical": [800, 600], "logical": [400, 300], "scale": 2},
        "readback": {
            "tool": tool,
            "settings": {"main": {"Case": False}},
            "corpora": {"target": {"name": "Platform_A", "files": 2, "tokens": 12}},
        },
        "export": {
            "filename": "same.txt",
            "sha256": hashlib.sha256(export).hexdigest(),
            "rows": 2,
        },
        "screenshot": {
            "filename": "image.png",
            "size": [800, 600],
            "sha256": hashlib.sha256(PNG).hexdigest(),
        },
        "started_at": now,
        "captured_at": now,
    }
    return {
        "screenshot": ("image.png", PNG),
        "export": ("same.txt", export),
        "manifest": ("manifest.json", json.dumps(manifest)),
    }


class Run:
    def __init__(self, client, project, stat):
        self.web = client
        self.agent, self.device = connect(client)
        self.root = f"/api/projects/{project['id']}/helper-batches"
        self.item = {"stat_id": stat["id"]}

    def create(self, n=1, items=None):
        data = ok(
            self.web.post(
                self.root,
                json={"items": items or [self.item] * n, "device_id": self.device},
            )
        )
        self.url = "/api/helper-batches/" + data["id"]
        return data

    def detail(self):
        return ok(self.web.get(self.url))

    def action(self, name):
        return ok(self.web.post(self.url + "/" + name))

    def poll(self):
        return ok(self.agent.post(H + "/next", json=REPORT))

    def take(self):
        self.claim = self.poll()["claim"]
        self.id = self.claim["item_id"]
        self.path = H + "/items/" + self.id
        return self.claim

    def post(self, action, **kwargs):
        return self.agent.post(
            self.path + "/" + action, json={"claim": self.claim["claim"], **kwargs}
        )

    def finish(self, outcome="failed", code="DIALOG_TIMEOUT", **kwargs):
        return ok(self.post("finish", outcome=outcome, code=code, **kwargs))

    def success(self, parts=None, claim=None):
        return self.agent.post(
            self.path + "/finish",
            data={"claim": claim or self.claim["claim"], "outcome": "succeeded"},
            files=parts or files(),
        )

    def expire(self):
        with transaction() as db:
            db.get(HelperItem, UUID(self.id)).lease_until = datetime.now(
                UTC
            ) - timedelta(seconds=1)


@pytest.fixture
def frequency(owner, ca):  # noqa: F811
    return run_stat(owner, "frequency", {"scope": scope(ca)})


@pytest.fixture
def run(owner, project, frequency):
    return Run(owner, project, frequency)


def test_queued_running(run):
    check = ok(run.web.post(run.root + "/check", json={"items": [run.item]}))
    batch = run.create(2)
    assert check == [
        {"index": 0, "name": batch["items"][0]["name"], "ok": True, "reason": None}
    ]
    assert batch["state"] == "queued" and batch["name"] == check[0]["name"] + " 等 2 项"
    claim = run.take()
    assert claim["lease_seconds"] == 90 and claim["claim"] == 1
    assert (
        claim["corpora"][0]["files"] == 2
        and len(claim["corpora"][0]["content_version"]) == 16
    )
    assert run.post("progress", step="build").status_code == 204
    batch = run.detail()
    assert batch["state"] == "running" and batch["counts"]["running"] == 1
    item = batch["items"][0]
    assert item["id"] == run.id and item["position"] == 1 and item["step"] == "build"
    assert item["attempts"] == 1 and item["started_at"] and not item["finished_at"]
    assert ok(run.post("renew")) == {"stop": False}
    assert "items" not in ok(run.web.get(run.root))[0]


def test_success_repeat_and_check(run):
    run.create()
    run.take()
    first = ok(run.success())
    assert first["state"] == "succeeded" and first["check"]["state"] == "queued", first
    assert run.detail()["state"] == "done"
    drain()
    assert ok(run.success()) == first == run.finish()
    item = run.detail()["items"][0]
    assert (
        item["check"]["state"] == "succeeded"
        and item["check"]["summary"]["antconc_rows"] == 2
    )
    with transaction() as db:
        assert db.scalar(select(func.count()).select_from(AntconcCheck)) == 1
        assert (
            db.scalar(
                select(func.count()).select_from(Job).where(Job.kind == "antconc_check")
            )
            == 1
        )
    assert run.web.get(item["artifacts"]["screenshot"]).content == PNG
    assert run.web.get(item["artifacts"]["export"]).content == WORD
    summary = item["artifacts"]["manifest"]
    assert summary["antconc_version"] == "4.4.1" and summary["settings"] == [
        {"area": "main", "control": "Case", "value": "不勾"}
    ]
    assert ok(run.web.get(f"/api/helper-items/{run.id}/manifest"))["antconc"] == AC
    assert run.web.delete(run.url).status_code == 204
    assert run.web.get(item["artifacts"]["export"]).status_code == 404
    assert run.web.get("/api/antconc-checks/" + item["check"]["id"]).status_code == 200
    assert not (data_dir() / "helper" / run.claim["batch_id"]).exists()


def test_pair_and_reuse(owner):
    client = TestClient(app)
    request = ok(client.post(H + "/pair", json=PAIR))
    assert request["expires_in"] == 600 and request["interval"] == 3
    code = request["pair_code"]
    assert (
        len(code) == 9
        and code[4] == "-"
        and set(code.replace("-", "")) <= set("ABCDEFGHJKMNPQRSTUVWXYZ23456789")
    )
    secret = {"device_code": request["device_code"]}
    assert ok(client.post(H + "/token", json=secret)) == {"state": "pending"}
    data = {"pair_code": " " + code.lower().replace("-", " ") + " "}
    device = ok(owner.post(H + "/devices", json=data))
    error(owner.post(H + "/devices", json=data), 409, "PAIR_USED")
    result = ok(client.post(H + "/token", json=secret))
    assert (
        result["state"] == "paired"
        and result["user_name"] == "owner"
        and result["token"].startswith("hd_")
    )
    error(client.post(H + "/token", json=secret), 410, "PAIR_EXPIRED")
    with transaction() as db:
        assert db.get(HelperDevice, UUID(device["id"])).token_hash == auth.token_hash(
            result["token"]
        )
        assert db.get(
            HelperPair, auth.token_hash(secret["device_code"])
        ).device_id == UUID(device["id"])


def test_pair_expiry_and_limits(owner):
    client = TestClient(app, headers={"X-Forwarded-For": "192.0.2.1"})
    p = ok(client.post(H + "/pair", json=PAIR))
    with transaction() as db:
        db.get(HelperPair, auth.token_hash(p["device_code"])).expires_at = datetime.now(
            UTC
        ) - timedelta(seconds=1)
    error(
        client.post(H + "/token", json={"device_code": p["device_code"]}),
        410,
        "PAIR_EXPIRED",
    )
    for _ in range(10):
        error(
            owner.post(H + "/devices", json={"pair_code": p["pair_code"]}),
            404,
            "PAIR_INVALID",
        )
    error(
        owner.post(H + "/devices", json={"pair_code": "invalid"}), 429, "PAIR_TOO_MANY"
    )
    for _ in range(20):
        ok(client.post(H + "/pair", json=PAIR))
    error(client.post(H + "/pair", json=PAIR), 429, "PAIR_TOO_MANY")


def test_origin_and_credentials(owner, project, demo_project):  # noqa: F811
    client = TestClient(app)
    for path in ("/pair/", "/token/", "/devices", "/next"):
        error(client.post(H + path, json=PAIR), 403, "ORIGIN_REJECTED")
    error(client.patch(H + "/pair"), 403, "ORIGIN_REJECTED")
    code = ok(client.post(H + "/pair", json=PAIR))["pair_code"]
    for account, expected in (
        (visitor(), "DEMO_READ_ONLY"),
        (bearer(owner, project["id"]), "FORBIDDEN"),
    ):
        error(account.post(H + "/devices", json={"pair_code": code}), 403, expected)
        error(account.get(H + "/devices"), 403, expected)
        error(account.get(H + "/download"), 403, expected)
        error(
            account.get(f"/api/projects/{project['id']}/helper-batches"), 403, expected
        )
        error(account.post(H + "/next", json=REPORT), 401, "AUTH_REQUIRED")
    error(owner.post(H + "/next", json=REPORT), 401, "AUTH_REQUIRED")
    agent, _ = connect(owner)
    for path in (
        "/api/auth/me",
        "/api/projects",
        H + "/devices",
        H + "/download",
        "/api/openapi.json",
    ):
        error(agent.get(path), 401, "AUTH_REQUIRED")
    error(agent.post(H + "/pair", json=PAIR), 401, "AUTH_REQUIRED")
    error(agent.post("/api/auth/logout"), 401, "AUTH_REQUIRED")
    with transaction() as db:
        db.get(User, UUID(owner.user_id)).disabled_at = datetime.now(UTC)
    error(agent.post(H + "/next", json=REPORT), 401, "ACCOUNT_DISABLED")


def test_device_report(owner, member):
    agent, did = connect(owner)
    url = H + "/devices/" + did
    other = member("viewer")
    error(other.patch(url, json={"name": "设备"}), 404, "NOT_FOUND")
    error(other.delete(url), 404, "NOT_FOUND")
    for name in ["", " ", "a" * 41]:
        error(owner.patch(url, json={"name": name}), 422, "VALIDATION_ERROR")
    assert ok(owner.patch(url, json={"name": "书房"}))["name"] == "书房"
    lib = {
        "name": "Platform_1",
        "scope_name": "语料甲",
        "content_version": "a" * 16,
        "built_at": "2026-12-23T12:00:00Z",
    }
    assert ok(agent.post(H + "/next", json={**REPORT, "libraries": [lib]})) == {
        "claim": None
    }
    device = ok(owner.get(H + "/devices"))[0]
    assert device["antconc"] == AC and device["libraries"] == [lib] and device["online"]
    with transaction() as db:
        db.get(HelperDevice, UUID(did)).last_seen_at -= timedelta(seconds=61)
    assert not ok(owner.get(H + "/devices"))[0]["online"]
    ok(agent.post(H + "/next", json=REPORT))
    assert not ok(owner.get(H + "/devices"))[0]["libraries"]


def test_download(tmp_path, monkeypatch, owner):
    from deploy.build_helper import build

    root = tmp_path / "desktop"
    (root / "python").mkdir(parents=True)
    (root / "corpus_helper").mkdir()
    (root / "corpus_helper/__main__.py").write_text("pass")
    (root / "corpus_helper/config.json").write_text("{}")
    (root / "corpus_helper/local.dat").write_bytes(b"private")
    (root / "corpus_helper/sub").mkdir()
    (root / "corpus_helper/sub/worker.py").write_text("pass")
    (root / "corpus_helper/sub/worker.pyc").write_bytes(b"cache")
    (root / "data").mkdir()
    (root / "data/libraries.json").write_text("[]")
    (root / "python/python.exe").write_bytes(b"runtime")
    build(root, tmp_path / "helper")
    source = tmp_path / "helper.zip"
    monkeypatch.setattr(helper, "ARCHIVE", source)
    monkeypatch.setenv("PUBLIC_ORIGIN", "http://testserver,https://school.test:9443")
    for origin in ("https://school.test:9443", "http://testserver"):
        response = owner.get(H + "/download", headers={"origin": origin})
        assert response.status_code == 200
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            assert json.loads(archive.read("config.json")) == {"base_url": origin}
            assert b"python\\python.exe -B -m corpus_helper" in archive.read(
                "启动桌面助手.cmd"
            )
            assert b"import site" in archive.read("python/python312._pth")
            assert archive.read("corpus_helper/__main__.py") == b"pass"
    with zipfile.ZipFile(source) as archive:
        assert "config.json" not in archive.namelist()
        assert sorted(archive.namelist()) == [
            "corpus_helper/__main__.py",
            "corpus_helper/sub/worker.py",
            "python/python.exe",
            "python/python312._pth",
            "启动桌面助手.cmd",
        ]


def test_disconnect(run):
    first = run.create(2)
    run.take()
    run.create()
    assert run.web.delete(H + "/devices/" + run.device).status_code == 204
    error(run.post("renew"), 401, "DEVICE_REVOKED")
    error(run.success(), 401, "DEVICE_REVOKED")
    error(run.agent.post(H + "/next", json=REPORT), 401, "DEVICE_REVOKED")
    assert not ok(run.web.get(H + "/devices"))
    batches = ok(run.web.get(run.root))
    assert all(b["state"] == "stopped" for b in batches)
    assert batches[1]["id"] == first["id"] and batches[1]["counts"]["cancelled"] == 2
    error(
        run.web.post(run.root, json={"device_id": run.device, "items": [run.item]}),
        404,
        "NOT_FOUND",
    )


def test_queued_stop(run):
    run.create()
    error(run.web.delete(run.url), 409, "BATCH_ACTIVE")
    error(run.web.post(run.url + "/resume"), 409, "BATCH_STATE")
    batch = run.action("stop")
    assert batch["state"] == "stopped" and batch["counts"]["cancelled"] == 1
    error(run.web.post(run.url + "/stop"), 409, "BATCH_STATE")
    assert run.poll() == {"claim": None}


def test_running_between_items_stop(run):
    run.create(3)
    run.take()
    success = ok(run.success())
    assert run.detail()["state"] == "running"
    run.take()
    failure = run.finish()
    assert failure["failure"]["code"] == "DIALOG_TIMEOUT"
    batch = run.action("stop")
    assert batch["state"] == "stopped" and [i["state"] for i in batch["items"]] == [
        "succeeded",
        "failed",
        "cancelled",
    ]
    assert run.web.get(success["artifacts"]["screenshot"]).content == PNG


def test_claim_serialization(run):
    first = run.create(2)
    run.create()
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: run.poll()["claim"], range(2)))
    assert responses.count(None) == 1
    assert next(c for c in responses if c)["item_id"] == first["items"][0]["id"]
    assert run.poll() == {"claim": None}


def test_pause_resume(run):
    batch = run.create()
    first_url = run.url
    run.take()
    run.create()
    run.url = first_url
    result = run.finish("pause", "ANTCONC_RUNNING")
    assert (
        result["attempts"] == 0
        and result["state"] == "queued"
        and not result["finished_at"]
    )
    assert run.detail()["state"] == "paused"
    paused = run.poll()
    assert paused["claim"] is None and paused["paused"]["batch_id"] == batch["id"]
    assert paused["paused"]["code"] == "ANTCONC_RUNNING"
    error(run.post("renew"), 409, "CLAIM_STALE")
    error(run.post("progress", step="run"), 409, "CLAIM_STALE")
    error(run.post("corpus-text", role="target"), 409, "CLAIM_STALE")
    assert run.action("resume")["state"] == "queued"
    assert run.take()["claim"] == 2 and run.id == result["id"]
    error(run.post("progress", step="settings", claim=1), 409, "CLAIM_STALE")
    assert ok(run.success(claim=1)) == result
    assert run.detail()["items"][0]["attempts"] == 1


def test_pause_stop(run):
    run.create()
    run.take()
    run.finish("pause", "LICENSE_PENDING")
    assert AC["path"] in run.detail()["pause"]["message"]
    assert run.action("stop")["state"] == "stopped"


@pytest.mark.parametrize(
    "outcome", ["cancelled", "succeeded", "failed", "pause", "expired"]
)
def test_stopping(run, outcome):
    run.create(2)
    run.take()
    assert run.action("stop")["state"] == "stopping"
    error(run.web.post(run.url + "/stop"), 409, "BATCH_STATE")
    with transaction() as db:
        lease = db.get(HelperItem, UUID(run.id)).lease_until
    assert ok(run.post("renew")) == {"stop": True}
    with transaction() as db:
        assert db.get(HelperItem, UUID(run.id)).lease_until == lease
    assert run.post("progress", step="upload").status_code == 204
    if outcome == "expired":
        run.expire()
        error(run.post("renew"), 409, "CLAIM_STALE")
    elif outcome == "succeeded":
        ok(run.success())
    else:
        run.finish(
            outcome,
            "UI_UNEXPECTED"
            if outcome == "pause"
            else "DIALOG_TIMEOUT"
            if outcome == "failed"
            else None,
        )
    batch = run.detail()
    assert (
        batch["state"] == "stopped" and batch["finished_at"] and batch["pause"] is None
    )
    expected = outcome if outcome in ("succeeded", "failed") else "cancelled"
    assert [i["state"] for i in batch["items"]] == [expected, "cancelled"]


@pytest.mark.parametrize("count", [1, 2])
def test_stop_before_expiry_poll(run, count):
    run.create(count)
    run.take()
    run.expire()
    assert run.take()["claim"] == 2
    run.expire()
    batch = run.action("stop")
    assert batch["state"] == "stopped"
    assert batch["counts"]["cancelled"] == count
    assert batch["items"][0]["failure"] is None
    error(run.post("renew"), 409, "CLAIM_STALE")


def test_expired_claim_and_lost(run):
    run.create()
    run.take()
    run.expire()
    batch = run.detail()
    assert batch["state"] == "running" and batch["items"][0]["state"] == "queued"
    error(run.success(), 409, "CLAIM_STALE")
    assert run.take()["claim"] == 2
    error(run.post("renew", claim=1), 409, "CLAIM_STALE")
    error(run.success(claim=1), 409, "CLAIM_STALE")
    run.expire()
    batch = ok(run.web.get(run.root))[0]
    assert batch["state"] == "done" and batch["counts"]["failed"] == 1
    assert run.detail()["items"][0]["failure"]["code"] == "HELPER_LOST"


def test_expiry_continues_next_item(run):
    batch = run.create(2)
    run.take()
    run.expire()
    run.take()
    run.expire()
    error(run.success(), 409, "CLAIM_STALE")
    assert run.detail()["state"] == "running"
    assert run.take()["item_id"] == batch["items"][1]["id"]


def test_done_retry(run):
    run.create(2)
    run.take()
    previous = run.finish("failed", "SETTINGS_MISMATCH", message="Case")
    assert "Case" in previous["failure"]["message"]
    run.take()
    ok(run.success())
    assert run.detail()["state"] == "done"
    batch = run.action("retry")
    assert batch["state"] == "queued" and not batch["finished_at"]
    assert (
        batch["items"][0]["attempts"] == 0 and batch["items"][1]["state"] == "succeeded"
    )
    assert run.take()["claim"] == 2 and run.id == previous["id"]
    assert ok(run.success(claim=1)) == previous
    assert ok(run.success())["attempts"] == 1
    assert run.detail()["counts"]["succeeded"] == 2
    error(run.web.post(run.url + "/retry"), 409, "BATCH_STATE")


@pytest.mark.parametrize(
    "invalid",
    [
        "screenshot",
        "export",
        "manifest",
        "bad_png",
        "bad_utf8",
        "bad_json",
        "hash",
        "incomplete",
    ],
)
def test_reject_artifacts(run, invalid):
    run.create()
    run.take()
    parts = files()
    if invalid in parts:
        del parts[invalid]
    elif invalid == "bad_png":
        parts["screenshot"] = ("bad.png", b"jpeg")
    elif invalid == "bad_utf8":
        parts = files(export=b"\xff")
    elif invalid == "bad_json":
        parts["manifest"] = ("bad.json", b"{")
    elif invalid == "incomplete":
        parts["manifest"] = ("bad.json", b"{}")
    else:
        parts["export"] = ("same.txt", WORD + b"extra")
    item = ok(run.success(parts))
    assert (
        item["state"] == "failed" and item["failure"]["code"] == "ARTIFACTS_INCOMPLETE"
    )
    assert item["artifacts"] is None and item["check"] is None
    assert ok(run.success()) == item
    assert not (data_dir() / "helper" / run.claim["batch_id"] / run.id / "1").exists()
    assert run.web.get(f"/api/helper-items/{run.id}/export").status_code == 404


def test_oversize(run, monkeypatch):
    run.create()
    run.take()
    for key in files():
        with monkeypatch.context() as patch:
            patch.setitem(helper.LIMITS, key, 1)
            error(run.success(), 413, "ARTIFACT_TOO_LARGE")
            assert run.detail()["state"] == "running"
    assert run.finish("failed", "UPLOAD_FAILED")["failure"]["code"] == "UPLOAD_FAILED"


def test_finish_rejects_before_reading_tail(run):
    run.create()
    run.take()

    async def send(chunks, headers):
        async def stream():
            for chunk in chunks:
                yield chunk
            pytest.fail("finish continued reading after rejection")

        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver"
        ) as client:
            return await client.post(
                run.path + "/finish", content=stream(), headers=headers
            )

    headers = {
        "Authorization": run.agent.headers["Authorization"],
        "Content-Type": "multipart/form-data; boundary=parts",
    }
    too_long = {**headers, "Content-Length": str(64 * 1024**2)}
    error(asyncio.run(send([], too_long)), 413, "ARTIFACT_TOO_LARGE")
    head = b'--parts\r\nContent-Disposition: form-data; name="manifest"; filename="file.json"\r\n\r\n'
    chunks = [head, b"x" * (512 * 1024), b"x" * (512 * 1024), b"x" * 256]
    error(asyncio.run(send(chunks, headers)), 413, "ARTIFACT_TOO_LARGE")
    assert ok(run.post("renew")) == {"stop": False}
    assert run.web.delete(H + "/devices/" + run.device).status_code == 204
    error(asyncio.run(send([], too_long)), 401, "DEVICE_REVOKED")


def test_same_file_names_and_failed_check(run):
    run.create()
    run.take()
    item = ok(run.success())
    run.create()
    run.take()
    other = ok(run.success(files(export=b"unexpected")))
    assert (
        other["state"] == "succeeded"
        and other["check"] is None
        and "无法识别" in other["check_error"]
    )
    assert run.web.get(item["artifacts"]["export"]).content == WORD
    assert run.web.get(other["artifacts"]["export"]).content == b"unexpected"
    assert other["artifacts"]["export"] != item["artifacts"]["export"]


def test_cluster_skips_check(run, owner, ca):  # noqa: F811
    stat = run_stat(
        owner, "breakdown", {"scope": scope(ca), "query": "cat", "by": "right1"}
    )
    run.create(items=[{"stat_id": stat["id"]}])
    assert not run.take()["recipe"]["checkable"]
    item = ok(run.success(files("Cluster", b"Cluster\tRank\tFreq\tRange\n")))
    assert item["state"] == "succeeded" and item["artifacts"]
    assert not item["check"] and not item["check_error"]


def test_corpus_job_binding(run, project):
    run.create(2)
    run.take()
    listing = f"/api/projects/{project['id']}/jobs?page_size=1"
    before = ok(run.web.get(listing))
    error(run.post("corpus-text", role="reference"), 404, "NOT_FOUND")
    jid = ok(run.post("corpus-text", role="target"))["job_id"]
    assert ok(run.post("corpus-text", role="target")) == {"job_id": jid}
    assert ok(run.web.get(listing)) == before
    error(run.web.get("/api/jobs/" + jid + "/download"), 404, "NOT_FOUND")
    with transaction() as db:
        job = db.get(Job, UUID(jid))
        assert (
            job.params["helper_item_id"] == run.id
            and str(job.owner_id) == run.web.user_id
        )
    path = run.path + "/corpus-text/" + jid
    response = run.agent.get(path + "?claim=1")
    assert response.status_code == 202 and response.json()["state"] == "queued"
    error(run.agent.get(run.path + f"/corpus-text/{uuid4()}?claim=1"), 404, "NOT_FOUND")
    drain()
    response = run.agent.get(path + "?claim=1")
    assert response.status_code == 200 and zipfile.is_zipfile(
        io.BytesIO(response.content)
    )
    run.expire()
    error(run.agent.get(path + "?claim=1"), 409, "CLAIM_STALE")
    assert run.take()["claim"] == 2
    error(run.agent.get(path + "?claim=2"), 404, "NOT_FOUND")
    assert ok(run.post("corpus-text", role="target"))["job_id"] != jid
    run.finish()
    run.take()
    error(
        run.agent.get(run.path + "/corpus-text/" + jid + "?claim=1"), 404, "NOT_FOUND"
    )


def test_corpus_job_unavailable(run):
    run.create()
    run.take()
    jid = ok(run.post("corpus-text", role="target"))["job_id"]
    path = run.path + "/corpus-text/" + jid + "?claim=1"
    drain()
    with transaction() as db:
        job = db.get(Job, UUID(jid))
        job.finished_at -= timedelta(days=100)
    error(run.agent.get(path), 409, "CORPUS_TEXT_UNAVAILABLE")
    with transaction() as db:
        job = db.get(Job, UUID(jid))
        job.state = "failed"
        job.error = {"code": "CORPUS_CHANGED", "message": "请重新打开复现步骤"}
    error(run.agent.get(path), 409, "CORPUS_TEXT_UNAVAILABLE", "请重新打开复现步骤")


def test_title_change_updates_version(run, ca):  # noqa: F811
    run.create(2)
    old = run.take()["corpora"][0]["content_version"]
    run.finish()
    with transaction() as db:
        db.scalar(
            select(Document).where(Document.corpus_id == UUID(ca["id"]))
        ).title = "改后的标题"
    assert run.take()["corpora"][0]["content_version"] != old


def test_stale_stat_at_claim_and_finish(run, ca):  # noqa: F811
    run.create(2)
    run.take()
    set_corpus(ca["id"], index_version="new")
    item = ok(run.success())
    assert (
        item["state"] == "succeeded"
        and item["check"] is None
        and "已变化" in item["check_error"]
    )
    assert run.poll() == {"claim": None}
    batch = run.detail()
    assert (
        batch["state"] == "done"
        and batch["items"][1]["failure"]["code"] == "INPUT_CHANGED"
    )


def test_private_artifacts_and_loss_of_access(owner, member, project, frequency):
    viewer = member("viewer")
    run = Run(viewer, project, frequency)
    run.create(2)
    run.take()
    item = ok(run.success())
    run.take()
    assert not ok(owner.get(run.root))
    error(owner.get(run.url), 404, "NOT_FOUND")
    error(owner.post(run.url + "/stop"), 404, "NOT_FOUND")
    error(
        owner.post(run.root, json={"device_id": run.device, "items": [run.item]}),
        404,
        "NOT_FOUND",
    )
    other, _ = connect(viewer)
    error(other.post(run.path + "/renew", json={"claim": 1}), 409, "CLAIM_STALE")
    assert (
        owner.delete(
            f"/api/projects/{project['id']}/members/{viewer.user_id}"
        ).status_code
        == 204
    )
    for client in (owner, viewer):
        for key in ("screenshot", "export", "manifest"):
            error(client.get(f"/api/helper-items/{item['id']}/{key}"), 404, "NOT_FOUND")
    error(viewer.get(run.url), 404, "NOT_FOUND")
    error(run.success(), 409, "CLAIM_STALE")
    with transaction() as db:
        batch = db.get(HelperBatch, UUID(run.claim["batch_id"]))
        assert batch.state == "stopped" and batch.items[1].state == "cancelled"


def test_maintenance(run):
    run.create(2)
    first = run.take()
    ok(run.success())
    run.take()
    root = data_dir() / "helper" / first["batch_id"]
    live = root / run.id / "1"
    old = root / run.id / "2"
    orphan = root / str(uuid4()) / "1"
    for folder in (live, old, orphan):
        folder.mkdir(parents=True)
    maintenance.remove_orphan_artifacts()
    assert not old.exists() and not orphan.exists()
    assert live.exists() and (root / first["item_id"] / "1" / "export.txt").exists()
    run.expire()
    maintenance.remove_orphan_artifacts()
    assert not live.exists()


def _searches(owner, project, corpus):
    definition = {"scope": scope(corpus), "query": "cat"}
    source = ok(owner.post("/api/search/recipe", json=definition))["source"]
    request = {
        **definition,
        "index_version": source["index_version"],
        "doc_sig": source["doc_sig"],
    }
    saved = ok(
        owner.post(
            f"/api/projects/{project['id']}/queries",
            json={"name": "检索猫", "definition": definition},
        )
    )
    return [{"saved_query_id": saved["id"]}, {"search": request}]


def test_saved_and_drawer_search(run, owner, project, ca):  # noqa: F811
    items = _searches(owner, project, ca)
    checked = ok(owner.post(run.root + "/check", json={"items": items}))
    assert len(checked) == 2 and all(row["ok"] for row in checked)
    run.create(items=items)
    for _ in items:
        claim = run.take()
        source = claim["recipe"]["source"]
        assert claim["recipe"]["tool"] == "KWIC"
        item = ok(run.success(files("KWIC", KWIC)))
        assert not item["check_error"], item
        check = ok(owner.get("/api/antconc-checks/" + item["check"]["id"]))
        assert check["target"]["search_key"] == source["search_key"]
        for key in ("created_at", "doc_sig", "index_version"):
            assert check["target"]["search"][key] == source[key]
    drain()
    assert all(i["check"]["state"] == "succeeded" for i in run.detail()["items"])


def test_preflight_rejects_entire_batch(run, owner, project, ca, fake_engine):  # noqa: F811
    saved, drawer = _searches(owner, project, ca)
    drawer["search"]["index_version"] = "changed"
    fake_engine.delay = 10000
    items = [run.item, saved, drawer]
    checked = ok(owner.post(run.root + "/check", json={"items": items}))
    assert (
        checked[0]["ok"] and not checked[1]["ok"] and "已失效" in checked[2]["reason"]
    )
    resp = owner.post(run.root, json={"items": items, "device_id": run.device})
    error(resp, 422, "BATCH_ITEM_REJECTED", "第 2 项")
    assert resp.json()["error"]["details"] == {
        k: checked[1][k] for k in ("index", "name", "reason")
    }
    assert not ok(owner.get(run.root))
    for invalid in ([], [run.item] * 51, [{**run.item, **saved}]):
        error(
            owner.post(run.root + "/check", json={"items": invalid}),
            422,
            "VALIDATION_ERROR",
        )


def test_cross_project(run, owner, project, ca):  # noqa: F811
    second = ok(owner.post("/api/projects", json={"name": "另一个课题"}))
    root = f"/api/projects/{second['id']}/helper-batches"
    for item in [run.item, *_searches(owner, project, ca)]:
        error(owner.post(root + "/check", json={"items": [item]}), 404, "NOT_FOUND")
        error(
            owner.post(root, json={"items": [item], "device_id": run.device}),
            404,
            "NOT_FOUND",
        )
    with transaction() as db:
        stat = db.get(StatResult, UUID(run.item["stat_id"]))
        stat.project_id = UUID(second["id"])
    error(
        owner.post(root, json={"items": [run.item], "device_id": run.device}),
        404,
        "NOT_FOUND",
    )


def test_create_rechecks_after_recipe(run, owner, project, ca, monkeypatch):  # noqa: F811
    _, drawer = _searches(owner, project, ca)
    original = helper.recipes.search_recipe

    def counted(db, user, request):
        data = original(db, user, request)
        # The device must remain available for renewal throughout cold counting.
        with transaction() as other:
            other.get(HelperDevice, UUID(run.device), with_for_update={"nowait": True})
        set_corpus(ca["id"], index_version="new")
        return data

    monkeypatch.setattr(helper.recipes, "search_recipe", counted)
    response = owner.post(run.root, json={"items": [drawer], "device_id": run.device})
    error(response, 422, "BATCH_ITEM_REJECTED")
    assert response.json()["error"]["details"]["index"] == 0
    assert not ok(owner.get(run.root))


def test_search_changed_after_creation(run, owner, project, ca):  # noqa: F811
    run.create(items=_searches(owner, project, ca))
    set_corpus(ca["id"], index_version="new")
    assert run.poll() == {"claim": None}
    assert run.detail()["counts"]["failed"] == 2


def test_be06_online_reference(run, owner, ca, admin, small_be06):  # noqa: F811
    ok(import_be06(admin, small_be06))
    stat = run_stat(
        owner, "keywords", {"target": scope(ca), "reference": {"wordlist": "be06"}}
    )
    run.create(items=[{"stat_id": stat["id"]}])
    claim = run.take()
    assert [c["role"] for c in claim["corpora"]] == ["target"]
    assert claim["recipe"]["corpora"][1]["get"] == "online"
    error(run.post("corpus-text", role="reference"), 404, "NOT_FOUND")


def test_skip_lost_project_before_claim(owner, member, project, frequency):
    viewer = member("viewer")
    run = Run(viewer, project, frequency)
    batch = run.create()
    assert (
        owner.delete(
            f"/api/projects/{project['id']}/members/{viewer.user_id}"
        ).status_code
        == 204
    )
    assert run.poll() == {"claim": None}
    with transaction() as db:
        stopped = db.get(HelperBatch, UUID(batch["id"]))
        assert stopped.state == "stopped" and stopped.items[0].state == "cancelled"


def test_preflight_outdated_and_unsupported(run, owner, ca):  # noqa: F811
    stat = run_stat(owner, "text_metrics", {"scope": scope(ca)})
    with transaction() as db:
        original = db.get(StatResult, UUID(run.item["stat_id"]))
        original.params = {**original.params, "schema": 1}
    items = [run.item, {"stat_id": stat["id"]}]
    result = ok(owner.post(run.root + "/check", json={"items": items}))
    assert all(not row["ok"] for row in result)
    assert (
        result[0]["reason"] == helper.stats.OUTDATED
        and "文本指标" in result[1]["reason"]
    )
    error(
        owner.post(run.root, json={"device_id": run.device, "items": items}),
        422,
        "BATCH_ITEM_REJECTED",
    )
    assert not ok(owner.get(run.root))


def test_all_batches(owner, member, project, frequency):
    viewer = member("viewer")
    run = Run(viewer, project, frequency)
    first = run.create()
    run.take()
    run.expire()
    Run(owner, project, frequency).create()
    other = ok(viewer.post("/api/projects", json={"name": "第二课题"}))
    corpus = make_corpus(viewer, other, "语料乙", {"b.txt": "a dog"})
    stat = run_stat(viewer, "frequency", {"scope": scope(corpus)})
    second = Run(viewer, other, stat).create()
    path = "/api/helper-batches"
    rows = ok(viewer.get(path))
    assert [r["id"] for r in rows] == [second["id"], first["id"]]
    assert [(r["project_id"], r["project_name"]) for r in rows] == [
        (other["id"], other["name"]),
        (project["id"], project["name"]),
    ]
    assert all("items" not in r for r in rows)
    assert rows[1]["counts"]["queued"] == 1
    assert (
        owner.delete(
            f"/api/projects/{project['id']}/members/{viewer.user_id}"
        ).status_code
        == 204
    )
    assert [r["id"] for r in ok(viewer.get(path))] == [second["id"]]
    assert viewer.delete(f"/api/projects/{other['id']}").status_code == 204
    assert not ok(viewer.get(path))


def test_screenshots(owner, member, project, frequency):
    viewer = member("viewer")
    run = Run(viewer, project, frequency)
    with transaction() as db:
        db.get(StatResult, UUID(frequency["id"])).name = "词频/测试:   甲.."
    batch = run.create(3)
    path = run.url + "/screenshots"
    error(viewer.get(path), 409, "BATCH_STATE", "还没有成功的截图")
    run.take()
    ok(run.success())
    run.take()
    run.finish()
    run.take()
    ok(run.success())
    error(owner.get(path), 404, "NOT_FOUND")
    response = viewer.get(path)
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    assert int(response.headers["content-length"]) == len(response.content)
    name = "AntConc 截图-词频_测试_ 甲.. 等 3 项.zip"
    assert batch["id"] in path
    assert response.headers[
        "content-disposition"
    ] == "attachment; filename*=UTF-8''" + quote(name)
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        assert archive.namelist() == ["1_词频_测试_ 甲.png", "3_词频_测试_ 甲.png"]
        assert all(archive.read(n) == PNG for n in archive.namelist())
    assert (
        owner.delete(
            f"/api/projects/{project['id']}/members/{viewer.user_id}"
        ).status_code
        == 204
    )
    error(viewer.get(path), 404, "NOT_FOUND")


def test_item_source(run, owner, project, ca):  # noqa: F811
    saved, drawer = _searches(owner, project, ca)
    batch = run.create(items=[run.item, saved, drawer])
    sources = [item["source"] for item in run.detail()["items"]]
    assert sources == [item["source"] for item in batch["items"]]
    assert sources[0] == {"kind": "stat", **run.item}
    for source in sources[1:]:
        assert source["kind"] == "search"
        request = source["search"]
        assert drawer["search"].items() <= request.items()
        assert request["sort"] == "right3" and request["sort_mode"] == "freq"
        assert ok(owner.post("/api/search/recipe", json=request))["supported"]


def test_pair_invalid_message(owner):
    response = owner.post(H + "/devices", json={"pair_code": "INVALID"})
    assert (
        error(response, 404, "PAIR_INVALID")
        == "配对码无效或已过期，请在助手窗口中查看新的配对码"
    )
