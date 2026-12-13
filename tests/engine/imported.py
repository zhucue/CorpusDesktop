"""Fixture built: a corpus imported once per run through the upload API with the production parser and annotation
(Stanza, jieba), read back from the database as the index job reads it, with its index. Tests that use it need the fixtures owner and project of tests/api/conftest.py."""

from types import SimpleNamespace

import pytest
from sqlalchemy import select

from engine import cwb, words
from services.api.db import session
from services.api.models import Document
from services.worker.tasks import _load_documents, source_of
from tests.api.conftest import drain, upload
from tests.api.test_p13_acceptance_api import _corpus as import_benchmark
from tests.engine import test_antconc_acceptance as acc
from tests.engine.antconc import loader
from tests.engine.test_words import FIX

# the AntConc word list of each benchmark corpus; CoNLL-U samples by language
EEB = {"eeb_en": "eeb.t2.wordlist_en", "eeb_zh_icu": "eeb.t2.wordlist_zh"}
CONLLU = {"ud_en_ewt_sample": "en", "zh_sample": "zh"}
EEB_EN = pytest.param("eeb_en", marks=pytest.mark.nlp)
EEB_BOTH = [EEB_EN, "eeb_zh_icu"]

_built = {}


@pytest.fixture(params=[*EEB_BOTH, *CONLLU])
def built(request, tmp_path_factory):
    key = request.param
    if key not in _built:
        if key in EEB:
            acc._available(loader.get(EEB[key]))
        client = request.getfixturevalue("owner")
        project_ = request.getfixturevalue("project")
        _built[key] = _build(key, client, project_, tmp_path_factory.mktemp(key))
    return _built[key]


def _build(key, client, project_, root):
    if key in EEB:
        corpus_id = import_benchmark(client, project_, key)["corpus_id"]
    else:
        corpus_id = _import_conllu(client, project_, key)
    view = client.get(f"/api/corpora/{corpus_id}").json()
    with session() as db:
        rows = db.execute(
            select(Document.id, Document.token_count)
            .where(Document.corpus_id == corpus_id)
            .order_by(Document.created_at, Document.id)
        ).all()
    run = SimpleNamespace(progress=lambda *a: None)
    docs = [(str(i), d) for i, d in _load_documents(rows, run)]
    info = cwb.build(
        root,
        key,
        (words.project(d, source_of(d)) for _, d in docs),
        (i for i, _ in docs),
    )
    return SimpleNamespace(key=key, root=root, docs=docs, view=view, info=info)


def _import_conllu(client, project_, key):
    name = key.replace("_", "-") + ".conllu"
    r = client.post(
        f"/api/projects/{project_['id']}/corpora",
        json={"name": key, "language": CONLLU[key]},
    )
    corpus_id = r.json()["id"]
    r = upload(client, corpus_id, {name: (FIX / name).read_text(encoding="utf-8")})
    assert r.status_code == 200, r.text
    drain()
    job = client.get(f"/api/jobs/{r.json()['id']}").json()
    assert job["state"] == "succeeded", job
    return corpus_id
