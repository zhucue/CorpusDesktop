"""Interrupted index builds, reads while a build is queued and mutable annotation layers."""

import json
import re
from pathlib import Path
from uuid import UUID

import pytest

from engine import cwb
from services.api.storage import index_dir
from services.worker import main, tasks
from tests.api import test_kb, test_p15_layers
from tests.api.conftest import drain, upload
from tests.api.test_annotations import act, label_set, make_layer
from tests.api.test_kb import TMX_LINES
from tests.api.test_p13_antconc_api import job_of, make_corpus, run_stat, scope
from tests.api.test_p15_layers import document

parallel = test_kb.parallel
english = test_p15_layers.english


@pytest.fixture
def indexed(owner, project):
    return make_corpus(
        owner, project, "甲", {"a.txt": "one two three", "b.txt": "four five"}
    )


@pytest.mark.parametrize("first", [False, True])
def test_deleted_after_encoding(owner, project, indexed, monkeypatch, first):
    if first:
        indexed = owner.post(
            f"/api/projects/{project['id']}/corpora",
            json={"name": "乙", "language": "en"},
        ).json()
        import_only(
            owner,
            indexed,
            {"a.txt": "one two three", "b.txt": "four five"},
            monkeypatch,
        )
    url = f"/api/corpora/{indexed['id']}"
    gone = document(owner, indexed, "b")
    build = cwb.build

    def delete_after_build(*args):
        info = build(*args)
        monkeypatch.setattr(cwb, "build", build)
        assert owner.delete(f"{url}/documents/{gone}").status_code == 204
        return info

    monkeypatch.setattr(cwb, "build", delete_after_build)
    if not first:
        assert owner.post(f"{url}/reindex").status_code == 200
    run = main.claim()
    assert run.kind == "index"
    main.execute(run)
    job = owner.get(f"/api/jobs/{run.id}").json()
    assert job["state"] == "succeeded", job["error"]
    drain()
    assert owner.get(url).json()["stats"]["tokens"] == 3
    assert (
        run_stat(owner, "frequency", {"scope": scope(indexed)})["totals"]["tokens"] == 3
    )


def import_only(owner, corpus, files, monkeypatch):
    assert upload(owner, corpus["id"], files).status_code == 200
    with monkeypatch.context() as m:
        m.setenv("WORKER_KINDS", "import")
        drain()


def test_profile_failure_before_publish(owner, indexed, monkeypatch):
    import_only(owner, indexed, {"c.txt": "six seven"}, monkeypatch)

    def fail(*args):
        raise RuntimeError("profile failed")

    monkeypatch.setattr(tasks, "corpus_profile", fail)
    drain()
    body = {"scope": scope(indexed)}
    assert (
        owner.post("/api/search", json={**body, "query": "six"}).json()["counts"][
            "hits"
        ]
        == 0
    )
    assert run_stat(owner, "frequency", body)["totals"]["tokens"] == 5
    assert (
        "profile failed"
        not in owner.get(f"/api/corpora/{indexed['id']}").json()["error"]
    )


@pytest.mark.parametrize("stop", ["exception", "restart", "cancel", "first"])
def test_interrupted_publish(owner, project, indexed, monkeypatch, stop):
    corpus = indexed
    if stop == "first":
        corpus = owner.post(
            f"/api/projects/{project['id']}/corpora",
            json={"name": "乙", "language": "en"},
        ).json()
    import_only(owner, corpus, {"c.txt": "six seven"}, monkeypatch)
    publish = cwb._write_registry
    run = main.claim()
    assert run.kind == "index"

    def interrupt(root, key, home):
        publish(root, key, home)
        if root == index_dir(corpus["id"]):
            monkeypatch.setattr(cwb, "_write_registry", publish)
            if stop == "exception":
                raise RuntimeError("publication failed")
            raise SystemExit

    monkeypatch.setattr(cwb, "_write_registry", interrupt)
    if stop == "exception":
        main.execute(run)
        assert owner.get(f"/api/jobs/{run.id}").json()["state"] == "failed"
    else:
        with pytest.raises(SystemExit):
            main.execute(run)
        if stop == "cancel":
            assert (
                owner.post(f"/api/jobs/{run.id}/cancel").json()["state"] == "cancelled"
            )
        else:
            main.recover(own=True)
    drain()
    body = {"scope": scope(corpus)}
    total = run_stat(owner, "frequency", body)["totals"]["tokens"]
    assert total == (2 if stop == "first" else 5)
    hits = owner.post("/api/search", json={**body, "query": "six"}).json()["counts"][
        "hits"
    ]
    assert hits == (1 if stop == "first" else 0)


@pytest.fixture
def pending(owner, parallel, monkeypatch):
    import_only(
        owner,
        parallel,
        {"u.tmx": "\n".join(line + " 新" for line in TMX_LINES)},
        monkeypatch,
    )
    return parallel


def test_pending_terms(owner, project, pending, monkeypatch):
    monkeypatch.setenv("WORKER_KINDS", "kb_extract")
    body = {
        "source": "corpus",
        "scope": scope(pending),
        "method": "pos_pattern",
        "top": 10,
    }
    job = job_of(
        owner, owner.post(f"/api/projects/{project['id']}/kb/terms/extract", json=body)
    )
    assert job["state"] == "succeeded", job["error"]


def test_pending_search_snapshot(owner, parallel, monkeypatch):
    body = {
        "scope": scope(parallel),
        "query": "translation",
        "aligned": {"op": "+", "query": "翻译"},
    }
    first = owner.post("/api/search", json=body).json()
    assert first["counts"]["hits"] == 4
    import_only(
        owner, parallel, {"u.tmx": "another translation\t另一 翻译"}, monkeypatch
    )
    page = owner.post("/api/search", json={**body, "search_id": first["search_id"]})
    assert page.status_code == 200, page.text
    assert page.json()["items"] == first["items"]


def test_pending_translations(owner, pending, monkeypatch):
    body = {"scope": scope(pending), "query": "translation", "min_freq": 1}
    with monkeypatch.context() as m:
        m.setenv("WORKER_KINDS", "stats")
        before = run_stat(owner, "translations", body)["totals"]
    assert before["hits"] == before["scope_aligned_sentences"] == 4
    drain()
    after = run_stat(owner, "translations", body)["totals"]
    assert after["hits"] == after["scope_aligned_sentences"] == 8


@pytest.fixture
def edited_layer(owner, project, english):
    pos = make_layer(owner, project, english, "pos")
    pos["_doc"] = document(owner, english, "a")
    body = {
        "scope": scope(english),
        "query": "{pos=INTJ}",
        "layers": {"pos": pos["id"]},
    }
    assert act(owner, pos, 0, 4, "modify", label="INTJ").status_code == 200
    first = owner.post("/api/search", json=body).json()
    assert first["counts"]["hits"] == 1
    pinned = {**body, "search_id": first["search_id"]}
    assert act(owner, pos, 0, 1, "modify", label="INTJ").status_code == 200
    return body, first, pinned


def test_evicted_layer_export(owner, edited_layer):
    from services.api.search import searches

    _, _, pinned = edited_layer
    job = owner.post("/api/search/export", json={**pinned, "format": "csv"})
    searches.clear()
    finished = job_of(owner, job)
    assert finished["state"] == "failed"
    assert finished["error"]["code"] == "SEARCH_EXPIRED"


def test_edited_layer_snapshots(owner, project, edited_layer):
    body, first, pinned = edited_layer
    sample = owner.post(
        f"/api/projects/{project['id']}/samples",
        json={
            "search": {"definition": body},
            "n": 50,
            "seed": 1,
            "layer": {
                "name": "抽样",
                "label_set_id": label_set(owner, "learner-errors")["id"],
            },
        },
    ).json()

    def export(query):
        job = job_of(
            owner, owner.post("/api/search/export", json={**query, "format": "csv"})
        )
        assert job["state"] == "succeeded", job["error"]
        return job["result"]["hits"]

    fresh = export(body)
    assert owner.post("/api/search", json=body).json()["counts"]["hits"] == 2
    assert owner.post("/api/search", json=pinned).json()["items"] == first["items"]
    assert export(pinned) == 1
    assert (sample["total"], fresh) == (2, 2)


@pytest.mark.parametrize("field", ["query", "aligned.query"])
def test_parse_error_field(owner, field):
    body = {"query": "the c+t"}
    if field == "aligned.query":
        body = {"query": "translation", "aligned": {"op": "+", **body}}
    view = owner.post("/api/search/parse", json=body).json()
    assert view["ok"] is False
    assert view["error"]["field"] == field


# P15 A §8. Corpus and layer names in the shared fixtures stand for the ids created here.
FIXTURES = json.loads(
    (Path(__file__).parents[1] / "fixtures/p15/searches.json").read_text(
        encoding="utf8"
    )
)


@pytest.fixture
def examples(owner, project):
    data = FIXTURES["corpora"]
    zh = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "中文", "language": "zh"},
    ).json()
    source = "\n".join(data["zh"])
    r = upload(owner, zh["id"], {"zh.txt": source}, segmentation="whitespace")
    assert r.status_code == 200, r.text
    drain()
    en = make_corpus(owner, project, "英文", {"en.txt": "\n".join(data["en"])})
    pairs = make_corpus(
        owner,
        project,
        "双语",
        {"both.tmx": "\n".join("\t".join(p) for p in data["parallel"])},
    )
    mark = FIXTURES["layers"]["span"]
    layers = test_p15_layers.spans(
        owner, project, zh, "zh", source, (mark["text"], mark["label"])
    )
    pos = FIXTURES["layers"]["pos"]
    layer = make_layer(owner, project, en, "pos", pos["name"])
    layer["_doc"] = document(owner, en, "en")
    assert (
        act(
            owner, layer, pos["sentence"], pos["token"], "modify", label=pos["label"]
        ).status_code
        == 200
    )
    layers["pos"] = layer["id"]
    corpora = {"zh": zh, "en": en, "parallel": pairs}
    result = {}
    for case in FIXTURES["searches"]:
        d = case["definition"]
        body = {**d, "scope": scope(corpora[d["scope"]["corpus_id"]])}
        if "layers" in body:
            body["layers"] = {k: layers[v] for k, v in d["layers"].items()}
        result[case["name"]] = {**case, "definition": body}
    return result


def reference(owner, body, **order):
    r = owner.post("/api/search", json={**body, **order})
    assert r.status_code == 200, r.text
    data = r.json()
    return {k: data[k] for k in ("definition", "index_version", "search_id")}, data


def test_search_definitions(owner, project, examples):
    from services.api.db import session
    from services.api.models import User
    from services.api.search import SearchRef, search_hits

    for name, case in examples.items():
        ref, data = reference(owner, case["definition"], sort="random", seed=3)
        assert data["counts"]["hits"] == case["hits"], name
        assert ref["definition"]["query"] == case["definition"]["query"]
        assert isinstance(ref["definition"]["no_cross"], bool)
        again, page = reference(
            owner, ref["definition"], sort="random", seed=3, search_id=ref["search_id"]
        )
        assert again == ref and page["items"] == data["items"]
        with session() as db:
            _, _, rows, record = search_hits(
                db,
                db.get(User, owner.user_id),
                SearchRef.model_validate(ref),
                UUID(project["id"]),
            )
            assert len(rows) == record["counts"]["hits"] == case["hits"]
            assert record["definition"] == ref["definition"]


def test_version_guards(owner, parallel):
    from services.api.search import UPDATED

    body = {"scope": scope(parallel), "query": "translation"}
    ref, _ = reference(owner, body)
    version = ref["index_version"]
    bound = {**body, "search_id": ref["search_id"]}
    calls = {
        "/api/stats/distribution": {**body, "field": "position"},
        "/api/stats/translations": body,
        "/api/stats/breakdown": body,
        "/api/stats/tidy_export": {"scope": body["scope"], "queries": ["translation"]},
    }
    calls = {url: {**data, "index_version": version} for url, data in calls.items()}
    calls["/api/search/export"] = {**bound, "format": "csv"}
    test_p15_layers.reindex(owner, parallel)
    assert owner.post("/api/search", json=bound).status_code == 200
    jobs = []
    for url, data in calls.items():
        r = owner.post(url, json=data)
        assert r.status_code == 200, r.text
        jobs.append(r.json()["id"])
    upload(owner, parallel["id"], {"more.tmx": "a translation\t译文"})
    for kind in ("import", "index"):
        main.execute(main.claim([kind]))
    drain()
    for job in jobs:
        result = owner.get(f"/api/jobs/{job}").json()
        assert result["state"] == "failed" and result["error"] == {
            "code": "SEARCH_EXPIRED",
            "message": UPDATED,
        }, result
    calls["/api/search"] = bound
    for url, data in calls.items():
        r = owner.post(url, json=data)
        assert r.status_code == 409 and r.json()["error"]["message"] == UPDATED, (
            url,
            r.text,
        )
    assert reference(owner, body)[1]["counts"]["hits"] == 5


def test_case_examples(owner, project, examples):
    en = examples["case"]["definition"]["scope"]
    both = examples["aligned"]["definition"]["scope"]

    def counts(sc, q, **kw):
        return [
            reference(owner, dict(scope=sc, query=q, case_sensitive=cs, **kw))[1][
                "counts"
            ]["hits"]
            for cs in (False, True)
        ]

    for query, want in [
        ("The", [4, 2]),
        ('"the"', [4, 2]),
        ("The*", [5, 3]),
        ("The +Dog", [2, 1]),
        ("The -Dog", [2, 1]),
        ("The cat", [2, 1]),
        ("the|The", [4, 4]),
    ]:
        assert counts(en, query) == want, query
    for word, want in [("cat", [2, 1]), ("Cat", [2, 0])]:
        assert (
            counts(
                en, "the", collocate={"word": word, "window_left": 0, "window_right": 1}
            )
            == want
        )
    assert counts(both, "意思", aligned={"op": "+", "query": "Meaning"}) == [2, 1]
    assert counts(both, "意思", aligned={"op": "-", "query": "Meaning"}) == [1, 1]
    layer = examples["pos"]["definition"]["layers"]
    assert counts(en, "the{pos=DET}", layers=layer) == [1, 0]
    assert counts(en, "The{pos=DET}", layers=layer) == [1, 1]
    q = {"scope": en, "query": "The", "case_sensitive": True, "name": "区分"}
    r = owner.post(f"/api/projects/{project['id']}/queries", json=q)
    assert r.status_code == 200 and r.json()["case_sensitive"] is True


def test_case_never_increases(owner, project):
    words = [
        "Red",
        "Blue",
        "White",
        "Green",
        "Yellow",
        "Brown",
        "Grey",
        "Black",
        "Orange",
        "Purple",
        "Silver",
        "Gold",
        "Sky",
        "Sea",
        "Book",
        "Tree",
        "Cat",
        "Dog",
        "Pen",
        "Desk",
    ]
    pairs = [f"{w} test\tHello 世界" for w in words] + [
        f"{w.lower()} Test\thello 世界" for w in words
    ]
    c = make_corpus(owner, project, "平行", {"all.tmx": "\n".join(pairs)})
    for w in words:
        for q, extra, expected in [
            (w, {}, [2, 1]),
            (
                w,
                {"collocate": {"word": "test", "window_left": 0, "window_right": 1}},
                [2, 1],
            ),
            (w, {"aligned": {"op": "+", "query": "Hello"}}, [2, 1]),
            (w, {"aligned": {"op": "-", "query": "Hello"}}, [0, 0]),
            (w + " +Test", {}, [2, 1]),
            (w + " -Test", {}, [0, 0]),
        ]:
            hits = [
                reference(
                    owner,
                    {"scope": scope(c), "query": q, "case_sensitive": cs, **extra},
                )[1]["counts"]["hits"]
                for cs in (False, True)
            ]
            assert hits == expected, (q, extra)


@pytest.mark.parametrize(
    "total,sampled,valid,rejected,c,pct,est_valid,est,ci,limits",
    [
        (1000, 100, 50, 50, 25, 50.0, 500, 250, (36.6, 63.4), (175, 344)),
        (120, 100, 60, 40, 25, 41.7, 72, 30, (30.1, 54.3), (25, 42)),
        (80, 80, 66, 14, 30, 45.5, 66, 30, None, None),
        (1000, 100, 30, 10, 12, 40.0, None, None, None, None),
        (1000, 100, 0, 0, 0, None, None, None, None, None),
        (1000, 100, 0, 100, 0, None, 0, 0, None, (0, 37)),
        (None, 100, 50, 50, 25, 50.0, None, None, None, None),
        (5, 2, 1, 1, 1, 100.0, 3, 3, (20.7, 100.0), (1, 4)),
    ],
)
def test_sample_denominators(
    total, sampled, valid, rejected, c, pct, est_valid, est, ci, limits
):
    from services.api.samples import proportions

    sample = (
        {"seed": 42, "search": {"counts": {"hits": total}}}
        if total
        else {"schema": 2, "total_hits": 1000}
    )
    summary = proportions(
        sample,
        sampled,
        {"fig": c, "lit": valid - c},
        rejected,
        {"fig": {}, "lit": {}, "unused": {}},
    )
    assert summary["total_hits"] == total and summary["outdated"] == (total is None)
    assert summary["reviewed"] == valid + rejected and summary["valid"] == valid
    assert summary["exhaustive"] == (valid + rejected == total)
    assert summary["estimate_valid"] == est_valid and "coded" not in summary
    row, _, empty = summary["labels"]
    assert empty["count"] == 0
    assert (round(100 * row["pct"], 1) if row["pct"] is not None else None) == pct
    assert row["estimate"] == est
    assert tuple(
        None if row[k] is None else round(100 * row[k], 1)
        for k in ("ci_low", "ci_high")
    ) == (ci or (None, None))
    assert (row["estimate_low"], row["estimate_high"]) == (limits or (None, None))


def draw(owner, project, ref, n=50):
    return owner.post(
        f"/api/projects/{project['id']}/samples",
        json={
            "search": ref,
            "n": n,
            "seed": 42,
            "layer": {
                "name": "抽样",
                "label_set_id": label_set(owner, "learner-errors")["id"],
            },
        },
    )


def sample_record(owner, project, ref):
    r = draw(owner, project, ref)
    assert r.status_code == 200, r.text
    sample = r.json()
    layer = sample["layer_id"]
    items = owner.get(f"/api/layers/{layer}/sample-items").json()
    assert items["search"] == ref["definition"]
    meta = owner.get(f"/api/layers/{layer}").json()["meta"]["sample"]
    assert (
        set(meta) == {"schema", "search", "n", "seed", "created_at"}
        and meta["schema"] == 3
    )
    return layer, sample["total"], meta["search"]["counts"]["hits"]


def pin_hit(owner, project, hit, ref):
    return owner.post(
        f"/api/projects/{project['id']}/evidence",
        json={
            "kind": "hit",
            "ref": {"search": ref, "hit_id": hit["hit_id"]},
            "text": "命中",
            "source": "语料",
        },
    )


def appendix(owner, project, **body):
    r = owner.post(f"/api/projects/{project['id']}/method-appendix", json=body)
    assert r.status_code == 200, r.text
    return r.json()["markdown"]


def appendix_hits(owner, project, **body):
    md = appendix(owner, project, **body)
    assert md.count(". 查询式：") == 1, md
    return int(re.search(r"；命中 (\d+) 次", md)[1])


def test_search_uses(owner, project, examples):
    for name, case in examples.items():
        ref, page = reference(owner, case["definition"])
        layer, drawn, stored = sample_record(owner, project, ref)
        assert page["counts"]["hits"] == drawn == stored == case["hits"], name
        assert appendix_hits(owner, project, searches=[ref]) == case["hits"]
        assert appendix_hits(owner, project, layer_ids=[layer]) == case["hits"]
        ev = pin_hit(owner, project, page["items"][0], ref)
        if name == "cross":
            assert (
                ev.status_code == 422
                and ev.json()["error"]["code"] == "HIT_CROSSES_SENTENCE"
            )
        else:
            assert ev.status_code == 200, ev.text
            evidence = ev.json()
            assert evidence["ref"]["search"]["counts"]["hits"] == case["hits"]
            assert evidence["ref"]["search"]["definition"] == ref["definition"]
            assert appendix_hits(owner, project, evidence=True) == case["hits"]
            assert (
                appendix_hits(
                    owner, project, evidence=True, searches=[ref], layer_ids=[layer]
                )
                == case["hits"]
            )
            assert owner.delete(f"/api/evidence/{evidence['id']}").status_code == 204


def test_sample_cache_and_order(owner, project, examples):
    from services.api.search import searches

    d = examples["substring"]["definition"]
    ref, _ = reference(owner, d, sort="random", seed=2)
    other, _ = reference(owner, d, sort="position")

    def picked(ref):
        sampled = draw(owner, project, ref, n=3).json()
        assert sampled["total"] == 5
        items = owner.get(f"/api/layers/{sampled['layer_id']}/sample-items").json()[
            "items"
        ]
        return [i["span"]["start_cp"] for i in items]

    expected = picked(ref)
    assert expected == picked(other)
    searches.clear()
    assert expected == picked(ref)
    pos = {**d, "scope": {**d["scope"], "position": {"bin": 0, "bins": 1}}}
    assert draw(owner, project, {"definition": pos}).json()["total"] == 5
    assert draw(owner, project, {**ref, "counts": {"hits": 900}}).status_code == 422
    assert (
        owner.post(
            f"/api/projects/{project['id']}/samples",
            json={
                **d,
                "n": 3,
                "layer": {
                    "name": "旧",
                    "label_set_id": label_set(owner, "learner-errors")["id"],
                },
            },
        ).status_code
        == 422
    )


def test_pinned_definition_and_expiration(owner, project, examples):
    from services.api.search import searches

    ref, page = reference(owner, examples["collocate"]["definition"])
    hit = page["items"][0]
    searches.clear()
    ev = pin_hit(owner, project, hit, ref).json()
    assert ev["ref"]["search"]["counts"]["hits"] == 1
    note = test_kb.create_note(owner, project, "记录")
    block = owner.post(
        f"/api/kb/documents/{note['id']}/refs",
        json={"kind": "evidence", "ref": {"evidence_id": ev["id"]}},
    )
    assert block.json()["ref"]["search"]["definition"] == ref["definition"]
    assert (
        owner.post(
            f"/api/projects/{project['id']}/evidence",
            json={
                "kind": "hit",
                "ref": {"search_query": "语言"},
                "text": "x",
                "source": "x",
            },
        ).status_code
        == 422
    )
    upload(owner, ref["definition"]["scope"]["corpus_id"], {"more.txt": "语言 学习"})
    drain()
    for r in (draw(owner, project, ref), pin_hit(owner, project, hit, ref)):
        assert (
            r.status_code == 409
            and r.json()["error"]["message"] == "语料已更新，请重新检索"
        )


def test_incomplete_search(owner, project, indexed, fake_engine):
    gate = fake_engine.hold()
    try:
        ref, page = reference(owner, {"scope": scope(indexed), "query": "two"})
        assert not page["counts"]["complete"]
        r = draw(owner, project, ref)
        assert r.status_code == 409 and r.json()["error"]["code"] == "SEARCH_INCOMPLETE"
        ev = pin_hit(owner, project, page["items"][0], ref).json()
        assert ev["ref"]["search"]["counts"]["complete"] is False
        assert "钉住时计数未完成" in appendix(owner, project, evidence=True)
        assert "；计数未完成" in appendix(owner, project, searches=[ref])
    finally:
        gate.set()


def test_appendix_versions(owner, project, indexed, fake_engine):
    from services.api.search import searches

    body = {"scope": scope(indexed), "query": "one"}
    ref, page = reference(owner, body, sort="position")
    other, _ = reference(owner, body, sort="random", seed=4)
    lid, _, _ = sample_record(owner, project, other)
    assert pin_hit(owner, project, page["items"][0], ref).status_code == 200
    args = {"evidence": True, "layer_ids": [lid]}
    assert appendix_hits(owner, project, searches=[ref, other], **args) == 1
    test_p15_layers.reindex(owner, indexed)
    assert "语料此后有变动" not in appendix(owner, project, **args)
    upload(owner, indexed["id"], {"c.txt": "one newer"})
    drain()
    searches.clear()
    before = len(fake_engine.calls)
    md = appendix(owner, project, **args)
    assert "命中 1 次" in md and "语料此后有变动" in md
    assert len(fake_engine.calls) == before
    r = owner.post(
        f"/api/projects/{project['id']}/method-appendix", json={"searches": [ref]}
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "SEARCH_EXPIRED"
    now, page = reference(owner, body, sort="position")
    assert pin_hit(owner, project, page["items"][-1], now).status_code == 200
    md = appendix(owner, project, **args)
    assert md.count(". 查询式：") == 2 and md.count("语料此后有变动") == 1
    assert "命中 1 次" in md and "命中 2 次" in md


def test_case_rows_reopen(owner, project, examples, indexed):
    from tests.api.test_p15_stats_api import sql

    en = examples["case"]["definition"]["scope"]
    both = examples["aligned"]["definition"]["scope"]
    sql("UPDATE tokens SET lemma = regexp_replace(form, '[.]$', '')")
    test_p15_layers.reindex(owner, {"id": en["corpus_id"]})
    for exact, hits in [(False, 4), (True, 2)]:
        assert (
            reference(
                owner, {"scope": en, "query": "{lemma=The}", "case_sensitive": exact}
            )[1]["counts"]["hits"]
            == hits
        )

    def reopen(method, body, *, exact=True):
        table = run_stat(owner, method, {**body, "case_sensitive": exact})
        assert table["rows"], (method, body)
        for row in table["rows"][:100]:
            assert row.get("search_case_sensitive", False) is exact
            assert row["search_query"], row
            definition = {
                k.removeprefix("search_"): v
                for k, v in row.items()
                if k.startswith("search_")
            }
            counts = reference(owner, definition)[1]["counts"]
            if method == "translations":
                assert counts["sentences"] == row["values"]["cooc"], row
            else:
                field = "target_freq" if method == "keywords" else "freq"
                assert counts["hits"] == row["values"][field], row
        return table

    for unit in ("word", "lemma"):
        reopen("frequency", {"scope": en, "unit": unit})
    reopen(
        "keywords",
        {"target": en, "reference": scope(indexed), "items": ["The", "the", "cat"]},
    )
    reopen("ngrams", {"scope": en, "n": 2})
    for exact, hits, freq in [
        (False, 4, {"cat": 2, "dog": 1, "house": 1}),
        (True, 2, {"cat": 1, "dog": 1}),
    ]:
        table = reopen(
            "collocations",
            {
                "scope": en,
                "node": "the",
                "window_left": 0,
                "window_right": 1,
                "threshold": "all",
            },
            exact=exact,
        )
        assert table["totals"]["node_hits"] == hits
        assert {r["key"]: r["values"]["freq"] for r in table["rows"]} == freq

    for by in ("word", "lemma", "left1", "right1"):
        table = reopen("breakdown", {"scope": en, "query": "the", "by": by})
        assert table["totals"]["hits"] == 2
    table = run_stat(
        owner,
        "breakdown",
        {"scope": en, "query": "the +cat", "by": "right1", "case_sensitive": True},
    )
    assert table["rows"] and all(r["search_query"] is None for r in table["rows"])
    for q, want in [("Meaning", 1), ("人生|一种", 2)]:
        table = reopen("translations", {"scope": both, "query": q, "min_freq": 1})
        assert (
            table["totals"]["hits"]
            == reference(owner, {"scope": both, "query": q, "case_sensitive": True})[1][
                "counts"
            ]["hits"]
            == want
        )


@pytest.fixture
def annotated_text(owner, project):
    text = "one two three . One four . one five"
    return make_corpus(
        owner, project, "甲", {"a.txt": text, "b.txt": "One more one"}
    ), text


def test_appendix_edited_counts(owner, project, annotated_text):
    c, _ = annotated_text
    pos = make_layer(owner, project, c, "pos")
    pos["_doc"] = document(owner, c, "a")
    body = {"scope": scope(c), "query": "{pos=INTJ}", "layers": {"pos": pos["id"]}}
    for t in (1, 2):
        assert act(owner, pos, 0, t, "modify", label="INTJ").status_code == 200
    ref, page = reference(owner, body)
    assert page["counts"]["hits"] == 2
    assert pin_hit(owner, project, page["items"][0], ref).status_code == 200
    for t in (4, 5, 7, 8):
        assert act(owner, pos, 0, t, "modify", label="INTJ").status_code == 200
    new, page = reference(owner, body)
    assert page["counts"]["hits"] == 4
    lid, total, stored = sample_record(owner, project, new)
    assert total == stored == 4
    md = appendix(owner, project, evidence=True, layer_ids=[lid])
    assert re.findall(r"(\d+)\. 查询式：.*?；命中 (\d+) 次", md) == [
        ("1", "2"),
        ("2", "4"),
    ]
    assert "从检索第 2 条的全部 4 条命中中" in md
    md = appendix(owner, project, searches=[new], evidence=True, layer_ids=[lid])
    assert md.count(". 查询式：") == 2 and "从检索第 1 条的全部 4 条命中中" in md


@pytest.mark.parametrize(
    ("method", "options", "key", "metric", "expected"),
    [
        ("translations", {"min_freq": 1}, "喜欢", "cooc", 1),
        ("breakdown", {"by": "lemma"}, "the cat", "freq", 2),
    ],
)
def test_phrase_row_boundaries(owner, project, method, options, key, metric, expected):
    from tests.api.test_p15_stats_api import sql

    pairs = (
        "The cat sat .\t猫 坐 着 。\nI like the .\t我 喜欢 猫 。\nCat food .\t猫 粮 。"
    )
    c = make_corpus(owner, project, "平行", {"p.tmx": pairs})
    sql("UPDATE tokens SET lemma = lower(form)")
    test_p15_layers.reindex(owner, c)
    body = {"scope": scope(c), "query": "the cat"}
    assert reference(owner, body)[1]["counts"]["hits"] == 2
    stat = run_stat(owner, method, {**body, **options})
    row = next(r for r in stat["rows"] if r["key"] == key)
    assert row["values"][metric] == expected
    definition = {
        k.removeprefix("search_"): v for k, v in row.items() if k.startswith("search_")
    }
    assert reference(owner, definition)[1]["counts"]["hits"] == expected
    assert row["search_no_cross"] is False
    strict = run_stat(
        owner, method, {**body, **options, "query": "{lemma=the} {lemma=cat}"}
    )
    assert strict["rows"] and all(r["search_no_cross"] is True for r in strict["rows"])


def test_sample_not_default(owner, project, annotated_text):
    c, text = annotated_text
    layers = test_p15_layers.spans(
        owner, project, c, "a", text, ("two", "用词"), ("four", "用词")
    )
    body = {"scope": scope(c), "query": "[用词]"}
    assert reference(owner, body)[1]["counts"]["hits"] == 2
    other, _ = reference(owner, {"scope": scope(c), "query": "one"})
    sample = draw(owner, project, other, n=2).json()
    ref, page = reference(owner, body)
    assert page["counts"]["hits"] == 2
    assert ref["definition"]["layers"] == layers
    explicit = {**body, "layers": {"span": sample["layer_id"]}}
    assert reference(owner, explicit)[1]["counts"]["hits"] == 0


@pytest.mark.parametrize("queued", [False, True])
def test_stat_null_relation(owner, project, indexed, queued):
    from tests.api.test_p13_antconc_api import add_job

    pos = make_layer(owner, project, indexed, "pos")
    layers = {"pos": pos["id"], "dep": None, "span": None, "relation": None}
    body = {"scope": scope(indexed), "query": "one", "by": "word", "layers": layers}
    if queued:
        params = dict(
            body,
            schema=2,
            method="breakdown",
            min_freq=1,
            min_range=1,
            case_sensitive=False,
        )
        job = add_job("stats", params, owner.user_id, project["id"])
        drain()
        result = owner.get(f"/api/jobs/{job}").json()
        assert result["state"] == "succeeded", result["error"]
        stat = owner.get(f"/api/stats/{result['result']['stat_id']}").json()
    else:
        bad = {**body, "layers": {**layers, "relation": pos["id"]}}
        assert owner.post("/api/stats/breakdown", json=bad).status_code == 422
        stat = run_stat(owner, "breakdown", body)
    assert stat["totals"]["hits"] == 1


def test_old_evidence_count(owner, project, annotated_text):
    from tests.api.test_p15_records import age

    c, _ = annotated_text
    ref, page = reference(owner, {"scope": scope(c), "query": "one"})
    assert len(page["items"]) == 5
    for hit in page["items"]:
        assert pin_hit(owner, project, hit, ref).status_code == 200
    age("evidence", "ref", "{search}")
    md = appendix(owner, project, evidence=True)
    assert md.count("旧版本结果") == 1 and "旧版本结果 5 条，请重新检索或重算" in md


@pytest.mark.parametrize("cached", [True, False])
def test_sample_count_failure(owner, project, annotated_text, monkeypatch, cached):
    from services.api import search

    c, _ = annotated_text
    monkeypatch.setattr(search, "MAX_HITS", 3)
    ref, page = reference(owner, {"scope": scope(c), "query": "one"})
    assert (
        page["counts"]["failed"]
        and page["counts"]["message"] == "命中超过 3，请缩小范围或加条件"
    )
    response = draw(
        owner, project, ref if cached else {"definition": ref["definition"]}
    )
    assert response.status_code == 409
    assert response.json()["error"]["message"] == page["counts"]["message"]


def test_sample_failed_background_count(
    owner, project, indexed, fake_engine, monkeypatch
):
    from services.api import search
    from tests.api.test_search import wait_counts

    monkeypatch.setattr(search, "FULL_TIMEOUT", 30)
    fake_engine.delay = 50
    body = {"scope": scope(indexed), "query": "one"}
    ref, _ = reference(owner, body)
    failed = wait_counts(owner, {**body, "search_id": ref["search_id"]})
    assert failed["counts"]["failed"]
    response = draw(owner, project, ref)
    assert response.status_code == 409
    assert (
        response.json()["error"]["message"] == "计数超时（30 秒），请缩小范围或加条件"
    )
