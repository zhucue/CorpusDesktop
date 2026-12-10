"""P13 phase 1, slice 3 API tests (contracts/p13.md §3.2, §3.5, §3.6, §9.3):
- POST /api/corpora/{id}/documents `segmentation` & `zh_script` validation and 422 SEGMENTATION_UNSUPPORTED;
- Document.import_settings persistence and immutability across metadata/title PATCH;
- corpus_view `segmentation` summary (None, auto, whitespace, mixed);
- duplicate re-upload skip prompt (§3.5), warnings and the token length limit (§3.6);
- two 1,000-character words differing in the last character through the real parser, engine.nlp, CWB and AntConc index;
- eeb_zh_icu (§9.3): local benchmark data, so only in the acceptance run (ANTCONC_ACCEPTANCE=1), where missing CWB,
  manifest or corpus fails. Without it the public samples above run on a clean checkout (CWB tests skip without CWB)."""

import json
import os
import re
import shutil
import uuid

import pytest
from sqlalchemy import select

from engine import antconc, cwb, nlp, parsers
from tests.api.conftest import drain, upload
from tests.api.test_p13_acceptance_api import _item as acceptance_item
from tests.api.test_p13_acceptance_api import acceptance  # noqa: F401 (fixture)
from tests.api.test_p13_antconc_api import REAL, REAL_ANTCONC, REAL_PARSE, error, run_stat
from tests.engine.antconc import loader

REAL_NLP_ANNOTATE = __import__("engine.nlp", fromlist=["annotate"]).annotate
REAL_NLP_ANNOTATE_MANY = __import__("engine.nlp", fromlist=["annotate_many"]).annotate_many


def _real_zh_pipeline(monkeypatch):
    if not shutil.which("cqp"):
        if os.environ.get("ANTCONC_ACCEPTANCE") == "1":
            pytest.fail("CWB not installed: acceptance cannot run")
        pytest.skip("CWB not installed")
    for name, f in {**REAL, **REAL_ANTCONC}.items():
        monkeypatch.setattr(cwb if name in REAL else antconc, name, f)
    monkeypatch.setattr(parsers, "parse", REAL_PARSE)
    monkeypatch.setattr(nlp, "annotate", REAL_NLP_ANNOTATE)
    monkeypatch.setattr(nlp, "annotate_many", REAL_NLP_ANNOTATE_MANY)


def test_upload_segmentation_validation_and_unsupported_formats(owner, project):
    zh_c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "中文库", "language": "zh"},
    ).json()
    en_c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "英文库", "language": "en"},
    ).json()
    par_c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "平行库", "language": "zh", "parallel": True},
    ).json()
    auto_c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "自动语言库", "language": "auto"},
    ).json()

    # Invalid enum values -> 422 VALIDATION_ERROR
    error(
        upload(owner, zh_c["id"], {"a.txt": "我们 研究"}, segmentation="jieba"),
        422,
        "VALIDATION_ERROR",
    )
    error(
        upload(owner, zh_c["id"], {"a.txt": "我们 研究"}, zh_script="trad"),
        422,
        "VALIDATION_ERROR",
    )

    # Non-Chinese language -> 422 SEGMENTATION_UNSUPPORTED
    for cid, form in (
        (en_c["id"], {"segmentation": "whitespace"}),
        (en_c["id"], {"zh_script": "hant"}),
        (zh_c["id"], {"language": "en", "segmentation": "whitespace"}),
        (zh_c["id"], {"language": "ja", "segmentation": "whitespace"}),
    ):
        error(
            upload(owner, cid, {"a.txt": "hello world"}, **form),
            422,
            "SEGMENTATION_UNSUPPORTED",
            "保留原分词只用于中文的 TXT、DOCX、PDF 与表格文件",
        )

    # Unsupported formats (.conllu, .tmx, Tatoeba sentences.csv + links.csv) -> 422 SEGMENTATION_UNSUPPORTED
    error(
        upload(owner, zh_c["id"], {"tree.conllu": "1\t我\t我\tPRON\t_\t_\t0\troot\t_\t_\n"}, segmentation="whitespace"),
        422,
        "SEGMENTATION_UNSUPPORTED",
    )
    error(
        upload(owner, par_c["id"], {"pair.tmx": "hello\t你好"}, segmentation="whitespace"),
        422,
        "SEGMENTATION_UNSUPPORTED",
    )
    error(
        upload(
            owner,
            par_c["id"],
            {"sentences.csv": "1\tcmn\t你好\n2\teng\thello\n", "links.csv": "1\t2\n"},
            segmentation="whitespace",
        ),
        422,
        "SEGMENTATION_UNSUPPORTED",
    )

    # Corpus with language="auto" and upload without explicit language, but actual file is detected as English in worker
    r = upload(
        owner,
        auto_c["id"],
        {"english.txt": "Language and society shape modern communication across every community."},
        segmentation="whitespace",
    )
    assert r.status_code == 200, r.text
    jid = r.json()["id"]
    drain()
    job = owner.get(f"/api/jobs/{jid}").json()
    assert job["state"] == "failed"
    assert job["error"] == {
        "code": "SEGMENTATION_UNSUPPORTED",
        "message": "保留原分词只用于中文的 TXT、DOCX、PDF 与表格文件",
    }

    # Supported CSV table with Chinese text and segmentation="whitespace" succeeds
    csv_r = upload(
        owner,
        zh_c["id"],
        {"rows.csv": "title,text\n第一篇,我们 研究 语言\n"},
        segmentation="whitespace",
        mapping=json.dumps({"text": ["text"], "title": "title"}),
    )
    assert csv_r.status_code == 200, csv_r.text
    drain()
    zh_after = owner.get(f"/api/corpora/{zh_c['id']}").json()
    assert zh_after["segmentation"] == {"mode": "whitespace", "auto": 0, "whitespace": 1}


def test_protected_import_settings_metadata_immutability_and_corpus_summary(
    owner, project, monkeypatch
):
    from services.api.db import session
    from services.api.models import Document

    _real_zh_pipeline(monkeypatch)

    # English corpus -> segmentation summary is None
    en_c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "英文对照", "language": "en"},
    ).json()
    assert en_c["segmentation"] is None

    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "分词汇总与保护", "language": "zh"},
    ).json()
    assert c["segmentation"] is None

    # 1. Upload whitespace-segmented Traditional Chinese document
    r1 = upload(
        owner,
        c["id"],
        {"d1.txt": "環境 保護 與 電動 汽車 發展 。"},
        segmentation="whitespace",
        zh_script="hant",
        metadata=json.dumps({"genre": "report"}),
    )
    assert r1.status_code == 200, r1.text
    drain()

    c1 = owner.get(f"/api/corpora/{c['id']}").json()
    assert c1["segmentation"] == {"mode": "whitespace", "auto": 0, "whitespace": 1}
    docs = owner.get(f"/api/corpora/{c['id']}/documents").json()["items"]
    assert len(docs) == 1
    doc1_id = docs[0]["id"]

    with session() as db:
        saved = db.scalar(select(Document.import_settings).where(Document.id == uuid.UUID(doc1_id)))
    assert saved == {"segmentation": "whitespace", "zh_script": "hant", "zh_dict": "hant"}

    # 2. PATCH metadata & title (including trying to sneak segmentation into metadata) must NOT touch import_settings
    pr = owner.patch(
        f"/api/corpora/{c['id']}/documents/{doc1_id}",
        json={
            "title": "新标题",
            "metadata": {"genre": "policy", "segmentation": "auto", "zh_script": "hans"},
        },
    )
    assert pr.status_code == 200, pr.text
    drain()

    with session() as db:
        saved_after = db.scalar(select(Document.import_settings).where(Document.id == uuid.UUID(doc1_id)))
    assert saved_after == {"segmentation": "whitespace", "zh_script": "hant", "zh_dict": "hant"}
    c_after_patch = owner.get(f"/api/corpora/{c['id']}").json()
    assert c_after_patch["segmentation"] == {"mode": "whitespace", "auto": 0, "whitespace": 1}

    # 3. Upload a second document with automatic segmentation -> corpus summary becomes mixed (auto=1, whitespace=1)
    r2 = upload(owner, c["id"], {"d2.txt": "语言是文化交流的桥梁。"})
    assert r2.status_code == 200, r2.text
    drain()

    c_mixed = owner.get(f"/api/corpora/{c['id']}").json()
    assert c_mixed["segmentation"] == {"mode": "mixed", "auto": 1, "whitespace": 1}
    listed = owner.get("/api/corpora", params={"project_id": project["id"]}).json()["items"]
    by_id = {it["id"]: it for it in listed}
    assert by_id[c["id"]]["segmentation"] == {"mode": "mixed", "auto": 1, "whitespace": 1}
    assert by_id[en_c["id"]]["segmentation"] is None

    # 4. Deleting the whitespace document leaves mode="auto"
    assert owner.delete(f"/api/corpora/{c['id']}/documents/{doc1_id}").status_code == 204
    drain()
    c_auto = owner.get(f"/api/corpora/{c['id']}").json()
    assert c_auto["segmentation"] == {"mode": "auto", "auto": 1, "whitespace": 0}


def test_duplicate_reupload_message_and_unsegmented_warning(owner, project, monkeypatch):
    _real_zh_pipeline(monkeypatch)
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "去重与无空格警告", "language": "zh"},
    ).json()

    # §3.6: file without inline whitespace still imports, each non-empty line as 1 token, with job warning
    r1 = upload(
        owner,
        c["id"],
        {
            "unseg.txt": "没有空格的一整段汉字。\n第二行同样没有空格。",
            "seg.txt": "已经 用 空格 切好 的 文本 。",
        },
        segmentation="whitespace",
    )
    assert r1.status_code == 200, r1.text
    j1_id = r1.json()["id"]
    drain()
    j1 = owner.get(f"/api/jobs/{j1_id}").json()
    assert j1["state"] == "succeeded", j1
    assert j1["result"]["documents"] == 2
    assert j1["result"]["warnings"] == ["unseg.txt：未检测到空格，整段汉字按一个词计"]

    docs = {
        d["title"]: d
        for d in owner.get(f"/api/corpora/{c['id']}/documents").json()["items"]
    }
    assert docs["unseg"]["tokens"] == 2  # 2 lines, each 1 unbroken token
    assert docs["seg"]["tokens"] == 7

    # §3.5: re-uploading existing document text skips it and attaches exact guidance message
    r2 = upload(
        owner,
        c["id"],
        {"unseg_again.txt": "没有空格的一整段汉字。\n第二行同样没有空格。"},
        segmentation="auto",
    )
    assert r2.status_code == 200, r2.text
    j2_id = r2.json()["id"]
    drain()
    j2 = owner.get(f"/api/jobs/{j2_id}").json()
    assert j2["state"] == "succeeded", j2
    assert j2["result"]["documents"] == 0 and j2["result"]["skipped_duplicates"] == 1
    assert (
        j2["result"]["duplicate_message"]
        == "正文已存在，已跳过；要改分词方式，先删除该文档再上传"
    )
    assert owner.get(f"/api/corpora/{c['id']}").json()["segmentation"] == {
        "mode": "whitespace",
        "auto": 0,
        "whitespace": 2,
    }

    # Deleting the document and re-uploading with automatic segmentation succeeds with new segmentation
    assert owner.delete(f"/api/corpora/{c['id']}/documents/{docs['unseg']['id']}").status_code == 204
    drain()
    r3 = upload(
        owner,
        c["id"],
        {"unseg.txt": "没有空格的一整段汉字。\n第二行同样没有空格。"},
        segmentation="auto",
    )
    assert r3.status_code == 200, r3.text
    drain()
    docs_after = {
        d["title"]: d
        for d in owner.get(f"/api/corpora/{c['id']}/documents").json()["items"]
    }
    assert docs_after["unseg"]["tokens"] > 2
    assert owner.get(f"/api/corpora/{c['id']}").json()["segmentation"] == {
        "mode": "mixed",
        "auto": 1,
        "whitespace": 1,
    }


def test_overlong_token_fails_and_line_per_word_warning(owner, project):
    """§3.6: with segmentation=whitespace a token over 1,000 characters fails the import, naming the file, and nothing
    is written; automatic segmentation imports the same text. Words one per line and text without any word boundary
    get different warnings."""
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "超长词元", "language": "zh"},
    ).json()
    ok_long = "甲" * 999 + "乙"  # exactly 1,000 characters: allowed
    too_long = "甲" * 1001
    files = {"ok.txt": f"{ok_long} 丙 。", "long.txt": f"前言 。\n{too_long}"}
    r = upload(owner, c["id"], files, segmentation="whitespace")
    assert r.status_code == 200, r.text
    drain()
    j = owner.get(f"/api/jobs/{r.json()['id']}").json()
    assert j["state"] == "failed", j
    assert j["error"]["code"] == "TOKEN_TOO_LONG"
    assert j["error"]["message"] == "long.txt：有超过 1,000 字的词，文本可能未分词，请改用自动分词"
    assert owner.get(f"/api/corpora/{c['id']}/documents").json()["total"] == 0

    r = upload(owner, c["id"], {"long.txt": files["long.txt"]}, segmentation="auto")
    drain()
    assert owner.get(f"/api/jobs/{r.json()['id']}").json()["state"] == "succeeded"

    c2 = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "逐行分词", "language": "zh"},
    ).json()
    r = upload(
        owner,
        c2["id"],
        {
            "lines.txt": "研究\n语言\n标注\n方法",
            "flat.txt": "没有空格的一整段汉字。",
            "spaced.txt": "已经 用 空格 切好 。\n第二 行 。",
        },
        segmentation="whitespace",
    )
    drain()
    j = owner.get(f"/api/jobs/{r.json()['id']}").json()
    assert j["state"] == "succeeded", j
    assert sorted(j["result"]["warnings"]) == [
        "flat.txt：未检测到空格，整段汉字按一个词计",
        "lines.txt：词与词之间只有换行，每行按一个词、一句计",
    ]


def test_stored_long_text_is_skipped_before_the_length_check(owner, project, monkeypatch):
    """§3.5 before §3.6: a text already in the corpus is skipped as a duplicate even when keeping its spaces would
    give a token over 1,000 characters; the new document of the same batch is imported."""
    monkeypatch.setattr(parsers, "parse", REAL_PARSE)
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "重复长正文", "language": "zh"},
    ).json()
    stored = "研究" * 510
    r = upload(owner, c["id"], {"first.txt": stored})
    drain()
    assert owner.get(f"/api/jobs/{r.json()['id']}").json()["state"] == "succeeded"

    r = upload(
        owner,
        c["id"],
        {"again.txt": stored, "new.txt": "新的 两词"},
        segmentation="whitespace",
    )
    assert r.status_code == 200, r.text
    drain()
    j = owner.get(f"/api/jobs/{r.json()['id']}").json()
    assert j["state"] == "succeeded", j
    assert j["result"]["documents"] == 1
    assert j["result"]["skipped_duplicates"] == 1
    assert j["result"]["duplicates"] == ["again.txt"]
    assert j["result"]["duplicate_message"] == "正文已存在，已跳过；要改分词方式，先删除该文档再上传"
    titles = {d["title"] for d in owner.get(f"/api/corpora/{c['id']}/documents").json()["items"]}
    assert titles == {"first", "new"}

    # a new long text in the same batch still fails the whole batch
    r = upload(
        owner,
        c["id"],
        {"again.txt": stored, "long.txt": "甲" * 1001, "other.txt": "另 一篇"},
        segmentation="whitespace",
    )
    drain()
    j = owner.get(f"/api/jobs/{r.json()['id']}").json()
    assert j["state"] == "failed", j
    assert j["error"] == {"code": "TOKEN_TOO_LONG", "message": "long.txt：有超过 1,000 字的词，文本可能未分词，请改用自动分词"}
    assert owner.get(f"/api/corpora/{c['id']}/documents").json()["total"] == 2


def test_two_long_words_differing_in_the_last_character(owner, project, monkeypatch):
    """Two 1,000-character words that differ only in the last character stay two words in both the platform and the
    AntConc index (the length limit keeps them under the CWB attribute limit)."""
    _real_zh_pipeline(monkeypatch)
    a, b = "甲" * 999 + "乙", "甲" * 999 + "丙"
    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "长词", "language": "zh"},
    ).json()
    r = upload(owner, c["id"], {"long.txt": f"{a} {b} {a} 。"}, segmentation="whitespace")
    assert r.status_code == 200, r.text
    drain()
    assert owner.get(f"/api/jobs/{r.json()['id']}").json()["state"] == "succeeded"
    view = owner.get(f"/api/corpora/{c['id']}").json()
    assert view["status"] == "ready" and view["antconc_index"]["state"] == "ready", view
    scope = {"corpus_id": c["id"]}
    platform = run_stat(
        owner, "frequency", {"scope": scope, "profile": "platform", "unit": "word", "dispersion": False}
    )
    words = {r["key"]: r["values"]["freq"] for r in platform["rows"]}
    assert (words.get(a), words.get(b)) == (2, 1), sorted((len(k), v) for k, v in words.items())
    ac = run_stat(owner, "frequency", {"scope": scope, "profile": "antconc"})
    assert {r["key"]: r["values"]["freq"] for r in ac["rows"]} == {a: 2, b: 1}
    hits = owner.post(
        "/api/search", json={"profile": "antconc", "scope": scope, "query": b}
    )
    assert hits.status_code == 200, hits.text
    assert hits.json()["counts"]["hits"] == 1


@pytest.mark.usefixtures("acceptance")
def test_real_eeb_zh_icu_segmented_upload_two_layers_and_pos_search(
    owner, project, monkeypatch
):
    """§9.3 end-to-end API upload of eeb_zh_icu with segmentation='whitespace' & zh_script='hant':
    platform token count == whitespace-delimited strings, AntConc word count == 32,938 / 2,869 types,
    and traditional jieba dictionary POS tags are searchable on the platform index."""
    if not loader.manifest()["items"]:
        pytest.fail("AntConc manifest is empty or missing: acceptance cannot run")
    acceptance_item("eeb.t1.size")  # fails without the corpus or its expected values
    _real_zh_pipeline(monkeypatch)
    files = loader.corpus_files("eeb_zh_icu")
    expected_ws_tokens = sum(len(re.findall(r"\S+", loader.read_text(p))) for p in files)

    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "eeb_zh_icu", "language": "zh"},
    ).json()
    r = owner.post(
        f"/api/corpora/{c['id']}/documents",
        files=[("files", (p.name, p.read_bytes(), "text/plain")) for p in files],
        data={"language": "zh", "segmentation": "whitespace", "zh_script": "hant"},
    )
    assert r.status_code == 200, r.text
    import_jid = r.json()["id"]
    drain()

    import_job = owner.get(f"/api/jobs/{import_jid}").json()
    assert import_job["state"] == "succeeded", import_job
    assert "warnings" not in import_job["result"]

    c_ready = owner.get(f"/api/corpora/{c['id']}").json()
    assert c_ready["status"] == "ready" and c_ready["antconc_index"]["state"] == "ready"
    assert c_ready["stats"]["documents"] == 50
    assert c_ready["stats"]["tokens"] == expected_ws_tokens
    assert c_ready["segmentation"] == {"mode": "whitespace", "auto": 0, "whitespace": 50}
    assert c_ready["antconc_index"]["version"]

    freq = run_stat(owner, "frequency", {"scope": {"corpus_id": c["id"]}, "profile": "antconc"})
    assert freq["totals"]["tokens"] == 32938
    assert freq["totals"]["types"] == 2869

    # Traditional word tagged via traditional jieba dictionary is searchable by POS on platform profile
    sr = owner.post(
        "/api/search",
        json={"profile": "platform", "scope": {"corpus_id": c["id"]}, "query": "環境/n"},
    )
    assert sr.status_code == 200, sr.text
    assert sr.json()["counts"]["hits"] > 0
