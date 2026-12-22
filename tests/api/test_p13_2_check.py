"""P13-2: comparison upload, worker, report, private history and retry."""

import io
import json
import zipfile
from uuid import UUID

import pytest
from openpyxl import load_workbook
from sqlalchemy import select

from services.api import antconc_checks as checks
from services.api.db import transaction
from services.api.models import AntconcCheck, Document, Job, StatResult
from services.worker import maintenance, replicate_tasks
from tests.api.conftest import drain
from tests.api.test_operations import bearer
from tests.api.test_p12_demo_invites import admin, demo_account, demo_project, visitor  # noqa: F401
from tests.api.test_p13_2_recipe import (  # noqa: F401
    SEARCH,
    _search_recipe,
    real,
    real_chinese,
    real_parser,
)
from tests.api.test_p13_antconc_api import ca, cb, error, make_corpus, run_stat, scope  # noqa: F401

WORD = "Type\tHeadword\tRank\tFreq\tRange\tNormFreq\tNormRange\n"
KWIC = "File\tLeft Context\tHit\tRight Context\tKPF\n"
URL = "/api/antconc-checks/"


@pytest.fixture
def listing(project):
    return f"/api/projects/{project['id']}/antconc-checks"


@pytest.fixture
def frequency(owner, ca):  # noqa: F811
    data = run_stat(owner, "frequency", {"scope": scope(ca)})
    assert data["antconc_check"] is None
    return data


def upload(client, url, body, content, name="result.txt"):
    return client.post(url, data=body, files={"file": (name, content, "text/plain")})


def queued(response):
    assert response.status_code == 200, response.text
    check = response.json()
    assert check["state"] == "queued" and check["summary"] is None
    assert check["job"]["kind"] == "antconc_check"
    assert check["job"]["summary"] == "核对 AntConc · " + check["target"]["name"]
    return URL + check["id"]


def finish(client, path):
    drain()
    result = client.get(path).json()
    assert result["state"] == "succeeded", result
    assert not (checks.check_dir(result["id"]) / "antconc.jsonl").exists()
    return result


def test_check_report(owner, listing, frequency):
    params = {"stat_id": frequency["id"]}
    content = (
        WORD + "cat\t\t1\t4\t2\t333333.333\t1.000\n=word\t\t2\t1\t1\t12.345\t0.500\n"
    )
    path = queued(upload(owner, listing, params, content, "=data.txt"))
    check = finish(owner, path)
    rows = owner.get(path + "/rows").json()
    bad = upload(owner, listing, params, WORD + "cat\t\tbad\t1\t1\t1\t1")
    error(bad, 422, "CHECK_PARSE", "第 2 行无法解析")
    summary = check["summary"]
    assert check["target"]["stat_id"] == frequency["id"]
    assert summary["diff"] == summary["antconc_only"] == 1
    assert summary["platform_only"] == len(frequency["rows"]) - 1
    assert rows["total"] == check["job"]["result"]["rows"] == len(frequency["rows"]) + 1
    first = rows["items"][0]
    assert first["status"] == "diff" and first["line"] == 2
    assert first["diff"]["Freq"] == -1 and first["platform"]["Freq"] == 3
    assert rows["items"][1]["key"] == "=word"
    assert (
        owner.get(path + "/rows?filter=diff&page=2&page_size=1").json()["items"]
        == rows["items"][1:2]
    )
    assert (
        owner.get(path + "/rows?filter=antconc_only&cause=unknown").json()["total"] == 1
    )
    assert owner.get(path + "/rows?page_size=501").status_code == 422
    assert owner.get(listing, params=params).json()[0]["summary"] == summary
    report = owner.get(path + "/report")
    assert report.status_code == 200
    book = load_workbook(io.BytesIO(report.content), read_only=True)
    assert book.sheetnames == ["汇总", "逐行"]
    for sheet in book:
        for index, row in enumerate(sheet):
            for cell in row:
                if cell.value is None:
                    continue
                if index == 0:
                    assert cell.font.name == "宋体"
                assert cell.fill.fill_type is None and cell.data_type != "f"
    overview = dict(book["汇总"].values)
    assert overview["有差异"] == summary["diff"] and overview["上传文件"].startswith(
        "'=data.txt"
    )
    details = list(book["逐行"].rows)
    assert len(details) == rows["total"] + 1 and details[2][2].value == "'=word"
    ix = [cell.value for cell in details[0]].index("每百万 · AntConc")
    assert details[1][ix].number_format == "0.000" and details[1][ix].data_type == "n"
    with zipfile.ZipFile(io.BytesIO(report.content)) as archive:
        assert b"creator" not in archive.read("docProps/core.xml")
    book.close()


def test_check_upload_errors(owner, frequency, listing, monkeypatch):
    params = {"stat_id": frequency["id"]}
    for content, code, name in [
        ("", "CHECK_EMPTY", "a.txt"),
        (b"\xff", "CHECK_ENCODING", "a.txt"),
        (WORD, "CHECK_UNRECOGNIZED", "a.csv"),
        ("bad\n", "CHECK_UNRECOGNIZED", "a.txt"),
        (WORD + "wrong", "CHECK_PARSE", "a.txt"),
        (
            WORD + "cat\t\t1\t3\t2\t1\t1\nCAT\t\t1\t2\t2\t1\t1",
            "CHECK_DUPLICATE",
            "a.txt",
        ),
    ]:
        error(upload(owner, listing, params, content, name), 422, code)
    msg = error(upload(owner, listing, params, KWIC), 422, "CHECK_TOOL_MISMATCH")
    assert "KWIC" in msg and "频次" in msg
    for data in (
        {},
        {**params, "search": "{}"},
        {**params, "unknown": "yes"},
        {"search": "bad"},
    ):
        error(upload(owner, listing, data, WORD), 422, "VALIDATION_ERROR")
    monkeypatch.setattr(checks, "MAX_BYTES", 5)
    error(upload(owner, listing, params, WORD), 413, "CHECK_TOO_LARGE")
    with transaction() as db:
        assert db.scalar(select(AntconcCheck.id)) is None
        assert db.scalar(select(Job.id).where(Job.kind == "antconc_check")) is None


def test_check_old_stat(owner, frequency, listing):
    params = {"stat_id": frequency["id"]}
    with transaction() as db:
        stat = db.get(StatResult, UUID(frequency["id"]))
        target = dict(stat.params["snapshot"]["target"])
        del target["doc_sig"]
        stat.params = {**stat.params, "snapshot": {"target": target}}
    message = error(upload(owner, listing, params, WORD), 409, "RESULT_INPUT_CHANGED")
    assert owner.get("/api/stats/" + frequency["id"]).json()["antconc_check"] == message
    with transaction() as db:
        stat = db.get(StatResult, UUID(frequency["id"]))
        stat.params = {**stat.params, "schema": 1}
    error(upload(owner, listing, params, WORD), 409, "RESULT_OUTDATED")
    assert owner.get(listing, params=params).json() == []


def test_check_keyword_formula(owner, ca, cb, listing):  # noqa: F811
    from engine import antconc

    stat = run_stat(
        owner,
        "keywords",
        {"target": scope(ca), "reference": scope(cb), "threshold": "all"},
    )
    header = (
        "Type\tRank\tFreq_Tar\tFreq_Ref\tRange_Tar\tRange_Ref\tNormFreq_Tar\t"
        "NormFreq_Ref\tNormRange_Tar\tNormRange_Ref\tKeyness (Likelihood)\tKeyness (Effect)\n"
    )
    lines = []
    for row in stat["rows"]:
        v = row["values"]
        ll2 = antconc.log_likelihood(v["target_freq"], v["ref_freq"], 12, 13, "ll2")
        lines.append(
            (
                "{word}\t{rank}\t{target_freq}\t{ref_freq}\t{target_range}\t{ref_range}\t"
                "{target_pm:.3f}\t{ref_pm:.3f}\t{target_norm_range:.3f}\t{ref_norm_range:.3f}\t"
                "{ll2:.3f}\t{effect:.3f}\n"
            ).format(**v, ll2=ll2)
        )
    path = queued(
        upload(owner, listing, {"stat_id": stat["id"]}, header + "".join(lines))
    )
    summary = finish(owner, path)["summary"]
    assert summary["same"] + summary["diff"] == len(lines)
    assert summary["diff"] > 0
    assert summary["causes"] == [
        {
            "code": "likelihood_formula",
            "other": "ll2",
            "conclusive": True,
            "rows": summary["diff"],
        }
    ]


def test_check_plot(owner, ca, listing):  # noqa: F811
    stat = run_stat(
        owner, "distribution", {"scope": scope(ca), "query": "cat", "by": "document"}
    )
    content = "FilePath\tFileTokens\tFreq\tNormFreq\tDispersion\n"
    for row in reversed(stat["rows"]):
        values = row["values"]
        content += (
            "{document}.txt\t{tokens}\t{hits}\t{per_million}\t{dispersion}\n".format(
                **values
            )
        )
    path = queued(upload(owner, listing, {"stat_id": stat["id"]}, content))
    check = finish(owner, path)
    assert check["summary"]["same"] == len(stat["rows"]) == 2


def test_check_header_only_and_removal(owner, frequency, listing):
    maintenance.remove_orphan_checks()
    params = {"stat_id": frequency["id"]}
    path = queued(upload(owner, listing, params, "\ufeff" + WORD))
    error(owner.delete(path), 409, "CHECK_RUNNING")
    check = finish(owner, path)
    assert check["summary"]["platform_only"] == len(frequency["rows"])
    assert check["summary"]["causes"][0]["code"] == "unknown"
    error(owner.post(path + "/retry"), 409, "JOB_NOT_RETRYABLE")
    folder = checks.check_dir(check["id"])
    assert folder.is_dir()
    assert maintenance.remove_orphan_checks() == 0
    assert owner.delete("/api/stats/" + frequency["id"]).status_code == 204
    error(owner.get(path), 404, "NOT_FOUND")
    assert maintenance.remove_orphan_checks() == 1
    assert not folder.exists()


def test_check_kwic(owner, ca, listing):  # noqa: F811
    body = {"scope": scope(ca), "query": "cat"}
    recipe = _search_recipe(owner, body)
    request = {
        **body,
        **{
            key: recipe["source"][key]
            for key in ("index_version", "doc_sig", "created_at")
        },
    }
    assert (
        _search_recipe(owner, {**body, "index_version": request["index_version"]})[
            "expect"
        ]
        == recipe["expect"]
    )
    assert (
        owner.post(
            SEARCH + "/package",
            json={
                **body,
                "index_version": request["index_version"],
                "doc_sig": request["doc_sig"],
            },
        ).status_code
        == 200
    )
    for key in ("index_version", "doc_sig"):
        error(
            upload(
                owner, listing, {"search": json.dumps({**request, key: "old"})}, KWIC
            ),
            409,
            "SEARCH_EXPIRED",
        )
        for path in (SEARCH, SEARCH + "/package"):
            error(owner.post(path, json={**body, key: "old"}), 409, "SEARCH_EXPIRED")
    content = KWIC + "a1.txt\tThe\tcat\tsat. The CAT ran 42 times!\t3: 1\n"
    path = queued(upload(owner, listing, {"search": json.dumps(request)}, content))
    check = finish(owner, path)
    assert check["target"]["search_key"] == recipe["source"]["search_key"]
    item = owner.get(
        listing, params={"search_key": recipe["source"]["search_key"]}
    ).json()[0]
    assert item["id"] == check["id"]
    assert (item["sort"], item["sort_mode"]) == ("right3", "freq")
    row = owner.get(path + "/rows").json()["items"][0]
    assert (
        row["status"] == "same"
        and row["platform"]["Document"] == "a1"
        and row["platform"]["Row"] >= 1
    )
    assert check["summary"]["platform_only"] == 2
    assert owner.get(path + "/report").status_code == 200


@pytest.mark.usefixtures("real", "real_chinese", "real_parser")
@pytest.mark.parametrize("source", ["segmented", "conllu"])
def test_check_document_words(owner, project, listing, source):
    from tests.api.test_p13_2_corpus_text import CONLLU

    if source == "segmented":
        corpus = make_corpus(
            owner, project, "中文", {"doc.txt": "我爱北京天安门。"}, "zh"
        )
        query, row = "北京 天安门", "doc.txt\t我 爱\t北京 天安门\t\t\n"
    else:
        corpus = make_corpus(owner, project, "多词", {"test.conllu": CONLLU})
        query, row = "ca n t", "0001_test.txt\tI\tca n t\tswim Go\t3\n"
    body = {"query": query, "scope": scope(corpus)}
    recipe = _search_recipe(owner, body)
    assert recipe["corpora"][0]["text"] == source
    request = {
        **body,
        **{k: recipe["source"][k] for k in ("index_version", "doc_sig", "created_at")},
    }
    path = queued(upload(owner, listing, {"search": json.dumps(request)}, KWIC + row))
    check = finish(owner, path)
    assert check["target"]["search"]["created_at"] == request["created_at"]
    assert check["summary"]["same"] == check["summary"]["platform_rows"] == 1
    assert owner.get(path + "/rows").json()["items"][0]["platform"]["Hit"] == query


def test_check_empty_and_incomplete(owner, ca, listing, monkeypatch):  # noqa: F811
    from services.api import search

    body = {"scope": scope(ca), "query": "absent"}
    source = _search_recipe(owner, body)["source"]
    params = {
        "search": json.dumps(
            {
                **body,
                **{k: source[k] for k in ("index_version", "doc_sig", "created_at")},
            }
        )
    }
    sid = owner.post("/api/search", json=body).json()["search_id"]
    entry = search.searches.entries[sid]
    with monkeypatch.context() as patch:
        patch.setitem(entry, "state", "running")
        error(upload(owner, listing, params, KWIC), 409, "SEARCH_INCOMPLETE")
    path = queued(upload(owner, listing, params, KWIC))
    check = finish(owner, path)
    assert check["summary"]["causes"] == []
    assert check["summary"]["platform_rows"] == check["summary"]["antconc_rows"] == 0
    assert owner.get(path + "/rows").json()["total"] == 0


def test_check_private(owner, listing, project, frequency, member):
    viewer, editor = member("viewer"), member("editor")
    token = bearer(viewer, project["id"])
    params = {"stat_id": frequency["id"]}
    jobs = f"/api/projects/{project['id']}/jobs?page_size=1"
    before = editor.get(jobs).json()
    path = queued(upload(viewer, listing, params, WORD))
    check = viewer.get(path).json()
    job = "/api/jobs/" + check["job"]["id"]
    assert viewer.get(jobs).json()["total"] == before["total"] + 1
    for client in (owner, editor, token):
        page = client.get(jobs).json()
        assert page["counts"] == before["counts"] and page["total"] == before["total"]
        expected = (403, "FORBIDDEN") if client is token else (404, "NOT_FOUND")
        for url in (path, path + "/rows", path + "/report", job, job + "/download"):
            error(client.get(url), *expected)
        for url in (path + "/retry", job + "/cancel", job + "/retry"):
            error(client.post(url), *expected)
        error(client.delete(path), *expected)
    assert editor.get(listing, params=params).json() == []
    error(token.get(listing, params=params), 403, "FORBIDDEN")
    error(upload(token, listing, params, WORD), 403, "FORBIDDEN")
    other = owner.post("/api/projects", json={"name": "其他"}).json()
    error(
        upload(owner, f"/api/projects/{other['id']}/antconc-checks", params, WORD),
        404,
        "NOT_FOUND",
    )
    assert viewer.post(job + "/cancel").status_code == 200
    assert (
        owner.delete(
            f"/api/projects/{project['id']}/members/{viewer.user_id}"
        ).status_code
        == 204
    )
    for url in (path, job, path + "/report"):
        error(viewer.get(url), 404, "NOT_FOUND")
    error(viewer.delete(path), 404, "NOT_FOUND")


def test_check_demo(admin, demo_project):  # noqa: F811
    corpus = make_corpus(admin, demo_project, "测试", {"demo.txt": "cat"})
    stat = run_stat(admin, "frequency", {"scope": scope(corpus)})
    url = f"/api/projects/{demo_project['id']}/antconc-checks"
    error(upload(visitor(), url, {"stat_id": stat["id"]}, WORD), 403, "DEMO_READ_ONLY")


def test_check_retry(owner, listing, frequency, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor

    def fail(*args):
        raise replicate_tasks.JobFailed("FAILED", "无法写出报告")

    path = queued(upload(owner, listing, {"stat_id": frequency["id"]}, WORD))
    with monkeypatch.context() as patch:
        patch.setattr(replicate_tasks, "_report", fail)
        drain()
        failed = owner.get(path).json()
        assert failed["state"] == "failed" and failed["error"]["code"] == "FAILED"
        folder = checks.check_dir(failed["id"])
        assert (folder / "antconc.jsonl").exists()
        old = failed["job"]["id"]
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(lambda _: owner.post(path + "/retry"), [1, 2]))
        assert sorted(r.status_code for r in responses) == [200, 409]
        retry = next(r.json() for r in responses if r.status_code == 200)
        assert retry["id"] == failed["id"] and retry["job"]["id"] != old
        error(owner.post("/api/jobs/" + old + "/retry"), 409, "JOB_NOT_RETRYABLE")
        drain()
    job = owner.get(path).json()["job"]
    assert job["state"] == "failed"
    url = "/api/jobs/" + job["id"] + "/retry"
    next_job = owner.post(url).json()
    assert (
        next_job["id"] != job["id"]
        and owner.get(path).json()["job"]["id"] == next_job["id"]
    )
    error(owner.post(url), 409, "JOB_NOT_RETRYABLE")
    check = finish(owner, path)
    error(
        owner.post("/api/jobs/" + check["job"]["id"] + "/retry"),
        409,
        "JOB_NOT_RETRYABLE",
    )
    assert owner.delete(path).status_code == 204 and not folder.exists()
    error(owner.get(path), 404, "NOT_FOUND")


def test_check_cluster(owner, ca, listing):  # noqa: F811
    stat = run_stat(
        owner, "breakdown", {"scope": scope(ca), "query": "cat", "by": "right1"}
    )
    reason = "暂不支持核对 Cluster 导出。"
    assert stat["antconc_check"] == reason
    data = owner.get(f"/api/stats/{stat['id']}/recipe").json()
    assert (
        data["supported"] and not data["checkable"] and data["check_reason"] == reason
    )
    error(
        upload(owner, listing, {"stat_id": stat["id"]}, "Cluster\tRank\tFreq\tRange\n"),
        409,
        "NOT_REPRODUCIBLE",
        reason,
    )


def test_check_document_left_scope(owner, project, listing):
    from tests.api.conftest import upload as upload_doc

    corpus = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "范围", "language": "en"},
    ).json()
    upload_doc(
        owner, corpus["id"], {"a.txt": "cat"}, metadata=json.dumps({"part": "x"})
    )
    drain()
    with transaction() as db:
        doc_id = db.scalar(
            select(Document.id).where(Document.corpus_id == UUID(corpus["id"]))
        )
    filtered = {"scope": {**scope(corpus), "filter": {"part": "x"}}, "query": "cat"}
    page = owner.post("/api/search", json=filtered).json()
    original = {
        **filtered,
        "index_version": page["index_version"],
        "doc_sig": page["doc_sig"],
    }
    assert _search_recipe(owner, original)["source"]["doc_sig"] == page["doc_sig"]
    body = {**filtered, "scope": {**filtered["scope"], "document_id": str(doc_id)}}
    source = _search_recipe(owner, body)["source"]
    versioned = {
        **body,
        **{k: source[k] for k in ("index_version", "doc_sig", "created_at")},
    }
    with transaction() as db:
        db.get(Document, doc_id).meta = {"part": "y"}
    current = owner.post("/api/search", json=filtered).json()
    assert current["index_version"] == page["index_version"]
    assert current["doc_sig"] != page["doc_sig"]
    error(owner.post(SEARCH, json=original), 409, "SEARCH_EXPIRED")
    error(owner.post(SEARCH, json=body), 422, "VALIDATION_ERROR")
    error(
        owner.post(SEARCH + "/package", json={**body, "doc_sig": source["doc_sig"]}),
        409,
        "SEARCH_EXPIRED",
    )
    error(
        upload(owner, listing, {"search": json.dumps(versioned)}, KWIC),
        409,
        "SEARCH_EXPIRED",
    )


def test_check_background_timeout(owner, ca, listing, monkeypatch):  # noqa: F811
    import subprocess

    from services.api import search

    body = {"scope": scope(ca), "query": "cat"}
    page = owner.post("/api/search", json=body).json()
    source = _search_recipe(owner, body)["source"]
    request = {
        **body,
        "index_version": page["index_version"],
        "doc_sig": page["doc_sig"],
        "created_at": source["created_at"],
    }
    path = queued(upload(owner, listing, {"search": json.dumps(request)}, KWIC))
    monkeypatch.setattr(search, "FULL_TIMEOUT", 317)
    calls = []

    def timeout(*args, **options):
        calls.append((options["timeout"], options["sort"], options["sort_mode"]))
        raise subprocess.TimeoutExpired("search", options["timeout"])

    with monkeypatch.context() as patch:
        patch.setattr(search.HitPlan, "rows", timeout)
        drain()
    assert calls == [(317, "right3", "freq")]
    failed = owner.get(path).json()
    assert failed["error"]["code"] == "SEARCH_INCOMPLETE"
    assert failed["error"]["message"] == search.timeout_message(317)
    assert owner.post(path + "/retry").status_code == 200
    assert finish(owner, path)["summary"]["platform_rows"] == page["counts"]["hits"]


def test_check_search_limit_and_changed(owner, ca, listing, monkeypatch):  # noqa: F811
    from services.api import replicate
    from services.api.models import Corpus

    body = {"scope": scope(ca), "query": "cat"}
    recipe = _search_recipe(owner, body)
    request = {
        **body,
        **{
            key: recipe["source"][key]
            for key in ("index_version", "doc_sig", "created_at")
        },
    }
    params = {"search": json.dumps(request)}
    with monkeypatch.context() as patch:
        patch.setattr(
            replicate, "_first_hits", lambda *args: ([], 200_001, request["created_at"])
        )
        error(upload(owner, listing, params, KWIC), 409, "CHECK_TOO_MANY_HITS")
    path = queued(upload(owner, listing, params, KWIC))
    job = owner.get(path).json()["job"]
    with transaction() as db:
        stored = db.get(Job, UUID(job["id"]))
        assert (
            db.scalar(select(checks.jobs.short_lane()).where(Job.id == stored.id))
            is True
        )
        assert stored.params["rows_index_version"] == request["index_version"]
        assert stored.params["rows_doc_sig"] == request["doc_sig"]
        db.get(Corpus, UUID(ca["id"])).index_version = "changed"
    drain()
    failed = owner.get(path).json()
    assert failed["state"] == "failed" and failed["error"]["code"] == "SEARCH_EXPIRED"
    assert (checks.check_dir(failed["id"]) / "antconc.jsonl").exists()
