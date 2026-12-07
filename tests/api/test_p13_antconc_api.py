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
    # methods whose AntConc profile comes later
    for method, body in (
        ("ngrams", {"scope": scope(ca)}),
        ("collocations", {"scope": scope(ca), "node": "cat"}),
        ("breakdown", {"scope": scope(ca), "query": "cat"}),
    ):
        error(
            submit(owner, method, {**body, "profile": "antconc"}),
            422,
            "PROFILE_UNSUPPORTED",
            "尚未开放",
        )
        assert submit(owner, method, {**body, "profile": "platform"}).status_code == 200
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
    refused("ngrams", {**base, "n": 2}, "该方法的 AntConc 口径尚未开放")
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
REAL_ANTCONC = {n: getattr(antconc, n) for n in ("Builder", "word_list")}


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
