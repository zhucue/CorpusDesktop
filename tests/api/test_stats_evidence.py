"""P2 api: statistics jobs, evidence, agent tokens, temporary-filter scope."""

import csv
import io
import json
from datetime import UTC, datetime, timedelta

import pytest
from docx import Document as DocxDocument
from fastapi.testclient import TestClient

from tests.api.conftest import drain, upload
from tests.api.stat_inputs import stat_body

TEXT_A = "Language is a system.\nThe language of science."
TEXT_B = "Grammar rules apply.\nA language again."


@pytest.fixture
def corpus(owner, project):
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "作文", "language": "en"},
    ).json()
    meta = [{"year": 2001, "genre": "news"}, {"year": 2010, "genre": "fiction"}]
    upload(owner, c["id"], {"a.txt": TEXT_A}, metadata=json.dumps(meta[0]))
    upload(owner, c["id"], {"b.txt": TEXT_B}, metadata=json.dumps(meta[1]))
    drain()
    return c


def run_stat(client, method, body):
    r = client.post(f"/api/stats/{method}", json=stat_body(method, body))
    assert r.status_code == 200, r.text
    job = r.json()
    assert job["kind"] == "stats" and job["state"] == "queued"
    drain()
    job = client.get(f"/api/jobs/{job['id']}").json()
    assert job["state"] == "succeeded", job
    return job["result"]["stat_id"]


def test_stats_job_lifecycle(owner, project, corpus, member):
    """14 words (8 in TEXT_A, 6 in TEXT_B) of 11 types: language 3 times and a twice, in both texts."""
    scope = {"corpus_id": corpus["id"]}
    stat_id = run_stat(owner, "frequency", {"scope": scope, "min_range": 2})
    stat = owner.get(f"/api/stats/{stat_id}").json()
    assert stat["method"] == "frequency" and stat["project_id"] == project["id"]
    assert stat["scope"] == {
        "corpus_id": corpus["id"],
        "subcorpus_id": None,
        "name": "作文",
    }
    assert stat["params"]["min_range"] == 2 and stat["params"]["unit"] == "word"
    assert (stat["totals"]["tokens"], stat["totals"]["types"]) == (14, 11)
    assert stat["row_count"] == 2 and stat["index_version"]
    rows = [(r["key"], r["values"]["freq"], r["search"]["query"]) for r in stat["rows"]]
    assert rows == [("language", 3, "language"), ("a", 2, "a")]
    assert stat["rows"][0]["search"]["scope"] == scope

    listed = owner.get(f"/api/projects/{project['id']}/stats").json()
    assert listed["total"] == 1 and "rows" not in listed["items"][0]

    viewer = member("viewer")
    assert viewer.get(f"/api/stats/{stat_id}").status_code == 200
    job = viewer.post(f"/api/stats/{stat_id}/export", json={"format": "csv"}).json()
    assert job["kind"] == "export" and job["project_id"] == project["id"]
    drain()
    r = viewer.get(f"/api/jobs/{job['id']}/download")
    assert r.status_code == 200, r.text
    rows = list(csv.reader(io.StringIO(r.content.decode("utf-8-sig"))))
    # parameters, scope and number of words above the table
    assert rows[0] == [
        "统计：频次（单位 词形；最低频次 1；最低文档数 2；区分大小写：否）"
    ]
    assert rows[1] == ["范围：作文，2 篇，14 词（不含标点和数字），11 种，TTR 78.57%"]
    assert rows[2][0].startswith("索引版本：")
    head = rows.index(["名次", "词", "频次", "文档数", "每百万", "NormRange"])
    assert rows[head + 1 :] == [
        ["1", "language", "3", "2", "214285.714", "1.000"],
        ["2", "a", "2", "2", "142857.143", "1.000"],
    ]
    assert job["summary"].startswith("频次")
    assert (
        viewer.get(f"/api/jobs/{job['id']}")
        .json()["result"]["filename"]
        .startswith("统计-频次-")
    )
    assert viewer.delete(f"/api/stats/{stat_id}").status_code == 403

    assert owner.delete(f"/api/stats/{stat_id}").status_code == 204
    assert owner.get(f"/api/stats/{stat_id}").status_code == 404


def test_keywords_of_a_subcorpus_and_validation(owner, project, corpus):
    scope = {"corpus_id": corpus["id"]}
    sub = owner.post(
        f"/api/projects/{project['id']}/subcorpora",
        json={"name": "新闻", "corpus_id": corpus["id"], "filter": {"genre": "news"}},
    ).json()
    stat_id = run_stat(
        owner,
        "keywords",
        {"target": {"subcorpus_id": sub["id"]}, "reference": scope, "threshold": "all"},
    )
    stat = owner.get(f"/api/stats/{stat_id}").json()
    assert (stat["totals"]["target_tokens"], stat["totals"]["ref_tokens"]) == (8, 14)
    assert stat["scope"]["name"] == "新闻"
    assert stat["params"]["reference"]["name"] == "作文"
    assert stat["rows"][0]["search"]["scope"] == {"subcorpus_id": sub["id"]}

    bad = [
        ("frequency", {"scope": scope, "pos": "zz"}, "VALIDATION_ERROR"),
        ("collocations", {"scope": scope, "node": "a $"}, "QUERY_INVALID"),
        (
            "distribution",
            {"scope": scope, "query": "language", "field": "nope"},
            "INVALID_FIELD",
        ),
        ("ngrams", {"scope": scope, "n": 2, "pos_pattern": ["v"]}, "VALIDATION_ERROR"),
        ("keywords", {"target": scope, "reference": scope}, "VALIDATION_ERROR"),
        (
            "collocations",
            {"scope": scope, "node": "x", "measures": ["dice"]},
            "VALIDATION_ERROR",
        ),
    ]
    for method, body, code in bad:
        r = owner.post(f"/api/stats/{method}", json=stat_body(method, body))
        assert r.status_code == 422 and r.json()["error"]["code"] == code, (
            method,
            r.text,
        )


def test_distribution_rows_use_temporary_filter(owner, project, corpus):
    sub = owner.post(
        f"/api/projects/{project['id']}/subcorpora",
        json={
            "name": "新闻",
            "corpus_id": corpus["id"],
            "filter": {"genre": ["news", "fiction"]},
        },
    ).json()
    stat_id = run_stat(
        owner,
        "distribution",
        {"scope": {"subcorpus_id": sub["id"]}, "query": "language", "field": "year"},
    )
    rows = owner.get(f"/api/stats/{stat_id}").json()["rows"]
    got = [(r["key"], r["values"]["hits"], r["values"]["tokens"]) for r in rows]
    assert got == [("2001", 2, 8), ("2010", 1, 6)]
    assert "bin_value" not in rows[0]
    assert rows[0]["search"]["scope"] == {
        "corpus_id": corpus["id"],
        "filter": {"genre": ["news", "fiction"], "year": 2001},
    }
    # the row's scope is accepted by search as a temporary filter
    r = owner.post(
        "/api/search",
        json={"scope": rows[0]["search"]["scope"], "query": rows[0]["search"]["query"]},
    )
    assert r.status_code == 200, r.text
    assert r.json()["counts"]["hits"] == 2


def test_search_temporary_filter_scope(owner, project, corpus):
    r = owner.post(
        "/api/search",
        json={
            "scope": {"corpus_id": corpus["id"], "filter": {"year": {"gte": 2005}}},
            "query": "language",
        },
    )
    assert r.status_code == 200, r.text
    metadata = [h["metadata"] for h in r.json()["items"]]
    assert metadata and all(m["year"] >= 2005 for m in metadata)
    r = owner.post(
        "/api/search",
        json={
            "scope": {"corpus_id": corpus["id"], "filter": {"nope": 1}},
            "query": "x",
        },
    )
    assert r.status_code == 422 and r.json()["error"]["code"] == "INVALID_FILTER"
    sub = owner.post(
        f"/api/projects/{project['id']}/subcorpora",
        json={"name": "s", "corpus_id": corpus["id"], "filter": {"year": 2001}},
    ).json()
    r = owner.post(
        "/api/search",
        json={
            "scope": {"subcorpus_id": sub["id"], "filter": {"year": 2001}},
            "query": "x",
        },
    )
    assert r.status_code == 422


def test_evidence_crud_and_export(owner, project, corpus, member, make_user):
    query = {"scope": {"corpus_id": corpus["id"]}, "query": "language"}
    hit = owner.post("/api/search", json={**query, "sort": "position"}).json()
    h = hit["items"][0]
    body = {
        "kind": "example",
        "ref": {
            "search": {"definition": query},
            "hit_id": h["hit_id"],
            "document_id": h["document_id"],
            "start_cp": h["start_cp"],
            "end_cp": h["end_cp"],
        },
        "note": "定义句",
    }
    r = owner.post(f"/api/projects/{project['id']}/excerpts", json=body)
    assert r.status_code == 200, r.text
    ev = r.json()
    assert ev["ref"]["hit_id"] == h["hit_id"] and ev["created_by"] == owner.user_id
    # a pinned hit is stored as its own sentence with the match marked, not the client's KWIC text
    assert ev["text"] == "**Language** is a system."
    assert ev["source"] == "a · 句 1 · 作文"
    assert ev["content"]["sentence"] == "Language is a system."
    assert ev["content"]["match"] == [0, 8] and ev["content"]["sentence_index"] == 0
    assert ev["content"]["aligned"] == [] and ev["content"]["document_title"] == "a"
    annotator = member("annotator")
    own = annotator.post(
        f"/api/projects/{project['id']}/excerpts",
        json={"kind": "text", "text": "随手记", "source": "笔记"},
    ).json()
    viewer = member("viewer")
    assert (
        viewer.post(f"/api/projects/{project['id']}/excerpts", json=body).status_code
        == 403
    )
    bad = {
        "kind": "table",
        "title": "无效",
        "stat_id": "00000000-0000-0000-0000-000000000000",
        "row_key": "language",
    }
    assert (
        owner.post(f"/api/projects/{project['id']}/excerpts", json=bad).status_code
        == 404
    )
    assert (
        make_user("x@example.edu")
        .get(f"/api/projects/{project['id']}/excerpts")
        .status_code
        == 404
    )

    listed = viewer.get(f"/api/projects/{project['id']}/excerpts").json()
    assert listed["total"] == 2 and listed["items"][0]["id"] == own["id"]
    assert viewer.delete(f"/api/excerpts/{ev['id']}").status_code == 403
    assert annotator.delete(f"/api/excerpts/{own['id']}").status_code == 204

    for fmt in ("docx", "xlsx", "csv"):
        job = viewer.post(
            f"/api/projects/{project['id']}/excerpts/export", json={"format": fmt}
        ).json()
        drain()
        r = viewer.get(f"/api/jobs/{job['id']}/download")
        assert r.status_code == 200, r.text
        if fmt == "docx":
            doc = DocxDocument(io.BytesIO(r.content))
            text = [p.text for p in doc.paragraphs]
            assert text[0] == "摘录" and text[1].startswith(project["name"] + " · ")
            assert text[2:4] == [
                "（1）Language is a system.（a，句 1；作文）",
                "备注：定义句",
            ]
            assert "方法附录" in text
            assert any(
                "查询式：language；匹配方式：整词；区分大小写：否；不跨句、不跨标点：否；简繁通查：否；范围：作文"
                in t
                for t in text
            )
            assert [r.text for r in doc.paragraphs[2].runs if r.bold] == ["Language"]
            assert doc.styles["Normal"].font.name == "Times New Roman"
            from docx.oxml.ns import qn

            assert (
                doc.styles["Normal"].element.rPr.rFonts.get(qn("w:eastAsia")) == "宋体"
            )
        if fmt == "csv":
            rows = list(csv.reader(io.StringIO(r.content.decode("utf-8-sig"))))
            assert rows == [
                [
                    "例句",
                    "命中",
                    "译文",
                    "语料",
                    "文档",
                    "句号",
                    "查询式",
                    "检索条件",
                    "备注",
                ],
                [
                    "Language is a system.",
                    "Language",
                    "",
                    "作文",
                    "a",
                    "1",
                    "language",
                    "匹配方式：整词；区分大小写：否；不跨句、不跨标点：否；简繁通查：否；范围：作文",
                    "定义句",
                ],
            ]


def bearer_client(token):
    from services.api.main import app

    return TestClient(
        app, headers={"Authorization": f"Bearer {token}"}
    )  # no Origin, no cookie


def test_agent_token(owner, project, corpus, make_user):
    other = owner.post("/api/projects", json={"name": "另一个"}).json()
    r = owner.post("/api/auth/agent-token", json={"project_id": project["id"]})
    assert r.status_code == 200, r.text
    token = r.json()["token"]
    expires = datetime.fromisoformat(r.json()["expires_at"])
    assert timedelta(minutes=29) < expires - datetime.now(UTC) <= timedelta(minutes=30)

    agent = bearer_client(token)
    assert agent.get("/api/auth/me").json()["id"] == owner.user_id
    assert [p["id"] for p in agent.get("/api/projects").json()["items"]] == [
        project["id"]
    ]
    assert agent.get(f"/api/projects/{project['id']}").status_code == 200
    assert agent.get(f"/api/projects/{other['id']}").status_code == 403
    assert agent.get(f"/api/projects/{other['id']}/excerpts").status_code == 403
    assert agent.post("/api/projects", json={"name": "x"}).status_code == 403
    assert (
        agent.post(
            "/api/auth/agent-token", json={"project_id": project["id"]}
        ).status_code
        == 403
    )

    # writes without Origin work with a bearer token; cookie requests still need Origin
    r = agent.post(
        f"/api/projects/{project['id']}/excerpts",
        json={"kind": "text", "text": "agent 记录", "source": "助手"},
    )
    assert r.status_code == 200, r.text
    job = agent.post(
        "/api/stats/frequency", json={"scope": {"corpus_id": corpus["id"]}}
    ).json()
    assert agent.get(f"/api/jobs/{job['id']}").status_code == 200
    other_corpus = owner.post(
        f"/api/projects/{other['id']}/corpora", json={"name": "c", "language": "en"}
    ).json()
    assert agent.get(f"/api/corpora/{other_corpus['id']}").status_code == 403
    other_job = upload(owner, other_corpus["id"], {"x.txt": "hello"}).json()
    assert agent.get(f"/api/jobs/{other_job['id']}").status_code == 403

    assert bearer_client("nope").get("/api/auth/me").status_code == 401
    from sqlalchemy import update

    from services.api.db import transaction
    from services.api.models import AgentToken

    with transaction() as db:
        db.execute(
            update(AgentToken).values(
                expires_at=datetime.now(UTC) - timedelta(seconds=1)
            )
        )
    assert agent.get("/api/auth/me").status_code == 401

    outsider = make_user("x@example.edu")
    assert (
        outsider.post(
            "/api/auth/agent-token", json={"project_id": project["id"]}
        ).status_code
        == 404
    )


def test_pos_validated_against_corpus_tagset(owner, corpus, monkeypatch):
    from engine import cwb
    from services.api.storage import corpus_key

    scope = {"corpus_id": corpus["id"]}
    tagsets = {}
    monkeypatch.setattr(cwb, "tagset", lambda d, key: tagsets.get(key, "upos"))

    def code(path, body):
        r = owner.post(path, json=body)
        return r.json()["error"]["code"] if r.status_code == 422 else r.status_code

    assert (
        code("/api/stats/frequency", {"scope": scope, "pos": "nr"})
        == "VALIDATION_ERROR"
    )
    assert code("/api/search", {"scope": scope, "query": "语言/nr"}) == "QUERY_INVALID"
    tagsets[corpus_key(corpus["id"])] = "jieba"
    for pos in ("nr", "n", "NOUN", "uj"):
        assert code("/api/stats/frequency", {"scope": scope, "pos": pos}) == 200
    pattern = {"scope": scope, "n": 2, "pos_pattern": ["v", "DET"]}
    assert code("/api/stats/ngrams", pattern) == "VALIDATION_ERROR"
    assert code("/api/search", {"scope": scope, "query": "语言/nr"}) == 200
    assert code("/api/search", {"scope": scope, "query": "语言/zz"}) == "QUERY_INVALID"


def test_agent_token_cannot_delete_or_change_corpora(owner, project, corpus):
    """Deletions, uploads and reindexing stay with the signed-in user (contracts/p2.md §九)."""
    pid, cid = project["id"], corpus["id"]
    token = owner.post("/api/auth/agent-token", json={"project_id": pid}).json()
    agent = bearer_client(token["token"])
    doc = owner.get(f"/api/corpora/{cid}/documents").json()["items"][0]
    sub = owner.post(
        f"/api/projects/{pid}/subcorpora",
        json={
            "name": "新闻",
            "corpus_id": cid,
            "filter": {"year": {"gte": 2000, "lte": 2005}},
        },
    ).json()
    saved = owner.post(
        f"/api/projects/{pid}/queries",
        json={
            "name": "q",
            "definition": {"query": "language", "scope": {"corpus_id": cid}},
        },
    ).json()
    stat_id = run_stat(owner, "frequency", {"scope": {"corpus_id": cid}})
    evidence = {"kind": "text", "text": "记录", "source": "笔记"}
    ev = owner.post(f"/api/projects/{pid}/excerpts", json=evidence).json()
    own_ev = agent.post(f"/api/projects/{pid}/excerpts", json=evidence).json()

    denied = {
        "corpus": agent.delete(f"/api/corpora/{cid}"),
        "document": agent.delete(f"/api/corpora/{cid}/documents/{doc['id']}"),
        "upload": upload(agent, cid, {"c.txt": "More language."}),
        "reindex": agent.post(f"/api/corpora/{cid}/reindex"),
        "subcorpus": agent.delete(f"/api/subcorpora/{sub['id']}"),
        "query": agent.delete(f"/api/queries/{saved['id']}"),
        "stat": agent.delete(f"/api/stats/{stat_id}"),
        "evidence": agent.delete(f"/api/excerpts/{ev['id']}"),
        "own evidence": agent.delete(f"/api/excerpts/{own_ev['id']}"),
    }
    assert {k: r.status_code for k, r in denied.items()} == dict.fromkeys(denied, 403)
    assert owner.get(f"/api/corpora/{cid}").json()["status"] == "ready"

    for path in (
        f"/api/excerpts/{ev['id']}",
        f"/api/stats/{stat_id}",
        f"/api/queries/{saved['id']}",
        f"/api/subcorpora/{sub['id']}",
        f"/api/corpora/{cid}/documents/{doc['id']}",
    ):
        assert owner.delete(path).status_code == 204, path
    # the document deletion queued an index build (contracts/p9.md §八)
    assert owner.get(f"/api/corpora/{cid}").json()["index_pending"] is True
    assert owner.delete(f"/api/corpora/{cid}").status_code == 204


def test_job_creator_manages_own_job(owner, project, corpus, member):
    """Any member may cancel / retry the jobs they started; owner / editor manage all."""
    annotator, other, editor = (
        member("annotator"),
        member("viewer"),
        member("editor"),
    )
    body = {"scope": {"corpus_id": corpus["id"]}, "unit": "word"}
    job = annotator.post("/api/stats/frequency", json=body).json()
    assert job["owner_id"] == annotator.user_id
    assert job["owner_email"] == "annotator@example.edu"
    assert job["summary"] == "频次 · 作文"
    assert other.post(f"/api/jobs/{job['id']}/cancel").status_code == 403
    r = annotator.post(f"/api/jobs/{job['id']}/cancel")
    assert r.status_code == 200 and r.json()["state"] == "cancelled"
    retry = annotator.post(f"/api/jobs/{job['id']}/retry")
    assert retry.status_code == 200 and retry.json()["owner_id"] == annotator.user_id
    assert other.post(f"/api/jobs/{retry.json()['id']}/cancel").status_code == 403
    r = editor.post(f"/api/jobs/{retry.json()['id']}/cancel")
    assert r.status_code == 200 and r.json()["state"] == "cancelled"

    listed = owner.get(f"/api/projects/{project['id']}/jobs").json()["items"]
    stats_jobs = [j for j in listed if j["kind"] == "stats"]
    assert {j["owner_email"] for j in stats_jobs} == {"annotator@example.edu"}
    imports = [j for j in listed if j["kind"] == "import"]
    assert {j["summary"] for j in imports} == {"作文：a.txt", "作文：b.txt"}
    sub = owner.post(
        f"/api/projects/{project['id']}/subcorpora",
        json={"name": "新闻", "corpus_id": corpus["id"], "filter": {"genre": "news"}},
    ).json()
    stat_id = run_stat(
        owner,
        "keywords",
        {"target": body["scope"], "reference": {"subcorpus_id": sub["id"]}},
    )
    export = owner.post(f"/api/stats/{stat_id}/export", json={"format": "csv"}).json()
    assert export["summary"] == "关键词 · 作文 · CSV"


def test_evidence_same_hit_is_not_added_twice(owner, project, corpus):
    """Manual pin and the assistant's evidence.add of the same hit share one basket item."""
    h = owner.post(
        "/api/search", json={"scope": {"corpus_id": corpus["id"]}, "query": "language"}
    ).json()["items"][0]
    url = f"/api/projects/{project['id']}/excerpts"
    manual = owner.post(
        url,
        json={
            "kind": "example",
            "ref": {
                "hit_id": h["hit_id"],
                "document_id": h["document_id"],
                "start_cp": h["start_cp"],
                "end_cp": h["end_cp"],
            },
        },
    ).json()
    assert manual["existing"] is False
    by_hit_id = owner.post(
        url,
        json={"kind": "example", "ref": {"hit_id": h["hit_id"]}},
    ).json()
    by_offsets = owner.post(
        url,
        json={
            "kind": "example",
            "ref": {
                "document_id": h["document_id"],
                "start_cp": h["start_cp"],
                "end_cp": h["end_cp"],
            },
        },
    ).json()
    assert by_hit_id["id"] == by_offsets["id"] == manual["id"]
    assert by_hit_id["existing"] is True and by_offsets["existing"] is True
    other = owner.post(
        url,
        json={
            "kind": "example",
            "ref": {
                "document_id": h["document_id"],
                "start_cp": h["start_cp"] + 1,
                "end_cp": h["end_cp"],
            },
        },
    ).json()
    assert other["id"] != manual["id"] and other["ref"]["hit_id"]
    assert owner.get(url).json()["total"] == 2


def test_evidence_lookup_by_hit_and_stat_row(owner, project, corpus, member, make_user):
    """Pin state for items beyond the loaded basket pages: lookup by hit (hit_id or document + offsets) and stat
    row, within this project only; members read, non-members get 404."""
    import uuid

    from services.api.db import transaction
    from services.api.models import Excerpt

    hits = owner.post(
        "/api/search", json={"scope": {"corpus_id": corpus["id"]}, "query": "language"}
    ).json()["items"]
    a, b = hits[0], hits[1]
    url = f"/api/projects/{project['id']}/excerpts"
    pinned = owner.post(
        url,
        json={"kind": "example", "ref": {"hit_id": a["hit_id"]}},
    ).json()
    pid, uid = uuid.UUID(project["id"]), uuid.UUID(owner.user_id)
    stat_id = run_stat(owner, "frequency", {"scope": {"corpus_id": corpus["id"]}})
    with transaction() as db:
        # an older hit item stored without hit_id still matches by document + offsets
        old = Excerpt(
            project_id=pid,
            kind="example",
            ref={
                "document_id": b["document_id"],
                "start_cp": b["start_cp"],
                "end_cp": b["end_cp"],
            },
            text="y",
            source="s",
            created_by=uid,
        )
        db.add(old)
        db.flush()
        old_id = str(old.id)
    row = owner.post(
        url,
        json={
            "kind": "table",
            "title": "统计",
            "stat_id": stat_id,
            "row_key": "language",
        },
    ).json()
    assert row["ref"]["search"]["query"] == "language"
    body = {
        "hit_ids": [a["hit_id"], b["hit_id"], "not-a-hit"],
        "stat_rows": [
            {"stat_id": stat_id, "row_key": "language"},
            {"stat_id": stat_id, "row_key": "grammar"},
        ],
    }
    r = owner.post(f"{url}/lookup", json=body)
    assert r.status_code == 200, r.text
    assert sorted(x["id"] for x in r.json()["items"]) == sorted(
        [pinned["id"], old_id, row["id"]]
    )
    assert owner.post(f"{url}/lookup", json={}).json() == {"items": []}

    # viewers read the basket; another project's lookup does not see these items; strangers get 404
    assert len(member("viewer").post(f"{url}/lookup", json=body).json()["items"]) == 3
    other = owner.post("/api/projects", json={"name": "另一个"}).json()
    r = owner.post(f"/api/projects/{other['id']}/excerpts/lookup", json=body)
    assert r.status_code == 200 and r.json()["items"] == []
    stranger = make_user("stranger@example.edu")
    assert stranger.post(f"{url}/lookup", json=body).status_code == 404
    assert owner.post(f"{url}/lookup", json={"hit_ids": ["x" * 201]}).status_code == 422


def test_stat_view_returns_created_by_in_list_and_detail(
    owner, project, corpus, member
):
    scope = {"corpus_id": corpus["id"]}
    viewer = member("viewer")
    owner_id = owner.get("/api/auth/me").json()["id"]
    viewer_id = viewer.get("/api/auth/me").json()["id"]

    owner_stat_id = run_stat(owner, "text_metrics", {"scope": scope})
    viewer_stat_id = run_stat(viewer, "frequency", {"scope": scope})

    owner_detail = viewer.get(f"/api/stats/{owner_stat_id}").json()
    viewer_detail = viewer.get(f"/api/stats/{viewer_stat_id}").json()
    viewer_paged = viewer.get(
        f"/api/stats/{viewer_stat_id}?page=1&page_size=100"
    ).json()
    assert owner_detail["created_by"] == owner_id
    assert viewer_detail["created_by"] == viewer_id
    assert viewer_paged["created_by"] == viewer_id

    listed = viewer.get(f"/api/projects/{project['id']}/stats").json()
    by_id = {item["id"]: item for item in listed["items"]}
    assert by_id[owner_stat_id]["created_by"] == owner_id
    assert by_id[viewer_stat_id]["created_by"] == viewer_id
