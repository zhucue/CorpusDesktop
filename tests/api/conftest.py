"""API tests run against a real PostgreSQL (TEST_DATABASE_URL) and CWB; engine parsing and NLP are faked.

Local: docker compose -f deploy/compose.yaml --env-file deploy/.env up -d postgres
       TEST_DATABASE_URL=postgresql+psycopg://corpus:<password>@127.0.0.1:15432/corpus_test uv run pytest tests/api
Docker: docker compose -f deploy/compose.yaml run --rm test
"""

import importlib
import os
import re
import subprocess
import sys
import threading
import types
from pathlib import Path

import pytest

TEST_URL = os.environ.get("TEST_DATABASE_URL")
if not TEST_URL:
    collect_ignore_glob = ["test_*.py"]
else:
    os.environ["DATABASE_URL"] = TEST_URL
    os.environ["PUBLIC_ORIGIN"] = "http://testserver"

import engine

# engine modules still under construction must not block API tests; every function used is faked below.
for _name in ("cwb", "nlp", "parsers", "query"):
    try:
        importlib.import_module(f"engine.{_name}")
    except ImportError:
        _mod = types.ModuleType(f"engine.{_name}")
        sys.modules[f"engine.{_name}"] = _mod
        setattr(engine, _name, _mod)

from engine import antconc, nlp, parsers
from engine import model as em

ORIGIN = "http://testserver"
PASSWORD = "correct horse battery"


@pytest.fixture(scope="session")
def database(tmp_path_factory):
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, text
    from sqlalchemy.engine import make_url

    url = make_url(TEST_URL)
    admin = create_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        if not conn.scalar(
            text("SELECT 1 FROM pg_database WHERE datname = :n"), {"n": url.database}
        ):
            conn.execute(text(f'CREATE DATABASE "{url.database}"'))
    admin.dispose()
    eng = create_engine(url)
    with eng.begin() as conn:
        conn.execute(text("DROP SCHEMA public CASCADE; CREATE SCHEMA public"))
    eng.dispose()
    command.upgrade(Config("services/api/alembic.ini"), "head")
    os.environ["DATA_DIR"] = str(tmp_path_factory.mktemp("data"))
    return TEST_URL


@pytest.fixture(autouse=True)
def clean(database):
    from sqlalchemy import text

    from services.api.db import engine as db_engine
    from services.api.db import transaction
    from services.api.label_sets import seed_builtin
    from services.api.search import searches

    with db_engine().begin() as conn:
        conn.execute(
            text(
                "TRUNCATE users, login_sessions, projects, project_members, corpora, documents,"
                " sentences, tokens, sentence_alignments, subcorpora, saved_queries, jobs,"
                " stat_results, excerpts, agent_sessions, agent_messages, agent_tokens,"
                " label_sets, annotation_layers, annotations, kb_documents, kb_chunks, kb_terms,"
                " note_refs, llm_usage, audit_logs, feedback, stoplists, reference_wordlists,"
                " reference_wordlist_entries CASCADE"
            )
        )
    with transaction() as db:
        seed_builtin(db)
    searches.clear()


# ---- fake engine ----


class FakeEngine:
    """Parsing and NLP without models. The index and its searches are the real ones, watched and held up here."""

    def __init__(self):
        self.calls = []  # complete searches: the query and the options of search_rows
        self.delay = 0  # seconds a complete search takes; TimeoutExpired below it
        self.gate = (
            None  # Event complete searches wait for (a test holds the background count)
        )
        self.contexts = []

    def parse(self, path, *, language, metadata, mapping=None):
        path = Path(path)
        if path.suffix in (
            ".csv",
            ".tsv",
        ):  # the real table parser: column mapping is under test
            from engine.parsers import table

            delimiter = table.delimiter_for(path.name)
            return table.parse(path, language, dict(metadata), delimiter, mapping), []
        content = path.read_text(encoding="utf-8")
        if content.startswith("FAIL"):
            raise parsers.ParseError(f"{path.name} 无法解析")
        if path.suffix == ".tmx":  # fake parallel format: "en\tzh" per line
            en_lines, zh_lines, alignments = [], [], []
            for i, line in enumerate(content.strip().splitlines()):
                en, zh = line.split("\t")
                en_lines.append((en, f"en{i}"))
                zh_lines.append((zh, f"zh{i}"))
                alignments.append(em.Alignment(f"en{i}", f"zh{i}"))
            docs = [
                self._doc(path.stem + "-en", "en", en_lines, metadata),
                self._doc(path.stem + "-zh", "zh", zh_lines, metadata),
            ]
            return docs, alignments
        return [
            em.Document(path.stem, language, content.strip(), dict(metadata), [])
        ], []

    @staticmethod
    def _doc(title, language, lines, metadata):
        text, sentences = "", []
        for line, ext in lines:
            start = len(text)
            text += line + "\n"
            sentences.append(em.Sentence(start, start + len(line), [], ext))
        return em.Document(title, language, text, dict(metadata), sentences)

    def annotate(self, doc, progress=None):
        if not doc.sentences:
            for m in re.finditer(r"[^\n]+", doc.text):
                doc.sentences.append(em.Sentence(m.start(), m.end(), []))
        for s in doc.sentences:
            if not s.tokens:
                for m in re.finditer(r"\S+", doc.text[s.start : s.end]):
                    s.tokens.append(
                        em.Token(s.start + m.start(), s.start + m.end(), m.group())
                    )

    def hold(self):
        """From now on every search counts in the background, and there only once the returned event is set."""
        from services.api import search

        self.delay, self.gate = search.COUNT_TIMEOUT + 1, threading.Event()
        return self.gate

    def counts(self):
        """Counts that ran in the background."""
        from services.api import search

        return sum(c["timeout"] == search.FULL_TIMEOUT for c in self.calls)

    def watch(self, monkeypatch):
        sequence, fake = antconc.CwbWordSequence, self
        search_rows, hits = sequence.search_rows, sequence.hits

        def watched_rows(seq, ast, **options):
            fake.calls.append({"query": ast.anchor.text, **options})
            if options["timeout"] < fake.delay:
                raise subprocess.TimeoutExpired("search", options["timeout"])
            if fake.gate is not None:
                assert fake.gate.wait(30)
            return search_rows(seq, ast, **options)

        def watched_hits(seq, rows, texts, context):
            fake.contexts.append(context)
            return hits(seq, rows, texts, context)

        monkeypatch.setattr(sequence, "search_rows", watched_rows)
        monkeypatch.setattr(sequence, "hits", watched_hits)


@pytest.fixture(autouse=True)
def fake_engine(monkeypatch):
    fake = FakeEngine()
    if not hasattr(parsers, "ParseError"):
        monkeypatch.setattr(
            parsers, "ParseError", type("ParseError", (ValueError,), {}), raising=False
        )
    monkeypatch.setattr(parsers, "parse", fake.parse, raising=False)
    monkeypatch.setattr(nlp, "annotate", fake.annotate, raising=False)
    monkeypatch.setattr(
        nlp,
        "annotate_many",
        lambda docs, progress=None: [fake.annotate(d) for d in docs],
        raising=False,
    )
    fake.watch(monkeypatch)
    return fake


# ---- users and clients ----


@pytest.fixture
def make_user():
    from fastapi.testclient import TestClient

    from services.api.auth import HASHER
    from services.api.db import transaction
    from services.api.main import app
    from services.api.models import User

    def make(email, admin=False, login=True):
        with transaction() as db:
            user = User(
                email=email,
                display_name=email.split("@")[0],
                password_hash=HASHER.hash(PASSWORD),
                is_admin=admin,
            )
            db.add(user)
        client = TestClient(app, headers={"Origin": ORIGIN})
        client.user_id = str(user.id)
        if login:
            r = client.post(
                "/api/auth/login", json={"email": email, "password": PASSWORD}
            )
            assert r.status_code == 200, r.text
        return client

    return make


@pytest.fixture
def owner(make_user):
    return make_user("owner@example.edu")


@pytest.fixture
def project(owner):
    return owner.post("/api/projects", json={"name": "毕业论文"}).json()


@pytest.fixture
def member(make_user, owner, project):
    """member(role) → logged-in client holding that role in `project`."""

    def make(role):
        client = make_user(f"{role}@example.edu")
        r = owner.put(
            f"/api/projects/{project['id']}/members/{client.user_id}",
            json={"role": role},
        )
        assert r.status_code == 200, r.text
        return client

    return make


def due_indexes():
    """Bring only delayed metadata rebuilds forward before a test drains the queue."""
    from sqlalchemy import select

    from services.api.db import transaction
    from services.api.models import Job

    with transaction() as db:
        for job in db.scalars(
            select(Job).where(
                Job.kind == "index",
                Job.state == "queued",
                Job.params.has_key("not_before"),
            )
        ):
            job.params = {**job.params, "not_before": 0}


def drain():
    """Run queued jobs in-process until the queue is empty."""
    from services.worker.main import run_once

    for _ in range(50):
        if not run_once():
            return
    raise AssertionError("job queue did not drain")


def upload(client, corpus_id, files, **form):
    """files: {name: text}"""
    return client.post(
        f"/api/corpora/{corpus_id}/documents",
        files=[
            ("files", (name, body.encode(), "text/plain"))
            for name, body in files.items()
        ],
        data=form,
    )
