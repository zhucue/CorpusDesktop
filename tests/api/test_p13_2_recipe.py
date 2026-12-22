"""P13-2. Compare statistics and search previews to result pages and original exports."""

import io
import json
import subprocess
import zipfile
from urllib.parse import unquote
from uuid import UUID

import pytest
from sqlalchemy import select

from engine import antconc, cwb
from services.api import replicate, search
from services.api.db import transaction
from services.api.errors import ApiError
from services.api.models import Document, StatResult, Subcorpus, User
from tests.api.conftest import drain, upload
from tests.api.test_operations import bearer
from tests.api.test_p12_demo_invites import demo_account, visitor  # noqa: F401
from tests.api.test_p13_acceptance_api import (  # noqa: F401
    _api_kwic,
    _be06,
    _corpus,
    _item,
    _request,
    _stoplist,
    real_chinese,
    real_parser,
)
from tests.api.test_p13_antconc_api import (  # noqa: F401
    ca,
    cb,
    error,
    import_be06,
    job_of,
    make_corpus,
    real,
    rebuild,
    run_stat,
    scope,
    small_be06,
    submit,
)
from tests.engine import test_antconc_acceptance as acc
from tests.engine.antconc import loader


def recipe(client, stat_id):
    r = client.get(f"/api/stats/{stat_id}/recipe")
    assert r.status_code == 200, r.text
    return r.json()


SEARCH = "/api/search/recipe"


def _search_recipe(client, body):
    response = client.post(SEARCH, json=body)
    assert response.status_code == 200, response.text
    return response.json()


def _preview(client, body):
    response = client.post("/api/search", json=body)
    assert response.status_code == 200, response.text
    page = response.json()
    data = _search_recipe(client, body)
    record = search.searches.entries[page["search_id"]]["record"]
    assert data["source"]["created_at"] == record["searched_at"]
    assert data["source"]["search_key"] == record["key"]
    assert data["supported"] and data["checkable"]
    assert data["tool"] == "KWIC" and data["method"] == "search"
    expect = data["expect"]
    assert expect["status"] == [
        {"label": "Total Hits:", "value": str(page["counts"]["hits"])}
    ]
    assert expect["columns"] == ["File", "KPF", "Hit"]
    with transaction() as db:
        docs = db.scalars(
            select(Document)
            .where(Document.corpus_id == UUID(body["scope"]["corpus_id"]))
            .order_by(Document.created_at, Document.id)
        ).all()
    names = {str(d.id): f"{i:04d}_{d.title}.txt" for i, d in enumerate(docs, 1)}
    assert expect["rows"] == [
        [
            names[h["document_id"]],
            str(h["kpf"]),
            " ".join(antconc.words(h["match"])).lower(),
        ]
        for h in page["items"][:3]
    ]
    return data


def test_search_recipe(owner, project, ca):  # noqa: F811
    body = {"scope": scope(ca), "query": "cat"}
    data = _preview(owner, body)
    source = data["source"]
    assert source["kind"] == "search"
    assert source["name"] == "KWIC · 「cat」· 语料甲"
    assert (source["sort"], source["sort_mode"]) == ("right3", "freq")
    assert len(data["expect"]["rows"]) == 3
    assert data["expect"]["panel"] == [{"role": "target", "files": 2, "tokens": 12}]
    download = data["corpora"][0]["download"]
    assert download == {
        "name": "语料甲",
        "scope": scope(ca),
        "doc_sig": source["doc_sig"],
        "index_version": source["index_version"],
    }
    assert (
        owner.post(
            f"/api/projects/{project['id']}/corpus-text", json=download
        ).status_code
        == 200
    )
    package = owner.post(
        SEARCH + "/package", json={**body, "project_id": project["id"]}
    )
    assert package.status_code == 200
    assert "filename*=UTF-8''复现步骤-KWIC · 「cat」· 语料甲-" in unquote(
        package.headers["content-disposition"]
    )
    with zipfile.ZipFile(io.BytesIO(package.content)) as z:
        assert z.namelist() == ["复现步骤.txt"]
        assert z.read("复现步骤.txt") == data["text"].encode()
    assert "File\tKPF\tHit\r\n" in data["text"]
    assert source["doc_sig"] not in data["text"]
    search.searches.clear()
    fresh = _search_recipe(owner, body)
    assert fresh["source"].pop("created_at") != source.pop("created_at")
    for result in (fresh, data):
        lines = result["text"].split("\r\n")
        result["text"] = [lines[0], *lines[2:]]
    assert fresh == data
    assert not _search_recipe(owner, {**body, "query": "nothing"})["expect"]["rows"]


def test_search_unsupported(owner, ca):  # noqa: F811
    body = {"scope": scope(ca), "query": "cat"}
    default = _search_recipe(owner, body)
    for options, reason in [
        ({"sort": "random", "seed": 4, "sample": {"size": 1}}, "随机排序"),
        ({"sample": {"size": 1}}, "抽样"),
        ({"sort": "left3", "sort_mode": "alpha"}, "按左 3 词排序"),
        ({"sort": "right3", "sort_mode": "alpha"}, "按字母排序"),
        ({"sort": "position"}, "按出处排序"),
        ({"case_sensitive": True}, "区分大小写的检索"),
        ({"query": "cat +sat"}, "同句含"),
        ({"query": "cat $2 ran"}, "间隔写法"),
        (
            {"collocate": {"word": "sat", "window_left": 0, "window_right": 1}},
            "左右窗口筛选",
        ),
        ({"no_cross": True}, "不跨句"),
        ({"query": "猫", "match": "substring"}, "按字符匹配"),
        ({"query": "cat " * 11}, "查询式超过 10 个词"),
    ]:
        data = _search_recipe(owner, {**body, **options})
        assert not data["supported"] and not data["checkable"]
        assert data["reason"] == data["check_reason"] and data["reason"].startswith(
            reason
        )
        assert data["steps"] == data["corpora"] == []
        assert data["expect"] is data["text"] is data["tool"] is None
        if "sort" in options:
            assert data["source"]["search_key"] == default["source"]["search_key"]
    invalid = {**body, "sort": "position"}
    error(
        owner.post(SEARCH + "/package", json=invalid),
        409,
        "NOT_REPRODUCIBLE",
        "按出处排序",
    )
    for field in ("context", "search_id", "format"):
        error(owner.post(SEARCH, json={**body, field: None}), 422, "VALIDATION_ERROR")


def test_search_incomplete(owner, ca, monkeypatch):  # noqa: F811
    body = {"scope": scope(ca), "query": "cat"}
    sid = owner.post("/api/search", json=body).json()["search_id"]
    entry = search.searches.entries[sid]
    entry["state"] = "running"
    error(
        owner.post(SEARCH, json=body),
        409,
        "SEARCH_INCOMPLETE",
        "检索计数未完成，计数完成后可用",
    )
    search.searches.fail(entry, search.timeout_message(search.FULL_TIMEOUT))
    error(owner.post(SEARCH, json=body), 409, "SEARCH_INCOMPLETE", entry["message"])
    search.searches.clear()
    for exc, message in (
        (
            subprocess.TimeoutExpired("search", search.COUNT_TIMEOUT),
            search.timeout_message(search.COUNT_TIMEOUT),
        ),
        (cwb.TooManyHits(search.MAX_HITS), search.too_many_message()),
    ):

        def failed(*args, failure=exc):
            raise failure

        monkeypatch.setattr(search.HitPlan, "counted", failed)
        error(
            owner.post(SEARCH + "/package", json=body),
            409,
            "SEARCH_INCOMPLETE",
            message,
        )


def test_search_expired(owner, ca):  # noqa: F811
    body = {"scope": scope(ca), "query": "cat"}
    source = _search_recipe(owner, body)["source"]
    with transaction() as db:
        request = replicate.SearchRecipeInput.model_validate(body)
        corpus, plan = search.plan_request(
            db, db.get(User, UUID(owner.user_id)), request
        )
        replicate.check_search_current(
            {**source, "created_at": "older"}, plan, corpus.index_version
        )
        for key in ("index_version", "doc_sig"):
            with pytest.raises(ApiError) as caught:
                replicate.check_search_current(
                    {**source, key: "old"}, plan, corpus.index_version
                )
            assert (caught.value.status, caught.value.code) == (409, "SEARCH_EXPIRED")


def test_search_demo(make_user):
    admin = make_user("admin@example.edu", admin=True)
    project = admin.post("/api/projects", json={"name": "示例课题"}).json()
    assert (
        admin.put("/api/admin/demo", json={"project_id": project["id"]}).status_code
        == 200
    )
    corpus = make_corpus(admin, project, "示例", {"example.txt": "one example"})
    body = {"scope": scope(corpus), "query": "example", "project_id": project["id"]}
    guest = visitor()
    assert _search_recipe(guest, body)["supported"]
    assert guest.post(SEARCH + "/package", json=body).status_code == 200
    error(
        guest.post("/api/search/export", json={**body, "format": "csv"}),
        403,
        "DEMO_READ_ONLY",
    )


def test_search_access(project, owner, ca, member, make_user):  # noqa: F811
    body = {"scope": scope(ca), "query": "cat", "project_id": project["id"]}
    viewer = member("viewer")
    token = bearer(viewer, project["id"])
    other = owner.post("/api/projects", json={"name": "另一课题"}).json()
    wrong_token = bearer(owner, other["id"])
    outsider = make_user("outsider@example.edu")
    for url in (SEARCH, SEARCH + "/package"):
        for client in (viewer, token):
            assert client.post(url, json=body).status_code == 200
        error(outsider.post(url, json=body), 404, "NOT_FOUND")
        error(wrong_token.post(url, json=body), 403, "FORBIDDEN")


@pytest.mark.usefixtures("real", "real_parser")
def test_search_conllu(owner, project):
    from tests.api.test_p13_2_corpus_text import CONLLU

    corpus = make_corpus(owner, project, "多词", {"test.conllu": CONLLU})
    data = _search_recipe(owner, {"scope": scope(corpus), "query": "ca n t"})
    assert data["corpora"][0]["text"] == "conllu"
    assert data["expect"]["rows"] == [["0001_test.txt", "3", "ca n t"]]


@pytest.mark.usefixtures("real", "real_chinese", "real_parser")
@pytest.mark.parametrize("key", ["lcq_en", "luxun_trans_v1"])
def test_search_carriers(owner, project, key):
    ids = (
        ["lcq.12a_en_must", "lcq.12b_en_should"]
        if key == "lcq_en"
        else [
            it["id"]
            for it in loader.items(tool="KWIC")
            if it["id"].startswith("luxun442.kwic_")
        ]
    )
    assert key == "lcq_en" or "luxun442.kwic_duiyu" in ids
    items = [_item(i) for i in ids]
    selected = _corpus(owner, project, key)
    for it in items:
        assert it["corpus"]["target"] == key
        query = acc._setting(it, "search_query", "")
        entry = next(
            e for e in it["expected"] if e["format"] in ("screen_json", "ui_json")
        )
        original = loader.read_expected(entry)
        body = {"scope": selected, "query": query}
        if key == "lcq_en":
            expect = _preview(owner, body)["expect"]
            total = {"must": 11, "should": 9}[query]
            assert len(original.rows) == total
            assert any(f"of {total} hits" in line for line in original.meta["summary"])
            # §8.3: the two "must be fully equipped" hits have identical sort keys.
            page = _api_kwic(owner, selected, query)
            acc.check_kwic_carrier(it, page, entry, exact_tie_order=False)
            assert [
                [name.split("_", 1)[1], kpf, hit] for name, kpf, hit in expect["rows"]
            ] == [
                [row["file"], str(row["kpf"]), row["match"].strip().lower()]
                for row in page.rows[:3]
            ]
        else:
            expect = _search_recipe(owner, body)["expect"]
            total = int(acc.number(original.meta["counts"]["Total Hits:"]))
        assert expect["status"] == [{"label": "Total Hits:", "value": str(total)}], it[
            "id"
        ]


def test_package(owner, project, ca, cb):  # noqa: F811
    stop = owner.post(
        f"/api/projects/{project['id']}/stoplists",
        json={"name": "常用", "words": "the\nand"},
    ).json()
    result = run_stat(
        owner,
        "keywords",
        {
            "target": scope(ca),
            "reference": scope(cb),
            "stoplist_id": stop["id"],
            "threshold": "all",
            "effect": "log_ratio",
            "show_negative": False,
        },
    )
    path = f"/api/stats/{result['id']}/recipe"
    assert owner.delete(f"/api/stoplists/{stop['id']}").status_code == 204
    data = recipe(owner, result["id"])
    assert data["source"]["name"] == "关键词 · 语料甲 对 语料乙"
    assert data["stoplist"] == {"name": "常用", "words": stop["words"]}
    assert data["expect"]["status"] == []
    assert data["expect"]["rows"][0][0] == "cat"
    package = owner.get(path + "/package")
    assert package.status_code == 200
    assert "filename*=UTF-8''复现步骤-关键词 · 语料甲 对 语料乙-" in unquote(
        package.headers["content-disposition"]
    )
    with zipfile.ZipFile(io.BytesIO(package.content)) as z:
        assert set(z.namelist()) == {"复现步骤.txt", "停用词表.txt"}
        assert z.read("复现步骤.txt") == data["text"].encode()
        assert z.read("停用词表.txt").decode().splitlines() == data["stoplist"]["words"]
    assert "\n" not in data["text"].replace("\r\n", "")
    assert data["corpora"][0]["download"]["doc_sig"] not in data["text"]
    b = run_stat(
        owner, "breakdown", {"scope": scope(ca), "query": "cat", "by": "right1"}
    )
    data = recipe(owner, b["id"])
    assert data["tool"] == "Cluster"
    with zipfile.ZipFile(
        io.BytesIO(owner.get(f"/api/stats/{b['id']}/recipe/package").content)
    ) as z:
        assert z.namelist() == ["复现步骤.txt"]
        assert z.read("复现步骤.txt") == data["text"].encode()


CASES = [
    (
        "lcq.01_en_word",
        "lcq.03_en_trigram",
        "lcq.05a_en_electric",
        "lcq.08_en_st_e",
        "lcq.07b_en_keywords",
    ),
    ("lcq.02_zh_word", "lcq.03b_zh_trigram"),
    (
        "luxun.word_luxun_orig",
        "luxun.ngram3_trans",
        "luxun.kw_orig_vs_trans",
        "luxun.coll_duiyu_trans",
        "luxun.plot_aq_orig",
    ),
]


@pytest.mark.usefixtures("real", "real_chinese", "real_parser")
@pytest.mark.parametrize("ids", CASES, ids=["lcq_en", "lcq_zh", "luxun"])
def test_carriers(owner, project, make_user, ids):
    items = [_item(i) for i in ids]  # missing local files fail
    scopes = {}
    for key in sorted({k for it in items for k in loader.item_corpora(it)}):
        if key == "be06":
            _be06(make_user)
            scopes[key] = {"wordlist": "be06"}
        else:
            scopes[key] = _corpus(owner, project, key)
    for it in items:
        if it["tool"] == "Plot":
            method = "distribution"
            body = {
                "scope": scopes[it["corpus"]["target"]],
                "query": it["settings"]["search_query"],
            }
        else:
            method, body = _request(it, scopes)
        if it.get("stoplist"):
            body["stoplist_id"] = _stoplist(owner, project, it)
        job = job_of(owner, submit(owner, method, body))
        assert job["state"] == "succeeded", job
        sid = job["result"]["stat_id"]
        data = recipe(owner, sid)
        assert data["supported"], (it["id"], data["reason"])
        _check_carrier(owner, sid, data, it)


def _check_carrier(owner, sid, data, it):
    entry = next(
        e for e in it["expected"] if e["format"] in ("screen_json", "antconc_export")
    )
    carrier = loader.read_expected(entry)
    expect = data["expect"]
    tool = data["tool"]
    if tool == "Keyword":
        info = it["settings"].get("tool_result_info")
        for panel in expect["panel"]:
            role = panel["role"]
            if info:
                prefix = "tar" if role == "target" else "ref"
                original = {
                    k: info[f"{prefix}_{k}"] for k in ("file_count", "token_count")
                }
            else:
                original = loader.manifest()["corpora"][it["corpus"][role]][
                    "antconc_corpus"
                ]
            assert (panel["files"], panel["tokens"]) == (
                original["file_count"],
                original["token_count"],
            )
    if it.get("stoplist"):
        assert expect["status"] == []
        assert data["corpora"][1]["online_name"] == "2006_BE06"
    else:
        labels = {
            "Word": ["Entries", "Total Freq"],
            "Cluster": ["Cluster Types", "Cluster Tokens"],
            "N-Gram": ["N-Gram Types", "N-Gram Tokens"],
            "Keyword": ["Keyword Types"],
            "Collocate": ["Collocate Types"],
            "Plot": ["Total Hits:", "Total Files With Hits:"],
        }[tool]
        if entry["format"] == "screen_json":
            nums = [str(n) for n, _ in acc.summary_counts(carrier.meta["summary"])]
        else:
            nums = [entry["antconc_status"][label].split("/")[0] for label in labels]
        assert expect["status"] == [
            {"label": k, "value": n} for k, n in zip(labels, nums)
        ]
    columns = expect["columns"]
    original = [dict(zip(carrier.headers, r)) for r in carrier.rows[:3]]
    assert len(original) == len(expect["rows"])
    platform = owner.get(f"/api/stats/{sid}?page_size=3").json()["rows"]
    if tool == "Plot":
        with transaction() as db:
            cid = UUID(data["corpora"][0]["download"]["scope"]["corpus_id"])
            docs = db.scalars(
                select(Document)
                .where(Document.corpus_id == cid)
                .order_by(Document.created_at, Document.id)
            ).all()
            names = {
                f"{i:04d}_{d.title}.txt": d.title + ".txt"
                for i, d in enumerate(docs, 1)
            }
        for row in expect["rows"]:
            row[0] = names[row[0]]
    # In these prefixes all tied groups end within the first three rows.
    numeric = {
        "Keyness (Likelihood)": "likelihood",
        "Keyness (Effect)": "effect",
        "Likelihood": "likelihood",
        "Effect": "effect",
        "Dispersion": "dispersion",
    }
    by_key = {r[columns[0]]: r for r in original}
    for i, cells in enumerate(expect["rows"]):
        other = by_key[cells[0]]
        if "Rank" in columns:
            assert other["Rank"] == original[i]["Rank"]
        for k, cell in zip(columns, cells, strict=True):
            if k in numeric:
                value = platform[i]["values"][numeric[k]]
                acc.check_decimal(value, other[k], it["id"])
                assert cell == acc._fmt3(value)
            else:
                assert cell == other[k], (it["id"], k, cells, other)


def test_old_and_unsupported(owner, ca):  # noqa: F811
    sid = run_stat(owner, "frequency", {"scope": scope(ca)})["id"]
    path = f"/api/stats/{sid}/recipe"
    with transaction() as db:
        stat = db.get(StatResult, UUID(sid))
        target = dict(stat.params["snapshot"]["target"])
        del target["doc_sig"]
        stat.params = {**stat.params, "snapshot": {"target": target}}
    error(
        owner.get(path),
        409,
        "RESULT_INPUT_CHANGED",
        "这条结果算于复现功能上线之前，请重新计算",
    )
    with transaction() as db:
        stat = db.get(StatResult, UUID(sid))
        stat.params = {**stat.params, "dispersion": True}
    data = recipe(owner, sid)
    assert not data["supported"] and data["reason"].startswith("离散度")
    error(owner.get(path + "/package"), 409, "NOT_REPRODUCIBLE", data["reason"])
    with transaction() as db:
        stat = db.get(StatResult, UUID(sid))
        stat.params = {**stat.params, "schema": 1}
    error(owner.get(path), 409, "RESULT_OUTDATED")
    error(owner.get(path + "/package"), 409, "RESULT_OUTDATED")
    sid = run_stat(owner, "text_metrics", {"scope": scope(ca)})["id"]
    assert (
        recipe(owner, sid)["reason"]
        == "AntConc 4.4 没有文本指标，无法在 AntConc 中复现。"
    )


def test_be06_changed(owner, make_user, ca, small_be06):  # noqa: F811
    admin = make_user("admin@example.edu", admin=True)
    assert import_be06(admin, small_be06).status_code == 200
    sid = run_stat(
        owner, "keywords", {"target": scope(ca), "reference": {"wordlist": "be06"}}
    )["id"]
    data = recipe(owner, sid)
    assert (
        data["corpora"][1]["get"] == "online" and "download" not in data["corpora"][1]
    )
    assert "Show online corpora" in data["text"] and "2006_BE06" in data["text"]
    assert import_be06(admin, small_be06.replace("cat", "dog")).status_code == 200
    error(owner.get(f"/api/stats/{sid}/recipe"), 409, "RESULT_INPUT_CHANGED")


def test_rebuilt_reference_and_names(owner, ca, cb, project):  # noqa: F811
    from tests.api.test_p13_antconc_api import set_corpus

    set_corpus(ca["id"], name="报告?")
    set_corpus(cb["id"], name="报告:")
    sid = run_stat(owner, "keywords", {"target": scope(ca), "reference": scope(cb)})[
        "id"
    ]
    with transaction() as db:
        db.get(StatResult, UUID(sid)).name = "已保存的对比"
    data = recipe(owner, sid)
    assert data["source"]["name"] == "已保存的对比"
    assert [c["name"] for c in data["corpora"]] == ["报告_", "报告_（参照）"]
    assert all(c["name"] == c["download"]["name"] for c in data["corpora"])
    for side in data["corpora"]:
        job = job_of(
            owner,
            owner.post(
                f"/api/projects/{project['id']}/corpus-text", json=side["download"]
            ),
        )
        with zipfile.ZipFile(
            io.BytesIO(owner.get(f"/api/jobs/{job['id']}/download").content)
        ) as archive:
            assert {n.split("/")[0] for n in archive.namelist()} == {
                side["name"],
                "对照表.csv",
            }
    rebuild(owner, cb)
    for suffix in ("", "/package"):
        error(
            owner.get(f"/api/stats/{sid}/recipe{suffix}"), 409, "RESULT_INPUT_CHANGED"
        )


def test_membership_and_subcorpus(owner, project):
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "筛选", "language": "en"},
    ).json()
    for idx, part in enumerate(["x", "x", "y"]):
        upload(
            owner,
            c["id"],
            {f"{idx}.txt": f"water {idx} word"},
            metadata=json.dumps({"part": part}),
        )
    drain()
    selected = {**scope(c), "filter": {"part": "x"}}
    sub = owner.post(
        f"/api/projects/{project['id']}/subcorpora", json={**selected, "name": "小组"}
    ).json()
    sub_scope = {"subcorpus_id": sub["id"]}
    with transaction() as db:
        d = db.scalar(
            select(Document).where(
                Document.corpus_id == UUID(c["id"]), Document.title == "0"
            )
        )
    one = {**sub_scope, "document_id": str(d.id)}
    single = run_stat(owner, "frequency", {"scope": one})
    side = recipe(owner, single["id"])["corpora"][0]
    assert side["files"] == 1 and side["download"]["scope"] == one
    assert (
        owner.post(
            f"/api/projects/{project['id']}/corpus-text", json=side["download"]
        ).status_code
        == 200
    )
    sid = run_stat(owner, "frequency", {"scope": selected})["id"]
    sub_id = run_stat(owner, "frequency", {"scope": sub_scope})["id"]
    payload = recipe(owner, sid)["corpora"][0]["download"]
    url = f"/api/projects/{project['id']}/corpus-text"
    job = owner.post(url, json=payload).json()
    with transaction() as db:
        db.get(Subcorpus, UUID(sub["id"])).filter = {"part": ["x"]}
    error(owner.get(f"/api/stats/{sub_id}/recipe"), 409, "RESULT_INPUT_CHANGED")
    with transaction() as db:
        db.get(Document, d.id).meta = {"part": "y"}
    error(owner.get(f"/api/stats/{sid}/recipe"), 409, "RESULT_INPUT_CHANGED")
    error(owner.post(url, json=payload), 409, "CORPUS_CHANGED")
    drain()
    assert (
        owner.get(f"/api/jobs/{job['id']}").json()["error"]["code"] == "CORPUS_CHANGED"
    )


def test_empty_recipe_scope(owner, project):
    corpus = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "分组", "language": "en"},
    ).json()
    upload(
        owner, corpus["id"], {"a.txt": "one cat"}, metadata=json.dumps({"part": "x"})
    )
    drain()
    selected = {**scope(corpus), "filter": {"part": "missing"}}
    reason = "当前范围没有文档，无法在 AntConc 中建库。"
    body = {"scope": selected, "query": "cat"}
    data = _search_recipe(owner, body)
    assert not data["supported"] and data["reason"] == reason
    assert _search_recipe(owner, {**body, "sort": "position"})["reason"].startswith(
        "按出处排序"
    )
    stat = run_stat(owner, "frequency", {"scope": selected})
    assert stat["antconc_check"] == reason
    assert recipe(owner, stat["id"])["reason"] == reason
    error(owner.post(SEARCH + "/package", json=body), 409, "NOT_REPRODUCIBLE", reason)
