"""Paired desktop devices and serialized AntConc batches (contracts/p13-3.md)."""

import hashlib
import io
import json
import secrets
import shutil
import tempfile
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, BinaryIO, Literal
from urllib.parse import quote, urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response, UploadFile
from fastapi.encoders import jsonable_encoder
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import AwareDatetime, BaseModel, Field, StringConstraints, ValidationError
from sqlalchemy import delete, func, select
from starlette.datastructures import UploadFile as FormFile
from starlette.formparsers import MultiPartException, MultiPartParser

from engine import replicate
from services.api import antconc_checks, auth, jobs, search, stats, views
from services.api import replicate as recipes
from services.api.access import human_only, project_role, require_project
from services.api.audit import client_ip
from services.api.auth import CurrentDevice, CurrentUser, Db
from services.api.db import data_dir
from services.api.errors import ApiError, not_found
from services.api.models import (
    AntconcCheck,
    Corpus,
    HelperBatch,
    HelperDevice,
    HelperItem,
    HelperPair,
    Job,
    Project,
    ProjectMember,
    SavedQuery,
    StatResult,
    Subcorpus,
    User,
)
from services.api.search import StrictInput
from services.api.storage import export_path

router = APIRouter(prefix="/api")
ARCHIVE = Path("/opt/helper.zip")
LEASE = 90
PAIR_SECONDS = 600
ACTIVE = ("queued", "running", "paused", "stopping")
STATES = ("queued", "running", "succeeded", "failed", "cancelled")
PAUSES = {
    "ANTCONC_NOT_FOUND": "未检测到 AntConc。请安装 AntConc 4.4.1 或 4.4.2 后，在桌面助手窗口中选择 AntConc.exe",
    "ANTCONC_VERSION": "检测到 AntConc {version}，桌面助手只支持 4.4.1、4.4.2",
    "ANTCONC_RUNNING": "本机 AntConc 正在运行。请先保存并关闭 AntConc，再点击“继续”",
    "LICENSE_PENDING": "请在这台电脑上自己打开 AntConc（{path}），阅读并点击 I Agree 接受许可协议，然后关闭 AntConc，再在网页上点击“继续”。桌面助手不会代为同意。",
    "UI_UNEXPECTED": "AntConc 界面与桌面助手预期不同，无法安全操作",
}
FAILURES = {
    "DIALOG_TIMEOUT": "对话框 30 秒内没有完成（如保存文件）",
    "SETTINGS_MISMATCH": "运行前读回的设置与任务不一致，已中止",
    "CORPUS_TEXT_UNAVAILABLE": "语料文本下载失败或已删除",
    "UPLOAD_FAILED": "截图或导出上传失败（已重试 3 次）",
}


def _browser(user: CurrentUser):
    human_only(user)
    if user.is_demo:
        raise ApiError(403, "DEMO_READ_ONLY", "示例课题只能浏览和检索")
    return user


Browser = Annotated[User, Depends(_browser)]
Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)
]


@router.get("/helper/download")
def download(request: Request, user: Browser):
    allowed = auth.allowed_origins()
    ref = urlsplit(request.headers.get("referer", ""))
    candidates = [
        request.headers.get("origin"),
        f"{ref.scheme}://{ref.netloc}",
        str(request.base_url).rstrip("/"),
    ]
    origin = next((o for o in candidates if o in allowed), None)
    if origin is None:
        # nginx's Host can lack the browser port.
        matches = [o for o in allowed if urlsplit(o).hostname == request.url.hostname]
        if len(matches) != 1:
            raise ApiError(403, "ORIGIN_REJECTED", "请求来源不被允许")
        origin = matches[0]
    if not ARCHIVE.is_file():
        raise ApiError(503, "HELPER_UNAVAILABLE", "桌面助手安装包暂不可用")
    buf = io.BytesIO(ARCHIVE.read_bytes())
    with zipfile.ZipFile(buf, "a") as archive:
        archive.writestr("config.json", json.dumps({"base_url": origin}))
    return Response(
        buf.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote('桌面助手.zip')}",
            "Cache-Control": "private, no-store",
        },
    )


class Version(StrictInput):
    helper_version: str = Field(min_length=1, max_length=100)
    windows: str = Field(min_length=1, max_length=200)


class Pair(Version):
    device_name: Name


class Confirm(StrictInput):
    pair_code: str


class Token(StrictInput):
    device_code: str


class Rename(StrictInput):
    name: Name


def _limited():
    return ApiError(429, "PAIR_TOO_MANY", "尝试次数过多，请 10 分钟后再试")


@router.post("/helper/pair")
def pair(body: Pair, request: Request, db: Db):
    ip = client_ip(request) or ""
    db.execute(select(func.pg_advisory_xact_lock(func.hashtext(f"pair:{ip}"))))
    now = datetime.now(UTC)
    db.execute(delete(HelperPair).where(HelperPair.expires_at <= now))
    if (
        db.scalar(
            select(func.count()).select_from(HelperPair).where(HelperPair.ip == ip)
        )
        >= 20
    ):
        raise _limited()
    code = "".join(secrets.choice("ABCDEFGHJKMNPQRSTUVWXYZ23456789") for _ in range(8))
    secret = secrets.token_urlsafe(32)
    db.add(
        HelperPair(
            device_code_hash=auth.token_hash(secret),
            pair_code=code,
            ip=ip,
            expires_at=now + timedelta(seconds=PAIR_SECONDS),
            **body.model_dump(),
        )
    )
    db.commit()
    return {
        "device_code": secret,
        "pair_code": f"{code[:4]}-{code[4:]}",
        "expires_in": PAIR_SECONDS,
        "interval": 3,
    }


def _device_view(device, *, brief=False):
    view = {
        "id": device.id,
        "name": device.name,
        "last_seen_at": device.last_seen_at,
        "online": not device.revoked_at
        and device.last_seen_at > datetime.now(UTC) - timedelta(seconds=60),
    }
    if not brief:
        view.update(
            created_at=device.created_at,
            helper_version=device.helper_version,
            windows=device.windows,
            antconc=device.antconc,
            libraries=device.libraries,
        )
    return view


# As in auth._rate_limit, one API process. Confirmation attempts serialize per user.
_failed_pairs: dict[UUID, list[datetime]] = {}


@router.post("/helper/devices")
def confirm(body: Confirm, user: Browser, db: Db):
    db.execute(select(func.pg_advisory_xact_lock(func.hashtext(f"confirm:{user.id}"))))
    now = datetime.now(UTC)
    recent = [
        t
        for t in _failed_pairs.get(user.id, ())
        if now - t < timedelta(seconds=PAIR_SECONDS)
    ]
    if len(recent) >= 10:
        raise _limited()
    code = body.pair_code.replace("-", "").replace(" ", "").upper()
    pending = db.scalar(
        select(HelperPair).where(HelperPair.pair_code == code).with_for_update()
    )
    if not pending or pending.expires_at <= datetime.now(UTC) or pending.device_id:
        _failed_pairs[user.id] = [*recent, now]
        if pending and pending.expires_at > now and pending.device_id:
            raise ApiError(409, "PAIR_USED", "配对码已使用")
        raise ApiError(
            404, "PAIR_INVALID", "配对码无效或已过期，请在助手窗口中查看新的配对码"
        )
    device = HelperDevice(
        user_id=user.id,
        name=pending.device_name,
        helper_version=pending.helper_version,
        windows=pending.windows,
        last_seen_at=now,
    )
    db.add(device)
    db.flush()
    pending.device_id = device.id
    db.commit()
    return _device_view(device)


@router.post("/helper/token")
def token(body: Token, db: Db):
    pending = db.get(
        HelperPair, auth.token_hash(body.device_code), with_for_update=True
    )
    if not pending or pending.expires_at <= datetime.now(UTC):
        raise ApiError(410, "PAIR_EXPIRED", "配对码已过期，请在桌面助手中重新获取")
    if not pending.device_id:
        return {"state": "pending"}
    device = db.get(HelperDevice, pending.device_id, with_for_update=True)
    if device.token_hash:
        raise ApiError(410, "PAIR_EXPIRED", "配对码已过期，请在桌面助手中重新获取")
    if device.revoked_at:
        raise ApiError(401, "DEVICE_REVOKED", "设备已断开，请重新配对")
    user = db.get(User, device.user_id)
    if user.disabled_at:
        raise ApiError(401, "ACCOUNT_DISABLED", "账号已停用，请联系管理员")
    raw = "hd_" + secrets.token_urlsafe(32)
    device.token_hash = auth.token_hash(raw)
    device.last_seen_at = datetime.now(UTC)
    db.commit()
    return {"state": "paired", "token": raw, "user_name": user.display_name}


def _device(db, user, device_id, *, lock=True):
    stmt = select(HelperDevice).where(
        HelperDevice.id == device_id,
        HelperDevice.user_id == user.id,
        HelperDevice.revoked_at.is_(None),
    )
    device = db.scalar(stmt.with_for_update() if lock else stmt)
    if not device:
        raise not_found("设备")
    return device


@router.get("/helper/devices")
def devices(user: Browser, db: Db):
    rows = db.scalars(
        select(HelperDevice)
        .where(HelperDevice.user_id == user.id, HelperDevice.revoked_at.is_(None))
        .order_by(HelperDevice.created_at.desc())
    )
    return [_device_view(d) for d in rows]


@router.patch("/helper/devices/{device_id}")
def rename(device_id: UUID, body: Rename, user: Browser, db: Db):
    device = _device(db, user, device_id)
    device.name = body.name
    db.commit()
    return _device_view(device)


@router.delete("/helper/devices/{device_id}", status_code=204)
def disconnect(device_id: UUID, user: Browser, db: Db):
    device = _device(db, user, device_id)
    device.revoked_at = datetime.now(UTC)
    for batch in _active_batches(db, device):
        _stop(batch)
    db.commit()
    return Response(status_code=204)


class Stat(StrictInput):
    stat_id: UUID


class Saved(StrictInput):
    saved_query_id: UUID


class DrawerSearch(search.SearchDefinition, search.Order):
    index_version: str
    doc_sig: str


class Drawer(StrictInput):
    search: DrawerSearch


class Items(StrictInput):
    items: list[Stat | Saved | Drawer] = Field(min_length=1, max_length=50)


class Create(Items):
    device_id: UUID
    name: str | None = None


def _scope_project(db, project_id, scope):
    cid = scope.get("corpus_id")
    if sid := scope.get("subcorpus_id"):
        sub = db.get(Subcorpus, sid)
        if sub:
            if sub.project_id != project_id:
                raise not_found("子库")
            cid = sub.corpus_id
    if cid:
        corpus = db.get(Corpus, cid)
        if corpus and corpus.project_id != project_id:
            raise not_found("语料库")


def _prepare(db, user, project_id, inputs):
    require_project(db, project_id, user)
    checks, items = [], []
    for index, body in enumerate(inputs):
        params = None
        if isinstance(body, Stat):
            stat = db.get(StatResult, body.stat_id)
            if not stat or stat.project_id != project_id:
                raise not_found("统计结果")
            snapshot = stat.params.get("snapshot") or {}
            for side in (
                stat.scope,
                stat.params.get("reference"),
                snapshot.get("target"),
                snapshot.get("reference"),
            ):
                if side:
                    _scope_project(db, project_id, side)
            name = stat.name or views._stat_summary(
                db, {**stat.params, "method": stat.method}
            )
        elif isinstance(body, Saved):
            saved = db.get(SavedQuery, body.saved_query_id)
            if not saved or saved.project_id != project_id:
                raise not_found("检索")
            view = views.saved_query_view(saved)
            name = saved.name
            params = {
                **view["definition"],
                **{key: view[key] for key in search.Order.model_fields},
            }
        else:
            params = body.search.model_dump(mode="json", exclude_none=True)
            name = f"KWIC · 「{body.search.query}」"
        try:
            if isinstance(body, Saved) and view["outdated"]:
                raise ApiError(409, "RESULT_OUTDATED", stats.OUTDATED)
            if params is None:
                recipe = recipes.stat_recipe(db, user, body.stat_id)
            else:
                _scope_project(db, project_id, params["scope"])
                request = recipes.SearchRecipeInput(project_id=project_id, **params)
                recipe = recipes.search_recipe(db, user, request)
                params = request.model_dump(
                    mode="json", exclude_none=True, exclude={"project_id"}
                )
                for key in ("index_version", "doc_sig", "created_at"):
                    params[key] = recipe["source"][key]
            name = recipe["source"]["name"]
            reason = recipe["reason"]
            if recipe["supported"]:
                items.append(
                    HelperItem(
                        position=index + 1,
                        recipe=jsonable_encoder(recipe),
                        search=jsonable_encoder(params),
                    )
                )
        except ApiError as exc:
            if exc.status == 404:
                raise
            reason = exc.message
        checks.append(
            {"index": index, "name": name, "ok": not reason, "reason": reason}
        )
    return checks, items


@router.post("/projects/{project_id}/helper-batches/check")
def preflight(project_id: UUID, body: Items, user: Browser, db: Db):
    return _prepare(db, user, project_id, body.items)[0]


def _rejected(row, reason):
    detail = {"index": row["index"], "name": row["name"], "reason": reason}
    return ApiError(
        422,
        "BATCH_ITEM_REJECTED",
        f"第 {row['index'] + 1} 项「{row['name']}」：{reason}",
        detail,
    )


@router.post("/projects/{project_id}/helper-batches")
def create(project_id: UUID, body: Create, user: Browser, db: Db):
    _device(db, user, body.device_id, lock=False)
    checks, items = _prepare(db, user, project_id, body.items)
    for row in checks:
        if not row["ok"]:
            raise _rejected(row, row["reason"])
    # Cold search counts can outlast a lease. Re-read inputs after locking, without recounting.
    db.expire_all()
    device = _device(db, user, body.device_id)
    require_project(db, project_id, user)
    for row, item in zip(checks, items, strict=True):
        try:
            _checked_inputs(db, project_id, item)
        except ApiError as exc:
            if exc.status == 404:
                raise
            raise _rejected(row, exc.message) from None
    name = (body.name or "").strip() or f"{checks[0]['name']} 等 {len(items)} 项"
    batch = HelperBatch(
        device_id=device.id, project_id=project_id, name=name, items=items
    )
    db.add(batch)
    db.flush()
    view = _batch_view(db, batch, device)
    db.commit()
    return view


def _item_view(db, item):
    if item.search:
        # created_at belongs to the check upload, not the search recipe request.
        source = {
            "kind": "search",
            "search": {k: v for k, v in item.search.items() if k != "created_at"},
        }
    else:
        source = {"kind": "stat", "stat_id": item.recipe["source"]["stat_id"]}
    check = artifacts = None
    if item.check_id and (record := db.get(AntconcCheck, item.check_id)):
        check = {
            "id": record.id,
            "state": db.get(Job, record.job_id).state,
            "summary": record.summary,
        }
    if item.success_claim:
        base = f"/api/helper-items/{item.id}"
        artifacts = {
            "screenshot": base + "/screenshot",
            "export": base + "/export",
            "manifest": item.manifest,
        }
    return jsonable_encoder(
        {
            "id": item.id,
            "position": item.position,
            "source": source,
            "name": item.recipe["source"]["name"],
            "tool": item.recipe["tool"],
            "state": item.state,
            "step": item.step,
            "attempts": item.attempts,
            "started_at": item.started_at,
            "finished_at": item.finished_at,
            "failure": item.failure,
            "artifacts": artifacts,
            "check": check,
            "check_error": item.check_error,
        }
    )


def _batch_view(db, batch, device, *, brief=False):
    counts = dict.fromkeys(STATES, 0)
    for item in batch.items:
        counts[item.state] += 1
    view = {
        "id": batch.id,
        "project_id": batch.project_id,
        "name": batch.name,
        "state": batch.state,
        "created_at": batch.created_at,
        "finished_at": batch.finished_at,
        "device": _device_view(device, brief=True),
        "counts": counts,
        "pause": batch.pause,
    }
    if not brief:
        view["items"] = [_item_view(db, item) for item in batch.items]
    return view


def _release(item, state, failure=None):
    item.released = True
    item.lease_until = None
    item.step = None
    item.state = state
    item.failure = failure
    if state == "queued":
        item.started_at = item.finished_at = None
    else:
        item.finished_at = datetime.now(UTC)


def _stop(batch):
    for item in batch.items:
        if item.state in ("queued", "running"):
            _release(item, "cancelled")
    batch.state, batch.pause, batch.finished_at = "stopped", None, datetime.now(UTC)


def _recompute(batch):
    if batch.state == "stopping" and all(i.released for i in batch.items):
        _stop(batch)
    elif batch.state in ("queued", "running") and all(
        i.state not in ("queued", "running") for i in batch.items
    ):
        batch.state, batch.finished_at = "done", datetime.now(UTC)


def _expire(batch):
    if batch.state not in ("running", "stopping"):
        return
    now = datetime.now(UTC)
    for item in batch.items:
        if not item.released and item.lease_until <= now:
            if batch.state == "stopping":
                _release(item, "cancelled")
            elif item.attempts < 2:
                _release(item, "queued")
            else:
                _release(
                    item,
                    "failed",
                    {
                        "code": "HELPER_LOST",
                        "message": "桌面助手连续两次中断（离线或被关闭）",
                    },
                )
    _recompute(batch)


def _active_batches(db, device):
    return db.scalars(
        select(HelperBatch)
        .where(HelperBatch.device_id == device.id, HelperBatch.state.in_(ACTIVE))
        .order_by(HelperBatch.created_at, HelperBatch.id)
    ).all()


def _load(db, user, batch_id, *, expire=True):
    device = db.scalar(
        select(HelperDevice)
        .join(HelperBatch)
        .where(HelperDevice.user_id == user.id, HelperBatch.id == batch_id)
        .with_for_update(of=HelperDevice)
    )
    if not device or not (batch := db.get(HelperBatch, batch_id)):
        raise not_found("批次")
    require_project(db, batch.project_id, user)
    if expire:
        _expire(batch)
    return batch, device


@router.get("/projects/{project_id}/helper-batches")
def listing(project_id: UUID, user: Browser, db: Db):
    require_project(db, project_id, user)
    devices = {
        d.id: d
        for d in db.scalars(
            select(HelperDevice)
            .where(
                HelperDevice.user_id == user.id,
                HelperDevice.id.in_(
                    select(HelperBatch.device_id).where(
                        HelperBatch.project_id == project_id
                    )
                ),
            )
            .order_by(HelperDevice.id)
            .with_for_update()
        )
    }
    batches = db.scalars(
        select(HelperBatch)
        .where(
            HelperBatch.device_id.in_(devices.keys()),
            HelperBatch.project_id == project_id,
        )
        .order_by(HelperBatch.created_at.desc())
    )
    result = []
    for batch in batches:
        _expire(batch)
        result.append(_batch_view(db, batch, devices[batch.device_id], brief=True))
    db.commit()
    return result


@router.get("/helper-batches")
def all_batches(user: Browser, db: Db):
    devices = {
        d.id: d
        for d in db.scalars(
            select(HelperDevice)
            .where(HelperDevice.user_id == user.id)
            .order_by(HelperDevice.id)
            .with_for_update()
        )
    }
    rows = db.execute(
        select(HelperBatch, Project.name)
        .join(Project, Project.id == HelperBatch.project_id)
        .join(ProjectMember, ProjectMember.project_id == Project.id)
        .where(
            HelperBatch.device_id.in_(devices.keys()),
            ProjectMember.user_id == user.id,
            Project.deleted_at.is_(None),
        )
        .order_by(HelperBatch.created_at.desc(), HelperBatch.id.desc())
    )
    result = []
    for batch, name in rows:
        _expire(batch)
        view = _batch_view(db, batch, devices[batch.device_id], brief=True)
        result.append({**view, "project_name": name})
    db.commit()
    return result


@router.get("/helper-batches/{batch_id}")
def detail(batch_id: UUID, user: Browser, db: Db):
    batch, device = _load(db, user, batch_id)
    view = _batch_view(db, batch, device)
    db.commit()
    return view


@router.post("/helper-batches/{batch_id}/{action}")
def change(
    batch_id: UUID, action: Literal["stop", "resume", "retry"], user: Browser, db: Db
):
    batch, device = _load(db, user, batch_id, expire=action != "stop")
    failed = [i for i in batch.items if i.state == "failed"]
    if action == "stop" and batch.state in ("queued", "paused", "running"):
        now = datetime.now(UTC)
        if batch.state == "running" and any(
            not i.released and i.lease_until > now for i in batch.items
        ):
            batch.state = "stopping"
        else:
            _stop(batch)
    elif action == "resume" and batch.state == "paused":
        batch.state, batch.pause = "queued", None
    elif (
        action == "retry" and batch.state == "done" and failed and not device.revoked_at
    ):
        for item in failed:
            _release(item, "queued")
            item.attempts = 0
        batch.state, batch.finished_at = "queued", None
    else:
        messages = {
            "queued": "批次正在排队，可以停止",
            "running": "批次正在运行，可以停止",
            "paused": "批次已暂停，可以继续或停止",
            "stopping": "批次正在停止，等当前一项结束",
            "stopped": "批次已停止，可以删除",
            "done": "批次已结束，可以重试失败项或删除"
            if failed
            else "批次已结束，可以删除",
        }
        db.commit()
        raise ApiError(
            409,
            "BATCH_STATE",
            "设备已断开，请重新配对" if device.revoked_at else messages[batch.state],
        )
    view = _batch_view(db, batch, device)
    db.commit()
    return view


@router.delete("/helper-batches/{batch_id}", status_code=204)
def remove(batch_id: UUID, user: Browser, db: Db):
    batch, _ = _load(db, user, batch_id)
    if batch.state not in ("done", "stopped"):
        db.commit()
        raise ApiError(409, "BATCH_ACTIVE", "批次未结束，停止后才能删除")
    db.delete(batch)
    db.commit()
    shutil.rmtree(data_dir() / "helper" / str(batch_id), ignore_errors=True)
    return Response(status_code=204)


FILES = {
    "screenshot": "screenshot.png",
    "export": "export.txt",
    "manifest": "manifest.json",
}


def _folder(item, claim):
    return data_dir() / "helper" / str(item.batch_id) / str(item.id) / str(claim)


def _archive_file():
    # Up to 50 PNGs of 10 MB each. Keep the file open until the response is sent.
    with tempfile.TemporaryFile(dir=data_dir()) as buf:
        yield buf


@router.get("/helper-batches/{batch_id}/screenshots")
def screenshots(
    batch_id: UUID,
    user: Browser,
    db: Db,
    buf: Annotated[BinaryIO, Depends(_archive_file)],
):
    batch, _ = _load(db, user, batch_id)
    items = [i for i in batch.items if i.success_claim]
    if not items:
        db.commit()
        raise ApiError(409, "BATCH_STATE", "还没有成功的截图")
    with zipfile.ZipFile(buf, "w") as archive:
        for item in items:
            path = _folder(item, item.success_claim) / FILES["screenshot"]
            if not path.is_file():
                raise not_found("截图")
            name = replicate.clean_name(item.recipe["source"]["name"])
            archive.write(path, f"{item.position}_{name}.png")
    db.commit()
    size = buf.tell()
    buf.seek(0)
    filename = f"AntConc 截图-{replicate.clean_name(batch.name)}.zip"
    return StreamingResponse(
        iter(lambda: buf.read(1024 * 1024), b""),
        media_type="application/zip",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}",
            "Content-Length": str(size),
        },
    )


@router.get("/helper-items/{item_id}/{kind}")
def artifact(
    item_id: UUID,
    kind: Literal["screenshot", "export", "manifest"],
    user: Browser,
    db: Db,
):
    item = db.scalar(
        select(HelperItem)
        .join(HelperBatch)
        .join(HelperDevice)
        .where(
            HelperDevice.user_id == user.id,
            HelperItem.id == item_id,
            HelperItem.state == "succeeded",
        )
    )
    if not item:
        raise not_found("产物")
    require_project(db, db.get(HelperBatch, item.batch_id).project_id, user)
    path = _folder(item, item.success_claim) / FILES[kind]
    if not path.is_file():
        raise not_found("产物")
    name = replicate.clean_name(item.recipe["source"]["name"])
    return FileResponse(
        path,
        filename=f"{item.position}_{name}{path.suffix}",
        content_disposition_type="attachment" if kind == "export" else "inline",
    )


class AntConc(StrictInput):
    path: str
    version: str
    sha256: str


class Library(StrictInput):
    name: str
    scope_name: str
    content_version: str
    built_at: AwareDatetime


class Report(Version):
    antconc: AntConc | None
    libraries: list[Library]


def _checked_inputs(db, project_id, item):
    if item.search:
        body = recipes.CorpusTextInput.model_validate(
            item.recipe["corpora"][0]["download"]
        )
        return {"target": recipes.checked_documents(db, project_id, body)}
    stat = db.get(StatResult, UUID(item.recipe["source"]["stat_id"]))
    if not stat or stat.project_id != project_id:
        raise not_found("统计结果")
    stats.check_current(stat)
    _, documents = recipes.stat_inputs(db, stat)
    return documents


def _corpora(db, batch, item):
    documents = _checked_inputs(db, batch.project_id, item)
    result = []
    for side in item.recipe["corpora"]:
        if side["get"] != "download":
            continue
        docs = documents[side["role"]]
        names = [
            replicate.document_filename(i, len(docs), doc.title)
            for i, doc in enumerate(docs, 1)
        ]
        key = [side["download"][k] for k in ("scope", "index_version", "doc_sig")]
        version = hashlib.sha256(
            json.dumps([*key, names], sort_keys=True).encode()
        ).hexdigest()[:16]
        result.append(
            {
                **{k: side[k] for k in ("role", "name", "files", "tokens")},
                "content_version": version,
            }
        )
    return result


def _claim(db, device):
    user = db.get(User, device.user_id)
    batches = _active_batches(db, device)
    for batch in batches:
        _expire(batch)
        if batch.state in ACTIVE and not project_role(db, batch.project_id, user):
            _stop(batch)
    if any(
        batch.state == "running"
        and any(not i.released for i in batch.items)
        or batch.state == "stopping"
        for batch in batches
    ):
        return {"claim": None}
    for batch in batches:
        if batch.state == "paused":
            return {"claim": None, "paused": {"batch_id": batch.id, **batch.pause}}
    for batch in batches:
        if batch.state not in ("queued", "running"):
            continue
        for item in batch.items:
            if item.state != "queued":
                continue
            try:
                corpora = _corpora(db, batch, item)
            except ApiError:
                _release(
                    item,
                    "failed",
                    {
                        "code": "INPUT_CHANGED",
                        "message": "结果的语料已变化，请重新计算后再运行",
                    },
                )
                _recompute(batch)
                continue
            batch.state = item.state = "running"
            item.claim += 1
            item.attempts += 1
            item.started_at = datetime.now(UTC)
            item.lease_until = item.started_at + timedelta(seconds=LEASE)
            item.released = False
            item.corpus_jobs = {}
            return {
                "claim": {
                    "item_id": item.id,
                    "batch_id": batch.id,
                    "claim": item.claim,
                    "lease_seconds": LEASE,
                    "recipe": item.recipe,
                    "corpora": corpora,
                }
            }
    return {"claim": None}


@router.post("/helper/next")
def next_item(body: Report, device: CurrentDevice, db: Db):
    device.helper_version, device.windows = body.helper_version, body.windows
    device.antconc = body.antconc.model_dump() if body.antconc else None
    device.libraries = [lib.model_dump(mode="json") for lib in body.libraries]
    result = _claim(db, device)
    db.commit()
    return result


class Claim(StrictInput):
    claim: int = Field(ge=1)


class Progress(Claim):
    step: Literal["corpus", "build", "settings", "run", "export", "upload"]


class CorpusText(Claim):
    role: Literal["target", "reference"]


def _claimed(db, device, item_id, claim, *, finish=False):
    row = db.execute(
        select(HelperItem, HelperBatch)
        .join(HelperBatch)
        .where(HelperItem.id == item_id, HelperBatch.device_id == device.id)
    ).one_or_none()
    if row:
        item, batch = row
        if not project_role(db, batch.project_id, db.get(User, device.user_id)):
            if batch.state in ACTIVE:
                _stop(batch)
        else:
            if finish and str(claim) in item.outcomes:
                return item, batch
            _expire(batch)
            if claim == item.claim and not item.released:
                return item, batch
    # A rejected late request can itself be the first observer of an expired lease.
    db.commit()
    raise ApiError(409, "CLAIM_STALE", "这一项已被重新领取或已结束")


@router.post("/helper/items/{item_id}/renew")
def renew(item_id: UUID, body: Claim, device: CurrentDevice, db: Db):
    item, batch = _claimed(db, device, item_id, body.claim)
    stop = batch.state == "stopping"
    if not stop:
        item.lease_until = datetime.now(UTC) + timedelta(seconds=LEASE)
    db.commit()
    return {"stop": stop}


@router.post("/helper/items/{item_id}/progress", status_code=204)
def progress(item_id: UUID, body: Progress, device: CurrentDevice, db: Db):
    item, _ = _claimed(db, device, item_id, body.claim)
    item.step = body.step
    db.commit()
    return Response(status_code=204)


@router.post("/helper/items/{item_id}/corpus-text")
def corpus_text(item_id: UUID, body: CorpusText, device: CurrentDevice, db: Db):
    item, batch = _claimed(db, device, item_id, body.claim)
    side = next(
        (
            s
            for s in item.recipe["corpora"]
            if s["role"] == body.role and s["get"] == "download"
        ),
        None,
    )
    if not side:
        raise not_found("语料文本")
    if body.role not in item.corpus_jobs:
        job = recipes.enqueue_corpus_text(
            db,
            batch.project_id,
            device.user_id,
            recipes.CorpusTextInput.model_validate(side["download"]),
            helper_item_id=item.id,
        )
        item.corpus_jobs = {
            **item.corpus_jobs,
            body.role: {"claim": body.claim, "job_id": str(job.id)},
        }
    db.commit()
    return {"job_id": item.corpus_jobs[body.role]["job_id"]}


@router.get("/helper/items/{item_id}/corpus-text/{job_id}")
def text_file(item_id: UUID, job_id: UUID, claim: int, device: CurrentDevice, db: Db):
    item, _ = _claimed(db, device, item_id, claim)
    if {"claim": claim, "job_id": str(job_id)} not in item.corpus_jobs.values():
        raise not_found("任务")
    job = db.get(Job, job_id)
    db.commit()
    if job and job.state in jobs.ACTIVE:
        return JSONResponse({"state": job.state, "progress": job.progress}, 202)
    path = export_path(job_id, "zip")
    cutoff = datetime.now(UTC) - timedelta(days=jobs.export_retention_days())
    if (
        not job
        or job.state != "succeeded"
        or not path.is_file()
        or not job.finished_at
        or job.finished_at <= cutoff
    ):
        error = job and job.error
        raise ApiError(
            409,
            "CORPUS_TEXT_UNAVAILABLE",
            (error or {}).get("message") or "语料文本下载失败或已删除",
        )
    return FileResponse(
        path, media_type="application/zip", filename=job.result["filename"]
    )


class Finish(Claim):
    outcome: Literal["succeeded", "failed", "cancelled", "pause"]
    code: str | None = None
    message: str | None = None


LIMITS = {
    "screenshot": 10 * 1024**2,
    "export": antconc_checks.MAX_BYTES,
    "manifest": 1024**2,
}
FORM_OVERHEAD = 64 * 1024  # boundaries, headers and the finish fields


def _too_large():
    return ApiError(
        413,
        "ARTIFACT_TOO_LARGE",
        "截图不超过 10 MB，导出不超过 50 MB，清单不超过 1 MB；请缩小语料范围后重新运行",
    )


class _ArtifactParser(MultiPartParser):
    # Starlette's max_part_size only limits non-file fields.
    def on_part_begin(self):
        super().on_part_begin()
        self.part_size = 0

    def on_part_data(self, data, start, end):
        self.part_size += end - start
        if self.part_size > LIMITS.get(self._current_part.field_name, FORM_OVERHEAD):
            raise _too_large()
        super().on_part_data(data, start, end)


async def _bounded_stream(request, limit):
    async for chunk in request.stream():
        limit -= len(chunk)
        if limit < 0:
            raise _too_large()
        yield chunk


async def _finish_body(
    request: Request, _: Annotated[None, Depends(auth.verify_device_upload)]
):
    multipart = request.headers.get("content-type", "").startswith(
        "multipart/form-data"
    )
    limit = FORM_OVERHEAD + (sum(LIMITS.values()) if multipart else 0)
    try:
        length = int(request.headers.get("content-length", "0"))
    except ValueError:
        raise ApiError(400, "BAD_REQUEST", "请求长度无效") from None
    if length > limit:
        raise _too_large()
    stream = _bounded_stream(request, limit)
    if multipart:
        parser = _ArtifactParser(request.headers, stream, max_files=3, max_fields=5)
        try:
            form = await parser.parse()
        except MultiPartException:
            raise ApiError(400, "BAD_REQUEST", "上传表单无效") from None
        try:
            try:
                body = Finish(claim=form.get("claim"), outcome=form.get("outcome"))
            except ValidationError:
                raise ApiError(
                    422, "VALIDATION_ERROR", "领取代次或结束方式无效"
                ) from None
            yield body, form
        finally:
            await form.close()
    else:
        raw = bytearray()
        async for chunk in stream:
            raw.extend(chunk)
        try:
            body = Finish.model_validate_json(raw)
        except ValidationError:
            raise ApiError(422, "VALIDATION_ERROR", "领取代次或结束方式无效") from None
        yield body, {}


class Panel(BaseModel):
    name: str
    files: int
    tokens: int


class Readback(BaseModel):
    tool: str
    settings: dict[str, dict[str, str | bool | int | float]]
    corpora: dict[Literal["target", "reference"], Panel]


class Window(BaseModel):
    physical: tuple[int, int]
    logical: tuple[int, int]
    scale: float = Field(gt=0, allow_inf_nan=False)


class Export(BaseModel):
    filename: str
    sha256: str
    rows: int = Field(ge=0)


class Screenshot(BaseModel):
    sha256: str
    size: tuple[int, int]


class Manifest(BaseModel):
    helper_version: str
    windows_version: str
    antconc: AntConc
    window: Window
    readback: Readback
    export: Export
    screenshot: Screenshot
    started_at: AwareDatetime
    captured_at: AwareDatetime

    def summary(self):
        return {
            "antconc_version": self.antconc.version,
            "captured_at": self.captured_at.isoformat(),
            "scale": self.window.scale,
            "window": self.window.model_dump(mode="json", exclude={"scale"}),
            "corpora": [
                {"role": k, **v.model_dump()} for k, v in self.readback.corpora.items()
            ],
            "tool": self.readback.tool,
            "settings": [
                {
                    "area": area,
                    "control": key,
                    "value": ("勾" if value else "不勾")
                    if isinstance(value, bool)
                    else str(value),
                }
                for area, group in self.readback.settings.items()
                for key, value in group.items()
            ],
        }


def _publish(item, form):
    if not all(isinstance(form.get(k), FormFile) and form[k].size for k in FILES):
        return None
    folder = _folder(item, item.claim)
    folder.mkdir(parents=True, exist_ok=True)
    parts = {key: folder / (name + ".tmp") for key, name in FILES.items()}
    try:
        for key, path in parts.items():
            with path.open("wb") as out:
                shutil.copyfileobj(form[key].file, out)
        with parts["screenshot"].open("rb") as png:
            if png.read(8) != b"\x89PNG\r\n\x1a\n":
                return None
        with parts["export"].open(encoding="utf-8") as export:
            while export.read(65536):
                pass
        manifest = Manifest.model_validate_json(parts["manifest"].read_bytes())
        readback = manifest.readback
        if (
            readback.tool != item.recipe["tool"]
            or not readback.settings
            or set(readback.corpora) != {c["role"] for c in item.recipe["corpora"]}
        ):
            return None
        for key in ("screenshot", "export"):
            with parts[key].open("rb") as stream:
                if (
                    hashlib.file_digest(stream, "sha256").hexdigest()
                    != getattr(manifest, key).sha256
                ):
                    return None
        for key, path in parts.items():
            path.replace(folder / FILES[key])
        item.success_claim = item.claim
        item.manifest = manifest.summary()
        return manifest
    except (UnicodeDecodeError, ValidationError):
        return None
    finally:
        if not item.success_claim:
            shutil.rmtree(folder, ignore_errors=True)


def _auto_check(db, device, batch, item, manifest):
    if not item.recipe["checkable"]:
        return
    path = _folder(item, item.claim) / FILES["export"]
    with path.open("rb") as file:
        upload = antconc_checks.Upload(
            file=UploadFile(
                file, filename=manifest.export.filename, size=path.stat().st_size
            ),
            stat_id=item.recipe["source"].get("stat_id"),
            search=json.dumps(item.search) if item.search else None,
        )
        try:
            check, _ = antconc_checks.create_check(
                db, db.get(User, device.user_id), batch.project_id, upload
            )
            item.check_id = check.id
        except ApiError as exc:
            item.check_error = exc.message


def _issue(device, body):
    messages = PAUSES if body.outcome == "pause" else FAILURES
    if body.code not in messages:
        raise ApiError(422, "VALIDATION_ERROR", "失败类型与结束方式不符")
    antconc = device.antconc or {}
    extra = body.message or ""
    message = messages[body.code].format(
        version=extra or antconc.get("version", "未知"),
        path=antconc.get("path") or extra or "AntConc.exe",
    )
    if extra and extra not in message:
        message += "。" + extra
    return {"code": body.code, "message": message}


@router.post("/helper/items/{item_id}/finish")
def finish(
    item_id: UUID,
    payload: Annotated[tuple, Depends(_finish_body)],
    request: Request,
    db: Db,
):
    body, form = payload
    device = auth.current_device(request, db)
    item, batch = _claimed(db, device, item_id, body.claim, finish=True)
    key = str(body.claim)
    if key in item.outcomes:
        db.commit()
        return item.outcomes[key]
    if body.outcome == "succeeded":
        manifest = _publish(item, form)
        if manifest:
            _release(item, "succeeded")
            _auto_check(db, device, batch, item, manifest)
        else:
            _release(
                item,
                "failed",
                {
                    "code": "ARTIFACTS_INCOMPLETE",
                    "message": "截图、导出或来源清单缺失或不对应",
                },
            )
    elif body.outcome == "failed":
        _release(item, "failed", _issue(device, body))
    elif body.outcome == "pause" and batch.state != "stopping":
        batch.pause = _issue(device, body)
        batch.state = "paused"
        item.attempts -= 1
        _release(item, "queued")
    elif batch.state == "stopping":
        _release(item, "cancelled")
    else:
        raise ApiError(409, "BATCH_STATE", "批次正在运行，可以停止")
    _recompute(batch)
    result = _item_view(db, item)
    item.outcomes = {**item.outcomes, key: result}
    db.commit()
    return result
