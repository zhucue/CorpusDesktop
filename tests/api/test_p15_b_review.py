"""P15-B review: scope names, report labels and import checks."""

import json

from tests.api.test_line_import_api import PAIR, TXT, check
from tests.api.test_p10_import_api import _corpus, _docs, _send
from tests.api.test_p15_stats_api import exported
from tests.api.test_stats_p10_api import en, real, run_stat  # noqa: F401


def appendix(client, project, **body):
    result = client.post(f"/api/projects/{project['id']}/method-appendix", json=body)
    assert result.status_code == 200, result.text
    return result.json()["markdown"]


def pair(corpus, labels):
    return [
        {"label": label, "scope": {"corpus_id": corpus["id"]}, "query": query}
        for label, query in zip(labels, ("decisions", "take"))
    ]


def test_b98_all_scopes_and_row_source(owner, project, en):  # noqa: F811
    url = f"/api/projects/{project['id']}"
    items = []
    for name, genre in [("早期", "news"), ("晚期", "fiction")]:
        sub = owner.post(
            url + "/subcorpora",
            json={
                "name": name + "样本",
                "corpus_id": en["id"],
                "filter": {"genre": genre},
            },
        ).json()
        items.append(
            {"label": name, "query": "decisions", "scope": {"subcorpus_id": sub["id"]}}
        )
    stat = run_stat(owner, "compare", {"items": items})
    pin = owner.post(
        url + "/evidence",
        json={
            "kind": "stat_row",
            "text": "晚期",
            "source": "对比 · 早期样本",
            "ref": {"stat_id": stat["id"], "row_key": stat["rows"][1]["key"]},
        },
    ).json()
    md = appendix(owner, project, evidence=True)
    assert "子库「早期样本」" in md and "子库「晚期样本」" in md
    assert pin["source"] == "对比 · 晚期样本"
    assert "早期样本" in stat["summary"] and "晚期样本" in stat["summary"]
    assert (
        "早期样本" in exported(owner, stat)[1][0]
        and "晚期样本" in exported(owner, stat)[1][0]
    )
    assert "英文 / 早期样本、英文 / 晚期样本" in md
    default = run_stat(owner, "compare", {"items": pair(en, ("A", "B"))})
    assert all(q in default["summary"] for q in ("decisions", "take"))


def test_b109_total_documents(owner, project, en):  # noqa: F811
    stat = run_stat(owner, "compare", {"items": pair(en, ("A", "B"))})
    assert (
        next(c["label"] for c in stat["columns"] if c["key"] == "documents") == "总篇数"
    )
    assert any("总篇数" in row for row in exported(owner, stat))
    assert "总篇数" in appendix(owner, project, stat_ids=[stat["id"]])


def test_b107_window_and_query(owner, project, en):  # noqa: F811
    for cross, expected in [(True, "不跨句、不跨标点"), (False, "允许跨句、跨标点")]:
        stat = run_stat(
            owner,
            "collocations",
            {"scope": {"corpus_id": en["id"]}, "query": "decisions", "no_cross": cross},
        )
        for text in [
            exported(owner, stat)[0][0],
            appendix(owner, project, stat_ids=[stat["id"]]),
        ]:
            assert "窗口：文档内跨句" in text and "检索：" + expected in text


def test_b110_ratio_names(owner, project, en):  # noqa: F811
    stat = run_stat(owner, "compare", {"items": pair(en, ("决定", "采取"))})
    md = appendix(owner, project, stat_ids=[stat["id"]])
    assert "频率比 = 决定的每百万词 ÷ 采取的每百万词，采取为 0 时不计算" in md


def test_b112_block_mismatched_script(owner, project):
    invalid = {**PAIR, "target": {"file": 1, "language": "en"}}
    result = check(owner, TXT, invalid).json()
    assert (
        result["problems"] and result["problems"][0]["code"] == "LANGUAGE_UNSUPPORTED"
    )
    assert "请确认语言" in result["problems"][0]["message"]
    mixed = {**TXT, "lines-zh.txt": b"UK " + TXT["lines-zh.txt"]}
    assert (
        check(owner, mixed, invalid).json()["problems"][0]["code"]
        == "LANGUAGE_UNSUPPORTED"
    )
    corpus = _corpus(owner, project)
    job = _send(owner, corpus, TXT, pairs=json.dumps([invalid]))
    assert job["state"] == "failed" and job["error"]["code"] == "PAIR_INVALID"
    assert _docs(owner, corpus) == []
    assert not check(owner, TXT, PAIR).json()["problems"]
    assert not check(
        owner,
        {"a.txt": b"Bonjour", "b.txt": b"Hi"},
        {
            "source": {"file": 0, "language": "fr"},
            "target": {"file": 1, "language": "en"},
        },
    ).json()["problems"]


def test_b113_document_order(owner, project):
    corpus = _corpus(owner, project, language="en")
    names = ["ch10_en", "ch2_zh", "ch10_zh", "ch2_en", "ch3_en", "ch3_zh"]
    for batch in [names, ["ch1_en"]]:
        job = _send(
            owner, corpus, {n + ".txt": ("example " + n).encode() for n in batch}
        )
        assert job["state"] == "succeeded", job
    path = f"/api/corpora/{corpus['id']}/documents"

    def titles(page):
        docs = owner.get(path, params={"page_size": 4, "page": page}).json()["items"]
        return [d["title"].removesuffix(".txt") for d in docs]

    assert titles(1) + titles(2) == [
        "ch2_en",
        "ch2_zh",
        "ch3_en",
        "ch3_zh",
        "ch10_en",
        "ch10_zh",
        "ch1_en",
    ]


def test_b116_sentence_examples_without_recount(owner, project, en, monkeypatch):  # noqa: F811
    from services.worker.reading import Reader

    recounts = []
    monkeypatch.setattr(Reader, "hits", lambda self, plan: recounts.append(plan) or [])
    for method, lemmas in [
        ("sketch_diff", {"lemma_a": "make", "lemma_b": "take"}),
        ("word_sketch", {"lemma": "make"}),
    ]:
        stat = run_stat(
            owner, method, {"scope": {"corpus_id": en["id"]}, "min_freq": 1, **lemmas}
        )
        assert not recounts
        assert stat["totals"]["examples"] == "sentence"
        assert "按同句查找，可能多于表中次数" in appendix(
            owner, project, stat_ids=[stat["id"]]
        )
        assert stat["rows"]
        if method == "sketch_diff":
            for row in stat["rows"]:
                for key, freq in [("search", "freq_a"), ("search_b", "freq_b")]:
                    if row["values"][freq]:
                        assert row[key]["query"]
                    else:
                        assert row[key] is None
