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
from tests.api.conftest import drain, due_indexes, upload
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
        c = corpora[d["scope"]["corpus_id"]]
        body = {**d, "scope": {**d["scope"], **scope(c)}}
        if title := body["scope"].get("document_id"):
            body["scope"]["document_id"] = document(owner, c, title)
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
    search = {"definition": body, "index_version": version}
    calls = {
        f"/api/stats/{m}": {"search": search}
        for m in ("breakdown", "translations", "distribution", "collocations")
    }
    calls["/api/stats/tidy_export"] = {"scope": body["scope"], "searches": [search]}
    calls["/api/stats/compare"] = {
        "items": [
            {"label": "a", "search": {"definition": body}},
            {"label": "b", "search": search},
        ]
    }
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
    r = owner.post(
        f"/api/projects/{project['id']}/queries",
        json={"name": q.pop("name"), "definition": q},
    )
    assert r.status_code == 200 and r.json()["definition"]["case_sensitive"] is True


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
        f"/api/projects/{project['id']}/excerpts",
        json={"kind": "example", "ref": {"search": ref, "hit_id": hit["hit_id"]}},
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
    import csv
    import io

    from tests.api.test_kb import create_note
    from tests.api.test_p15_stats_api import download

    note = create_note(owner, project, "逐项核对")
    url = f"/api/kb/documents/{note['id']}/refs"
    for name, case in examples.items():
        ref, page = reference(owner, case["definition"])
        saved = owner.post(url, json={"kind": "search", "ref": {"search": ref}})
        assert saved.status_code == 200, saved.text
        record = saved.json()["ref"]["search"]
        assert record["definition"] == ref["definition"]
        reopened = reference(owner, record["definition"])[1]["counts"]
        for key in ("hits", "sentences", "documents", "complete"):
            assert record["counts"][key] == page["counts"][key] == reopened[key]
        csv_data = download(
            owner,
            owner.post(
                "/api/search/export",
                json={
                    **ref["definition"],
                    "search_id": ref["search_id"],
                    "format": "csv",
                },
            ),
        )
        lines = list(csv.reader(io.StringIO(csv_data.decode("utf-8-sig"))))
        header = next(i for i, line in enumerate(lines) if "命中 ID" in line)
        column = lines[header].index("命中 ID")
        assert [r[column] for r in lines[header + 1 :]] == [
            r["hit_id"] for r in page["items"]
        ], name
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
            assert appendix_hits(owner, project, excerpts=True) == case["hits"]
            assert (
                appendix_hits(
                    owner, project, excerpts=True, searches=[ref], layer_ids=[layer]
                )
                == case["hits"]
            )
            assert owner.delete(f"/api/excerpts/{evidence['id']}").status_code == 204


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
        json={"kind": "excerpt", "ref": {"excerpt_id": ev["id"]}},
    )
    assert block.json()["ref"]["search"]["definition"] == ref["definition"]
    assert (
        owner.post(
            f"/api/projects/{project['id']}/excerpts",
            json={"kind": "example", "ref": {"search_query": "语言"}},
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
    from services.worker.kb_tasks import _ref_lines
    from tests.api.test_kb import create_note

    note = create_note(owner, project, "计数")
    gate = fake_engine.hold()
    try:
        ref, page = reference(owner, {"scope": scope(indexed), "query": "two"})
        saved = owner.post(
            f"/api/kb/documents/{note['id']}/refs",
            json={"kind": "search", "ref": {"search": ref}},
        ).json()["ref"]
        assert not saved["search"]["counts"]["complete"]
        assert "计数未完成" in _ref_lines("search", saved)[1]
        assert not page["counts"]["complete"]
        r = draw(owner, project, ref)
        assert r.status_code == 409 and r.json()["error"]["code"] == "SEARCH_INCOMPLETE"
        ev = pin_hit(owner, project, page["items"][0], ref).json()
        assert ev["ref"]["search"]["counts"]["complete"] is False
        assert "加入摘录时计数未完成" in appendix(owner, project, excerpts=True)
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
    args = {"excerpts": True, "layer_ids": [lid]}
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
            assert row["search"]["case_sensitive"] is exact
            assert row["search"]["query"], row
            definition = row["search"]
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
    assert table["rows"] and all(
        r["search"]["query"] == f"the {r['key']} +cat"
        and reference(owner, r["search"])[1]["counts"]["hits"] == r["values"]["freq"]
        for r in table["rows"]
    )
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
    md = appendix(owner, project, excerpts=True, layer_ids=[lid])
    assert re.findall(r"(\d+)\. 查询式：.*?；命中 (\d+) 次", md) == [
        ("1", "2"),
        ("2", "4"),
    ]
    assert "从检索第 2 条的全部 4 条命中中" in md
    md = appendix(owner, project, searches=[new], excerpts=True, layer_ids=[lid])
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
    definition = row["search"]
    assert reference(owner, definition)[1]["counts"]["hits"] == expected
    assert row["search"]["no_cross"] is False
    strict = run_stat(
        owner, method, {**body, **options, "query": "{lemma=the} {lemma=cat}"}
    )
    assert strict["rows"] and all(
        r["search"]["no_cross"] is True for r in strict["rows"]
    )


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
    definition = {"scope": scope(indexed), "query": "one", "layers": layers}
    body = {"search": {"definition": definition}, "by": "word"}
    if queued:
        params = dict(
            body,
            schema=2,
            method="breakdown",
            min_freq=1,
            min_range=1,
        )
        job = add_job("stats", params, owner.user_id, project["id"])
        drain()
        result = owner.get(f"/api/jobs/{job}").json()
        assert result["state"] == "succeeded", result["error"]
        stat = owner.get(f"/api/stats/{result['result']['stat_id']}").json()
    else:
        bad = {
            "search": {
                "definition": {
                    **definition,
                    "layers": {**layers, "relation": pos["id"]},
                }
            }
        }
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
    age("excerpts", "ref", "{search}")
    md = appendix(owner, project, excerpts=True)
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


# Routes with SearchDefinition in the request, and the checks exercising them.
SEARCH_ROUTES = {
    "/api/search": test_search_definitions,
    "/api/search/export": test_search_uses,
    "/api/projects/{project_id}/samples": test_search_uses,
    "/api/projects/{project_id}/excerpts": test_search_uses,
    "/api/projects/{project_id}/method-appendix": test_search_uses,
}


def tidy_rows(owner, scope, searches):
    import csv
    import io
    import zipfile

    res = owner.post(
        "/api/stats/tidy_export", json={"scope": scope, "searches": searches}
    )
    job = job_of(owner, res)
    assert job["state"] == "succeeded", job
    content = owner.get(f"/api/jobs/{job['id']}/download").content
    with zipfile.ZipFile(io.BytesIO(content)) as z:
        return list(csv.DictReader(io.StringIO(z.read("tidy_data.csv").decode("utf8"))))


def rejected(res, message):
    assert res.status_code == 422, res.text
    err = res.json()["error"]
    assert err["code"] == "VALIDATION_ERROR" and err["message"] == message, err


def test_stat_definitions(owner, project, examples):
    seen = set()
    for name, case in examples.items():
        cid = case["definition"]["scope"]["corpus_id"]
        if cid not in seen:
            seen.add(cid)
            for doc in owner.get(f"/api/corpora/{cid}/documents").json()["items"]:
                assert (
                    owner.patch(
                        f"/api/corpora/{cid}/documents/{doc['id']}",
                        json={
                            "set": {"genre": "text"},
                            "base": {"genre": doc["metadata"].get("genre")},
                        },
                    ).status_code
                    == 200
                )
            due_indexes()
            drain()
        ref, page = reference(owner, case["definition"])
        d = ref["definition"]
        sc = d["scope"]
        search = {"definition": d, "index_version": ref["index_version"]}
        body = {"search": search}
        expected = case["hits"]
        saved = owner.post(
            f"/api/projects/{project['id']}/queries",
            json={
                "name": name,
                "definition": case["definition"],
                "sort": "random",
                "seed": 12,
            },
        )
        assert saved.status_code == 200, saved.text
        data = saved.json()
        assert data["definition"] == d and data["seed"] == 12 and not data["outdated"]
        assert reference(owner, data["definition"])[1]["counts"]["hits"] == expected
        dist = "/api/stats/distribution"
        for by in ["document", "position", "meta:genre"]:
            if "position" in sc:
                rejected(
                    owner.post(dist, json={**body, "by": by}),
                    "已只看文档的一段，分布要看整篇，请先清除文档位置",
                )
            else:
                table = run_stat(owner, "distribution", {**body, "by": by})
                assert table["params"]["search"] == search
                if name == "word" and by == "document":
                    from tests.api.test_p15_stats_api import exported

                    exported_rows = exported(owner, table)
                    assert exported_rows[-2][-10:] == [
                        f"第 {i} 段" for i in range(1, 11)
                    ]
                    assert (
                        list(map(int, exported_rows[-1][-10:]))
                        == table["rows"][0]["values"]["segments"]
                    )
                assert (
                    table["totals"]["hits"]
                    == sum(r["values"]["hits"] for r in table["rows"])
                    == expected
                ), name
                for row in table["rows"]:
                    if row["values"]["hits"]:
                        assert (
                            reference(owner, row["search"])[1]["counts"]["hits"]
                            == row["values"]["hits"]
                        ), (name, by, row)
        if name == "variants":
            grouped = run_stat(
                owner,
                "compare",
                {
                    "items": [{"label": v, "search": search} for v in ("a", "b")],
                    "by": "genre",
                    "test": "groups",
                },
            )
            row = grouped["rows"][0]
            assert (
                grouped["totals"]["test"]["method"] == "wilcoxon"
                and "comparison" not in grouped["totals"]
            )
            result = owner.get(
                f"/api/stats/{grouped['id']}/rows/search", params={"key": row["key"]}
            ).json()
            assert result == {"searches": row["searches"]}
            for link in result["searches"]:
                assert reference(owner, link["search"])[1]["counts"]["hits"] == expected
        if name == "span":
            for method in ["breakdown", "collocations", "translations"]:
                rejected(
                    owner.post(f"/api/stats/{method}", json=body),
                    "单独的 […] 数的是片段，不是词，请加上词或词性",
                )
        else:
            table = run_stat(owner, "breakdown", body)
            assert table["totals"]["hits"] == expected
            if name in ("variants", "substring"):
                links = {
                    r["key"]: (r["values"]["freq"], r["search"]["query"])
                    for r in table["rows"]
                }
                if name == "variants":
                    assert links == {"语言": (2, '"语言"'), "語言": (1, '"語言"')}
                else:
                    assert links == {
                        "语言": (2, "语言"),
                        "语言学": (2, "语言学"),
                        "新语言": (1, "新语言"),
                    }
                    assert all(r["search"]["match"] == "word" for r in table["rows"])
            for row in table["rows"]:
                assert not any(k.startswith("search_") for k in row)
                lookup = owner.get(
                    f"/api/stats/{table['id']}/rows/search", params={"key": row["key"]}
                )
                assert lookup.json() == {"search": row["search"]}
                if row["search"]:
                    assert (
                        reference(owner, row["search"])[1]["counts"]["hits"]
                        == row["values"]["freq"]
                    ), (name, row)
            if "position" in sc:
                rejected(
                    owner.post("/api/stats/collocations", json=body),
                    "已只看文档的一段，搭配要在整篇里数，请先清除文档位置",
                )
            else:
                co = run_stat(owner, "collocations", {**body, "threshold": "all"})
                assert co["totals"]["node_hits"] == expected
                if "collocate" in d:
                    assert all(r["search"] is None for r in co["rows"])
            if "aligned" in d:
                tr = run_stat(owner, "translations", {**body, "min_freq": 1})
                assert tr["totals"]["hit_sentences"] == page["counts"]["sentences"]
                assert tr["rows"] and all(r["search"] is None for r in tr["rows"])
        items = [{"label": title, "search": search} for title in ("a", "b")]
        compare = run_stat(owner, "compare", {"items": items})
        assert [r["values"]["hits"] for r in compare["rows"]] == [expected, expected]
        assert [r["search"] for r in compare["rows"]] == [d, d]
        rows = tidy_rows(
            owner, {k: v for k, v in sc.items() if k != "position"}, [search]
        )
        assert sum(int(r["q1_hits"]) for r in rows) == expected
        if "position" in sc:
            assert (
                table["totals"]["tokens"] == compare["rows"][0]["values"]["tokens"] == 6
            )
            assert float(rows[0]["q1_pm"]) == pytest.approx(expected / 6 * 1e6)


SEARCH_ROUTES.update(
    {
        "/api/stats/" + method: test_stat_definitions
        for method in (
            "distribution",
            "breakdown",
            "collocations",
            "translations",
            "compare",
            "tidy_export",
        )
    }
)
SEARCH_ROUTES["/api/projects/{project_id}/queries"] = test_stat_definitions


def test_invalid_scopes_and_paths(owner, project, examples):
    d = examples["aligned"]["definition"]
    bad = {**d, "aligned": {"op": "+", "query": "a $"}}
    r = owner.post(
        "/api/stats/compare",
        json={"items": [{"label": "a", "search": {"definition": x}} for x in [d, bad]]},
    )
    assert (
        r.status_code == 422
        and r.json()["error"]["details"]["field"]
        == "items.1.search.definition.aligned.query"
    ), r.text
    unknown = {**d, "scope": {**d["scope"], "document_id": str(UUID(int=1))}}
    rejected(owner.post("/api/search", json=unknown), "这篇文档不在所选范围内")
    rejected(
        owner.post(
            "/api/stats/tidy_export",
            json={
                "scope": examples["word"]["definition"]["scope"],
                "searches": [{"definition": d}],
            },
        ),
        "各查询的范围须与导出范围相同",
    )
    for method in ("breakdown", "collocations", "translations", "distribution"):
        for k, v in d.items():
            r = owner.post(
                "/api/stats/" + method, json={"search": {"definition": d}, k: v}
            )
            assert r.status_code == 422, (method, k, r.text)
    for method, old in [
        ("distribution", {"field": "position"}),
        ("distribution", {"top": 10}),
        ("collocations", {"node": "cat"}),
        ("breakdown", {"case_sensitive": False}),
        ("translations", {"layers": {}}),
    ]:
        r = owner.post(
            "/api/stats/" + method, json={"search": {"definition": d}, **old}
        )
        assert r.status_code == 422, (method, r.text)
    assert (
        owner.post(
            "/api/stats/tidy_export", json={"scope": d["scope"], "queries": ["a"]}
        ).status_code
        == 422
    )
    assert (
        owner.post(
            "/api/stats/compare", json={"items": [{"label": "a", **d}] * 2}
        ).status_code
        == 422
    )
    saved = examples["pos"]["definition"]
    lid = saved["layers"]["pos"]
    assert owner.delete("/api/layers/" + lid).status_code == 204
    r = owner.post("/api/stats/breakdown", json={"search": {"definition": saved}})
    assert (
        r.status_code == 422
        and r.json()["error"]["details"]["field"] == "search.definition.layers.pos"
    )


def test_comparison_documents(owner, project, examples):
    d = examples["aligned"]["definition"]
    cid = d["scope"]["corpus_id"]
    docs = owner.get(f"/api/corpora/{cid}/documents").json()["items"]
    en, zh = sorted(docs, key=lambda doc: doc["language"])

    def item(q, doc=None):
        sc = {"corpus_id": cid}
        if doc:
            sc["document_id"] = doc["id"]
        return {"label": q, "search": {"definition": {"query": q, "scope": sc}}}

    def totals(x, y):
        return run_stat(owner, "compare", {"items": [x, y], "test": "groups"})["totals"]

    both = totals(item("meaning"), item("a"))
    assert (
        both["comparison"]["documents"] == "same" and both["comparison"]["ratio"] == 2
    )
    assert both["comparison"]["ll"] is None and both["test"]["method"] == "wilcoxon"
    different = totals(item("meaning", en), item("意思", zh))
    assert (
        different["comparison"]["parallel"]
        and different["comparison"]["documents"] == "disjoint"
    )
    assert (
        different["comparison"]["ll"] is not None
        and different["comparison"]["significance"] is None
    )
    assert (
        different["test"]["method"] == "mann_whitney" and different["test"]["p"] is None
    )
    mixed = totals(item("meaning", en), item("意思"))
    assert (
        mixed["comparison"]["documents"] == "overlap"
        and mixed["comparison"]["ll"] is None
    )
    assert (
        mixed["test"]["p"] is None
        and mixed["test"]["reason"] == "两组文档有部分重叠，只做描述性对比"
    )


def test_parallel_rows(owner, project):
    from collections import Counter

    from engine import stats
    from tests.api.test_p15_stats_api import sql

    lines = [
        "The meaning of life .\t人生 的 意思 。",
        "A new meaning .\t新的 意思 。",
        "He has a meaning .\t他 有 意義 。",
        "The language of life .\t语言 有 生命 。",
        "Language learning .\t語言 學習 。",
    ]
    c = make_corpus(owner, project, "平行", {"pair.tmx": "\n".join(lines)})
    sql(
        "UPDATE tokens SET lemma=lower(form), pos=CASE WHEN lower(form)='the' THEN 'DET' ELSE 'NOUN' END"
    )
    test_p15_layers.reindex(owner, c)
    cid = c["id"]
    for doc in owner.get(f"/api/corpora/{cid}/documents").json()["items"]:
        assert (
            owner.patch(
                f"/api/corpora/{cid}/documents/{doc['id']}",
                json={
                    "set": {"genre": "text"},
                    "base": {"genre": doc["metadata"].get("genre")},
                },
            ).status_code
            == 200
        )
    counts = Counter()
    for text, opts in [
        ("th*/DET", {}),
        ("meaning|language", {}),
        ("the $1-1 of", {}),
        ("the $2 of", {}),
        ("meaning/NOUN", {}),
        ("meaning +life", {}),
        ("语言", {"script_variants": True}),
        ("意", {"match": "substring"}),
        ("The", {"case_sensitive": True}),
        ("meaning", {"aligned": {"op": "-", "query": "意義"}, "no_cross": False}),
    ]:
        d = {"scope": scope(c), "query": text, **opts}
        ref, page = reference(owner, d)
        assert page["counts"]["hits"] > 0, text
        data = {"search": {"definition": ref["definition"]}}
        tr = run_stat(owner, "translations", {**data, "min_freq": 1})
        assert tr["totals"]["hit_sentences"] == page["counts"]["sentences"], text
        for by in ("word", "lemma", "pos", "left1", "right1", "meta:genre"):
            table = run_stat(owner, "breakdown", {**data, "by": by})
            assert table["totals"]["hits"] == page["counts"]["hits"]
            for row in table["rows"][:100]:
                if not row["search"]:
                    assert (
                        stats.NO_VALUE in row["key"]
                        or (by == "lemma" and "|" in text)
                        or (
                            by in ("pos", "lemma") and ("$2" in text or "match" in opts)
                        )
                    ), (text, by, row)
                    counts[by, "null"] += 1
                    continue
                assert (
                    reference(owner, row["search"])[1]["counts"]["hits"]
                    == row["values"]["freq"]
                ), (text, by, row)
                counts[by, "ok"] += 1
    print("CHECKED", "parallel", dict(counts))


def test_script_substring_rows(owner, examples):
    d = {**examples["substring"]["definition"], "script_variants": True}
    table = run_stat(owner, "breakdown", {"search": {"definition": d}})
    assert table["totals"]["hits"] == 6
    assert {r["key"] for r in table["rows"]} == {"语言", "語言", "语言学", "新语言"}
    for row in table["rows"]:
        assert row["search"]["query"] == '"' + row["key"] + '"'
        assert (
            reference(owner, row["search"])[1]["counts"]["hits"]
            == row["values"]["freq"]
        )


@pytest.mark.parametrize(
    "q,key,count", [("语*", "語言", 2), ("学* +哈哈", "學習", 1), ("语?", "語言", 2)]
)
def test_variant_wildcard_lemma(owner, project, q, key, count):
    from tests.api.test_p15_stats_api import sql

    c = make_corpus(
        owner, project, "简繁", {"a.txt": "语言 語言 語言 學習 哈哈\n学习 學習"}, "zh"
    )
    sql("UPDATE tokens SET lemma=form, pos='n'")
    test_p15_layers.reindex(owner, c)
    d = {"scope": scope(c), "query": q, "script_variants": True}
    rows = run_stat(owner, "breakdown", {"search": {"definition": d}, "by": "lemma"})[
        "rows"
    ]
    row = next(r for r in rows if r["key"] == key)
    assert row["values"]["freq"] == count
    assert (
        row["search"] and reference(owner, row["search"])[1]["counts"]["hits"] == count
    )


def test_translation_variant_rows(owner, project):
    c = make_corpus(
        owner, project, "双语", {"pair.tmx": "language\t語言\nlanguage\t语言\nbook\t书"}
    )
    d = {"scope": scope(c), "query": "language", "script_variants": True}
    rows = run_stat(
        owner, "translations", {"search": {"definition": d}, "min_freq": 1}
    )["rows"]
    assert {r["key"]: r["values"]["cooc"] for r in rows} == {"语言": 1, "語言": 1}
    for row in rows:
        assert row["search"]["script_variants"]
        assert reference(owner, row["search"])[1]["counts"]["sentences"] == 1


@pytest.mark.parametrize(
    "kind,name", [("pos", "词性"), ("dep", "依存"), ("span", "片段")]
)
def test_missing_layer_message(owner, indexed, kind, name):
    from uuid import uuid4

    d = {"scope": scope(indexed), "query": "one", "layers": {kind: str(uuid4())}}
    r = owner.post("/api/stats/breakdown", json={"search": {"definition": d}})
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "INVALID_LAYER"
    assert err["details"]["field"] == f"search.definition.layers.{kind}"
    assert err["message"] == f"所用的{name}标注层已删除，请重新选择"


def test_note_search_and_stat_refs(owner, project, examples):
    from tests.api.test_kb import create_note
    from tests.api.test_stats_p8_api import run_stat

    note = create_note(owner, project, "检索记录")
    url = f"/api/kb/documents/{note['id']}/refs"
    case = examples["cross"]
    ref, _ = reference(owner, case["definition"])
    for bad in ({}, ref["definition"], {"search": {}}, {"search": ref, "query": "x"}):
        r = owner.post(url, json={"kind": "search", "ref": bad})
        assert r.status_code == 422
        assert r.json()["error"]["code"] == "VALIDATION_ERROR"
        assert r.json()["error"]["message"] == "检索引用不完整，请重新检索"
    r = owner.post(
        url,
        json={"kind": "search", "ref": {"search": {**ref, "index_version": "expired"}}},
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "SEARCH_EXPIRED"
    stat = run_stat(owner, "frequency", {"scope": case["definition"]["scope"]})
    row = stat["rows"][0]
    data = {"kind": "stat", "ref": {"stat_id": stat["id"], "row_key": row["key"]}}
    stored = owner.post(url, json=data).json()["ref"]
    assert stored["search"] == row["search"]
    data["ref"]["row_key"] = "missing-key"
    assert owner.post(url, json=data).status_code == 404


def check_word_overview(client, at, words):
    """P21 §7.1. Use the frequency row as the independent count for each word."""
    frequency = run_stat(client, "frequency", {"scope": at})
    values = {row["key"]: row["values"] for row in frequency["rows"]}
    page_no = 1
    while not values.keys() >= set(words) and len(values) < frequency["row_count"]:
        page_no += 1
        more = client.get(
            f"/api/stats/{frequency['id']}",
            params={"page": page_no, "show_hidden": "true"},
        ).json()["rows"]
        assert more
        values.update({r["key"]: r["values"] for r in more})
    for word in words:
        ref, page = reference(client, {"scope": at, "query": word}, page_size=10)
        search = {k: ref[k] for k in ("definition", "index_version")}
        node = {"origin": "overview", "search": search}
        dist = run_stat(client, "distribution", {**node, "by": "document"})
        coll = run_stat(client, "collocations", node)
        gram = run_stat(
            client, "ngrams", {"origin": "overview", "scope": at, "contains": word}
        )
        for stat, defaults in [
            (dist, {"by": "document", "bins": 10}),
            (
                coll,
                {
                    "window_left": 5,
                    "window_right": 5,
                    "unit": "word",
                    "pos": None,
                    "likelihood": "ll4",
                    "threshold": "p05_bonf",
                    "effect": "mi",
                    "min_freq": 1,
                    "min_range": 1,
                    "stoplist": None,
                },
            ),
            (
                gram,
                {
                    "n": 2,
                    "unit": "word",
                    "pos_pattern": None,
                    "case_sensitive": False,
                    "min_freq": 1,
                    "min_range": 1,
                    "stoplist": None,
                },
            ),
        ]:
            assert stat["origin"] == "overview"
            assert {k: stat["params"][k] for k in defaults} == defaults
        v = values[word]
        totals = dist["totals"]
        assert (
            v["freq"]
            == page["counts"]["hits"]
            == totals["hits"]
            == coll["totals"]["node_hits"]
            > 0
        )
        assert v["range"] == page["counts"]["documents"] == totals["documents_hit"]
        assert v["per_million"] == totals["per_million"]
        assert (
            totals["tokens"]
            == coll["totals"]["tokens"]
            == gram["totals"]["tokens"]
            == frequency["totals"]["tokens"]
        )


def test_word_overview(owner, project, examples):
    zh = examples["cross"]["definition"]["scope"]
    check_word_overview(owner, zh, ["语言学", "研究", "语言", "不同", "也"])
    english = {"corpus_id": examples["document"]["definition"]["scope"]["corpus_id"]}
    check_word_overview(owner, english, ["the", "cat", "saw", "then", "dog"])
    check_word_overview(
        owner,
        examples["aligned"]["definition"]["scope"],
        ["meaning", "matters", "life", "sense", "意思"],
    )
    sub = owner.post(
        f"/api/projects/{project['id']}/subcorpora",
        json={**english, "name": "筛选", "filter": {}},
    ).json()
    check_word_overview(owner, {"subcorpus_id": sub["id"]}, ["cat"])


def test_overview_reuse(owner, project, member, indexed):
    from services.api.db import transaction
    from services.api.models import Job, StatResult

    url = "/api/stats/distribution"
    body = {
        "origin": "overview",
        "search": {"definition": {"scope": scope(indexed), "query": "one"}},
    }

    def submit(client=owner, **extra):
        r = client.post(url, json={**body, **extra})
        assert r.status_code == 200, r.text
        return r.json()

    first = submit(origin="stats")
    reused = submit()
    assert reused["id"] == first["id"]
    detail = owner.get("/api/jobs/" + first["id"]).json()
    jobs = owner.get(f"/api/projects/{project['id']}/jobs").json()["items"]
    listed = next(job for job in jobs if job["id"] == first["id"])
    assert (
        first["origin"]
        == reused["origin"]
        == detail["origin"]
        == listed["origin"]
        == "stats"
    )
    drain()
    stored = submit()
    assert stored["origin"] == "stats"
    assert stored["state"] == "succeeded" and stored["id"] == first["id"]
    sid = stored["result"]["stat_id"]
    with transaction() as db:
        stat = db.get(StatResult, UUID(sid))
        stat.totals = {k: v for k, v in stat.totals.items() if k != "per_million"}
        job = db.get(Job, UUID(first["id"]))
        job.params = {k: v for k, v in job.params.items() if k != "index_version"}
    assert submit()["id"] == first["id"]
    assert owner.get("/api/stats/" + sid).json()["totals"]["per_million"] == 1 / 5 * 1e6
    assert submit(member("viewer"))["id"] != first["id"]
    assert submit(by="position")["id"] != first["id"]
    assert owner.delete("/api/stats/" + sid).status_code == 204
    queued = submit()
    assert queued["state"] == "queued" and queued["id"] != first["id"]
    assert queued["origin"] == "overview"
    assert owner.post(f"/api/jobs/{queued['id']}/cancel").status_code == 200
    retry = submit()
    assert retry["id"] != queued["id"]
    assert submit(origin="stats")["id"] != retry["id"]
    drain()
    upload(owner, indexed["id"], {"plus.txt": "one"})
    drain()
    assert submit()["state"] == "queued"
    assert (
        owner.post(
            "/api/stats/frequency", json={"origin": "overview", "scope": scope(indexed)}
        ).status_code
        == 422
    )


def test_chain_sample_order_and_coding(owner, project, examples):
    body = examples["substring"]["definition"]
    sample = {"size": 3, "seed": 42}
    hit_ids = None
    for order in [
        {"sort": "right3"},
        {"sort": "left3", "sort_mode": "alpha"},
        {"sort": "position"},
        {"sort": "random", "seed": 11},
    ]:
        _, full = reference(owner, body, **order)
        assert full["sample"] is None and full["sampled"] is None
        ref, page = reference(owner, body, sample=sample, **order)
        assert page["counts"] == full["counts"] and page["sampled"] == 3
        assert page["sample"] == sample
        ids = {h["hit_id"] for h in page["items"]}
        if hit_ids is None:
            hit_ids = ids
        assert hit_ids == ids
        assert page["items"] == [h for h in full["items"] if h["hit_id"] in ids]
        for _ in range(2):
            assert (
                reference(owner, body, sample=sample, **order)[1]["items"]
                == page["items"]
            )
        _, second = reference(
            owner,
            body,
            **order,
            sample=sample,
            search_id=ref["search_id"],
            page=2,
            page_size=2,
        )
        assert second["items"] == page["items"][2:]
    drawn = draw(owner, project, ref, n=3).json()
    assert drawn["total"] == 5
    codes = owner.get(f"/api/layers/{drawn['layer_id']}/sample-items").json()["items"]
    assert {i["span"]["start_cp"] for i in codes} == {
        h["start_cp"] for h in page["items"]
    }
    _, all_rows = reference(owner, body, sample={"size": 500})
    assert all_rows["sampled"] == 5
    for bad in [
        {"size": 0},
        {"size": 501},
        {"size": 5, "seed": -1},
        {"size": 2, "unknown": 1},
    ]:
        assert (
            owner.post("/api/search", json={**body, "sample": bad}).status_code == 422
        )


def test_chain_saved_and_export(owner, project):
    import csv
    import io

    from openpyxl import load_workbook

    from tests.api.test_p15_stats_api import download

    corpus = make_corpus(
        owner,
        project,
        "水",
        {
            "water.txt": "water supply\nwater clean supply\nwater other\nwater supply here\nwater supply again"
        },
    )
    base = {"scope": scope(corpus), "query": "water"}
    body = {
        **base,
        "collocate": {"word": "supply", "window_left": 0, "window_right": 5},
    }
    order = {"sort": "left3", "sort_mode": "alpha"}
    _, all_rows = reference(owner, base, **order)
    ref, page = reference(owner, body, **order, sample={"size": 2, "seed": None})
    sample = page["sample"]
    assert 0 <= sample["seed"] < 2**31
    # The final "water supply again" lacks a full five-word right window.
    windows = [h["right"].split()[:5] for h in all_rows["items"]]
    assert (
        page["counts"]["hits"]
        == sum(len(words) == 5 and "supply" in words for words in windows)
        == 4
    )
    ids = [h["hit_id"] for h in page["items"]]
    assert len(ids) == 2
    new = {**order, "sample": sample, "search_id": ref["search_id"]}
    url = f"/api/projects/{project['id']}"
    saved = owner.post(
        url + "/queries", json={**new, "name": "供水", "definition": ref["definition"]}
    ).json()
    assert saved["sample"] == sample
    for path in ["/saved", "/queries"]:
        assert owner.get(url + path).json()["items"][0]["sample"] == sample
    assert (
        reference(owner, saved["definition"], sample=saved["sample"], **order)[1][
            "items"
        ]
        == page["items"]
    )
    for fmt in ["csv", "xlsx"]:
        r = owner.post("/api/search/export", json={**body, **new, "format": fmt})
        raw = download(owner, r)
        if fmt == "csv":
            lines = list(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
        else:
            ws = load_workbook(io.BytesIO(raw)).active
            header = next(row for row in ws.rows if row[0].value == "命中 ID")
            assert all(
                c.font.name == "宋体" and c.fill.patternType is None for c in header
            )
            lines = list(ws.values)
        assert "左右窗口：右 1–5 含 supply" in lines[0][0]
        assert (
            f"抽样：2 条，种子 {sample['seed']}，全部命中 {page['counts']['hits']}"
            in lines[0][0]
        )
        header = next(i for i, row in enumerate(lines) if row and row[0] == "命中 ID")
        assert [row[0] for row in lines[header + 1 :]] == ids


def test_chain_pending_failure_expired(owner, indexed, fake_engine, monkeypatch):
    from services.api import search

    body = {"scope": scope(indexed), "query": "one", "sample": {"size": 1, "seed": 0}}
    gate = fake_engine.hold()
    try:
        ref, page = reference(owner, body)
        assert not page["counts"]["complete"] and page["sampled"] is None
        assert not page["sort_applied"] and page["sample"] == body["sample"]
    finally:
        gate.set()
    search.searches.clear()
    assert (
        owner.post(
            "/api/search", json={**body, "search_id": ref["search_id"]}
        ).status_code
        == 409
    )
    fake_engine.delay = 0
    monkeypatch.setattr(search, "MAX_HITS", 1)
    _, page = reference(owner, {**body, "query": "one|two"})
    assert page["counts"]["failed"] and page["sampled"] is None


def test_chain_keeps_analysis_population(owner, project, examples):
    body = examples["aligned"]["definition"]
    plain, full = reference(owner, body)
    sample = {"size": 1, "seed": 17}
    ref, page = reference(owner, body, sample=sample, sort="position")
    assert page["sampled"] == 1 and page["counts"] == full["counts"]
    assert len(full["items"]) > 1

    def analysis(r):
        search = {k: r[k] for k in ("definition", "index_version")}
        result = []
        for method in ("distribution", "breakdown", "translations"):
            table = run_stat(owner, method, {"search": search})
            result.append((table["rows"], table["totals"]))
        return result, tidy_rows(owner, body["scope"], [search])

    assert analysis(plain) == analysis(ref)
    ev = pin_hit(owner, project, page["items"][0], ref).json()
    record = ev["ref"]["search"]
    assert record["counts"]["hits"] == full["counts"]["hits"]
    assert record["sample"] == sample and record["sort"] == "position"


def test_window_and_chain_reapply(owner, project):
    from services.api import search
    from services.api.db import session

    corpus = make_corpus(
        owner,
        project,
        "水",
        {
            "w.txt": "water supply\nwater clean supply\nwater river\nwater town\nwater again"
        },
    )
    base = {"scope": scope(corpus), "query": "water"}
    definition = {
        **base,
        "collocate": {"word": "supply", "window_left": 0, "window_right": 5},
        "no_cross": True,
    }
    sample = {"size": 2, "seed": 42}
    _, window = reference(owner, definition, sample=sample)
    _, all_rows = reference(owner, {**base, "no_cross": True}, sample=sample)
    assert window["counts"]["hits"] == 2
    assert all_rows["counts"]["hits"] == 5
    assert window["items"] != all_rows["items"]
    with session() as db:
        assert search.condition_text(db, definition, sample=sample).endswith(
            "左右窗口：右 1–5 含 supply；抽样 2 条 · 种子 42"
        )
    for word, unit, pos, expected in [
        ("place", "word", "n", "左 1–5、右 1–5 含 place/n"),
        ("take", "lemma", None, "左 1–5、右 1–5 含词元 take"),
    ]:
        assert (
            search.window_text(
                search.CollocateInput(
                    word=word, unit=unit, pos=pos, window_left=5, window_right=5
                )
            )
            == expected
        )


@pytest.mark.parametrize("role", ["editor", "annotator", "viewer"])
def test_overview_reader_permissions(owner, member, indexed, role):
    client = member(role)
    ref, page = reference(
        client,
        {"scope": scope(indexed), "query": "one"},
        sample={"size": 2, "seed": 99},
    )
    assert page["sampled"] == 1
    search = {"definition": ref["definition"], "index_version": ref["index_version"]}
    for method, req in [
        ("distribution", {"search": search}),
        ("collocations", {"search": search}),
        ("ngrams", {"scope": scope(indexed), "contains": "one"}),
    ]:
        url = "/api/stats/" + method
        ordinary = client.post(url, json=req)
        assert ordinary.status_code == 200, ordinary.text
        own = client.post(url, json={**req, "origin": "overview"})
        assert own.status_code == 200
        assert own.json()["id"] == ordinary.json()["id"]
        other = owner.post(url, json={**req, "origin": "overview"})
        assert other.json()["id"] != own.json()["id"]
        drain()
        assert (
            client.get("/api/jobs/" + own.json()["id"]).json()["state"] == "succeeded"
        )
