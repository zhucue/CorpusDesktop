"""Reject partial search requests and new independent search implementations."""

import ast
from pathlib import Path
from typing import get_args

from fastapi import FastAPI
from pydantic import BaseModel

from services.api.main import app
from services.api.search import SearchDefinition
from tests.api.test_p15_consistency import SEARCH_ROUTES

FIELDS = {
    "query",
    "queries",
    "node",
    "match",
    "no_cross",
    "script_variants",
    "aligned",
    "collocate",
    "search_query",
}
EXEMPT = {
    "/api/search/parse",  # syntax check, no hits
    "/api/search/semantic",  # vector similarity
    "/api/projects/{project_id}/kb/search",  # knowledge base, not a corpus query
}


def inspect_model(model, path, bad, ancestors=()):
    if not isinstance(model, type) or not issubclass(model, BaseModel):
        found = False
        for arg in get_args(model):
            found |= inspect_model(arg, path, bad, ancestors)
        return found
    if model in ancestors:
        return False
    if issubclass(model, SearchDefinition):
        return True
    found = False
    for name, field in model.model_fields.items():
        here = f"{path}.{name}"
        if name in FIELDS:
            bad.append(here)
        found |= inspect_model(field.annotation, here, bad, (*ancestors, model))
    return found


def inspect_routes(api):
    bad = []
    paths = set()
    for entry in api.routes:
        routes = (
            entry.effective_route_contexts()
            if hasattr(entry, "effective_route_contexts")
            else [entry]
        )
        for route in routes:
            original = getattr(route, "original_route", route)
            if not getattr(original, "body_field", None) or route.path in EXEMPT:
                continue
            if inspect_model(
                original.body_field.field_info.annotation, route.path, bad
            ):
                paths.add(route.path)
    return bad, paths


def test_search_routes():
    bad, paths = inspect_routes(app)
    assert not bad, bad
    assert paths == set(SEARCH_ROUTES)


# Readers of search hits and parsers of generated row syntax.
ALLOWED = {
    ("services/api/search.py", "parse_query", "parse"),
    ("services/api/search.py", "parse_view", "parse"),
    ("services/api/search.py", "_spellings", "parse"),
    ("services/api/search.py", "rows", "search_rows"),
    ("services/api/search.py", "_other_script", "count_hits"),
    ("services/worker/stats_tasks.py", "link", "parse"),
    ("engine/antconc.py", "_slot_value", "parse"),
    ("engine/antconc.py", "substring_hits", "count_hits"),
}


def calls(source, path):
    tree = ast.parse(source)
    parents = {
        child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)
    }
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        name = getattr(func, "attr", getattr(func, "id", None))
        if name not in ("plan_hits", "search_rows", "count_hits") and not (
            name == "parse"
            and isinstance(func, ast.Attribute)
            and ast.unparse(func.value).split(".")[-1] == "query"
        ):
            continue
        owner = node
        while owner in parents and not isinstance(
            owner, ast.FunctionDef | ast.AsyncFunctionDef
        ):
            owner = parents[owner]
        yield path, getattr(owner, "name", ""), name


def test_search_calls():
    root = Path(__file__).resolve().parents[2]
    found = {
        call
        for folder in ("services", "engine")
        for file in (root / folder).rglob("*.py")
        if "node_modules" not in file.parts
        for call in calls(
            file.read_text(encoding="utf8"), file.relative_to(root).as_posix()
        )
    }
    assert found == ALLOWED


def test_detect_bypasses():
    class Bad(BaseModel):
        query: str

    temporary = FastAPI()

    @temporary.post("/test")
    def example(body: list[Bad | int] | None):
        pass

    assert inspect_routes(temporary)[0] == ["/test.query"]
    forbidden = list(
        calls(
            "def endpoint(renamed): return plan_hits(renamed)", "services/api/test.py"
        )
    )
    assert forbidden == [("services/api/test.py", "endpoint", "plan_hits")]
    assert forbidden[0] not in ALLOWED
