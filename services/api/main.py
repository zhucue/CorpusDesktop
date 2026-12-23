import logging
import re
import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request

from services.api import (
    admin,
    agent_auth,
    agreement,
    alignments,
    annotations,
    antconc_checks,
    audit,
    auth,
    corpora,
    demo,
    errors,
    excerpts,
    feedback,
    helper,
    invites,
    jobs,
    kb,
    kb_terms,
    label_sets,
    methods,
    projects,
    qdpx,
    reference_wordlists,
    replicate,
    samples,
    search,
    semantic,
    spans,
    stats,
    stoplists,
    subcorpora,
    system,
    usage,
    vocab,
)
from services.api.help import router as help_router

# invite tokens stay out of the access log (contracts/p12.md §7.1); nginx masks its own log the same way
INVITE_PATH = re.compile(r"^(/(?:invite|api/invites)/)[^/?#]+")


class MaskInviteTokens(logging.Filter):
    """uvicorn.access records carry (client, method, path, http version, status) as args."""

    def filter(self, record):
        args = record.args
        if isinstance(args, tuple) and len(args) == 5 and isinstance(args[2], str):
            record.args = (*args[:2], INVITE_PATH.sub(r"\1<token>", args[2]), *args[3:])
        return True


logging.getLogger("uvicorn.access").addFilter(MaskInviteTokens())


@asynccontextmanager
async def lifespan(_: FastAPI):
    from services.api.db import transaction

    with transaction() as db:
        label_sets.seed_builtin(db)
    search.searches.clear_dir()  # search result sets do not outlive the process
    threading.Thread(target=kb.warm_embeddings, daemon=True).start()
    yield


app = FastAPI(
    title="Corpus API",
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)
errors.install(app)


@app.middleware("http")
async def check_origin(request: Request, call_next):
    if auth.misplaced_device_token(request):
        return errors.error_response(401, "AUTH_REQUIRED", "令牌无效或已过期")
    if request.url.path.startswith("/api/") and auth.origin_rejected(request):
        return errors.error_response(403, "ORIGIN_REJECTED", "请求来源不被允许")
    return await call_next(request)


for module in (
    system,
    auth,
    agent_auth,
    admin,
    projects,
    corpora,
    subcorpora,
    search,
    reference_wordlists,  # before stats: /stats/reference-wordlists is not a stat id
    stats,
    stoplists,
    excerpts,
    replicate,
    antconc_checks,
    helper,
    qdpx,
    jobs,
    label_sets,
    annotations,
    spans,
    alignments,
    agreement,
    kb,
    kb_terms,
    methods,
    samples,
    audit,
    usage,
    feedback,
    demo,
    invites,
):
    app.include_router(module.router)
app.include_router(semantic.router)
app.include_router(vocab.router)
app.include_router(auth.users_router)
app.include_router(admin.ops_router)
app.include_router(projects.me_router)
app.include_router(help_router)
