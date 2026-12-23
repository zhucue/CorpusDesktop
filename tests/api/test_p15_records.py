"""Results stored before words were counted one way (contracts/p15.md §7.2): what they still give, what they refuse,
and that pinning a hit again brings its evidence up to date. An older record is a current one without `schema`."""

import pytest

from tests.api.conftest import drain
from tests.api.test_annotations import label_set
from tests.api.test_p13_antconc_api import error, make_corpus, run_stat, scope
from tests.api.test_p15_stats_api import sql

TEXT = "Energy matters.\nWe want energy now.\nNo power here."
NOTICE = "旧版本结果，请重新检索或重算"


@pytest.fixture
def corpus(owner, project):
    return make_corpus(owner, project, "能源", {"a.txt": TEXT})


@pytest.fixture
def base(project):
    return f"/api/projects/{project['id']}"


def age(table, column, path="{schema}"):
    """Every record of a table as one stored before."""
    sql(f"UPDATE {table} SET {column} = {column} #- '{path}'")


def test_collocations_outdated_without_complete_window_counts(owner, corpus, base):
    body = {
        "scope": scope(corpus),
        "node": "energy",
        "origin": "overview",
        "threshold": "all",
    }
    stat = run_stat(owner, "collocations", body)
    freq = run_stat(owner, "frequency", {"scope": scope(corpus)})
    assert stat["rows"] and stat["outdated"] is False
    url = f"/api/stats/{stat['id']}"
    assert owner.patch(url, json={"name": "能源搭配"}).status_code == 200
    assert run_stat(owner, "collocations", body)["id"] == stat["id"]
    age("stat_results", "totals", "{r1}")
    old = owner.get(url).json()
    assert old["outdated"] is True and old["rows"] == []
    [listed] = owner.get(f"{base}/stats?saved=1&method=collocations").json()["items"]
    assert listed["outdated"] is True
    assert listed["summary"] == old["summary"] == "搭配结果已过时，请重算"
    error(owner.post(f"{url}/export", json={"format": "csv"}), 409, "RESULT_OUTDATED")
    assert owner.get(f"/api/stats/{freq['id']}").json()["outdated"] is False
    fresh = run_stat(owner, "collocations", body)
    assert fresh["id"] != stat["id"] and fresh["outdated"] is False
    empty = run_stat(owner, "collocations", {**body, "node": "want", "window_right": 6})
    assert empty["totals"]["r1"] == 0 and empty["outdated"] is False


def test_collocations_export_rechecks_queued_and_retried_results(owner, corpus):
    stat = run_stat(
        owner,
        "collocations",
        {"scope": scope(corpus), "node": "energy", "threshold": "all"},
    )
    export = owner.post(
        f"/api/stats/{stat['id']}/export", json={"format": "csv"}
    ).json()
    cancelled = f"/api/jobs/{export['id']}"
    assert owner.post(f"{cancelled}/cancel").json()["state"] == "cancelled"
    retry = owner.post(f"{cancelled}/retry")
    assert retry.status_code == 200
    queued = f"/api/jobs/{retry.json()['id']}"
    age("stat_results", "totals", "{r1}")
    drain()
    failed = owner.get(queued).json()
    assert failed["state"] == "failed"
    assert failed["error"] == {"code": "RESULT_OUTDATED", "message": NOTICE}
    for job in (cancelled, queued):
        assert error(owner.post(f"{job}/retry"), 409, "RESULT_OUTDATED") == NOTICE


def test_statistics(owner, base, corpus):
    stat = run_stat(owner, "frequency", {"scope": scope(corpus)})
    assert stat["params"]["schema"] == 2 and stat["outdated"] is False
    row = {"kind": "table", "title": "统计", "stat_id": stat["id"], "row_key": "energy"}
    pinned = owner.post(f"{base}/excerpts", json=row).json()
    assert pinned["ref"]["schema"] == 2 and pinned["outdated"] is False

    age("stat_results", "params")
    url = f"/api/stats/{stat['id']}"
    old = owner.get(url).json()
    assert old["outdated"] is True and old["rows"] == []
    assert old["totals"] == stat["totals"]
    [listed] = owner.get(f"{base}/stats").json()["items"]
    assert listed["outdated"] is True
    r = owner.post(f"{url}/export", json={"format": "csv"})
    assert error(r, 409, "RESULT_OUTDATED") == NOTICE
    r = owner.post(f"{base}/excerpts", json=row)
    assert error(r, 409, "RESULT_OUTDATED") == NOTICE
    md = owner.post(f"{base}/method-appendix", json={"stat_ids": [stat["id"]]})
    md = md.json()["markdown"]
    assert f"### 3.1 频次\n\n- {NOTICE}\n" in md
    assert "规模" not in md and "参数" not in md


def test_saved_queries(owner, base, corpus):
    body = {
        "name": "能源",
        "query": "energy",
        "scope": scope(corpus),
        "sort": "right3",
        "sort_mode": "freq",
        "no_cross": True,
    }
    new = owner.post(
        f"{base}/queries",
        json={
            "name": body["name"],
            "sort": body["sort"],
            "sort_mode": body["sort_mode"],
            "definition": {k: body[k] for k in ("query", "scope", "no_cross")},
        },
    )
    assert new.status_code == 200, new.text
    assert new.json()["outdated"] is False
    age("saved_queries", "params")
    [old] = owner.get(f"{base}/queries").json()["items"]
    default = owner.post(
        f"{base}/queries",
        json={
            "name": body["name"],
            "definition": {k: body[k] for k in ("query", "scope")},
        },
    ).json()
    assert old["outdated"] is True and default["outdated"] is False
    assert (
        old["definition"].get("no_cross") is None
        and default["definition"].pop("no_cross") is False
    )
    own = ("id", "created_at", "outdated")
    assert {k: v for k, v in old.items() if k not in own} == {
        k: v for k, v in default.items() if k not in own
    }


def test_sample_layers(owner, base, corpus):
    labels = label_set(owner, "learner-errors")
    layer = {"name": "抽样", "label_set_id": labels["id"]}
    body = {
        "search": {"definition": {"scope": scope(corpus), "query": "energy"}},
        "n": 5,
        "seed": 1,
        "layer": layer,
    }
    made = owner.post(f"{base}/samples", json=body)
    assert made.status_code == 200, made.text
    layer = made.json()["layer_id"]
    spans = [
        i["span"]["id"]
        for i in owner.get(f"/api/layers/{layer}/sample-items").json()["items"]
    ]
    assert len(spans) == 2

    def code(span):
        r = owner.patch(
            f"/api/layers/{layer}/spans/{span}",
            json={"action": "modify", "label": "用词"},
        )
        assert r.status_code == 200, r.text
        got = owner.get(f"/api/layers/{layer}/sample-summary").json()
        [row] = [x for x in got["labels"] if x["label"] == "用词"]
        return got["outdated"], got["valid"], row["count"], row["pct"], row["estimate"]

    appendix = {"layer_ids": [layer]}
    assert code(spans[0]) == (False, 1, 1, 1.0, None)
    md = owner.post(f"{base}/method-appendix", json=appendix).json()["markdown"]
    assert (
        "查询式：energy" in md
        and "已审阅 1 / 2 条" in md
        and "估计" not in md
        and NOTICE not in md
    )

    age("annotation_layers", "meta", "{sample,search}")
    assert code(spans[1]) == (True, 2, 2, 1.0, None)  # coding goes on
    md = owner.post(f"{base}/method-appendix", json=appendix).json()["markdown"]
    assert "- 抽样：旧版本结果，请重新检索并抽样" in md
    summary = owner.get(f"/api/layers/{layer}/sample-summary").json()
    assert summary["notice"] == "旧版本结果，请重新检索并抽样"
    assert (
        "查询式" not in md
        and "估计" not in md
        and "抽样 2 条，已审阅 2 条，其中有效 2 条，排除 0 条" in md
    )


def test_evidence_is_brought_up_to_date_by_pinning_it_again(owner, base, corpus):
    r = owner.post("/api/search", json={"scope": scope(corpus), "query": "energy"})
    hit = next(h for h in r.json()["items"] if h["sentence_index"] == 1)
    place = {k: hit[k] for k in ("document_id", "start_cp", "end_cp")}
    ref = {"hit_id": hit["hit_id"], **place}

    def pin(note=None, search_query=None):
        r = owner.post(
            f"{base}/excerpts",
            json={
                "kind": "example",
                "ref": {
                    **ref,
                    "search": {
                        "definition": {"scope": scope(corpus), "query": search_query}
                    },
                },
                "note": note,
            },
        )
        assert r.status_code == 200, r.text
        return r.json()

    def basket():
        return owner.get(f"{base}/excerpts").json()["items"]

    def appendix():
        r = owner.post(f"{base}/method-appendix", json={"excerpts": True})
        return r.json()["markdown"]

    first = pin("引用过", search_query="want energy")
    assert first["ref"]["schema"] == 3 and first["outdated"] is False
    sql("UPDATE excerpts SET text = '旧原文', source = '旧出处'")
    assert pin(search_query="energy")["text"] == "旧原文"  # current: as it is
    age("excerpts", "ref", "{search}")
    [old] = basket()
    assert (old["outdated"], old["text"], old["note"]) == (True, "旧原文", "引用过")
    assert (
        "1. 旧版本结果 1 条，请重新检索或重算\n" in appendix()
        and "want energy" not in appendix()
    )

    again = pin(search_query="energy")
    assert again["id"] == first["id"] and again["existing"] is True
    assert again["outdated"] is False and again["note"] == "引用过"
    assert (again["text"], again["source"]) == (first["text"], first["source"])
    assert again["ref"]["search_query"] == "energy"
    assert basket() == [{k: v for k, v in again.items() if k != "existing"}]
    assert "1. 查询式：energy；" in appendix() and "范围：能源；命中 2 次" in appendix()

    # a note of one's own has nothing that was counted
    note = {"kind": "text", "ref": {}, "text": "随手记", "source": "笔记"}
    note = owner.post(f"{base}/excerpts", json=note).json()
    age("excerpts", "ref")
    states = {e["id"]: e["outdated"] for e in basket()}
    assert states == {first["id"]: True, note["id"]: False}
