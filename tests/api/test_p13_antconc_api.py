"""P13 phase 1, slice 1 (contracts/p13.md §二, §4.1–4.3, §五–§七, §9.3): the AntConc word sequence built with
the index and backfilled, its states, profile resolution, AntConc frequency and keywords through the api and
worker, stop lists, the BE06 reference, empty input, recompute of old results, the default profile of a project.

The AntConc index is the in-memory fake of conftest (same words as engine.antconc.document_words); the last
tests run the real CWB index (skipped without CWB)."""

import csv
import io
import json
import shutil
import uuid

import pytest
from openpyxl import load_workbook
from sqlalchemy import select

from engine import antconc, cwb
from tests.api.conftest import drain, upload

A1 = "The cat sat. The CAT ran 42 times!"
A2 = "A dog and a cat."
B1 = "Dogs bark. A dog barks at the moon."
B2 = "The moon and the sun."
NUMBERS = "2024-25 (4) 3.5% …"


def words_of(*texts):
    return antconc.WordList.from_words(
        {i: antconc.words(t) for i, t in enumerate(texts)}
    )


def make_corpus(client, project, name, files, language="en"):
    r = client.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": name, "language": language},
    )
    assert r.status_code == 200, r.text
    c = r.json()
    for fname, text in files.items():
        r = upload(client, c["id"], {fname: text})
        assert r.status_code == 200, r.text
    drain()
    c = client.get(f"/api/corpora/{c['id']}").json()
    assert c["status"] == "ready", c
    return c


@pytest.fixture
def ca(owner, project):
    return make_corpus(owner, project, "语料甲", {"a1.txt": A1, "a2.txt": A2})


@pytest.fixture
def cb(owner, project):
    return make_corpus(owner, project, "语料乙", {"b1.txt": B1, "b2.txt": B2})


def submit(client, method, body):
    return client.post(f"/api/stats/{method}", json=body)


def job_of(client, r):
    assert r.status_code == 200, r.text
    drain()
    return client.get(f"/api/jobs/{r.json()['id']}").json()


def run_stat(client, method, body):
    """The result with every stored row (AntConc results: hidden rows included; all fit one page here)."""
    job = job_of(client, submit(client, method, body))
    assert job["state"] == "succeeded", (job["kind"], job.get("error"))
    stat_id = job["result"]["stat_id"]
    return client.get(f"/api/stats/{stat_id}", params={"show_hidden": "true"}).json()


def error(r, status, code, text=None):
    assert r.status_code == status, r.text
    body = r.json()["error"]
    assert body["code"] == code, r.text
    if text is not None:
        assert text in body["message"], body["message"]
    return body["message"]


def job_params(job_id):
    from services.api.db import session
    from services.api.models import Job

    with session() as db:
        return db.get(Job, uuid.UUID(job_id)).params


def set_corpus(corpus_id, **values):
    from services.api.db import transaction
    from services.api.models import Corpus

    with transaction() as db:
        c = db.get(Corpus, uuid.UUID(corpus_id))
        for k, v in values.items():
            setattr(c, k, v)


def add_job(kind, params, owner_id, project_id=None, state="queued"):
    from services.api.db import transaction
    from services.api.models import Job

    with transaction() as db:
        job = Job(
            kind=kind,
            params=params,
            owner_id=owner_id and uuid.UUID(owner_id),
            project_id=project_id and uuid.UUID(project_id),
            state=state,
        )
        db.add(job)
    return str(job.id)


def scope(c):
    return {"corpus_id": c["id"]}


def rebuild(client, c):
    """Re-index a corpus; the fake platform index keeps its version per corpus, so give it a new one."""
    client.post(f"/api/corpora/{c['id']}/reindex")
    drain()
    set_corpus(c["id"], index_version=f"rebuilt-{uuid.uuid4().hex[:8]}")


# ---------------------------------------------------------------- word sequence and its states


def test_index_builds_with_import(owner, ca, fake_antconc):
    state = ca["antconc_index"]
    assert state["state"] == "ready" and state["updating"] is False
    version, docs = next(iter(fake_antconc.indexes.values()))
    assert state["version"] == version
    assert sorted(len(w) for w in docs.values()) == [
        5,
        7,
    ]  # 42 and punctuation make no words
    # a re-index with the same words keeps the version
    owner.post(f"/api/corpora/{ca['id']}/reindex")
    drain()
    c = owner.get(f"/api/corpora/{ca['id']}").json()
    assert c["antconc_index"]["version"] == version


def test_backfill_keeps_platform_index_version(owner, project, ca, fake_antconc):
    set_corpus(ca["id"], antconc_index={})
    fake_antconc.indexes.clear()
    job = add_job(
        "antconc_index",
        {"corpus_id": ca["id"], "backfill": True},
        owner.user_id,
        project["id"],
    )
    c = owner.get(f"/api/corpora/{ca['id']}").json()
    assert c["antconc_index"]["state"] == "building"
    assert "progress" in c["antconc_index"]
    message = error(
        submit(owner, "frequency", {"scope": scope(ca), "profile": "antconc"}),
        409,
        "ANTCONC_INDEX_PENDING",
    )
    assert message.startswith("该语料的 AntConc 口径索引尚未生成")
    # the platform profile does not wait for the word sequence
    assert submit(owner, "frequency", {"scope": scope(ca)}).status_code == 200
    drain()
    assert owner.get(f"/api/jobs/{job}").json()["state"] == "succeeded"
    c = owner.get(f"/api/corpora/{ca['id']}").json()
    assert c["antconc_index"]["state"] == "ready"
    assert c["index_version"] == ca["index_version"]


def test_backfill_waits_for_an_index_build(owner, project, ca):
    from services.worker.main import claim

    running = add_job(
        "index", {"corpus_id": ca["id"]}, owner.user_id, project["id"], "running"
    )
    add_job("antconc_index", {"corpus_id": ca["id"]}, owner.user_id, project["id"])
    assert claim() is None  # the backfill of the same corpus waits
    from services.api.db import transaction
    from services.api.models import Job

    with transaction() as db:
        db.get(Job, uuid.UUID(running)).state = "succeeded"
    run = claim()
    assert run is not None and run.kind == "antconc_index"


def test_backfill_skipped_while_an_import_is_pending(owner, project, ca, fake_antconc):
    add_job("import", {"corpus_id": ca["id"]}, owner.user_id, project["id"], "running")
    job = add_job(
        "antconc_index", {"corpus_id": ca["id"]}, owner.user_id, project["id"]
    )
    builds = fake_antconc.builds
    from services.worker.main import run_once

    assert run_once()
    done = owner.get(f"/api/jobs/{job}").json()
    assert done["state"] == "succeeded" and "skipped" in done["result"]
    assert fake_antconc.builds == builds


def test_failed_build_states(owner, project, ca, fake_antconc):
    fake_antconc.fail = "磁盘已满"
    owner.post(f"/api/corpora/{ca['id']}/reindex")
    drain()
    c = owner.get(f"/api/corpora/{ca['id']}").json()
    # the platform index build succeeds; the usable AntConc version keeps serving
    assert c["status"] == "ready"
    assert c["antconc_index"]["state"] == "ready"
    assert "磁盘已满" in c["antconc_index"]["last_error"]
    assert (
        submit(
            owner, "frequency", {"scope": scope(ca), "profile": "antconc"}
        ).status_code
        == 200
    )
    drain()
    # without a usable version: failed, with the reason
    set_corpus(ca["id"], antconc_index={"error": "磁盘已满"})
    c = owner.get(f"/api/corpora/{ca['id']}").json()
    assert c["antconc_index"] == {"state": "failed", "error": "磁盘已满"}
    error(
        submit(owner, "frequency", {"scope": scope(ca), "profile": "antconc"}),
        409,
        "ANTCONC_INDEX_FAILED",
        "该语料的 AntConc 口径索引生成失败：磁盘已满",
    )
    # a successful rebuild clears it
    fake_antconc.fail = None
    owner.post(f"/api/corpora/{ca['id']}/reindex")
    drain()
    c = owner.get(f"/api/corpora/{ca['id']}").json()
    assert (
        c["antconc_index"]["state"] == "ready"
        and "last_error" not in c["antconc_index"]
    )


def test_failed_backfill_records_the_error(owner, project, ca, fake_antconc):
    set_corpus(ca["id"], antconc_index={})
    fake_antconc.fail = "编码失败"
    job = add_job(
        "antconc_index", {"corpus_id": ca["id"]}, owner.user_id, project["id"]
    )
    drain()
    assert owner.get(f"/api/jobs/{job}").json()["state"] == "failed"
    c = owner.get(f"/api/corpora/{ca['id']}").json()
    assert c["antconc_index"]["state"] == "failed"
    assert "编码失败" in c["antconc_index"]["error"]


def test_editor_cannot_rebuild_builtin_corpus(owner, member, ca):
    set_corpus(ca["id"], project_id=None)
    editor = member("editor")
    assert editor.post(f"/api/corpora/{ca['id']}/reindex").status_code == 403


# ---------------------------------------------------------------- profiles


def test_project_default_profile(owner, member, project):
    assert project["stat_profile"] == "antconc"
    assert (
        owner.get(f"/api/projects/{project['id']}").json()["stat_profile"] == "antconc"
    )
    editor = member("editor")
    r = editor.patch(
        f"/api/projects/{project['id']}", json={"stat_profile": "platform"}
    )
    assert r.status_code == 403
    r = owner.patch(f"/api/projects/{project['id']}", json={"stat_profile": "chisq"})
    assert r.status_code == 422
    r = owner.patch(f"/api/projects/{project['id']}", json={"stat_profile": "platform"})
    assert r.status_code == 200 and r.json()["stat_profile"] == "platform"
    assert r.json()["name"] == project["name"]
    owner.patch(f"/api/projects/{project['id']}", json={"stat_profile": "platform"})
    r = owner.patch(f"/api/projects/{project['id']}", json={"name": "新名"})
    assert r.json()["stat_profile"] == "platform" and r.json()["name"] == "新名"

    from services.api.db import session
    from services.api.models import AuditLog

    with session() as db:
        logs = db.scalars(
            select(AuditLog).where(AuditLog.action == "project_stat_profile")
        ).all()
    assert [(a.detail, a.target_name) for a in logs] == [
        ({"from": "antconc", "to": "platform"}, project["name"])
    ]


def test_profile_resolution(owner, project, ca, cb):
    # without profile: platform, as before
    r = submit(owner, "frequency", {"scope": scope(ca)})
    assert job_params(r.json()["id"])["profile"] == "platform"
    r = submit(owner, "keywords", {"target": scope(ca), "reference": scope(cb)})
    p = job_params(r.json()["id"])
    assert (p["profile"], p["min_freq"], p["likelihood"], p["threshold"]) == (
        "platform",
        3,
        "ll2",
        "all",
    )
    # AntConc defaults
    r = submit(
        owner,
        "keywords",
        {"target": scope(ca), "reference": scope(cb), "profile": "antconc"},
    )
    p = job_params(r.json()["id"])
    assert {
        k: p[k]
        for k in (
            "likelihood",
            "threshold",
            "effect",
            "show_negative",
            "min_freq",
            "min_range",
        )
    } == {
        "likelihood": "ll4",
        "threshold": "p05_bonf",
        "effect": "dice",
        "show_negative": False,
        "min_freq": 1,
        "min_range": 1,
    }
    # ignored under AntConc: exclude_punct, top, whatever their value (resolved before any field check)
    for top in (5, 200_000):
        r = submit(
            owner,
            "frequency",
            {"scope": scope(ca), "profile": "antconc", "exclude_punct": 1, "top": top},
        )
        assert r.status_code == 200 and "top" not in job_params(r.json()["id"])
    # values that ask for nothing pass
    r = submit(
        owner,
        "frequency",
        {
            "scope": scope(ca),
            "profile": "antconc",
            "unit": "word",
            "case_sensitive": False,
            "pos": None,
            "dispersion": False,
            "parts": "document",
        },
    )
    assert r.status_code == 200, r.text
    drain()

    antconc_refused = [
        ("frequency", {"unit": "lemma"}, "AntConc 口径只按词形统计"),
        ("frequency", {"case_sensitive": True}, "AntConc 口径不区分大小写"),
        ("frequency", {"pos": "NOUN"}, "AntConc 口径不支持词性条件"),
        ("keywords", {"items": ["cat"]}, "AntConc 口径不提供指定词对比"),
        ("keywords", {"measure": "log_ratio"}, "不用平台的关键词指标"),
        ("keywords", {"direction": "negative"}, "显示负关键词"),
        ("keywords", {"unit": "lemma"}, "AntConc 口径只按词形统计"),
        # conditions are refused, never dropped: also those the profile's model has no field for
        ("keywords", {"unit": "pos"}, "AntConc 口径只按词形统计"),
        ("frequency", {"pos_pattern": ["NOUN"]}, "AntConc 口径不支持词性条件"),
        ("keywords", {"pos": "NOUN"}, "AntConc 口径不支持词性条件"),
        ("frequency", {"dispersion": True}, "离散度只在平台口径提供"),
        ("frequency", {"parts": "segments"}, "离散度只在平台口径提供"),
        ("frequency", {"layers": {"pos": str(uuid.uuid4())}}, "AntConc 口径不用标注层"),
        ("frequency", {"window": 5}, "AntConc 口径不支持参数 window"),
    ]
    for method, extra, text in antconc_refused:
        body = (
            {"scope": scope(ca)}
            if method == "frequency"
            else {"target": scope(ca), "reference": scope(cb)}
        )
        r = submit(owner, method, {**body, **extra, "profile": "antconc"})
        error(r, 422, "PROFILE_UNSUPPORTED", text)

    platform_refused = [
        ("frequency", {"min_range": 2}),
        ("keywords", {"min_range": 2}),
        ("keywords", {"effect": "dice"}),
        ("keywords", {"show_negative": True}),
    ]
    for method, extra in platform_refused:
        body = (
            {"scope": scope(ca)}
            if method == "frequency"
            else {"target": scope(ca), "reference": scope(cb)}
        )
        for profile in (None, "platform"):
            r = submit(
                owner,
                method,
                {**body, **extra, **({"profile": profile} if profile else {})},
            )
            error(r, 422, "PROFILE_UNSUPPORTED")
    # target and reference the same input: an empty filter restricts nothing
    for profile in ("antconc", "platform"):
        r = submit(
            owner,
            "keywords",
            {
                "target": scope(ca),
                "reference": {**scope(ca), "filter": {}},
                "profile": profile,
            },
        )
        error(r, 422, "VALIDATION_ERROR", "参照与目标相同")
    # the platform profile takes likelihood and threshold
    r = submit(
        owner,
        "keywords",
        {
            "target": scope(ca),
            "reference": scope(cb),
            "likelihood": "ll4",
            "threshold": "p01_bonf",
        },
    )
    p = job_params(r.json()["id"])
    assert (p["likelihood"], p["threshold"]) == ("ll4", "p01_bonf")
    # ngrams, collocations and breakdown accept both profiles; methods without an AntConc profile refuse it
    for method, body in (
        ("ngrams", {"scope": scope(ca)}),
        ("collocations", {"scope": scope(ca), "node": "cat"}),
        ("breakdown", {"scope": scope(ca), "query": "cat"}),
    ):
        for prof in ("antconc", "platform"):
            assert submit(owner, method, {**body, "profile": prof}).status_code == 200
    error(
        submit(owner, "distribution", {"scope": scope(ca), "field": "year", "profile": "antconc"}),
        422,
        "PROFILE_UNSUPPORTED",
        "没有 AntConc 口径",
    )
    drain()


# ---------------------------------------------------------------- frequency


def test_antconc_frequency(owner, member, project, ca):
    stat = run_stat(owner, "frequency", {"scope": scope(ca), "profile": "antconc"})
    assert stat["params"]["profile"] == "antconc"
    rows = stat["rows"]
    assert [(r["key"], r["values"]["freq"], r["values"]["rank"]) for r in rows] == [
        ("cat", 3, 1),
        ("a", 2, 2),
        ("the", 2, 2),
        ("and", 1, 4),
        ("dog", 1, 4),
        ("ran", 1, 4),
        ("sat", 1, 4),
        ("times", 1, 4),
    ]
    the = rows[2]
    assert the["values"]["item"] == "The"  # the most frequent spelling
    assert the["search_profile"] == "antconc" and the["search_query"] == "the"
    assert the["search_scope"] == scope(ca)
    assert the["values"]["per_million"] == pytest.approx(2 / 12 * 1e6)
    assert the["values"]["norm_range"] == pytest.approx(0.5)
    t = stat["totals"]
    assert (t["tokens"], t["types"], t["docs"]) == (12, 8, 2)
    assert t["ttr"] == pytest.approx(8 / 12)
    assert (t["rows_total"], t["hidden"], t["rows_visible"], t["truncated"]) == (
        8,
        0,
        8,
        False,
    )
    snap = stat["params"]["snapshot"]["target"]
    assert snap["corpus_id"] == ca["id"] and snap["name"] == "语料甲"
    assert snap["index_version"] == ca["index_version"]
    assert snap["antconc_version"] == ca["antconc_index"]["version"]
    # min_range
    stat = run_stat(
        owner, "frequency", {"scope": scope(ca), "profile": "antconc", "min_range": 2}
    )
    assert [r["key"] for r in stat["rows"]] == ["cat"]
    assert stat["totals"]["types"] == 8
    # a viewer computes too
    viewer = member("viewer")
    stat = run_stat(viewer, "frequency", {"scope": scope(ca), "profile": "antconc"})
    assert stat["totals"]["tokens"] == 12


def test_frequency_of_a_filtered_scope_and_subcorpus(owner, project):
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "分组", "language": "en"},
    ).json()
    upload(owner, c["id"], {"a.txt": A1}, metadata=json.dumps({"part": "x"}))
    upload(owner, c["id"], {"b.txt": A2}, metadata=json.dumps({"part": "y"}))
    drain()
    flt = {"corpus_id": c["id"], "filter": {"part": "y"}}
    stat = run_stat(owner, "frequency", {"scope": flt, "profile": "antconc"})
    assert (stat["totals"]["tokens"], stat["totals"]["docs"]) == (5, 1)
    assert stat["params"]["snapshot"]["target"]["filter"] == {"part": "y"}
    sub = owner.post(
        f"/api/projects/{project['id']}/subcorpora",
        json={"name": "x 组", "corpus_id": c["id"], "filter": {"part": "x"}},
    ).json()
    stat = run_stat(
        owner, "frequency", {"scope": {"subcorpus_id": sub["id"]}, "profile": "antconc"}
    )
    assert (stat["totals"]["tokens"], stat["totals"]["docs"]) == (7, 1)
    snap = stat["params"]["snapshot"]["target"]
    assert snap["subcorpus_id"] == sub["id"] and snap["subcorpus_filter"] == {
        "part": "x"
    }


def test_empty_frequency_and_keywords(owner, project, ca):
    empty = make_corpus(owner, project, "数字", {"n.txt": NUMBERS})
    stat = run_stat(owner, "frequency", {"scope": scope(empty), "profile": "antconc"})
    assert stat["rows"] == []
    t = stat["totals"]
    assert (t["tokens"], t["types"], t["ttr"], t["docs"]) == (0, 0, None, 1)
    job = job_of(
        owner,
        submit(
            owner,
            "keywords",
            {"target": scope(empty), "reference": scope(ca), "profile": "antconc"},
        ),
    )
    assert job["state"] == "failed" and job["error"]["code"] == "EMPTY_WORDS"
    assert (
        job["error"]["message"]
        == "目标「数字」中没有可计数的词（AntConc 口径只计字母组成的词）"
    )
    job = job_of(
        owner,
        submit(
            owner,
            "keywords",
            {"target": scope(ca), "reference": scope(empty), "profile": "antconc"},
        ),
    )
    assert job["error"]["code"] == "EMPTY_WORDS"
    assert job["error"]["message"].startswith("参照「数字」")


def test_export_visible_rows(owner, project, ca):
    s = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "虚词", "words": "the and"},
    ).json()
    stat = run_stat(
        owner,
        "frequency",
        {"scope": scope(ca), "profile": "antconc", "stoplist_id": s["id"]},
    )
    assert stat["totals"]["hidden"] == 2 and stat["totals"]["rows_visible"] == 6
    assert [r["values"]["rank"] for r in stat["rows"] if not r["hidden"]] == [
        1,
        2,
        4,
        4,
        4,
        4,
    ]
    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "csv"})
    drain()
    text = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    lines = list(csv.reader(io.StringIO(text)))
    head = [line[0] for line in lines if len(line) == 1]
    assert any("AntConc 口径" in h for h in head)
    assert any("停用词表「虚词」隐藏 2 项，总词数不变" in h for h in head)
    table = lines[lines.index([c["label"] for c in stat["columns"]]) :]
    keys = [row[1] for row in table[1:]]
    assert keys == ["cat", "a", "dog", "ran", "sat", "times"]
    assert table[1][0] == "1" and table[2][0] == "2" and table[3][0] == "4"
    pm = table[1][4]
    assert pm == f"{3 / 12 * 1e6:.3f}" and table[1][5] == "1.000"

    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "xlsx"})
    drain()
    wb = load_workbook(
        io.BytesIO(owner.get(f"/api/jobs/{r.json()['id']}/download").content)
    )
    ws = wb.active
    rows = list(ws.iter_rows())
    title = next(
        i for i, row in enumerate(rows) if row[0].value == stat["columns"][0]["label"]
    )
    assert all(c.font.name == "宋体" and c.font.bold for c in rows[title])
    assert all(c.fill.fill_type is None for row in rows for c in row)
    first = rows[title + 1]
    assert (
        first[4].value == pytest.approx(3 / 12 * 1e6)
        and first[4].number_format == "0.000"
    )
    assert len(rows) - title - 1 == 6


def test_row_limit(owner, project, monkeypatch):
    monkeypatch.setattr(antconc, "ROW_LIMIT", 3)
    c = make_corpus(owner, project, "多词", {"m.txt": "a a a b b c d e"})
    stat = run_stat(owner, "frequency", {"scope": scope(c), "profile": "antconc"})
    t = stat["totals"]
    assert len(stat["rows"]) == 3 and stat["row_count"] == 5
    assert (t["truncated"], t["rows_total"], t["truncated_at"]) == (
        True,
        5,
        {"freq": 1, "key": "c"},
    )
    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "csv"})
    drain()
    text = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    assert "结果共 5 行，只保存并导出前 3 行" in text


# ---------------------------------------------------------------- keywords


def test_antconc_keywords_between_corpora(owner, project, ca, cb):
    body = {
        "target": scope(ca),
        "reference": scope(cb),
        "profile": "antconc",
        "threshold": "all",
    }
    stat = run_stat(owner, "keywords", body)
    expected = antconc.keywords(words_of(A1, A2), words_of(B1, B2), threshold="all")
    assert [r["key"] for r in stat["rows"]] == [r["key"] for r in expected.rows]
    for got, want in zip(stat["rows"], expected.rows):
        for k, v in want["values"].items():
            assert got["values"][k] == (
                pytest.approx(v) if isinstance(v, float) else v
            ), k
    t = stat["totals"]
    assert (t["target_tokens"], t["ref_tokens"], t["target_docs"], t["ref_docs"]) == (
        12,
        13,
        2,
        2,
    )
    assert (
        t["m"] == expected.totals["m"]
        and t["critical"] is None
        and t["negative"] is False
    )
    assert stat["params"]["reference"]["name"] == "语料乙"
    snap = stat["params"]["snapshot"]
    assert snap["reference"]["antconc_version"] == cb["antconc_index"]["version"]
    neg = run_stat(
        owner, "keywords", {**body, "show_negative": True, "effect": "log_ratio"}
    )
    assert neg["totals"]["negative"] is True
    assert all(r["values"]["effect"] < 0 for r in neg["rows"])
    # the reference may not be the target
    error(
        submit(owner, "keywords", {**body, "reference": scope(ca)}),
        422,
        "VALIDATION_ERROR",
    )


@pytest.fixture
def small_be06(monkeypatch):
    from services.api import reference_wordlists

    for k, v in {"tokens": 10, "types": 3, "files": 4}.items():
        monkeypatch.setitem(reference_wordlists.BE06, k, v)
    return "type_lc\tfreq\trange\ncat\t5\t3\n,\t3\t2\nthe\t2\t1\n"


def import_be06(client, text, files=4):
    return client.post(
        "/api/admin/reference-wordlists/be06",
        files={"file": ("wordlist_lc.tsv", text.encode(), "text/tab-separated-values")},
        data={"files": str(files)},
    )


def test_be06_reference(owner, project, ca, make_user, small_be06):
    listed = owner.get("/api/stats/reference-wordlists").json()
    assert [(w["id"], w["status"]) for w in listed] == [("be06", "not_imported")]
    be06 = {"wordlist": "be06"}
    body = {"target": scope(ca), "reference": be06, "profile": "antconc"}
    error(submit(owner, "keywords", body), 409, "BE06_NOT_READY", "尚未导入")

    assert import_be06(owner, small_be06).status_code == 403
    admin = make_user("admin@example.edu", admin=True)
    message = error(
        import_be06(admin, small_be06.replace("cat\t5", "cat\t6")),
        422,
        "WORDLIST_MISMATCH",
    )
    assert "总词数 11（应为 10）" in message
    listed = owner.get("/api/stats/reference-wordlists").json()[0]
    assert listed["status"] == "error" and "总词数" in listed["error"]
    r = import_be06(admin, small_be06)
    assert r.status_code == 200 and r.json()["status"] == "ready"
    version = r.json()["version"]
    # a later bad import keeps the usable list
    error(import_be06(admin, small_be06, files=5), 422, "WORDLIST_MISMATCH")
    listed = owner.get("/api/stats/reference-wordlists").json()[0]
    assert listed["status"] == "ready" and listed["version"] == version

    stat = run_stat(owner, "keywords", {**body, "threshold": "all"})
    t = stat["totals"]
    assert (t["ref_tokens"], t["ref_docs"]) == (10, 4)
    expected = antconc.keywords(
        words_of(A1, A2),
        antconc.WordList({"cat": [5, 3], ",": [3, 2], "the": [2, 1]}, 10, 4),
        threshold="all",
    )
    assert [(r["key"], r["values"]["ref_freq"]) for r in stat["rows"]] == [
        (r["key"], r["values"]["ref_freq"]) for r in expected.rows
    ]
    assert stat["params"]["reference"] == {"wordlist": "be06", "name": "BE06"}
    assert stat["params"]["snapshot"]["reference"] == {
        "wordlist": "be06",
        "name": "BE06",
        "version": version,
    }

    # only as the reference of AntConc keywords
    error(
        submit(owner, "keywords", {"target": scope(ca), "reference": be06}),
        422,
        "PROFILE_UNSUPPORTED",
        "BE06 只用于 AntConc 口径",
    )
    for method, b in (
        ("keywords", {"target": be06, "reference": scope(ca), "profile": "antconc"}),
        ("frequency", {"scope": be06, "profile": "antconc"}),
        ("ngrams", {"scope": be06}),
    ):
        error(
            submit(owner, method, b),
            422,
            "WORDLIST_REFERENCE_ONLY",
            "BE06 只能作关键词的参照",
        )
    error(
        owner.post("/api/search", json={"scope": be06, "query": "cat"}),
        422,
        "WORDLIST_REFERENCE_ONLY",
    )
    # no download: the list view carries counts only, the import route takes no reads
    listed = owner.get("/api/stats/reference-wordlists").json()[0]
    assert not {"words", "entries", "rows", "file"} & set(listed)
    for path in (
        "/api/admin/reference-wordlists/be06",
        "/api/stats/reference-wordlists/be06",
        "/api/stats/reference-wordlists/be06/download",
    ):
        assert admin.get(path).status_code in (404, 405, 422), path


# ---------------------------------------------------------------- stop lists


def test_stoplist_crud_and_permissions(owner, member, project, make_user):
    base = f"/api/projects/{project['id']}/stoplists"
    editor, viewer, annotator = member("editor"), member("viewer"), member("annotator")
    r = editor.post(
        base, json={"name": "环保署 57 词", "words": "The, the，a\tand\n\n of  "}
    )
    assert r.status_code == 200, r.text
    s = r.json()
    assert (s["words"], s["count"]) == (["the", "a", "and", "of"], 4)
    for reader in (viewer, annotator, owner):
        items = reader.get(base).json()["items"]
        assert [
            (i["name"], i["count"], i["updated_by"]["display_name"]) for i in items
        ] == [("环保署 57 词", 4, "editor")]
        assert reader.get(f"/api/stoplists/{s['id']}").json()["words"] == s["words"]
        d = reader.get(f"/api/stoplists/{s['id']}/download")
        assert d.status_code == 200 and d.text == "the\na\nand\nof\n"
        assert d.headers["content-type"].startswith("text/plain")
    for client in (viewer, annotator):
        assert client.post(base, json={"name": "x", "words": "a"}).status_code == 403
        assert (
            client.patch(f"/api/stoplists/{s['id']}", json={"name": "y"}).status_code
            == 403
        )
        assert client.delete(f"/api/stoplists/{s['id']}").status_code == 403
    outsider = make_user("outsider@example.edu")
    assert outsider.get(f"/api/stoplists/{s['id']}").status_code == 404
    assert outsider.get(base).status_code == 404

    error(
        owner.post(base, json={"name": "环保署 57 词", "words": "x"}),
        409,
        "STOPLIST_NAME_TAKEN",
    )
    error(
        owner.post(base, json={"name": "空", "words": " ,，\n\t"}),
        422,
        "STOPLIST_EMPTY",
    )
    many = "\n".join(f"w{i}" for i in range(10_001))
    error(
        owner.post(base, json={"name": "多", "words": many}),
        413,
        "STOPLIST_TOO_LARGE",
        "10,000",
    )
    error(
        owner.post(base, json={"name": "长", "words": "a" * 101}),
        422,
        "VALIDATION_ERROR",
    )
    assert owner.post(base, json={"name": "n" * 61, "words": "a"}).status_code == 422

    def send(name, filename, raw):
        return owner.post(
            base, data={"name": name}, files={"file": (filename, raw, "text/plain")}
        )

    r = send("文件", "stop.txt", "﻿The\nOf\n".encode())
    assert r.status_code == 200 and r.json()["words"] == ["the", "of"]
    error(send("编码", "gbk.txt", "停用".encode("gbk")), 422, "STOPLIST_ENCODING")
    error(send("类型", "stop.docx", b"a"), 422, "VALIDATION_ERROR")
    error(
        send("大", "big.txt", b"a\n" * (600 * 1024)), 413, "STOPLIST_TOO_LARGE", "1 MB"
    )

    r = editor.patch(f"/api/stoplists/{s['id']}", json={"name": "文件"})
    error(r, 409, "STOPLIST_NAME_TAKEN")
    r = editor.patch(f"/api/stoplists/{s['id']}", json={"name": "改名", "words": "x y"})
    assert (r.json()["name"], r.json()["words"]) == ("改名", ["x", "y"])
    assert editor.delete(f"/api/stoplists/{s['id']}").status_code == 204
    assert owner.get(f"/api/stoplists/{s['id']}").status_code == 404


def test_stoplists_agent_reads_only(owner, project):
    from fastapi.testclient import TestClient

    from services.api.main import app

    base = f"/api/projects/{project['id']}/stoplists"
    s = owner.post(base, json={"name": "表", "words": "a"}).json()
    token = owner.post("/api/auth/agent-token", json={"project_id": project["id"]})
    agent = TestClient(
        app, headers={"Authorization": f"Bearer {token.json()['token']}"}
    )
    assert agent.get(base).status_code == 200
    assert agent.get(f"/api/stoplists/{s['id']}/download").status_code == 200
    assert agent.post(base, json={"name": "新", "words": "b"}).status_code == 403
    assert agent.delete(f"/api/stoplists/{s['id']}").status_code == 403


def test_stoplist_snapshot_and_other_projects(owner, project, ca, cb):
    base = f"/api/projects/{project['id']}/stoplists"
    s = owner.post(base, json={"name": "虚词", "words": "the and a"}).json()
    stat = run_stat(
        owner,
        "keywords",
        {
            "target": scope(ca),
            "reference": scope(cb),
            "profile": "antconc",
            "threshold": "all",
            "stoplist_id": s["id"],
        },
    )
    plain = run_stat(
        owner,
        "keywords",
        {
            "target": scope(ca),
            "reference": scope(cb),
            "profile": "antconc",
            "threshold": "all",
        },
    )
    # hidden rows only: same rows, ranks, values and m
    assert [r["key"] for r in stat["rows"]] == [r["key"] for r in plain["rows"]]
    assert [r["values"] for r in stat["rows"]] == [r["values"] for r in plain["rows"]]
    assert stat["totals"]["m"] == plain["totals"]["m"]
    hidden = [r["key"] for r in stat["rows"] if r["hidden"]]
    assert hidden and set(hidden) <= {"the", "and", "a"}
    assert stat["totals"]["hidden"] == len(hidden)
    snap = {"id": s["id"], "name": "虚词", "words": ["the", "and", "a"], "count": 3}
    assert stat["params"]["stoplist"] == snap
    owner.patch(f"/api/stoplists/{s['id']}", json={"name": "改了", "words": "cat"})
    owner.delete(f"/api/stoplists/{s['id']}")
    again = owner.get(f"/api/stats/{stat['id']}", params={"show_hidden": "true"}).json()
    assert again["params"]["stoplist"] == snap
    assert [r["hidden"] for r in again["rows"]] == [r["hidden"] for r in stat["rows"]]

    other = owner.post("/api/projects", json={"name": "另一个"}).json()
    theirs = owner.post(
        f"/api/projects/{other['id']}/stoplists", json={"name": "别处", "words": "a"}
    ).json()
    r = submit(
        owner,
        "frequency",
        {"scope": scope(ca), "profile": "antconc", "stoplist_id": theirs["id"]},
    )
    assert r.status_code == 404
    r = submit(owner, "frequency", {"scope": scope(ca), "stoplist_id": theirs["id"]})
    assert r.status_code == 404


# ---------------------------------------------------------------- recompute (contracts/p13.md §七)


def old_result(owner, project, method, params, scope_info, index_version):
    """A result as stored before profiles existed: no profile, no snapshot."""
    from services.api.db import transaction
    from services.api.models import StatResult
    from services.api.storage import stats_path

    sid = uuid.uuid4()
    path = stats_path(sid)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"rows": [{"key": "x", "values": {}}]}), encoding="utf-8"
    )
    with transaction() as db:
        db.add(
            StatResult(
                id=sid,
                project_id=uuid.UUID(project["id"]),
                method=method,
                params={"method": method, **params},
                scope=scope_info,
                index_version=index_version,
                totals={},
                columns=[],
                rows_path=str(path),
                row_count=1,
                created_by=uuid.UUID(owner.user_id),
            )
        )
    return str(sid)


def info(c, **kw):
    return {"corpus_id": c["id"], "subcorpus_id": None, "name": c["name"], **kw}


def recompute(client, stat_id):
    return client.post(f"/api/stats/{stat_id}/recompute", json={"profile": "antconc"})


def recomputed(client, stat_id):
    job = job_of(client, recompute(client, stat_id))
    assert job["state"] == "succeeded", job
    return client.get(f"/api/stats/{job['result']['stat_id']}").json()


def test_recompute_old_frequency(owner, member, project, ca):
    old = old_result(
        owner,
        project,
        "frequency",
        {
            "scope": scope(ca),
            "unit": "word",
            "top": 100,
            "min_freq": 3,
            "exclude_punct": True,
        },
        info(ca),
        ca["index_version"],
    )
    view = owner.get(f"/api/stats/{old}").json()
    assert view["params"]["profile"] == "platform"
    assert view["rows"][0]["search_profile"] == "platform"
    viewer = member("viewer")
    new = recomputed(viewer, old)
    assert new["id"] != old and new["params"]["profile"] == "antconc"
    assert new["params"]["recomputed_from"] == old
    assert (new["params"]["min_freq"], new["params"]["min_range"]) == (1, 1)
    assert "top" not in new["params"] and "notes" not in new["totals"]
    assert new["totals"]["tokens"] == 12
    assert owner.get(f"/api/stats/{old}").json()["params"] == view["params"]
    # the corpus rebuilt since: noted
    rebuild(owner, ca)
    new = recomputed(owner, old)
    assert new["totals"]["notes"] == ["语料已更新，按当前版本重算"]


def test_recompute_old_keywords(owner, project, ca, cb):
    params = {
        "target": scope(ca),
        "reference": info(cb),
        "unit": "word",
        "measure": "ll",
        "direction": "positive",
        "min_freq": 3,
        "top": 100,
    }
    old = old_result(owner, project, "keywords", params, info(ca), ca["index_version"])
    new = recomputed(owner, old)
    p = new["params"]
    assert (p["likelihood"], p["threshold"], p["effect"], p["show_negative"]) == (
        "ll4",
        "p05_bonf",
        "dice",
        False,
    )
    assert new["totals"]["notes"] == ["参照库按当前版本重算"]
    rebuild(owner, ca)
    new = recomputed(owner, old)
    assert new["totals"]["notes"] == ["语料与参照库已更新，按当前版本重算"]
    neg = old_result(
        owner, project, "keywords", {**params, "direction": "negative"}, info(ca), None
    )
    assert recomputed(owner, neg)["params"]["show_negative"] is True

    # a complete AntConc result: same parameters; noted only when a word sequence changed
    stat = run_stat(
        owner,
        "keywords",
        {
            "target": scope(ca),
            "reference": scope(cb),
            "profile": "antconc",
            "min_range": 2,
        },
    )
    again = recomputed(owner, stat["id"])
    assert again["params"]["min_range"] == 2 and "notes" not in again["totals"]
    rebuild(owner, cb)  # a platform re-index with the same words is no update
    assert "notes" not in recomputed(owner, stat["id"])["totals"]
    upload(owner, cb["id"], {"b3.txt": "Another moon."})
    drain()
    assert recomputed(owner, stat["id"])["totals"]["notes"] == ["参照库按当前版本重算"]
    upload(owner, ca["id"], {"a3.txt": "Another cat."})
    drain()
    assert recomputed(owner, stat["id"])["totals"]["notes"] == [
        "语料与参照库已更新，按当前版本重算"
    ]


def test_recompute_unsupported(owner, project, ca, cb):
    def refused(method, params, text, scope_info=None):
        sid = old_result(
            owner, project, method, params, scope_info or info(ca), ca["index_version"]
        )
        error(recompute(owner, sid), 422, "RECOMPUTE_UNSUPPORTED", text)

    base = {"scope": scope(ca), "unit": "word"}
    refused(
        "frequency",
        {**base, "unit": "lemma"},
        "该结果按词元统计，AntConc 口径只按词形统计",
    )
    refused("frequency", {**base, "case_sensitive": True}, "区分大小写")
    refused("frequency", {**base, "pos": "NOUN"}, "该结果用了词性条件")
    kw = {"target": scope(ca), "reference": info(cb), "unit": "word"}
    refused("keywords", {**kw, "direction": "both"}, "AntConc 口径一次只列正或负关键词")
    refused("keywords", {**kw, "items": ["cat"]}, "指定词对比")
    refused("ngrams", {**base, "n": 2, "unit": "lemma"}, "AntConc 口径只按词形统计")
    refused("distribution", {**base, "field": "year"}, "该方法没有 AntConc 口径")

    # what is gone
    gone = make_corpus(owner, project, "将删除", {"g.txt": B1})
    sid = old_result(
        owner, project, "keywords", {**kw, "reference": info(gone)}, info(ca), None
    )
    owner.delete(f"/api/corpora/{gone['id']}")
    drain()
    error(recompute(owner, sid), 422, "RECOMPUTE_UNSUPPORTED", "参照语料已删除")
    sid = old_result(
        owner, project, "frequency", {"scope": scope(gone)}, info(gone), None
    )
    error(recompute(owner, sid), 422, "RECOMPUTE_UNSUPPORTED", "目标语料已删除")

    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "带字段", "language": "en"},
    ).json()
    upload(owner, c["id"], {"a.txt": A1}, metadata=json.dumps({"part": "x"}))
    drain()
    sub = owner.post(
        f"/api/projects/{project['id']}/subcorpora",
        json={"name": "x 组", "corpus_id": c["id"], "filter": {"part": "x"}},
    ).json()
    sid = old_result(
        owner,
        project,
        "keywords",
        {
            **kw,
            "reference": {
                "corpus_id": c["id"],
                "subcorpus_id": sub["id"],
                "name": "x 组",
            },
        },
        info(ca),
        None,
    )
    assert recompute(owner, sid).status_code == 200
    owner.delete(f"/api/subcorpora/{sub['id']}")
    error(recompute(owner, sid), 422, "RECOMPUTE_UNSUPPORTED", "参照子库已删除")
    sid = old_result(
        owner,
        project,
        "keywords",
        {**kw, "reference": info(c, filter={"genre": "news"})},
        info(ca),
        None,
    )
    error(recompute(owner, sid), 422, "RECOMPUTE_UNSUPPORTED", "筛选条件无法还原")
    drain()


# ---------------------------------------------------------------- the real CWB index


REAL = {
    n: getattr(cwb, n) for n in ("build", "search", "query_rows", "prefix_rows", "hits")
}
REAL_ANTCONC = {
    n: getattr(antconc, n)
    for n in ("Builder", "word_list", "word_sequence", "current")
}


@pytest.fixture
def real(monkeypatch, fake_engine):
    if not shutil.which("cqp"):
        pytest.skip("CWB not installed")
    for name, f in {**REAL, **REAL_ANTCONC}.items():
        monkeypatch.setattr(cwb if name in REAL else antconc, name, f)
    from engine import nlp

    def annotate(doc, progress=None):
        fake_engine.annotate(doc)
        for s in doc.sentences:
            for t in s.tokens:
                t.pos, t.lemma = "NOUN", t.form.lower()

    monkeypatch.setattr(nlp, "annotate", annotate)
    monkeypatch.setattr(
        nlp, "annotate_many", lambda docs, progress=None: [annotate(d) for d in docs]
    )


def test_real_index_frequency_and_keywords(real, owner, project):
    a = make_corpus(owner, project, "甲", {"a1.txt": A1, "a2.txt": A2})
    b = make_corpus(owner, project, "乙", {"b1.txt": B1, "b2.txt": B2})
    zh = make_corpus(
        owner, project, "中文", {"z.txt": "我们 研究 语言。\n他们 研究 文化"}, "zh"
    )
    assert a["antconc_index"]["state"] == "ready"
    freq = run_stat(owner, "frequency", {"scope": scope(a), "profile": "antconc"})
    want = antconc.frequency(words_of(A1, A2))
    assert [(r["key"], r["values"]) for r in freq["rows"]] == [
        (r["key"], r["values"]) for r in want.rows
    ]
    assert freq["totals"] == want.totals
    kw = run_stat(
        owner,
        "keywords",
        {
            "target": scope(a),
            "reference": scope(b),
            "profile": "antconc",
            "threshold": "all",
        },
    )
    expected = antconc.keywords(words_of(A1, A2), words_of(B1, B2), threshold="all")
    assert [r["key"] for r in kw["rows"]] == [r["key"] for r in expected.rows]
    # Chinese: words within the platform tokens (here whitespace tokens)
    z = run_stat(owner, "frequency", {"scope": scope(zh), "profile": "antconc"})
    assert [(r["key"], r["values"]["freq"]) for r in z["rows"]][:1] == [("研究", 2)]
    assert z["totals"]["tokens"] == 6
    # platform keywords: likelihood and threshold, stop list hides rows only
    s = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "名词", "words": "cat"},
    ).json()
    plat = run_stat(
        owner,
        "keywords",
        {
            "target": scope(a),
            "reference": scope(b),
            "min_freq": 1,
            "likelihood": "ll4",
            "threshold": "all",
            "stoplist_id": s["id"],
        },
    )
    assert plat["params"]["profile"] == "platform"
    assert plat["totals"]["likelihood"] == "ll4" and plat["totals"]["critical"] is None
    assert all(r["search_profile"] == "platform" for r in plat["rows"])
    assert [r["key"] for r in plat["rows"] if r["hidden"]] == ["cat"]
    assert plat["totals"]["hidden"] == 1
    t = plat["totals"]
    assert (t["rows_total"], t["rows_visible"]) == (
        len(plat["rows"]),
        len(plat["rows"]) - 1,
    )
    assert plat["params"]["stoplist"]["words"] == ["cat"]


# ---------------------------------------------------------------- fixes after the first review


def test_never_built_corpus_queues_its_build(owner, project, ca, fake_antconc):
    from services.api.db import session
    from services.api.models import Job

    set_corpus(ca["id"], antconc_index={})
    fake_antconc.indexes.clear()
    c = owner.get(f"/api/corpora/{ca['id']}").json()
    assert c["antconc_index"] == {"state": "missing"}
    body = {"scope": scope(ca), "profile": "antconc"}
    for _ in range(2):  # the second request finds the queued build
        error(submit(owner, "frequency", body), 409, "ANTCONC_INDEX_PENDING")
    with session() as db:
        jobs = db.scalars(select(Job).where(Job.kind == "antconc_index")).all()
        assert [(j.owner_id, str(j.project_id), j.state) for j in jobs] == [
            (None, project["id"], "queued")
        ]
    assert (
        owner.get(f"/api/corpora/{ca['id']}").json()["antconc_index"]["state"]
        == "building"
    )
    listed = owner.get(f"/api/projects/{project['id']}/jobs").json()["items"]
    system = [j for j in listed if j["kind"] == "antconc_index"]
    assert [(j["owner_id"], j["owner_email"]) for j in system] == [(None, None)]
    assert system[0]["summary"].startswith("AntConc 口径索引")
    drain()
    assert (
        owner.get(f"/api/corpora/{ca['id']}").json()["antconc_index"]["state"]
        == "ready"
    )
    assert run_stat(owner, "frequency", body)["totals"]["tokens"] == 12


def test_antconc_result_pages(owner, project, monkeypatch):
    words = " ".join(f"w{chr(97 + i // 26)}{chr(97 + i % 26)}" for i in range(250))
    c = make_corpus(owner, project, "多词种", {"m.txt": words})
    s = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "前两个", "words": "waa wab"},
    ).json()
    job = job_of(
        owner,
        submit(
            owner,
            "frequency",
            {"scope": scope(c), "profile": "antconc", "stoplist_id": s["id"]},
        ),
    )
    url = f"/api/stats/{job['result']['stat_id']}"
    first = owner.get(url).json()
    t = first["totals"]
    assert (t["rows_total"], t["hidden"], t["rows_visible"]) == (250, 2, 248)
    assert first["paging"] == {
        "page": 1,
        "page_size": 100,
        "total": 248,
        "show_hidden": False,
    }
    assert len(first["rows"]) == 100 and first["rows"][0]["key"] == "wac"
    last = owner.get(url, params={"page": 3}).json()
    assert [r["key"] for r in last["rows"]][-1] == "wjp" and len(last["rows"]) == 48
    assert last["totals"] == t and last["params"] == first["params"]
    every = owner.get(url, params={"show_hidden": "true", "page_size": 1000}).json()
    assert len(every["rows"]) == 250 and every["paging"]["total"] == 250
    assert [r["key"] for r in every["rows"][:2]] == ["waa", "wab"]
    assert owner.get(url, params={"page": 9}).json()["rows"] == []
    for bad in ({"page_size": 1001}, {"page_size": 0}, {"page": 0}):
        assert owner.get(url, params=bad).status_code == 422
    # the export holds the whole visible result
    r = owner.post(f"{url}/export", json={"format": "csv"})
    drain()
    text = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    assert len([line for line in csv.reader(io.StringIO(text)) if len(line) > 1]) == 249


def test_migration_backfill_and_conllu_history(owner, project, ca, cb):
    """0015 data steps on this database: one ownerless antconc_index job per indexed corpus (built-in ones
    included, none while an import or index job is pending); CoNLL-U documents found from the import history."""
    import importlib.util

    from services.api.db import engine as db_engine
    from services.api.db import session
    from services.api.models import Document, Job

    spec = importlib.util.spec_from_file_location(
        "m0015", "services/api/migrations/versions/0015_antconc_profile.py"
    )
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)

    owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "未索引", "language": "en"},
    )
    upload(owner, ca["id"], {"s.conllu": "Il va."})
    upload(owner, ca["id"], {"m.conllu": "Mixte.", "n.txt": "Texte."})
    drain()
    set_corpus(cb["id"], project_id=None)  # a built-in corpus
    busy = make_corpus(owner, project, "导入中", {"x.txt": A1})
    add_job(
        "import", {"corpus_id": busy["id"]}, owner.user_id, project["id"], "running"
    )
    with db_engine().begin() as conn:
        conn.execute(m.sa.text("DELETE FROM jobs WHERE kind = 'antconc_index'"))
        m._queue_backfill(conn)
        conllu = set(m._conllu_documents(conn))
    with session() as db:
        jobs = db.scalars(select(Job).where(Job.kind == "antconc_index")).all()
        got = sorted((j.params["corpus_id"], j.owner_id, j.project_id) for j in jobs)
        titles = {
            d.title for d in db.scalars(select(Document).where(Document.id.in_(conllu)))
        }
    assert got == sorted(
        [(ca["id"], None, uuid.UUID(project["id"])), (cb["id"], None, None)]
    )
    assert all(j.params["backfill"] is True for j in jobs)
    assert titles == {"s", "m"}


REAL_PARSE = __import__("engine.parsers", fromlist=["parse"]).parse
CONLLU_FR = (
    "# text = Il va au marché.\n"
    "1\tIl\til\tPRON\t_\t_\t2\tnsubj\t_\t_\n"
    "2\tva\taller\tVERB\t_\t_\t0\troot\t_\t_\n"
    "3-4\tau\t_\t_\t_\t_\t_\t_\t_\t_\n"
    "3\tà\tà\tADP\t_\t_\t5\tcase\t_\t_\n"
    "4\tle\tle\tDET\t_\t_\t5\tdet\t_\t_\n"
    "5\tmarché\tmarché\tNOUN\t_\t_\t2\tobl\t_\tSpaceAfter=No\n"
    "6\t.\t.\tPUNCT\t_\t_\t2\tpunct\t_\t_\n\n"
)


def test_real_conllu_multiword_parts(real, owner, project, monkeypatch):
    """§9.3: a French CoNLL-U sample with au = à + le: the AntConc words hold à and le."""
    from engine import parsers

    monkeypatch.setattr(parsers, "parse", REAL_PARSE)
    c = make_corpus(owner, project, "法语树库", {"fr.conllu": CONLLU_FR}, "fr")
    stat = run_stat(owner, "frequency", {"scope": scope(c), "profile": "antconc"})
    assert sorted(r["key"] for r in stat["rows"]) == ["il", "le", "marché", "va", "à"]
    assert stat["totals"]["tokens"] == 5

    from services.api.db import session
    from services.api.models import Document

    with session() as db:
        settings = db.scalars(
            select(Document.import_settings).where(
                Document.corpus_id == uuid.UUID(c["id"])
            )
        ).all()
    assert settings == [{"format": "conllu"}]


# ---------------------------------------------------------------- after the independent review


def test_result_project_holds_every_scope(owner, project, ca, cb):
    """A result lives in one project: with a built-in target, the reference must belong to the project the
    result goes to (else a member of that project would read another project's corpus)."""
    other = owner.post("/api/projects", json={"name": "另一个"}).json()
    theirs = make_corpus(owner, other, "他项目", {"o.txt": B1})
    set_corpus(ca["id"], project_id=None)  # built-in target
    body = {
        "target": scope(ca),
        "reference": scope(theirs),
        "project_id": project["id"],
    }
    for profile in ("antconc", "platform"):
        r = submit(owner, "keywords", {**body, "profile": profile})
        error(r, 422, "VALIDATION_ERROR", "目标与参照范围须在同一项目内")
    r = submit(
        owner, "keywords", {**body, "project_id": other["id"], "profile": "antconc"}
    )
    assert r.status_code == 200 and r.json()["project_id"] == other["id"]
    # a named subcorpus is its project's, also on a built-in corpus
    set_corpus(cb["id"], project_id=None)
    sub = owner.post(
        f"/api/projects/{other['id']}/subcorpora",
        json={"name": "他组", "corpus_id": cb["id"], "filter": {}},
    ).json()
    for profile in ("antconc", "platform"):
        r = submit(
            owner,
            "keywords",
            {**body, "reference": {"subcorpus_id": sub["id"]}, "profile": profile},
        )
        error(r, 422, "VALIDATION_ERROR", "目标与参照范围须在同一项目内")
    # compare: the first scope fixes the project, the others must be in it
    item = {"query": "cat", "label": "甲"}
    r = submit(
        owner,
        "compare",
        {
            "items": [
                {**item, "scope": scope(ca)},
                {**item, "label": "乙", "scope": scope(theirs)},
            ],
            "project_id": project["id"],
        },
    )
    error(r, 422, "VALIDATION_ERROR", "对比的范围须在同一项目内")
    # recompute keeps the old result's project
    sid = old_result(
        owner,
        project,
        "keywords",
        {"target": scope(cb), "reference": scope(theirs), "unit": "word"},
        info(cb),
        cb["index_version"],
    )
    error(
        recompute(owner, sid), 422, "VALIDATION_ERROR", "目标与参照范围须在同一项目内"
    )
    drain()


def test_claims_of_one_corpus_take_turns(project):
    """#2: a claim of a corpus's build waits for another worker's open claim of the same corpus, then leaves its
    job queued (the open claim's running state was not committed when its query ran)."""
    import threading

    from services.worker import main

    corpus = str(uuid.uuid4())
    jobs = {
        add_job("antconc_index", {"corpus_id": corpus}, None, project["id"])
        for _ in "ab"
    }
    inside, go = threading.Event(), threading.Event()
    real_now = main.now

    def held_now():  # the other worker stops right before committing its claim
        if threading.current_thread().name == "other":
            inside.set()
            go.wait(20)
        return real_now()

    other = []
    main.now = held_now
    try:
        t = threading.Thread(target=lambda: other.append(main.claim()), name="other")
        t.start()
        assert inside.wait(20)
        threading.Timer(1.0, go.set).start()
        assert (
            main.claim() is None
        )  # waited for the other claim, then saw its build running
        t.join(20)
    finally:
        main.now = real_now
        go.set()
    assert str(other[0].id) in jobs
    assert {job_params(j)["corpus_id"] for j in jobs} == {corpus}
    from services.api.db import session
    from services.api.models import Job

    with session() as db:
        states = sorted(db.get(Job, uuid.UUID(j)).state for j in jobs)
    assert states == ["queued", "running"]


def test_platform_export_visible_rows(real, owner, project):
    """A platform result's export holds the visible rows only, as the page does, and says what is hidden."""
    ca = make_corpus(owner, project, "甲", {"a1.txt": A1, "a2.txt": A2})
    s = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "冠词", "words": "the"},
    ).json()
    freq = run_stat(owner, "frequency", {"scope": scope(ca), "stoplist_id": s["id"]})
    assert freq["totals"]["hidden"] == 1
    r = owner.post(f"/api/stats/{freq['id']}/export", json={"format": "csv"})
    drain()
    text = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    assert "停用词表：冠词，隐藏 1 项" in text
    rows = [line for line in csv.reader(io.StringIO(text)) if len(line) > 2]
    k = rows[0].index("项")
    words = {line[k] for line in rows[1:]}
    assert "the" not in words and "cat" in words
    assert len(rows) - 1 == freq["totals"]["rows_visible"]


# ================================================================ Slice 2a: n-gram, collocations, breakdown


def seq_of(*texts):
    return antconc.WordSequence.from_words(
        {i: antconc.words(t) for i, t in enumerate(texts)}
    )


def test_slice2a_profile_validation_and_query_errors(owner, project, ca, fake_antconc):
    # Profile defaults: min_freq differs by profile for ngrams (2 vs 1) and collocations (3 vs 1)
    r = submit(owner, "ngrams", {"scope": scope(ca)})
    assert (job_params(r.json()["id"])["profile"], job_params(r.json()["id"])["min_freq"]) == ("platform", 2)
    r = submit(owner, "ngrams", {"scope": scope(ca), "profile": "antconc"})
    p = job_params(r.json()["id"])
    assert (p["profile"], p["min_freq"], p["min_range"], p["n"]) == ("antconc", 1, 1, 2)

    r = submit(owner, "collocations", {"scope": scope(ca), "node": "cat"})
    assert (job_params(r.json()["id"])["profile"], job_params(r.json()["id"])["min_freq"]) == ("platform", 3)
    r = submit(owner, "collocations", {"scope": scope(ca), "node": "cat", "profile": "antconc"})
    p = job_params(r.json()["id"])
    assert {
        k: p[k]
        for k in ("window_left", "window_right", "likelihood", "threshold", "effect", "min_freq", "min_range")
    } == {
        "window_left": 5,
        "window_right": 5,
        "likelihood": "ll4",
        "threshold": "p05_bonf",
        "effect": "mi",
        "min_freq": 1,
        "min_range": 1,
    }

    r = submit(owner, "breakdown", {"scope": scope(ca), "query": "cat", "profile": "antconc"})
    p = job_params(r.json()["id"])
    assert (p["profile"], p["by"], p["min_freq"], p["min_range"]) == ("antconc", "word", 1, 1)
    # top and exclude_punct are ignored under AntConc; neutral platform defaults pass
    assert (
        submit(
            owner,
            "ngrams",
            {
                "scope": scope(ca),
                "profile": "antconc",
                "unit": "word",
                "case_sensitive": False,
                "exclude_punct": True,
                "top": 50,
            },
        ).status_code
        == 200
    )
    drain()

    # ANTCONC_FIELDS refusals
    antconc_refused = [
        ("ngrams", {"unit": "lemma"}, "AntConc 口径只按词形统计"),
        ("ngrams", {"case_sensitive": True}, "AntConc 口径不区分大小写"),
        ("ngrams", {"pos_pattern": ["NOUN"]}, "AntConc 口径不支持词性条件"),
        ("ngrams", {"layers": {"pos": str(uuid.uuid4())}}, "AntConc 口径不用标注层"),
        ("collocations", {"node": "cat", "unit": "lemma"}, "AntConc 口径只按词形统计"),
        ("collocations", {"node": "cat", "case_sensitive": True}, "AntConc 口径不区分大小写"),
        ("collocations", {"node": "cat", "pos": "NOUN"}, "AntConc 口径不支持词性条件"),
        ("collocations", {"node": "cat", "window": 3}, "AntConc 口径不支持参数 window"),
        ("collocations", {"node": "cat", "measure": "mi"}, "AntConc 口径用似然值与效应量"),
        ("collocations", {"node": "cat", "measures": ["mi"]}, "AntConc 口径用似然值与效应量"),
        ("collocations", {"node": "cat", "layers": {"pos": str(uuid.uuid4())}}, "AntConc 口径不用标注层"),
        ("breakdown", {"query": "cat", "by": "lemma"}, "AntConc 口径只按词形、左一词、右一词或元数据分解"),
        ("breakdown", {"query": "cat", "by": "pos"}, "AntConc 口径只按词形、左一词、右一词或元数据分解"),
        ("breakdown", {"query": "cat", "case_sensitive": True}, "AntConc 口径不区分大小写"),
        ("breakdown", {"query": "cat", "layers": {"pos": str(uuid.uuid4())}}, "AntConc 口径不用标注层"),
        ("breakdown", {"query": "cat", "stoplist_id": str(uuid.uuid4())}, "AntConc 口径不支持参数 stoplist_id"),
    ]
    for method, extra, text in antconc_refused:
        error(
            submit(owner, method, {"scope": scope(ca), "profile": "antconc", **extra}),
            422,
            "PROFILE_UNSUPPORTED",
            text,
        )

    # ANTCONC_ONLY refusals on platform profile
    platform_refused = [
        ("ngrams", {"min_range": 2}),
        ("collocations", {"node": "cat", "min_range": 2}),
        ("collocations", {"node": "cat", "window_left": 3}),
        ("collocations", {"node": "cat", "window_right": 3}),
        ("collocations", {"node": "cat", "likelihood": "ll4"}),
        ("collocations", {"node": "cat", "threshold": "p05_bonf"}),
        ("collocations", {"node": "cat", "effect": "dice"}),
        ("breakdown", {"query": "cat", "min_range": 2}),
    ]
    for method, extra in platform_refused:
        for prof in (None, "platform"):
            body = {"scope": scope(ca), **extra, **({"profile": prof} if prof else {})}
            error(submit(owner, method, body), 422, "PROFILE_UNSUPPORTED")

    # Window validation: 0..10 allowed on one side, (0, 0) refused
    error(
        submit(
            owner,
            "collocations",
            {"scope": scope(ca), "node": "cat", "profile": "antconc", "window_left": 0, "window_right": 0},
        ),
        422,
        "VALIDATION_ERROR",
        "左右窗口不能都为 0",
    )
    for wl, wr in ((0, 3), (3, 0)):
        assert (
            submit(
                owner,
                "collocations",
                {"scope": scope(ca), "node": "cat", "profile": "antconc", "window_left": wl, "window_right": wr},
            ).status_code
            == 200
        )
    drain()

    # AntConc query parser rejections (§4.7): unsupported conditions vs plain syntax error
    for bad in ("cat/NOUN", '{cat}', '[pos="NOUN"]', "cat +dog", "cat $2 dog", "c+t", "[cat,dog]", r"cat\.", "cat#"):
        error(
            submit(owner, "collocations", {"scope": scope(ca), "node": bad, "profile": "antconc"}),
            422,
            "ANTCONC_QUERY_UNSUPPORTED",
            "AntConc 口径不支持词性等条件，可切换到平台口径",
        )
        error(
            submit(owner, "breakdown", {"scope": scope(ca), "query": bad, "profile": "antconc"}),
            422,
            "ANTCONC_QUERY_UNSUPPORTED",
            "AntConc 口径不支持词性等条件，可切换到平台口径",
        )
    for invalid in ('"unclosed', "a||b"):
        error(
            submit(owner, "collocations", {"scope": scope(ca), "node": invalid, "profile": "antconc"}),
            422,
            "QUERY_INVALID",
        )
        error(
            submit(owner, "breakdown", {"scope": scope(ca), "query": invalid, "profile": "antconc"}),
            422,
            "QUERY_INVALID",
        )

    # Missing metadata field on breakdown
    error(
        submit(owner, "breakdown", {"scope": scope(ca), "query": "cat", "by": "meta:missing", "profile": "antconc"}),
        422,
        "INVALID_FIELD",
    )

    # Unbuilt AntConc index triggers backfill and returns 409 ANTCONC_INDEX_PENDING for all 3 methods
    for method, extra in (
        ("ngrams", {}),
        ("collocations", {"node": "cat"}),
        ("breakdown", {"query": "cat"}),
    ):
        set_corpus(ca["id"], antconc_index={})
        fake_antconc.indexes.clear()
        error(
            submit(owner, method, {"scope": scope(ca), "profile": "antconc", **extra}),
            409,
            "ANTCONC_INDEX_PENDING",
        )
        drain()


def test_antconc_ngrams_api_stoplist_export_and_truncation(owner, project, ca, monkeypatch):
    from docx import Document as DocxDocument

    s = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "冠词", "words": "the"},
    ).json()
    stat = run_stat(
        owner,
        "ngrams",
        {"scope": scope(ca), "profile": "antconc", "n": 2, "stoplist_id": s["id"]},
    )
    want = antconc.ngrams(seq_of(A1, A2), n=2, stopwords={"the"})
    assert stat["totals"] == want.totals
    assert [(r["key"], r["values"], r["hidden"]) for r in stat["rows"]] == [
        (r["key"], r["values"], r["hidden"]) for r in want.rows
    ]
    # Any slot containing "the" is hidden, while totals and competition ranks stay unchanged
    assert stat["totals"]["hidden"] > 0
    vis_view = owner.get(f"/api/stats/{stat['id']}").json()
    assert vis_view["paging"]["total"] == stat["totals"]["rows_visible"]
    assert all("the" not in r["key"].split(" ") for r in vis_view["rows"])

    # CSV, XLSX, DOCX exports hold visible rows only with rank column and 3-decimal numbers
    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "csv"})
    drain()
    csv_text = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    assert "统计：n-gram（AntConc 口径；n = 2" in csv_text
    assert f"停用词表「冠词」隐藏 {stat['totals']['hidden']} 项，总词数不变" in csv_text
    lines = list(csv.reader(io.StringIO(csv_text)))
    tbl = lines[lines.index([c["label"] for c in stat["columns"]]) :]
    assert tbl[0][0] == "名次" and len(tbl) - 1 == stat["totals"]["rows_visible"]
    assert all("the" not in row[1].lower().split(" ") for row in tbl[1:])
    assert tbl[1][4].endswith(".") is False and len(tbl[1][4].split(".")[1]) == 3

    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "xlsx"})
    drain()
    wb = load_workbook(io.BytesIO(owner.get(f"/api/jobs/{r.json()['id']}/download").content))
    ws = wb.active
    xrows = list(ws.iter_rows())
    hidx = next(i for i, row in enumerate(xrows) if row[0].value == "名次")
    assert all(c.font.name == "宋体" and c.font.bold for c in xrows[hidx])
    assert all(c.fill.fill_type is None for row in xrows for c in row)
    assert xrows[hidx + 1][4].number_format == "0.000"
    assert len(xrows) - hidx - 1 == stat["totals"]["rows_visible"]

    r = owner.post(f"/api/stats/{stat['id']}/export", json={"format": "docx"})
    drain()
    doc = DocxDocument(io.BytesIO(owner.get(f"/api/jobs/{r.json()['id']}/download").content))
    paras = [p.text for p in doc.paragraphs]
    assert paras[0] == "统计-n-gram"
    assert sum(1 for p in paras if p.startswith("n-gram：")) == stat["totals"]["rows_visible"]

    # Empty words corpus returns empty table without NaN
    empty = make_corpus(owner, project, "仅数字", {"n.txt": NUMBERS})
    estat = run_stat(owner, "ngrams", {"scope": scope(empty), "profile": "antconc", "n": 2})
    assert estat["rows"] == [] and estat["totals"]["ngram_tokens"] == 0

    # Truncation at ROW_LIMIT
    monkeypatch.setattr(antconc, "ROW_LIMIT", 3)
    tstat = run_stat(owner, "ngrams", {"scope": scope(ca), "profile": "antconc", "n": 2})
    assert tstat["totals"]["truncated"] is True and len(tstat["rows"]) == 3
    r = owner.post(f"/api/stats/{tstat['id']}/export", json={"format": "csv"})
    drain()
    tcsv = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    assert f"结果共 {tstat['totals']['rows_total']} 行，只保存并导出前 3 行" in tcsv


def test_antconc_collocations_api_measures_negative_cells_and_stoplist(owner, project):
    from services.worker.antconc_tasks import number_text

    assert number_text(-0.0004) == "0.000" and number_text(-0.001) == "-0.001"

    c = make_corpus(
        owner,
        project,
        "搭配样本",
        {
            "d1.txt": "The cat sat near the dog. The cat ran past the dog!",
            "d2.txt": "A cat and a dog played; the bird watched from afar.",
        },
    )
    stop = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "虚词", "words": "the a and"},
    ).json()

    plain = run_stat(
        owner,
        "collocations",
        {
            "scope": scope(c),
            "profile": "antconc",
            "node": 'cat|"bird"',
            "window_left": 3,
            "window_right": 2,
            "likelihood": "ll2",
            "threshold": "all",
            "effect": "logdice",
        },
    )
    assert plain["totals"]["scale"] == 5 and plain["totals"]["node_hits"] == 4
    col_keys = [col["key"] for col in plain["columns"]]
    assert col_keys == [
        "rank",
        "collocate",
        "freq",
        "freq_left",
        "freq_right",
        "range",
        "freq_scaled",
        "likelihood",
        "effect",
    ]
    assert plain["rows"][0]["search_profile"] == "antconc"
    assert plain["rows"][0]["search_collocate"]["window_left"] == 3
    assert plain["rows"][0]["search_collocate"]["window_right"] == 2

    # All four public effects work through the API
    for eff in ("mi", "t", "dice", "logdice"):
        res = run_stat(
            owner,
            "collocations",
            {"scope": scope(c), "profile": "antconc", "node": "c?t", "threshold": "all", "effect": eff},
        )
        assert res["totals"]["effect"] == eff and len(res["rows"]) > 0

    # Stop list hides collocate rows without changing m, critical, ranks or values
    stopped = run_stat(
        owner,
        "collocations",
        {
            "scope": scope(c),
            "profile": "antconc",
            "node": 'cat|"bird"',
            "window_left": 3,
            "window_right": 2,
            "likelihood": "ll2",
            "threshold": "all",
            "effect": "logdice",
            "stoplist_id": stop["id"],
        },
    )
    assert stopped["totals"]["m"] == plain["totals"]["m"]
    assert stopped["totals"]["hidden"] > 0
    assert [r["values"] for r in stopped["rows"]] == [r["values"] for r in plain["rows"]]
    r = owner.post(f"/api/stats/{stopped['id']}/export", json={"format": "csv"})
    drain()
    csv_text = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    lines = list(csv.reader(io.StringIO(csv_text)))
    tbl = lines[lines.index([col["label"] for col in stopped["columns"]]) :]
    assert "Freq(Scaled)" in tbl[0]
    assert len(tbl) - 1 == stopped["totals"]["rows_visible"]
    assert not ({row[1].lower() for row in tbl[1:]} & {"the", "a", "and"})

    # §9.3 负数格样本: "a a a", node "a", window_left=1, window_right=1 -> 0 rows, excluded=1, m=0
    aaa = make_corpus(owner, project, "负数格", {"a.txt": "a a a"})
    neg = run_stat(
        owner,
        "collocations",
        {
            "scope": scope(aaa),
            "profile": "antconc",
            "node": "a",
            "window_left": 1,
            "window_right": 1,
            "threshold": "all",
        },
    )
    assert neg["rows"] == []
    assert (neg["totals"]["excluded"], neg["totals"]["m"], neg["totals"]["rows_total"]) == (1, 0, 0)
    r = owner.post(f"/api/stats/{neg['id']}/export", json={"format": "csv"})
    drain()
    neg_csv = owner.get(f"/api/jobs/{r.json()['id']}/download").content.decode("utf-8-sig")
    assert "1 行因列联表负数格或分母为 0 无法计算，未列出" in neg_csv


def test_antconc_breakdown_api_modes_boundaries_and_metadata(owner, project):
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "分解语料", "language": "en"},
    ).json()
    upload(
        owner,
        c["id"],
        {"d1.txt": "Target Alpha. Beta TARGET"},
        metadata=json.dumps({"genre": "news", "year": 2020}),
    )
    upload(
        owner,
        c["id"],
        {"d2.txt": "Alpha TARGET Gamma"},
        metadata=json.dumps({"genre": "academic", "year": 2024}),
    )
    drain()

    # by="word": lowercased items, hits == counted == 3
    w = run_stat(
        owner,
        "breakdown",
        {"scope": {"corpus_id": c["id"]}, "profile": "antconc", "query": "t*t", "by": "word"},
    )
    assert w["rows"][0]["key"] == "target" and w["rows"][0]["values"]["item"] == "target"
    assert (w["totals"]["hits"], w["totals"]["counted"], w["totals"]["rows_total"]) == (3, 3, 1)

    # by="left1": hit at start of d1 has no left neighbour -> hits=3, counted=2
    left = run_stat(
        owner,
        "breakdown",
        {"scope": {"corpus_id": c["id"]}, "profile": "antconc", "query": "target", "by": "left1"},
    )
    assert (left["totals"]["hits"], left["totals"]["counted"], left["totals"]["rows_total"]) == (3, 2, 2)
    assert {r["values"]["item"] for r in left["rows"]} == {"alpha", "beta"}
    # pct uses total hits (1 / 3 * 100), not counted
    assert left["rows"][0]["values"]["pct"] == pytest.approx(1 / 3 * 100)

    # by="right1": hit at end of d1 has no right neighbour -> hits=3, counted=2
    right = run_stat(
        owner,
        "breakdown",
        {"scope": {"corpus_id": c["id"]}, "profile": "antconc", "query": "target", "by": "right1"},
    )
    assert (right["totals"]["hits"], right["totals"]["counted"], right["totals"]["rows_total"]) == (3, 2, 2)
    assert {r["values"]["item"] for r in right["rows"]} == {"alpha", "gamma"}

    # by="meta:genre" & numeric "meta:year": search_scope carries metadata bin filter
    meta_stat = run_stat(
        owner,
        "breakdown",
        {"scope": {"corpus_id": c["id"]}, "profile": "antconc", "query": "target", "by": "meta:genre"},
    )
    by_genre = {r["key"]: r for r in meta_stat["rows"]}
    assert by_genre["news"]["values"]["freq"] == 2
    assert by_genre["news"]["search_scope"] == {"corpus_id": c["id"], "filter": {"genre": "news"}}

    year_stat = run_stat(
        owner,
        "breakdown",
        {"scope": {"corpus_id": c["id"]}, "profile": "antconc", "query": "target", "by": "meta:year"},
    )
    assert len(year_stat["rows"]) >= 1 and "filter" in year_stat["rows"][0]["search_scope"]


def test_recompute_ngrams_collocations_and_breakdown(owner, project, ca):
    # 1. ngrams: convertible vs §七 unsupported
    old_ng = old_result(
        owner,
        project,
        "ngrams",
        {
            "scope": scope(ca),
            "n": 3,
            "unit": "word",
            "contains": "cat",
            "exclude_punct": False,
            "min_freq": 2,
            "top": 50,
        },
        info(ca),
        ca["index_version"],
    )
    new_ng = recomputed(owner, old_ng)
    assert (new_ng["params"]["profile"], new_ng["params"]["n"], new_ng["params"]["contains"]) == (
        "antconc",
        3,
        "cat",
    )
    assert (new_ng["params"]["min_freq"], new_ng["params"]["min_range"]) == (1, 1)
    assert "top" not in new_ng["params"] and "exclude_punct" not in new_ng["params"]

    for bad_params, msg in (
        ({"scope": scope(ca), "n": 2, "unit": "lemma"}, "AntConc 口径只按词形统计"),
        ({"scope": scope(ca), "n": 2, "unit": "pos"}, "AntConc 口径只按词形统计"),
        ({"scope": scope(ca), "n": 2, "case_sensitive": True}, "区分大小写"),
        ({"scope": scope(ca), "n": 2, "pos_pattern": ["NOUN"]}, "词性条件"),
        ({"scope": scope(ca), "n": 2, "layers": {"pos": str(uuid.uuid4())}}, "标注层"),
    ):
        sid = old_result(owner, project, "ngrams", bad_params, info(ca), ca["index_version"])
        error(recompute(owner, sid), 422, "RECOMPUTE_UNSUPPORTED", msg)

    # 2. collocations: window <= 10 converts to window_left = window_right = window; window > 10 refused
    old_co = old_result(
        owner,
        project,
        "collocations",
        {
            "scope": scope(ca),
            "node": '"cat"',
            "window": 4,
            "unit": "word",
            "measure": "mi",
            "min_freq": 3,
            "top": 50,
        },
        info(ca),
        ca["index_version"],
    )
    new_co = recomputed(owner, old_co)
    p = new_co["params"]
    assert (p["window_left"], p["window_right"], p["likelihood"], p["threshold"], p["effect"]) == (
        4,
        4,
        "ll4",
        "p05_bonf",
        "mi",
    )
    assert (p["min_freq"], p["min_range"]) == (1, 1)

    for bad_params, msg in (
        ({"scope": scope(ca), "node": "cat", "window": 11}, "窗口超过 10 词"),
        ({"scope": scope(ca), "node": "cat", "window": 5, "unit": "lemma"}, "AntConc 口径只按词形统计"),
        ({"scope": scope(ca), "node": "cat", "window": 5, "case_sensitive": True}, "区分大小写"),
        ({"scope": scope(ca), "node": "cat", "window": 5, "pos": "NOUN"}, "词性条件"),
        ({"scope": scope(ca), "node": '[pos="NOUN"]', "window": 5}, "节点含 AntConc 口径不支持"),
    ):
        sid = old_result(owner, project, "collocations", bad_params, info(ca), ca["index_version"])
        error(recompute(owner, sid), 422, "RECOMPUTE_UNSUPPORTED", msg)

    # 3. breakdown: word / left1 / right1 / meta:<field> convert; lemma / pos / deleted meta / bad query refused
    cm = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "元数据重算", "language": "en"},
    ).json()
    doc_res = upload(owner, cm["id"], {"a.txt": A1}, metadata=json.dumps({"part": "x"})).json()
    drain()
    cm = owner.get(f"/api/corpora/{cm['id']}").json()
    for by in ("word", "left1", "right1", "meta:part"):
        sid = old_result(
            owner,
            project,
            "breakdown",
            {"scope": scope(cm), "query": '"cat"', "by": by, "top": 20, "min_freq": 2},
            info(cm),
            cm["index_version"],
        )
        res = recomputed(owner, sid)
        assert res["params"]["by"] == by and res["params"]["profile"] == "antconc"

    for bad_params, msg in (
        ({"scope": scope(ca), "query": "cat", "by": "lemma"}, "只按词形、左一词、右一词或元数据分解"),
        ({"scope": scope(ca), "query": "cat", "by": "pos"}, "只按词形、左一词、右一词或元数据分解"),
        ({"scope": scope(ca), "query": "cat", "by": "word", "case_sensitive": True}, "区分大小写"),
        ({"scope": scope(ca), "query": "cat/NOUN", "by": "word"}, "查询式含 AntConc 口径不支持"),
        ({"scope": scope(cm), "query": "cat", "by": "meta:deleted_field"}, "已不存在"),
    ):
        sid = old_result(owner, project, "breakdown", bad_params, info(ca), ca["index_version"])
        error(recompute(owner, sid), 422, "RECOMPUTE_UNSUPPORTED", msg)

    # Existing AntConc collocations result preserves its AntConc parameters on recompute
    ac_co = run_stat(
        owner,
        "collocations",
        {
            "scope": scope(ca),
            "profile": "antconc",
            "node": "cat",
            "window_left": 2,
            "window_right": 3,
            "likelihood": "ll2",
            "threshold": "all",
            "effect": "dice",
        },
    )
    ac_again = recomputed(owner, ac_co["id"])
    assert (
        ac_again["params"]["window_left"],
        ac_again["params"]["window_right"],
        ac_again["params"]["likelihood"],
        ac_again["params"]["effect"],
    ) == (2, 3, "ll2", "dice")
    assert "notes" not in ac_again["totals"]
    _ = doc_res


def test_method_appendix_and_permissions_for_slice2a(owner, member, project, ca, make_user):
    from fastapi.testclient import TestClient

    from services.api.db import transaction
    from services.api.main import app
    from services.api.models import ProjectMember, User

    stop = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "停用表", "words": "the a"},
    ).json()
    ng = run_stat(
        owner,
        "ngrams",
        {"scope": scope(ca), "profile": "antconc", "n": 2, "contains": "cat", "stoplist_id": stop["id"]},
    )
    co = run_stat(
        owner,
        "collocations",
        {
            "scope": scope(ca),
            "profile": "antconc",
            "node": "cat",
            "window_left": 2,
            "window_right": 3,
            "likelihood": "ll4",
            "threshold": "p05_bonf",
            "effect": "logdice",
            "stoplist_id": stop["id"],
        },
    )
    bd = run_stat(
        owner,
        "breakdown",
        {"scope": scope(ca), "profile": "antconc", "query": "cat", "by": "left1"},
    )

    url = f"/api/projects/{project['id']}/method-appendix"
    out = owner.post(url, json={"stat_ids": [ng["id"], co["id"], bd["id"]], "style": "apa"}).json()
    md, cites = out["markdown"], out["citations"]
    assert "与 AntConc 4.4（Anthony 2024）一致的计数口径" in md
    assert "左 2、右 3 词窗口" in md and "2×2 列联表按窗口宽度 S = 5 放大" in md
    assert "四项式对数似然比" in md and "LogDice" in md
    assert "上尾概率为 α/m 的临界值（即 1 − α/m 分位数）" in md
    assert "停用词表「停用表」，共 2 词" in md
    assert "分解方式 左一词" in md
    assert any("Anthony, L. (2024)." in c for c in cites)
    assert any("Dunning, T. (1993)." in c for c in cites)
    assert any("Rychlý, P. (2008)." in c for c in cites)
    gbt = owner.post(url, json={"stat_ids": [ng["id"], co["id"], bd["id"]], "style": "gbt7714"}).json()
    assert any("ANTHONY L." in c and "AntConc" in c for c in gbt["citations"])
    assert owner.post(url, params={"format": "docx"}, json={"stat_ids": [ng["id"], co["id"], bd["id"]]}).status_code == 200

    # Permissions (§十二): viewer, annotator, editor and agent Bearer token can run/recompute; demo & outsider cannot
    viewer, annotator, editor = member("viewer"), member("annotator"), member("editor")
    token = owner.post("/api/auth/agent-token", json={"project_id": project["id"]}).json()["token"]
    agent = TestClient(app, headers={"Authorization": f"Bearer {token}"})
    for client in (viewer, annotator, editor, agent):
        assert submit(client, "ngrams", {"scope": scope(ca), "profile": "antconc"}).status_code == 200
        assert submit(client, "collocations", {"scope": scope(ca), "node": "cat", "profile": "antconc"}).status_code == 200
        assert submit(client, "breakdown", {"scope": scope(ca), "query": "cat", "profile": "antconc"}).status_code == 200
        assert recompute(client, bd["id"]).status_code == 200
    drain()

    outsider = make_user("outsider2a@example.edu")
    for method, extra in (("ngrams", {}), ("collocations", {"node": "cat"}), ("breakdown", {"query": "cat"})):
        assert submit(outsider, method, {"scope": scope(ca), "profile": "antconc", **extra}).status_code == 404
    assert recompute(outsider, bd["id"]).status_code == 404

    # Demo visitor: 403 DEMO_READ_ONLY on stats submission and recompute
    demo_client = make_user("demo2a@example.edu")
    with transaction() as db:
        u = db.get(User, uuid.UUID(demo_client.user_id))
        u.is_demo = True
        db.add(ProjectMember(project_id=uuid.UUID(project["id"]), user_id=u.id, role="viewer"))
    for method, extra in (("ngrams", {}), ("collocations", {"node": "cat"}), ("breakdown", {"query": "cat"})):
        error(
            submit(demo_client, method, {"scope": scope(ca), "profile": "antconc", **extra}),
            403,
            "DEMO_READ_ONLY",
        )
    error(recompute(demo_client, bd["id"]), 403, "DEMO_READ_ONLY")


def test_real_index_ngrams_collocations_breakdown_and_platform_stoplist(real, owner, project):
    a = make_corpus(owner, project, "真索引甲", {"a1.txt": A1, "a2.txt": A2})
    zh = make_corpus(
        owner,
        project,
        "真索引中文",
        {"z1.txt": "我们 研究 语言 教学。\n他们 研究 语言 文化"},
        "zh",
    )
    stop = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "冠词", "words": "the"},
    ).json()

    # Real CWB AntConc ngrams, collocations, breakdown
    ng = run_stat(owner, "ngrams", {"scope": scope(a), "profile": "antconc", "n": 2})
    want_ng = antconc.ngrams(seq_of(A1, A2), n=2)
    assert [(r["key"], r["values"]) for r in ng["rows"]] == [(r["key"], r["values"]) for r in want_ng.rows]
    assert ng["totals"] == want_ng.totals

    co = run_stat(
        owner,
        "collocations",
        {"scope": scope(zh), "profile": "antconc", "node": "语言", "window_left": 2, "window_right": 2, "threshold": "all"},
    )
    want_co = antconc.collocations(
        seq_of("我们 研究 语言 教学。\n他们 研究 语言 文化"),
        node="语言",
        window_left=2,
        window_right=2,
        threshold="all",
    )
    assert [(r["key"], r["values"]) for r in co["rows"]] == [(r["key"], r["values"]) for r in want_co.rows]

    bd = run_stat(
        owner,
        "breakdown",
        {"scope": scope(zh), "profile": "antconc", "query": "研究 *", "by": "right1"},
    )
    assert {r["key"]: r["values"]["freq"] for r in bd["rows"]} == {"教学": 1, "文化": 1}

    # Platform profile ngrams & collocations also accept stoplist_id (§5.2)
    plat_ng = run_stat(
        owner,
        "ngrams",
        {"scope": scope(a), "profile": "platform", "n": 2, "min_freq": 1, "stoplist_id": stop["id"]},
    )
    assert plat_ng["totals"]["hidden"] > 0
    assert all(
        ("the" in r["key"].lower().split("\t")) == r["hidden"]
        for r in plat_ng["rows"]
    )
    plat_co = run_stat(
        owner,
        "collocations",
        {"scope": scope(a), "profile": "platform", "node": "cat", "min_freq": 1, "stoplist_id": stop["id"]},
    )
    assert plat_co["totals"]["hidden"] == 1
    assert [r["key"].lower() for r in plat_co["rows"] if r["hidden"]] == ["the"]


def test_indexed_jsonl_pages_legacy_slice1_compatibility_and_cleanup(owner, project):
    """Review #11: new AntConc results write JSONL + .idx and decode only the requested page; legacy Slice 1
    `{"rows": [...]}` files without `.idx` continue to read and export transparently; DELETE unlinks both files."""
    from pathlib import Path

    from services.api.db import session
    from services.api.models import StatResult

    words = " ".join(f"w{chr(97 + i // 26)}{chr(97 + i % 26)}" for i in range(130))
    c = make_corpus(owner, project, "分页兼容", {"m.txt": words})
    stop = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "隐藏三词", "words": "waa wab wac"},
    ).json()
    job = job_of(
        owner,
        submit(
            owner,
            "frequency",
            {"scope": scope(c), "profile": "antconc", "stoplist_id": stop["id"]},
        ),
    )
    sid = job["result"]["stat_id"]
    with session() as db:
        rpath = Path(db.get(StatResult, uuid.UUID(sid)).rows_path)
    idx_path = rpath.with_suffix(".idx")
    assert rpath.is_file() and idx_path.is_file()

    p1 = owner.get(f"/api/stats/{sid}", params={"page": 1, "page_size": 50}).json()
    p3 = owner.get(f"/api/stats/{sid}", params={"page": 3, "page_size": 50}).json()
    all_p = owner.get(f"/api/stats/{sid}", params={"page": 1, "page_size": 200, "show_hidden": "true"}).json()
    assert p1["paging"]["total"] == 127 and len(p1["rows"]) == 50 and p1["rows"][0]["key"] == "wad"
    assert len(p3["rows"]) == 27
    assert all_p["paging"]["total"] == 130 and len(all_p["rows"]) == 130

    # Replace JSONL + .idx with Slice 1 legacy `{"rows": [...]}` (no .idx): reads and exports identically
    idx_path.unlink()
    rpath.write_text(json.dumps({"rows": all_p["rows"]}, ensure_ascii=False), encoding="utf-8")
    assert not idx_path.exists()
    legacy_p1 = owner.get(f"/api/stats/{sid}", params={"page": 1, "page_size": 50}).json()
    legacy_all = owner.get(f"/api/stats/{sid}", params={"page": 1, "page_size": 200, "show_hidden": "true"}).json()
    assert legacy_p1["rows"] == p1["rows"] and legacy_p1["paging"] == p1["paging"]
    assert legacy_all["rows"] == all_p["rows"]
    exp = owner.post(f"/api/stats/{sid}/export", json={"format": "csv"})
    drain()
    csv_text = owner.get(f"/api/jobs/{exp.json()['id']}/download").content.decode("utf-8-sig")
    assert len([ln for ln in csv.reader(io.StringIO(csv_text)) if len(ln) > 1]) == 128

    # Delete cleans up both .json and .idx when present
    from services.api.stats import write_antconc_rows

    write_antconc_rows(rpath, all_p["rows"])
    assert rpath.is_file() and idx_path.is_file()
    assert owner.delete(f"/api/stats/{sid}").status_code == 204
    assert not rpath.exists() and not idx_path.exists()


def test_worker_retries_or_fails_when_index_publishes_mid_job(owner, project, ca, cb, fake_antconc, monkeypatch):
    """Review #1: worker retries the whole task (including Slice 1 keywords across target & reference) when a
    corpus index switches mid-computation, and fails with ANTCONC_INDEX_UPDATING if it switches again."""
    from services.api.storage import corpus_key

    key_b = corpus_key(uuid.UUID(cb["id"]))
    orig_wl = fake_antconc.word_list
    calls = 0

    def switch_ref_once(idir, ckey, doc_ids=None):
        nonlocal calls
        wl = orig_wl(idir, ckey, doc_ids)
        if ckey == key_b and calls == 0:
            calls += 1
            fake_antconc.indexes[key_b] = ("v_new_ref_123456", fake_antconc.indexes[key_b][1])
        return wl

    monkeypatch.setattr(antconc, "word_list", switch_ref_once)
    kw = run_stat(
        owner,
        "keywords",
        {"target": scope(ca), "reference": scope(cb), "profile": "antconc", "threshold": "all"},
    )
    assert calls == 1
    assert kw["params"]["snapshot"]["reference"]["antconc_version"] == "v_new_ref_123456"

    # Two consecutive switches fail cleanly with ANTCONC_INDEX_UPDATING and exact message
    switches = 0

    def switch_ref_twice(idir, ckey, doc_ids=None):
        nonlocal switches
        wl = orig_wl(idir, ckey, doc_ids)
        if ckey == key_b and switches < 2:
            switches += 1
            fake_antconc.indexes[key_b] = (f"v_churn_{switches}", fake_antconc.indexes[key_b][1])
        return wl

    monkeypatch.setattr(antconc, "word_list", switch_ref_twice)
    failed = job_of(
        owner,
        submit(
            owner,
            "keywords",
            {"target": scope(ca), "reference": scope(cb), "profile": "antconc", "threshold": "all"},
        ),
    )
    assert failed["state"] == "failed"
    assert failed["error"] == {
        "code": "ANTCONC_INDEX_UPDATING",
        "message": "语料索引正在更新，请稍后重试",
    }


def test_real_whole_corpus_new_doc_retry_refreshes_scope_and_snapshot(
    real, owner, project, monkeypatch
):
    """Review2 #1: whole-corpus stats during which a new document is uploaded & indexed re-resolves DB documents,
    metadata, and platform index_version on retry, producing consistent rows and snapshot."""
    c = make_corpus(owner, project, "全库新增", {"d1.txt": "my words"})
    iv1 = c["index_version"]
    av1 = c["antconc_index"]["version"]
    r = submit(owner, "ngrams", {"scope": scope(c), "profile": "antconc", "n": 2})
    assert r.status_code == 200, r.text
    stat_job_id = r.json()["id"]

    orig_iter_scan = antconc._iter_scan
    uploaded = False

    def upload_during_first_scan(*args, **kwargs):
        nonlocal uploaded
        out = list(orig_iter_scan(*args, **kwargs))
        if not uploaded:
            uploaded = True
            up = upload(owner, c["id"], {"d2.txt": "fresh words"})
            assert up.status_code == 200, up.text
            drain()  # drains queued import + index jobs while stat_job_id is running
        return iter(out)

    monkeypatch.setattr(antconc, "_iter_scan", upload_during_first_scan)
    drain()
    monkeypatch.setattr(antconc, "_iter_scan", orig_iter_scan)

    c2 = owner.get(f"/api/corpora/{c['id']}").json()
    assert c2["index_version"] != iv1 and c2["antconc_index"]["version"] != av1
    job = owner.get(f"/api/jobs/{stat_job_id}").json()
    assert job["state"] == "succeeded", job
    stat = owner.get(f"/api/stats/{job['result']['stat_id']}").json()
    assert stat["totals"]["docs"] == 2 and stat["totals"]["tokens"] == 4
    assert {row["key"] for row in stat["rows"]} == {"my words", "fresh words"}
    assert stat["index_version"] == c2["index_version"]
    assert stat["params"]["snapshot"]["target"]["index_version"] == c2["index_version"]
    assert stat["params"]["snapshot"]["target"]["antconc_version"] == c2["antconc_index"]["version"]

    again = recomputed(owner, stat["id"])
    assert "notes" not in again["totals"]
    assert again["totals"] == stat["totals"]
    assert [row["key"] for row in again["rows"]] == [row["key"] for row in stat["rows"]]
    assert again["params"]["snapshot"] == stat["params"]["snapshot"]


def test_real_two_publishes_across_job_fail_with_index_updating(
    real, owner, project, monkeypatch
):
    """Review2 #2: one switch mid-scan and a second switch before final worker verification fail with
    ANTCONC_INDEX_UPDATING (single retry budget across the entire task)."""
    from services.worker import antconc_tasks

    c = make_corpus(owner, project, "两次切换", {"d1.txt": "my words"})
    r = submit(owner, "ngrams", {"scope": scope(c), "profile": "antconc", "n": 2})
    assert r.status_code == 200, r.text
    stat_job_id = r.json()["id"]

    orig_iter_scan = antconc._iter_scan
    orig_check = antconc_tasks._check_side_version
    first_published = False
    second_published = False

    def publish_first_in_scan(*args, **kwargs):
        nonlocal first_published
        out = list(orig_iter_scan(*args, **kwargs))
        if not first_published:
            first_published = True
            up = upload(owner, c["id"], {"d2.txt": "fresh words"})
            assert up.status_code == 200, up.text
            drain()
        return iter(out)

    def publish_second_before_final_check(db, side):
        nonlocal second_published
        if first_published and not second_published and side is not None:
            second_published = True
            up = upload(owner, c["id"], {"d3.txt": "third words"})
            assert up.status_code == 200, up.text
            drain()
        return orig_check(db, side)

    monkeypatch.setattr(antconc, "_iter_scan", publish_first_in_scan)
    monkeypatch.setattr(antconc_tasks, "_check_side_version", publish_second_before_final_check)
    drain()
    job = owner.get(f"/api/jobs/{stat_job_id}").json()
    assert first_published and second_published
    assert job["state"] == "failed"
    assert job["error"] == {
        "code": "ANTCONC_INDEX_UPDATING",
        "message": "语料索引正在更新，请稍后重试",
    }


def test_real_publish_before_open_lower_attr_retries_cleanly(
    real, owner, project, monkeypatch
):
    """Review2 #3: publishing a new index right before stats._Attr.__enter__() opens lower.corpus retries once in the
    worker and succeeds with consistent results and snapshot for both collocations and breakdown."""
    from engine import stats as engine_stats

    c = make_corpus(owner, project, "属性切换", {"d1.txt": "the cat sat on the mat"})
    orig_enter = engine_stats._Attr.__enter__

    # 1) Collocations
    col_switched = False

    def switch_before_colloc(self):
        nonlocal col_switched
        if not col_switched:
            col_switched = True
            up = upload(owner, c["id"], {"d2.txt": "the cat jumped"})
            assert up.status_code == 200, up.text
            drain()
        return orig_enter(self)

    monkeypatch.setattr(engine_stats._Attr, "__enter__", switch_before_colloc)
    col = run_stat(
        owner,
        "collocations",
        {"scope": scope(c), "profile": "antconc", "node": "cat", "threshold": "all"},
    )
    monkeypatch.setattr(engine_stats._Attr, "__enter__", orig_enter)
    c_after_col = owner.get(f"/api/corpora/{c['id']}").json()
    assert col_switched
    assert col["totals"]["node_hits"] == 2
    assert "jumped" in {row["key"] for row in col["rows"]}
    assert col["params"]["snapshot"]["target"]["index_version"] == c_after_col["index_version"]
    assert col["params"]["snapshot"]["target"]["antconc_version"] == c_after_col["antconc_index"]["version"]

    # 2) Breakdown
    brk_switched = False

    def switch_before_breakdown(self):
        nonlocal brk_switched
        if not brk_switched:
            brk_switched = True
            up = upload(owner, c["id"], {"d3.txt": "the cat slept"})
            assert up.status_code == 200, up.text
            drain()
        return orig_enter(self)

    monkeypatch.setattr(engine_stats._Attr, "__enter__", switch_before_breakdown)
    brk = run_stat(
        owner,
        "breakdown",
        {"scope": scope(c), "profile": "antconc", "query": "cat", "by": "right1"},
    )
    monkeypatch.setattr(engine_stats._Attr, "__enter__", orig_enter)
    c_after_brk = owner.get(f"/api/corpora/{c['id']}").json()
    assert brk_switched
    assert brk["totals"]["docs"] == 3 and brk["totals"]["hits"] == 3
    assert {row["key"] for row in brk["rows"]} == {"sat", "jumped", "slept"}
    assert brk["params"]["snapshot"]["target"]["index_version"] == c_after_brk["index_version"]
    assert brk["params"]["snapshot"]["target"]["antconc_version"] == c_after_brk["antconc_index"]["version"]


def test_real_cqp_error_fails_stats_job_instead_of_empty_result(
    real, owner, project, monkeypatch
):
    """Review2 #4: CQP failure on missing version-specific registry or missing STRUCTURE doc fails the stats job
    instead of succeeding with hits=0."""
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "CQP错误", "language": "en"},
    ).json()
    up = upload(
        owner,
        c["id"],
        {"d1.txt": "cat cat cat"},
        metadata=json.dumps({"part": "A"}),
    )
    assert up.status_code == 200, up.text
    drain()

    orig_ws = antconc.word_sequence

    def broken_missing_reg(idir, ckey, doc_ids=None):
        seq = orig_ws(idir, ckey, doc_ids)
        (seq.reg_dir / seq.key).unlink(missing_ok=True)
        return seq

    monkeypatch.setattr(antconc, "word_sequence", broken_missing_reg)
    j1 = job_of(
        owner,
        submit(
            owner,
            "breakdown",
            {"scope": scope(c), "profile": "antconc", "query": "cat", "by": "meta:part"},
        ),
    )
    assert j1["state"] == "failed", j1

    def broken_no_doc_struct(idir, ckey, doc_ids=None):
        seq = orig_ws(idir, ckey, doc_ids)
        rf = seq.reg_dir / seq.key
        txt = rf.read_text(encoding="utf-8")
        rf.write_text(
            "\n".join(
                ln for ln in txt.splitlines() if not ln.strip().startswith("STRUCTURE doc")
            )
            + "\n",
            encoding="utf-8",
        )
        return seq

    monkeypatch.setattr(antconc, "word_sequence", broken_no_doc_struct)
    j2 = job_of(
        owner,
        submit(
            owner,
            "breakdown",
            {"scope": scope(c), "profile": "antconc", "query": "cat", "by": "meta:part"},
        ),
    )
    assert j2["state"] == "failed", j2


def test_worker_cancels_delayed_scan_within_three_seconds(
    real, owner, project, monkeypatch
):
    """Review2 #5: cancelling a running AntConc stats job 0.1s into a 6s first-line-delayed scan releases the worker
    within 3 seconds with state == 'cancelled' and no result saved."""
    import sys
    import threading
    import time

    from services.worker import main as worker

    c = make_corpus(owner, project, "扫描取消", {"d1.txt": "alpha beta"})
    monkeypatch.setattr(
        antconc,
        "SCAN_CMD",
        (
            sys.executable,
            "-c",
            "import time; time.sleep(6); print('1\\talpha\\td1', flush=True)",
        ),
    )
    r = submit(owner, "frequency", {"scope": scope(c), "profile": "antconc"})
    assert r.status_code == 200, r.text
    jid = r.json()["id"]

    def cancel_job():
        cr = owner.post(f"/api/jobs/{jid}/cancel")
        assert cr.status_code == 200, cr.text

    timer = threading.Timer(0.1, cancel_job)
    t0 = time.monotonic()
    timer.start()
    try:
        assert worker.run_once() is True
    finally:
        timer.cancel()
    elapsed = time.monotonic() - t0
    job = owner.get(f"/api/jobs/{jid}").json()
    assert job["state"] == "cancelled", job
    assert job.get("result") is None
    assert elapsed < 3.0, f"worker cancel release exceeded 3s: {elapsed:.3f}s"


def test_purge_project_deletes_antconc_and_platform_stat_files(real, owner):
    """Review2 #6: purge_project deletes StatResult rows AND cleans up both AntConc (.json + .idx) and platform
    (.json) result files on disk."""
    from datetime import UTC, datetime, timedelta
    from pathlib import Path

    from services.api.db import session, transaction
    from services.api.models import Project, StatResult
    from services.api.projects import expired_project_ids, purge_days, purge_project

    proj = owner.post("/api/projects", json={"name": "待硬删项目"}).json()
    pid = uuid.UUID(proj["id"])
    corp = make_corpus(owner, proj, "待硬删语料", {"a1.txt": A1, "a2.txt": A2})
    ac_stat = run_stat(owner, "frequency", {"scope": scope(corp), "profile": "antconc"})
    pl_stat = run_stat(owner, "frequency", {"scope": scope(corp), "profile": "platform"})

    with session() as db:
        ac_path = Path(db.get(StatResult, uuid.UUID(ac_stat["id"])).rows_path)
        pl_path = Path(db.get(StatResult, uuid.UUID(pl_stat["id"])).rows_path)
    ac_idx = ac_path.with_suffix(".idx")
    assert ac_path.is_file() and ac_idx.is_file() and pl_path.is_file()

    assert owner.delete(f"/api/projects/{proj['id']}").status_code == 204
    with transaction() as db:
        row = db.get(Project, pid)
        row.deleted_at = datetime.now(UTC) - timedelta(days=purge_days() + 1)

    with session() as db:
        assert pid in expired_project_ids(db)
        assert purge_project(db, pid) is True
        assert db.get(StatResult, uuid.UUID(ac_stat["id"])) is None
        assert db.get(StatResult, uuid.UUID(pl_stat["id"])) is None

    assert not ac_path.exists()
    assert not ac_idx.exists()
    assert not pl_path.exists()
