"""Invite links (contracts/p12.md §二.4): platform admins create links with an expiry and a number of uses;
whoever opens one sets up their own account (no password change needed) and is signed in."""

import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from services.api import audit
from services.api.access import require_admin
from services.api.auth import (
    HASHER,
    CurrentUser,
    Db,
    me_view,
    normalize_email,
    start_session,
)
from services.api.errors import ApiError, not_found
from services.api.models import Invite, User

router = APIRouter(prefix="/api")

MAX_NOTE = 60
MAX_NAME = 60
INVITE_DAYS = (1, 7, 30)
MAX_USES = 200
TOKEN_BYTES = 24  # secrets.token_urlsafe(24): 32 characters of [A-Za-z0-9_-]
TOKEN_FORMAT = re.compile(r"[A-Za-z0-9_-]{32}")

# 410 code and message of each unusable status (the invite page shows the same text)
GONE = {
    "revoked": ("INVITE_REVOKED", "管理员已停用此链接，请联系管理员获取新链接。"),
    "expired": ("INVITE_EXPIRED", "该链接已于 {at} 过期，请联系管理员获取新链接。"),
    "used_up": (
        "INVITE_USED_UP",
        "该链接的 {n} 个名额已全部使用，请联系管理员获取新链接。",
    ),
}


def invite_status(invite: Invite, now: datetime) -> str:
    """revoked → expired → used_up → valid, in this order."""
    if invite.revoked_at is not None:
        return "revoked"
    if invite.expires_at <= now:
        return "expired"
    if invite.used_count >= invite.max_uses:
        return "used_up"
    return "valid"


def _valid(now):
    return (
        Invite.revoked_at.is_(None),
        Invite.expires_at > now,
        Invite.used_count < Invite.max_uses,
    )


def admin_invite_view(invite: Invite, now: datetime):
    return {
        "id": invite.id,
        "note": invite.note,
        "used": invite.used_count,
        "max_uses": invite.max_uses,
        "expires_at": invite.expires_at,
        "status": invite_status(invite, now),
        "token": invite.token,
        "created_at": invite.created_at,
    }


def _invite(db, invite_id) -> Invite:
    invite = db.get(Invite, invite_id)
    if invite is None:
        raise not_found("邀请链接")
    return invite


# ---- admin (browser session of a platform admin) ----


@router.get("/admin/invites")
def list_invites(user: CurrentUser, db: Db, status: Literal["valid", "all"] = "valid"):
    """Newest first; valid_count counts the valid links whatever `status` lists."""
    require_admin(user)
    now = datetime.now(UTC)
    stmt = select(Invite).order_by(Invite.created_at.desc(), Invite.id)
    if status == "valid":
        stmt = stmt.where(*_valid(now))
    items = [admin_invite_view(i, now) for i in db.scalars(stmt)]
    valid = db.scalar(select(func.count()).select_from(Invite).where(*_valid(now)))
    return {"items": items, "valid_count": valid}


class InviteInput(BaseModel):
    note: str
    days: int
    max_uses: int


@router.post("/admin/invites")
def create_invite(body: InviteInput, request: Request, user: CurrentUser, db: Db):
    require_admin(user)
    note = body.note.strip()
    if not 1 <= len(note) <= MAX_NOTE:
        raise ApiError(422, "VALIDATION_ERROR", f"备注须为 1 到 {MAX_NOTE} 字")
    if body.days not in INVITE_DAYS:
        raise ApiError(422, "VALIDATION_ERROR", "有效期只能选 1、7 或 30 天")
    if not 1 <= body.max_uses <= MAX_USES:
        raise ApiError(422, "VALIDATION_ERROR", f"可用次数须为 1 到 {MAX_USES}")
    now = datetime.now(UTC)
    invite = Invite(
        token=secrets.token_urlsafe(TOKEN_BYTES),
        note=note,
        expires_at=now + timedelta(days=body.days),
        max_uses=body.max_uses,
        created_by=user.id,
        created_at=now,
    )
    db.add(invite)
    db.flush()
    audit.record(
        db,
        user,
        "invite.create",
        "invite",
        invite.id,
        note,
        detail={"days": body.days, "max_uses": body.max_uses},
        request=request,
    )
    db.commit()
    return admin_invite_view(invite, now)


@router.post("/admin/invites/{invite_id}/revoke")
def revoke_invite(invite_id: UUID, request: Request, user: CurrentUser, db: Db):
    """Accounts opened with the link stay; revoking again changes nothing."""
    require_admin(user)
    invite = db.get(Invite, invite_id, with_for_update=True)
    if invite is None:
        raise not_found("邀请链接")
    now = datetime.now(UTC)
    if invite.revoked_at is None:
        invite.revoked_at = now
        audit.record(
            db, user, "invite.revoke", "invite", invite.id, invite.note, request=request
        )
    db.commit()
    return admin_invite_view(invite, now)


@router.get("/admin/invites/{invite_id}/users")
def invite_users(invite_id: UUID, user: CurrentUser, db: Db):
    """Accounts opened with the link, in the order they were opened."""
    require_admin(user)
    _invite(db, invite_id)
    users = db.scalars(
        select(User)
        .where(User.invite_id == invite_id)
        .order_by(User.created_at, User.email)
    )
    return {
        "items": [
            {
                "display_name": u.display_name,
                "email": u.email,
                "created_at": u.created_at,
            }
            for u in users
        ]
    }


# ---- public ----


def _find(db, token: str, lock=False) -> Invite:
    """The invite of a link token; a token not in the issued format is not looked up. 404 INVITE_INVALID."""
    if not TOKEN_FORMAT.fullmatch(token):
        raise ApiError(404, "INVITE_INVALID", "邀请链接无效")
    stmt = select(Invite).where(Invite.token == token)
    invite = db.scalar(stmt.with_for_update() if lock else stmt)
    if invite is None:
        raise ApiError(404, "INVITE_INVALID", "邀请链接无效")
    return invite


@router.get("/invites/{token}")
def get_invite(token: str, db: Db):
    invite = _find(db, token)
    return {
        "status": invite_status(invite, datetime.now(UTC)),
        "note": invite.note,
        "remaining": max(invite.max_uses - invite.used_count, 0),
        "max_uses": invite.max_uses,
        "expires_at": invite.expires_at,
    }


class RegisterInput(BaseModel):
    email: str = Field(max_length=254)
    display_name: str = Field(max_length=200)
    password: str = Field(max_length=4096)


def _gone(invite: Invite, status: str) -> ApiError:
    code, message = GONE[status]
    at = invite.expires_at.astimezone().strftime("%Y-%m-%d %H:%M")
    return ApiError(410, code, message.format(at=at, n=invite.max_uses))


@router.post("/invites/{token}/register")
def register(
    token: str, body: RegisterInput, request: Request, response: Response, db: Db
):
    """Open an account with the link and sign in (the login cookie and session length). The invite row is
    locked, so two requests racing for the last use get one account."""
    invite = _find(db, token, lock=True)
    now = datetime.now(UTC)
    status = invite_status(invite, now)
    if status != "valid":
        raise _gone(invite, status)
    try:
        email = normalize_email(body.email)
    except ValueError as e:
        raise ApiError(422, "VALIDATION_ERROR", str(e))
    name = body.display_name.strip()
    if not 1 <= len(name) <= MAX_NAME:
        raise ApiError(422, "VALIDATION_ERROR", f"姓名须为 1 到 {MAX_NAME} 字")
    if not 12 <= len(body.password) <= 1024:
        raise ApiError(422, "VALIDATION_ERROR", "密码长度须为 12 到 1024 位")
    taken = ApiError(409, "EMAIL_TAKEN", "该邮箱已注册，请直接登录")
    if db.scalar(select(User.id).where(User.email == email)):
        raise taken
    user = User(
        email=email,
        display_name=name,
        password_hash=HASHER.hash(body.password),
        must_change_password=False,
        invite_id=invite.id,
        last_login_at=now,
    )
    db.add(user)
    try:
        db.flush()
    except IntegrityError:  # the same email registered meanwhile through another link
        db.rollback()
        raise taken
    invite.used_count += 1
    audit.record(
        db, user, "user.register", "invite", invite.id, invite.note, request=request
    )
    start_session(db, user, response)
    db.commit()
    return me_view(user)
