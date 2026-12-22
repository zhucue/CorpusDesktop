"""P13-2 S1. Read the actual result page and compare the preview to the original exports."""

import io
import json
import zipfile
from urllib.parse import unquote
from uuid import UUID

import pytest
from sqlalchemy import select

from services.api.db import transaction
from services.api.models import Document, StatResult, Subcorpus
from tests.api.conftest import drain, upload
from tests.api.test_p13_acceptance_api import (  # noqa: F401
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
