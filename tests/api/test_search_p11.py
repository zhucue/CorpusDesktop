"""P11 search (contracts/p11.md §一): attribute queries store their result set like any other, exports read the
result set, 简繁通查 and the page's span marks. Real CWB index (needs cqp)."""

import csv
import io
import shutil
import uuid

import pytest

from tests.api.conftest import drain, upload
from tests.api.test_search_cwb import text, view, wait_complete

pytestmark = pytest.mark.skipif(not shutil.which("cqp"), reason="CWB not installed")


def _real(monkeypatch, fake_engine, pos="NOUN"):
    from engine import nlp

    def annotate(doc, progress=None):
        fake_engine.annotate(doc)
        for s in doc.sentences:
            for t in s.tokens:
                t.pos = pos

    monkeypatch.setattr(nlp, "annotate", annotate)
    monkeypatch.setattr(
        nlp, "annotate_many", lambda docs, progress=None: [annotate(d) for d in docs]
    )


@pytest.fixture
def en(monkeypatch, fake_engine, owner, project):
    _real(monkeypatch, fake_engine)
    c = owner.post(
        f"/api/projects/{project['id']}/corpora", json={"name": "c", "language": "en"}
    ).json()
    upload(owner, c["id"], {"a.txt": text(0), "b.txt": text(1)})
    drain()
    assert owner.get(f"/api/corpora/{c['id']}").json()["status"] == "ready"
    return c


def test_pure_attribute_pages_from_the_result_set(en, owner, fake_engine):
    calls = fake_engine.calls
    req = {
        "scope": {"corpus_id": en["id"]},
        "query": "{pos=NOUN}",
        "sort": "position",
        "page_size": 50,
    }
    first = owner.post("/api/search", json=req).json()
    total = sum(not w.isdigit() for d in (0, 1) for w in text(d).split())
    assert first["counts"] == {
        "hits": total,
        "sentences": 60,
        "documents": 2,
        "complete": True,
        "substring_hits": None,
    }
    assert len(calls) == 1
    polled = {**req, "search_id": first["search_id"]}
    pages = [
        owner.post("/api/search", json={**polled, "page": p}).json() for p in (2, 3, 4)
    ]
    assert len(calls) == 1  # paging does not search again
    once = owner.post("/api/search", json={**req, "page_size": 200}).json()
    paged = [h for p in [first, *pages] for h in view(p["items"])]
    assert paged == view(once["items"])
    hit = first["items"][2]  # the third word of either document
    assert hit["left"] and hit["right"] and hit["match"].split() == ["language"]


def test_pure_attribute_counts_in_the_background(en, owner, fake_engine):
    """Past COUNT_TIMEOUT the count runs once in the background."""
    hold = fake_engine.hold()
    req = {"scope": {"corpus_id": en["id"]}, "query": "{pos=NOUN}", "page_size": 20}
    first = owner.post("/api/search", json=req).json()
    assert first["counts"]["complete"] is False and not first["counts"].get("failed")
    polled = {**req, "search_id": first["search_id"]}
    again = owner.post("/api/search", json=polled).json()
    assert again["counts"]["complete"] is False
    hold.set()
    done = wait_complete(owner, polled)
    assert fake_engine.counts() == 1
    assert done["counts"]["hits"] == sum(
        not w.isdigit() for d in (0, 1) for w in text(d).split()
    )
    assert len(done["items"]) == 20
    fake_engine.delay = 0
    once = owner.post("/api/search", json={**req, "page_size": 20}).json()
    assert view(once["items"]) == view(done["items"])


def test_parallel_context_stays_in_the_sentence(
    monkeypatch, fake_engine, owner, project
):
    _real(monkeypatch, fake_engine)
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "p", "language": "en", "parallel": True},
    ).json()
    lines = "\n".join(
        f"the red book number {i} is here\t第{i}本红色的书在这里" for i in range(6)
    )
    r = owner.post(
        f"/api/corpora/{c['id']}/documents",
        files=[("files", ("t.tmx", lines.encode(), "text/plain"))],
    )
    assert r.status_code < 300, r.text
    drain()
    body = {"scope": {"corpus_id": c["id"]}, "query": "{pos=NOUN}", "page_size": 200}
    items = owner.post("/api/search", json=body).json()["items"]
    assert items
    sides = {side for line in lines.split("\n") for side in line.split("\t")}
    assert {h["left"] + h["match"] + h["right"] for h in items} == sides


def test_export_reads_the_result_set(en, owner, fake_engine):
    calls = fake_engine.calls
    req = {"scope": {"corpus_id": en["id"]}, "query": "language"}
    page = owner.post("/api/search", json={**req, "page_size": 5}).json()
    hits = page["counts"]["hits"]
    assert len(calls) == 1
    job = owner.post("/api/search/export", json={**req, "format": "csv"}).json()
    drain()
    done = owner.get(f"/api/jobs/{job['id']}").json()
    assert done["state"] == "succeeded", done
    assert done["result"]["rows"] == hits
    assert len(calls) == 1  # the worker read the stored rows
    rows = list(
        csv.reader(
            io.StringIO(
                owner.get(f"/api/jobs/{job['id']}/download").content.decode("utf-8-sig")
            )
        )
    )
    assert rows[0][0].startswith(
        "查询式：language；匹配方式：整词；区分大小写：否；不跨句、不跨标点：否；简繁通查：否；范围：c；"
        f"排序：右 1–3（按模式频次）；语境：10 个词；命中：{hits}；"
    )
    assert len(rows) - 3 == hits

    other = owner.post(
        "/api/search/export",
        json={**req, "query": "language +More", "format": "csv"},
    ).json()
    drain()
    assert owner.get(f"/api/jobs/{other['id']}").json()["state"] == "succeeded"
    assert len(calls) == 2  # no result set: computed once in the worker


@pytest.fixture
def zh(monkeypatch, fake_engine, owner, project):
    _real(monkeypatch, fake_engine, pos="n")
    c = owner.post(
        f"/api/projects/{project['id']}/corpora", json={"name": "z", "language": "zh"}
    ).json()
    upload(
        owner,
        c["id"],
        {"a.txt": "我们 学习 语言\n他們 研究 語言學\n语言 很 美\n文化 與 語言"},
    )
    drain()
    return c


def test_script_variants(zh, owner):
    """简繁通查: off unless asked for; hits = the simplified and traditional searches together."""

    def count(q, **kw):
        body = {"scope": {"corpus_id": zh["id"]}, "query": q, **kw}
        r = owner.post("/api/search", json=body).json()
        return r

    both = count("语言", script_variants=True)
    assert both["script_variants"] is True and both["searched_query"] == "语言|語言"
    simp, trad = count("语言"), count("語言")
    assert simp["script_variants"] is False and simp["searched_query"] == "语言"
    # whole words: 語言學 is another one
    assert (simp["counts"]["hits"], trad["counts"]["hits"]) == (2, 1)
    assert both["counts"]["hits"] == 3
    assert {h["match"].strip() for h in both["items"]} == {"语言", "語言"}
    assert count("語言", script_variants=True)["counts"]["hits"] == 3


def test_span_marks_one_request_per_page(owner, project, fake_engine):
    c = owner.post(
        f"/api/projects/{project['id']}/corpora", json={"name": "s", "language": "en"}
    ).json()
    upload(owner, c["id"], {"a.txt": "One two three.\nFour five six."})
    drain()
    from tests.api.test_p5 import label_set, make_layer

    labels = label_set(owner, "learner-errors")
    label = labels["labels"][0]["id"]
    lid = make_layer(
        owner,
        project,
        corpus_id=c["id"],
        kind="span",
        name="片段",
        label_set_id=labels["id"],
    )["id"]
    docs = owner.get(f"/api/corpora/{c['id']}/documents").json()["items"]
    doc = docs[0]["id"]
    for a, b in ((0, 3), (19, 23)):
        r = owner.post(
            f"/api/layers/{lid}/spans",
            json={"document_id": doc, "start_cp": a, "end_cp": b, "label": label},
        )
        assert r.status_code < 300, r.text
    body = {
        "layer_id": lid,
        "sentences": [
            {"document_id": doc, "sentence_index": 0},
            {"document_id": doc, "sentence_index": 1},
        ],
    }
    r = owner.post("/api/search/span-marks", json=body)
    assert r.status_code == 200, r.text
    got = {i["sentence_index"]: i["spans"] for i in r.json()["items"]}
    assert [(s["start_cp"], s["end_cp"], s["label"]) for s in got[0]] == [(0, 3, label)]
    assert [(s["start_cp"], s["end_cp"]) for s in got[1]] == [(19, 23)]


def test_frequency_merges_case_unless_asked(monkeypatch, fake_engine, owner, project):
    """英文频次 The / the 合并（默认）；case_sensitive 时分开；合并行回到例句的计数等于频次。"""
    from tests.api.test_stats_p10_api import run_stat

    _real(monkeypatch, fake_engine)
    c = owner.post(
        f"/api/projects/{project['id']}/corpora", json={"name": "e", "language": "en"}
    ).json()
    upload(owner, c["id"], {"a.txt": "The cat sat\nthe dog ran\nA cat saw the dog"})
    drain()
    scope = {"corpus_id": c["id"]}
    merged = run_stat(owner, "frequency", {"scope": scope, "dispersion": False})
    rows = {r["key"]: r for r in merged["rows"]}
    assert rows["the"]["values"]["freq"] == 3 and "The" not in rows
    q = rows["the"]["search"]["query"]
    hits = owner.post("/api/search", json={"scope": scope, "query": q}).json()
    assert hits["counts"]["hits"] == 3
    exact = run_stat(
        owner,
        "frequency",
        {"scope": scope, "dispersion": False, "case_sensitive": True},
    )
    rows = {r["key"]: r["values"]["freq"] for r in exact["rows"]}
    assert (rows["the"], rows["The"]) == (2, 1)


def test_frequency_rows_reopen_their_own_spelling(zh, owner):
    """Without 简繁通查 a frequency row's query counts that row's words."""
    from tests.api.test_stats_p10_api import run_stat

    scope = {"corpus_id": zh["id"]}
    stat = run_stat(owner, "frequency", {"scope": scope, "dispersion": False})
    rows = {r["key"]: r for r in stat["rows"]}
    assert rows["语言"]["values"]["freq"] == 2 and rows["語言"]["values"]["freq"] == 1
    for key in ("语言", "語言"):
        q = rows[key]["search"]["query"]
        r = owner.post("/api/search", json={"scope": scope, "query": q}).json()
        assert r["script_variants"] is False
        assert r["counts"]["hits"] == rows[key]["values"]["freq"], q


def test_limited_rows_fill_up_past_a_translation_condition(en, owner):
    """A first page with a translation condition reads on until enough rows are left."""
    from services.api.db import session
    from services.api.models import User
    from services.api.search import Scope, SearchDefinition, plan_request

    with session() as db:
        user = db.get(User, owner.user_id)
        _, plan = plan_request(
            db,
            user,
            SearchDefinition(scope=Scope(corpus_id=en["id"]), query="{pos=NOUN}"),
        )
        seq = plan.words()
        every = list(plan.rows(db, seq, timeout=20))
        first_doc = every[0].doc_id
        # leave out every sentence of the first document: the first rows in corpus order all go
        plan.aligned = ("-", plan)
        out = {(r.doc_id, r.sentence) for r in every if r.doc_id == first_doc}
        rows = plan.first_rows(db, seq, ("-", out), 5)
        assert rows == [r for r in every if r.doc_id != first_doc][:5]
        assert len(rows) == 5


def rebuild(client, corpus_id, fake_engine):
    """The index built again from the same texts with other annotations, so under another version."""
    from engine import cwb
    from engine.model import Document
    from engine.words import project as words_of
    from services.api.db import transaction
    from services.api.models import Corpus
    from services.api.storage import corpus_key, index_dir

    docs = []
    stored = client.get(f"/api/corpora/{corpus_id}/documents").json()["items"]
    ids = {d["title"]: d["id"] for d in stored}
    for n in range(len(ids)):
        docs.append(Document("ab"[n], "en", text(n), {}, []))
        fake_engine.annotate(docs[-1])
    words = [words_of(d, "text") for d in docs]
    home, key = index_dir(corpus_id), corpus_key(corpus_id)
    version = cwb.build(home, key, words, [ids[d.title] for d in docs]).index_version
    with transaction() as db:  # as the index job does
        db.get(Corpus, uuid.UUID(corpus_id)).index_version = version
    return version


def test_export_recomputes_after_a_rebuilt_index(en, owner, fake_engine):
    calls = fake_engine.calls
    req = {"scope": {"corpus_id": en["id"]}, "query": "language"}
    page = owner.post("/api/search", json={**req, "page_size": 5}).json()
    hits = page["counts"]["hits"]
    job = owner.post("/api/search/export", json={**req, "format": "csv"}).json()
    before = owner.get(f"/api/corpora/{en['id']}").json()["index_version"]
    assert rebuild(owner, en["id"], fake_engine) != before  # before the job runs
    drain()
    done = owner.get(f"/api/jobs/{job['id']}").json()
    assert done["state"] == "succeeded" and done["result"]["rows"] == hits
    assert len(calls) == 2  # computed again in the worker
