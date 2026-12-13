"""Demo project (contracts/p12.md §一.4): a platform admin opens one project they own to visitors without an
account. The demo visitor (users.is_demo, one system account from migration 0014) is a viewer of that project,
and every visitor gets a login session of it; services.api.auth.current_user refuses its writes
(DEMO_READ_ONLY). Settings live in the one demo_config row (id 1)."""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Request, Response
from pydantic import BaseModel
from sqlalchemy import delete, func, select

from services.api import audit
from services.api.access import member_role, require_admin
from services.api.auth import (
    COOKIE,
    CurrentUser,
    Db,
    me_view,
    start_session,
    token_hash,
)
from services.api.errors import ApiError
from services.api.models import (
    AgentSession,
    AnnotationLayer,
    Corpus,
    DemoConfig,
    KbDocument,
    LoginSession,
    Project,
    ProjectMember,
    SavedQuery,
    User,
)

router = APIRouter(prefix="/api")

DEFAULT_HINT = (
    "本平台采用邀请制。请联系课题组导师或平台管理员获取邀请链接，"
    "打开链接即可自行设置密码开通账号。"
)
SESSION_DAYS = 1
MAX_CONVERSATIONS = 3
MAX_HINT = 500


def demo_user(db) -> User:
    return db.scalar(select(User).where(User.is_demo))


def not_demo(user_id_column):
    """Condition: the user id is not the demo visitor's (member lists and counts leave it out)."""
    return user_id_column.not_in(select(User.id).where(User.is_demo))


def demo_project(db, cfg) -> Project | None:
    """The demo project while the demo is open, else None."""
    if cfg is None or cfg.project_id is None:
        return None
    project = db.get(Project, cfg.project_id)
    return project if project is not None and project.deleted_at is None else None


def can_set_demo(db, project, user) -> bool:
    """The user's own role in the project is owner (co-owners too) and the project is in use."""
    return (
        project.deleted_at is None and member_role(db, project.id, user.id) == "owner"
    )


def _locked_config(db) -> DemoConfig:
    return db.get(DemoConfig, 1, with_for_update=True, populate_existing=True)


def stop(db, user, request=None, project_id=None, reason=None) -> bool:
    """Close the demo (in the caller's transaction): the visitor leaves the project and loses every login
    session, project and conversations are cleared, audit demo.stop. With project_id, only when that
    project is the demo project (it is being deleted or changes owner). False when nothing was open."""
    cfg = _locked_config(db)
    if cfg is None or cfg.project_id is None:
        return False
    if project_id is not None and cfg.project_id != project_id:
        return False
    old = cfg.project_id
    visitor = demo_user(db)
    db.execute(
        delete(ProjectMember).where(
            ProjectMember.project_id == old, ProjectMember.user_id == visitor.id
        )
    )
    db.execute(delete(LoginSession).where(LoginSession.user_id == visitor.id))
    cfg.project_id, cfg.conversation_ids = None, []
    cfg.updated_by, cfg.updated_at = user.id, datetime.now(UTC)
    project = db.get(Project, old)
    audit.record(
        db,
        user,
        "demo.stop",
        "project",
        old,
        project.name if project else None,
        old,
        {"reason": reason} if reason else None,
        request,
    )
    return True


# ---- public ----


def _conversations(db, cfg, project):
    """The chosen conversations still in the project, in the admin's order: [{id, title}]."""
    titles = dict(
        db.execute(
            select(AgentSession.id, AgentSession.title).where(
                AgentSession.id.in_(cfg.conversation_ids),
                AgentSession.project_id == project.id,
            )
        ).all()
    )
    return [{"id": i, "title": titles[i]} for i in cfg.conversation_ids if i in titles]


@router.get("/demo")
def demo_info(db: Db):
    """No sign-in needed. signup_hint is the text in effect (the default when none is saved)."""
    cfg = db.get(DemoConfig, 1)
    hint = (cfg.signup_hint if cfg else None) or DEFAULT_HINT
    project = demo_project(db, cfg)
    if project is None:
        return {
            "open": False,
            "project_id": None,
            "project_name": None,
            "signup_hint": hint,
            "conversations": [],
        }
    return {
        "open": True,
        "project_id": project.id,
        "project_name": project.name,
        "signup_hint": hint,
        "conversations": _conversations(db, cfg, project),
    }


@router.post("/demo/session")
def demo_session(request: Request, response: Response, db: Db):
    """A login session of the demo visitor (SESSION_DAYS, same cookie as login; last_login_at, no audit).
    A valid session of a real account is kept: 409 ALREADY_SIGNED_IN."""
    now = datetime.now(UTC)
    raw = request.cookies.get(COOKIE)
    held = db.get(LoginSession, token_hash(raw)) if raw else None
    if held is not None and held.expires_at > now:
        holder = db.get(User, held.user_id)
        if holder is not None and not holder.is_demo:
            raise ApiError(409, "ALREADY_SIGNED_IN", "你已登录")
    # shared lock until the session is written: stop() (exclusive lock) waits for it and then deletes it,
    # or this request waits for stop() and sees the demo closed
    cfg = db.get(DemoConfig, 1, with_for_update={"read": True})
    if demo_project(db, cfg) is None:
        raise ApiError(404, "DEMO_CLOSED", "示例课题暂未开放")
    visitor = demo_user(db)
    if held is not None:  # an expired or earlier demo session of this browser
        db.delete(held)
    visitor.last_login_at = now
    start_session(db, visitor, response, SESSION_DAYS)
    db.commit()
    return me_view(visitor)


# ---- admin (browser session of a platform admin) ----


def _project_view(db, project):
    from services.api.admin import project_owner  # admin imports this module

    def count(model, *where):
        return db.scalar(select(func.count()).select_from(model).where(*where))

    owner = project_owner(db, project)
    return {
        "id": project.id,
        "name": project.name,
        "owner_email": owner["email"] if owner else None,
        "owner_name": owner["display_name"] if owner else None,
        "corpora": count(Corpus, Corpus.project_id == project.id),
        "layers": count(AnnotationLayer, AnnotationLayer.project_id == project.id),
        "documents": count(KbDocument, KbDocument.project_id == project.id),
        "queries": count(SavedQuery, SavedQuery.project_id == project.id),
        "members": count(
            ProjectMember,
            ProjectMember.project_id == project.id,
            not_demo(ProjectMember.user_id),
        ),
    }


def _admin_view(db):
    cfg = db.get(DemoConfig, 1)
    project = demo_project(db, cfg)
    return {
        "project": _project_view(db, project) if project else None,
        "conversation_ids": list(cfg.conversation_ids) if project else [],
        "signup_hint": cfg.signup_hint if cfg else None,
    }


@router.get("/admin/demo")
def admin_demo(user: CurrentUser, db: Db):
    """signup_hint: the saved text, null when none is saved (the default applies)."""
    require_admin(user)
    return _admin_view(db)


class DemoProjectInput(BaseModel):
    project_id: UUID


@router.put("/admin/demo")
def set_demo(body: DemoProjectInput, request: Request, user: CurrentUser, db: Db):
    """Open the demo on a live project the admin owns, or move it there: the visitor leaves the previous
    project (conversations cleared) and becomes a viewer of this one."""
    require_admin(user)
    # project first, then the config row: the order project delete and owner change take them in
    project = db.get(Project, body.project_id, with_for_update=True)
    if project is None or not can_set_demo(db, project, user):
        raise ApiError(
            409,
            "DEMO_PROJECT_INVALID",
            "只能把你担任负责人的使用中课题设为示例",
        )
    cfg = _locked_config(db)
    visitor = demo_user(db)
    previous = cfg.project_id
    if previous != project.id:
        if previous is not None:
            db.execute(
                delete(ProjectMember).where(
                    ProjectMember.project_id == previous,
                    ProjectMember.user_id == visitor.id,
                )
            )
        cfg.conversation_ids = []
    member = db.get(ProjectMember, (project.id, visitor.id))
    if member is None:
        db.add(ProjectMember(project_id=project.id, user_id=visitor.id, role="viewer"))
    else:
        member.role = "viewer"
    cfg.project_id = project.id
    cfg.updated_by, cfg.updated_at = user.id, datetime.now(UTC)
    audit.record(
        db,
        user,
        "demo.set",
        "project",
        project.id,
        project.name,
        project.id,
        {"from": str(previous) if previous else None},
        request,
    )
    db.commit()
    return _admin_view(db)


class DemoPatch(BaseModel):
    conversation_ids: list[UUID] | None = None
    signup_hint: str | None = None


@router.patch("/admin/demo")
def patch_demo(body: DemoPatch, user: CurrentUser, db: Db):
    """conversation_ids: at most MAX_CONVERSATIONS of the admin's own assistant conversations in the demo
    project; signup_hint: at most MAX_HINT characters, empty = the default text."""
    require_admin(user)
    cfg = _locked_config(db)
    if body.conversation_ids is not None:
        ids = list(dict.fromkeys(body.conversation_ids))
        own = set(
            db.scalars(  # none while the demo is closed (project_id IS NULL)
                select(AgentSession.id).where(
                    AgentSession.id.in_(ids),
                    AgentSession.owner_id == user.id,
                    AgentSession.project_id == cfg.project_id,
                )
            )
        )
        if len(ids) > MAX_CONVERSATIONS or not own.issuperset(ids):
            raise ApiError(
                422,
                "DEMO_CONVERSATION_INVALID",
                f"演示对话须是你在示例课题中的助手对话，最多 {MAX_CONVERSATIONS} 段",
            )
        cfg.conversation_ids = ids
    if body.signup_hint is not None:
        hint = body.signup_hint.strip()
        if len(hint) > MAX_HINT:
            raise ApiError(
                422, "VALIDATION_ERROR", f"获取账号说明不能超过 {MAX_HINT} 字"
            )
        cfg.signup_hint = hint or None
    cfg.updated_by, cfg.updated_at = user.id, datetime.now(UTC)
    db.commit()
    return _admin_view(db)


@router.delete("/admin/demo")
def stop_demo(request: Request, user: CurrentUser, db: Db):
    """Close the demo; repeating it changes nothing."""
    require_admin(user)
    stop(db, user, request)
    db.commit()
    return _admin_view(db)
