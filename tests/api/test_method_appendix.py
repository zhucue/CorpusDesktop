"""P8 method appendix (contracts/p8.md §六): statistics result + sampling layer → appendix and DOCX."""

import io
import uuid
import zipfile
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from docx import Document as DocxDocument
from docx.oxml.ns import qn
from fastapi.testclient import TestClient

from engine import version
from tests.api.conftest import drain, upload

TEXT = "Language is a system.\nThe language of science."
CONDITIONS = (
    "匹配方式：整词；区分大小写：否；不跨句、不跨标点：否；简繁通查：否；范围：作文"
)


@pytest.fixture
def corpus(owner, project):
    from services.api.db import transaction
    from services.api.models import Corpus

    c = owner.post(
        f"/api/projects/{project['id']}/corpora",
        json={"name": "作文", "language": "en"},
    ).json()
    upload(owner, c["id"], {"a.txt": TEXT})
    drain()
    with transaction() as db:
        row = db.get(Corpus, uuid.UUID(c["id"]))
        row.meta = {  # keeps indexed_at from the index build
            **(row.meta or {}),
            "license": "CC BY 4.0",
            "attribution": "某课题组",
            "version": "1",
        }
    return c


def make_stat(project, corpus, owner):
    from services.api.db import transaction
    from services.api.models import StatResult
    from services.api.stats import write_rows
    from services.api.storage import stats_path

    sid = uuid.uuid4()
    path = stats_path(sid)
    write_rows(
        path,
        [{"key": "language", "values": {"freq": 2}, "search": {"query": "language"}}],
    )

    with transaction() as db:
        stat = StatResult(
            project_id=uuid.UUID(project["id"]),
            method="frequency",
            params={
                "schema": 2,
                "method": "frequency",
                "scope": {"corpus_id": corpus["id"]},
                "unit": "word",
                "parts": "document",
                "dispersion": True,
                "min_freq": 1,
                "min_range": 1,
                "case_sensitive": False,
                "stoplist": None,
            },
            scope={"corpus_id": corpus["id"], "subcorpus_id": None, "name": "作文"},
            index_version="v1",
            totals={"tokens": 8, "types": 6, "ttr": 0.75, "docs": 1, "parts": 1},
            columns=[
                {"key": k, "label": k, "type": "number"}
                for k in (
                    "item",
                    "freq",
                    "per_million",
                    "range",
                    "norm_range",
                    "part_range",
                    "part_range_pct",
                    "dp",
                    "dp_norm",
                    "juilland_d",
                )
            ],
            id=sid,
            rows_path=str(path),
            row_count=1,
            created_by=uuid.UUID(owner.user_id),
        )
        db.add(stat)
        db.flush()
        return str(stat.id)


@pytest.fixture
def sample_layer(owner, project, corpus):
    labels = next(
        s for s in owner.get("/api/label-sets").json()["items"] if s["kind"] == "span"
    )
    r = owner.post(
        f"/api/projects/{project['id']}/samples",
        json={
            "search": {
                "definition": {
                    "scope": {"corpus_id": corpus["id"]},
                    "query": '"language"',
                }
            },
            "n": 2,
            "seed": 7,
            "layer": {"name": "抽样：language", "label_set_id": labels["id"]},
        },
    )
    assert r.status_code == 200, r.text
    layer_id = r.json()["layer_id"]
    for item in owner.get(f"/api/layers/{layer_id}/sample-items").json()["items"]:
        r = owner.patch(
            f"/api/layers/{layer_id}/spans/{item['span']['id']}",
            json={"action": "modify", "label": labels["labels"][0]["id"]},
        )
        assert r.status_code == 200, r.text
    return {"id": layer_id, "label_set": labels}


def test_appendix_stat_and_sample_layer(
    owner, project, corpus, sample_layer, member, make_user
):
    from services.api.db import transaction
    from services.api.models import AnnotationLayer, StatResult

    stat_id = make_stat(project, corpus, owner)
    url = f"/api/projects/{project['id']}/method-appendix"
    body = {"stat_ids": [stat_id], "layer_ids": [sample_layer["id"]], "style": "apa"}
    r = owner.post(url, json=body)
    assert r.status_code == 200, r.text
    out = r.json()
    md = out["markdown"]
    with transaction() as db:
        sample = db.get(AnnotationLayer, uuid.UUID(sample_layer["id"])).meta["sample"]
        searched = datetime.fromisoformat(sample["search"]["searched_at"])
        sampled = datetime.fromisoformat(sample["created_at"])
        computed = db.get(StatResult, uuid.UUID(stat_id)).created_at
    times = [
        f"检索时间：{searched.astimezone():%Y-%m-%d %H:%M}",
        f"抽样时间 {sampled.astimezone():%Y-%m-%d %H:%M}",
        f"计算时间：{computed.astimezone():%Y-%m-%d %H:%M}",
    ]
    assert all(t in md for t in times) and " UTC" not in md
    # corpus size, license, index date; tool versions
    assert (
        "**作文**（语言 英语）：1 篇文档，2 句" in md
        and "许可：CC BY 4.0" in md
        and "索引日期：" in md
    )
    assert "Stanza" in md and "CWB" not in md and "Corpus Workbench" not in md
    # the sampled search: its own section with the three formal counts (hits / sentences / documents)
    assert (
        "## 3 检索" in md
        and f'1. 查询式："language"；{CONDITIONS}；命中 2 次，2 句，1 篇文档' in md
    )
    # statistics parameters and formula references
    assert "### 4.1 频次" in md and "部分 每篇文档" in md and "部分数 1" in md
    assert (
        "DP = ½ Σ|vᵢ − sᵢ|" in md
        and "（Gries 2008）" in md
        and "（Juilland & Chang-Rodríguez 1964）" in md
    )
    # sampling layer: label set, method, coding summary
    assert f"标签集：{sample_layer['label_set']['name']}" in md
    assert "按随机种子 7 等概率无放回抽取 2 条" in md and "范围：作文" in md
    assert (
        "已审阅 2 条，其中有效 2 条，排除 0 条" in md
        and "全部命中都已审阅，各标签为实际条数" in md
    )
    cites = out["citations"]
    assert any(c.startswith("Gries, S. Th. (2008).") for c in cites)
    assert not any(c.startswith("Wilson, E. B. (1927).") for c in cites)
    assert not any(
        c.startswith("作文") for c in cites
    )  # project corpora are not cited as data sets
    assert cites[-1].startswith(
        f"语料检索、分析与标注研究平台 (Version {version.platform_version()}) [Computer software]"
    )

    # DOCX: opens with python-docx, headings in 宋体, no shading
    r = owner.post(url, params={"format": "docx"}, json=body)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"].startswith("application/vnd.openxmlformats")
    doc = DocxDocument(io.BytesIO(r.content))
    heads = [p for p in doc.paragraphs if p.style.name.startswith("Heading")]
    assert heads[0].text == "方法附录"
    for name in ("Heading 1", "Heading 2", "Heading 3", "Normal"):
        fonts = doc.styles[name].element.rPr.rFonts
        assert (
            fonts.get(qn("w:eastAsia")) == "宋体" and fonts.get(qn("w:ascii")) == "宋体"
        )
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        assert "w:shd" not in z.read("word/document.xml").decode("utf-8")
    text = "\n".join(p.text for p in doc.paragraphs)
    assert (
        "DP = ½ Σ|vᵢ − sᵢ|" in text
        and "Wilson, E. B. (1927)" not in text
        and "全部命中都已审阅" in text
    )
    assert all(t in text for t in times) and " UTC" not in text
    assert doc.tables and doc.tables[0].cell(0, 0).text == "标签"

    # viewers read; non-members get 404; other projects' results are not found
    viewer = member("viewer")
    assert viewer.post(url, json=body).status_code == 200
    stranger = make_user("stranger@example.edu")
    assert stranger.post(url, json=body).status_code == 404
    other = owner.post("/api/projects", json={"name": "另一个"}).json()
    r = owner.post(f"/api/projects/{other['id']}/method-appendix", json=body)
    assert r.status_code == 404 and r.json()["error"]["code"] == "NOT_FOUND"


def test_index_date_beijing():
    from services.api.methods import _date

    assert _date("2026-12-13T15:59:59+00:00") == "2026-12-13"
    assert _date("2026-12-13T16:00:00+00:00") == "2026-12-14"


def test_appendix_subcorpus_size_at_computation(owner, project, corpus):
    from tests.api.conftest import due_indexes
    from tests.api.test_p13_antconc_api import run_stat

    root = f"/api/projects/{project['id']}"
    docs = f"/api/corpora/{corpus['id']}/documents"

    def change(year):
        r = owner.patch(docs, json={"field": "year", "value": year, "filter": {}})
        assert r.json()["updated"] == 1
        due_indexes()
        drain()

    change(2000)
    sub = owner.post(
        root + "/subcorpora",
        json={"name": "当年", "corpus_id": corpus["id"], "filter": {"year": 2000}},
    ).json()
    scope = {"subcorpus_id": sub["id"]}
    stat = run_stat(owner, "frequency", {"scope": scope})
    assert stat["totals"]["tokens"] == 8
    change(2001)
    assert owner.get(f"/api/subcorpora/{sub['id']}").json()["stats"]["tokens"] == 0

    def subset(**body):
        md = owner.post(root + "/method-appendix", json=body).json()["markdown"]
        return next(line.strip() for line in md.splitlines() if "子库「当年」" in line)

    rule = "- 子库「当年」：筛选条件 年份 2000"
    assert subset(stat_ids=[stat["id"]]) == rule + "；1 篇文档，8 词"
    # A standalone search has hit counts but no snapshot of the subcorpus size.
    search = {"definition": {"scope": scope, "query": "language"}}
    assert subset(searches=[search]) == rule


def test_appendix_index_date_and_platform_version(
    owner, project, corpus, monkeypatch, tmp_path
):
    """Readers get the index date and the release version; the internal index hash and "dev" stay out."""
    from services.api.db import transaction
    from services.api.models import Corpus

    with transaction() as db:
        row = db.get(Corpus, uuid.UUID(corpus["id"]))
        indexed_at, index_hash = row.meta["indexed_at"], row.index_version
    stat_id = make_stat(project, corpus, owner)
    url = f"/api/projects/{project['id']}/method-appendix"
    body = {"stat_ids": [stat_id], "style": "gbt7714"}

    release = version.platform_version()
    out = owner.post(url, json=body).json()
    md = out["markdown"]
    date = (
        datetime.fromisoformat(indexed_at).astimezone(ZoneInfo("Asia/Shanghai")).date()
    )
    assert f"索引日期：{date}" in md
    # neither the corpus index version nor the statistic's ("v1"; the Stanza DOI holds "/v1/")
    assert "索引版本" not in md and f"：{index_hash}" not in md and "：v1" not in md
    assert "- 计算时间：" in md
    assert (
        f"- 检索与统计：语料检索、分析与标注研究平台 {release}\n" in md
        and "研究平台 dev" not in md
    )
    assert (
        out["citations"][-1]
        == f"语料检索、分析与标注研究平台[CP/OL]. 版本 {release}. https://github.com/zhucue/CorpusDesktop."
    )

    path = tmp_path / "pyproject.toml"
    monkeypatch.setattr(version, "PROJECT_FILE", path)
    with pytest.raises(FileNotFoundError):
        version.platform_version()
    path.write_text('[project]\nversion = "1.2.0"\n')
    out = owner.post(url, json=body).json()
    assert "- 检索与统计：语料检索、分析与标注研究平台 1.2.0\n" in out["markdown"]
    assert owner.get("/api/system/info").json()["version"] == "1.2.0"
    assert (
        owner.post("/api/feedback", json={"text": "版本核对"}).json()["app_version"]
        == "1.2.0"
    )
    assert out["citations"][-1].startswith(
        "语料检索、分析与标注研究平台[CP/OL]. 版本 1.2.0."
    )


def test_appendix_sampled_aligned_search_listed_once(
    owner, project, corpus, sample_layer
):
    """The same aligned search from a layer and a direct request is one search."""
    upload(owner, corpus["id"], {"x.tmx": "Language matters.\t语言 重要 。"})
    drain()
    definition = {
        "scope": {"corpus_id": corpus["id"]},
        "query": '"language"',
        "aligned": {"op": "+", "query": "语言"},
    }
    base = f"/api/projects/{project['id']}"
    made = owner.post(
        f"{base}/samples",
        json={
            "search": {"definition": definition},
            "n": 1,
            "layer": {"name": "对齐", "label_set_id": sample_layer["label_set"]["id"]},
        },
    )
    assert made.status_code == 200, made.text
    r = owner.post(
        f"{base}/method-appendix",
        json={
            "layer_ids": [made.json()["layer_id"]],
            "searches": [{"definition": definition}],
        },
    )
    assert r.status_code == 200, r.text
    md = r.json()["markdown"]
    assert "**作文**（语言 英语、中文）：3 篇文档，4 句" in md
    assert (
        '1. 查询式："language"' in md
        and "范围：作文；译文条件：含 语言；命中 1 次" in md
        and "2. 查询式" not in md
    )


def test_appendix_searches_evidence_and_bearer(owner, project, corpus):
    from services.api.main import app

    stat_id = make_stat(project, corpus, owner)
    scope = {"corpus_id": corpus["id"]}
    hit = owner.post("/api/search", json={"scope": scope, "query": "language"}).json()[
        "items"
    ][0]
    for ev in (
        {"kind": "table", "title": "统计", "stat_id": stat_id, "row_key": "language"},
        {
            "kind": "example",
            "ref": {
                "hit_id": hit["hit_id"],
                "search": {"definition": {"query": '"language"', "scope": scope}},
            },
        },
        {"kind": "text", "ref": {}, "text": "随手记", "source": "笔记"},
    ):
        r = owner.post(f"/api/projects/{project['id']}/excerpts", json=ev)
        assert r.status_code == 200, r.text
    token = owner.post(
        "/api/auth/agent-token", json={"project_id": project["id"]}
    ).json()["token"]
    agent = TestClient(app, headers={"Authorization": f"Bearer {token}"})
    r = agent.post(
        f"/api/projects/{project['id']}/method-appendix", json={"excerpts": True}
    )
    assert r.status_code == 200, r.text
    md = r.json()["markdown"]
    assert "### 4.1 频次" in md  # stat row → its statistics result
    assert (
        f'1. 查询式："language"；{CONDITIONS}；命中 2 次，2 句，1 篇文档' in md
    )  # hit → its query as pinned
    assert "随手记" not in md

    r = owner.post(
        f"/api/projects/{project['id']}/method-appendix",
        json={
            "searches": [{"definition": {"query": "[", "scope": scope}}],
            "style": "gbt7714",
        },
    )
    assert r.status_code == 200, r.text
    assert "计数失败" in r.json()["markdown"]
    assert r.json()["citations"][-1].startswith("语料检索、分析与标注研究平台[CP/OL]")


def test_appendix_only_describes_this_project(owner, project, corpus, make_user):
    """Another project's statistics, layers, subcorpora and private corpora are 404 and never named, even for a
    user who belongs to both projects; evidence pointing elsewhere is left out."""
    from services.api.db import transaction
    from services.api.models import (
        AnnotationLayer,
        Corpus,
        LabelSet,
        StatResult,
        Subcorpus,
    )

    other = owner.post("/api/projects", json={"name": "另一个"}).json()
    oid, uid = uuid.UUID(other["id"]), uuid.UUID(owner.user_id)
    with transaction() as db:
        secret = Corpus(
            project_id=oid,
            name="机密语料",
            language="en",
            status="ready",
            index_version="v9",
            stats={"documents": 1, "sentences": 1, "tokens": 1},
            meta={},
        )
        db.add(secret)
        db.flush()
        sub = Subcorpus(
            project_id=oid,
            corpus_id=secret.id,
            name="机密子库",
            filter={"genre": "x"},
            created_by=uid,
        )
        stat = StatResult(
            project_id=oid,
            method="frequency",
            params={},
            scope={
                "corpus_id": str(secret.id),
                "subcorpus_id": None,
                "name": "机密语料",
            },
            index_version="v9",
            totals={},
            columns=[],
            rows_path="missing.json",
            row_count=0,
            created_by=uid,
        )
        label_set = db.query(LabelSet).filter(LabelSet.kind == "span").first()
        layer = AnnotationLayer(
            project_id=oid,
            corpus_id=secret.id,
            kind="span",
            name="机密层",
            label_set_id=label_set.id,
            source_model="manual",
            progress={},
            annotators=[],
            created_by=uid,
        )
        db.add_all([sub, stat, layer])
        db.flush()
        ids = {
            "corpus": str(secret.id),
            "sub": str(sub.id),
            "stat": str(stat.id),
            "layer": str(layer.id),
        }

    url = f"/api/projects/{project['id']}/method-appendix"
    for body in (
        {"stat_ids": [ids["stat"]]},
        {"layer_ids": [ids["layer"]]},
        {
            "searches": [
                {"definition": {"query": '"a"', "scope": {"subcorpus_id": ids["sub"]}}}
            ]
        },
        {
            "searches": [
                {"definition": {"query": '"a"', "scope": {"corpus_id": ids["corpus"]}}}
            ]
        },
        {
            "searches": [
                {
                    "definition": {
                        "query": '"a"',
                        "scope": {"corpus_id": ids["corpus"], "filter": {}},
                    }
                }
            ]
        },
    ):
        r = owner.post(url, json=body)
        assert r.status_code == 404, (body, r.text)
        assert "机密" not in r.text
        r = owner.post(url, params={"format": "docx"}, json=body)
        assert r.status_code == 404

    for ref in (
        {
            "search": {
                "definition": {"query": '"a"', "scope": {"subcorpus_id": ids["sub"]}}
            }
        },
        {
            "search": {
                "definition": {"query": '"a"', "scope": {"corpus_id": ids["corpus"]}}
            }
        },
        {"stat_id": ids["stat"], "row_key": "a"},
    ):
        kind = "table" if "stat_id" in ref else "example"
        owner.post(
            f"/api/projects/{project['id']}/excerpts",
            json={"kind": kind, "title": "外部", **ref}
            if kind == "table"
            else {"kind": kind, "ref": ref},
        )
    r = owner.post(url, json={"excerpts": True})
    assert r.status_code == 200, r.text
    assert "机密" not in r.json()["markdown"]
    md = r.json()["markdown"]
    # no corpus, search or statistics section
    assert "## 1 处理工具" in md and "## 2 参考文献" in md


def test_processing_by_selected_documents(owner, project, corpus):
    from importlib.metadata import version as installed

    from sqlalchemy import select

    from services.api.db import transaction
    from services.api.models import Document, StatResult

    cid = uuid.UUID(corpus["id"])
    ids = {}
    with transaction() as db:
        for title, language, settings in [
            ("auto", "zh", {"segmentation": "auto", "zh_dict": "hant"}),
            ("kept", "zh", {"segmentation": "whitespace"}),
            ("french", "fr", {}),
            ("ud", "en", {"format": "conllu"}),
        ]:
            doc = Document(
                corpus_id=cid,
                title=title,
                language=language,
                text_path="unused",
                char_count=1,
                sentence_count=1,
                token_count=1,
                meta={"group": title},
                import_settings=settings,
            )
            db.add(doc)
            db.flush()
            ids[title] = str(doc.id)
        ids["english"] = str(
            db.scalar(
                select(Document.id).where(
                    Document.corpus_id == cid,
                    Document.language == "en",
                    Document.title != "ud",
                )
            )
        )

    def report(*names, dep=False):
        stats = []
        for name in names:
            stat = make_stat(project, corpus, owner)
            with transaction() as db:
                saved = db.get(StatResult, uuid.UUID(str(stat)))
                selector = (
                    {"filter": {"group": name}}
                    if name == "kept"
                    else {"document_id": ids[name]}
                )
                saved.params = {
                    **saved.params,
                    "scope": {"corpus_id": str(cid), **selector},
                    "unit": "deprel" if dep else "word",
                }
            stats.append(stat)
        result = owner.post(
            f"/api/projects/{project['id']}/method-appendix", json={"stat_ids": stats}
        )
        assert result.status_code == 200, result.text
        return result.json()["markdown"]

    jieba = installed("jieba")
    stanza = installed("stanza")
    auto = report("auto")
    assert (
        f"中文分词、词性：jieba {jieba}，默认词典，关闭新词发现；繁体 1 篇用繁体词典"
        in auto
    )
    assert "Stanza" not in auto
    kept = report("kept")
    assert (
        f"中文沿用原有分词；词性按 jieba {jieba} 的词典标注，词典中没有的词标 x" in kept
    )
    assert "Stanza" not in kept and "默认词典" not in kept
    mixed = report("auto", "kept", "auto", dep=True)
    assert (
        mixed.count("中文，自动分词 1 篇")
        == mixed.count("中文，沿用原有分词 1 篇")
        == 1
    )
    assert f"中文依存：Stanza {stanza} zh-hans 模型，在上述分词上分析" in mixed
    assert mixed.count("总词数的数法：") == 1
    ud = report("ud")
    assert "「作文」沿用文件中的分词与标注" in ud and "Stanza" not in ud
    assert f"法文分词、词性、词元与依存：Stanza {stanza} fr 模型" in report("french")
    assert f"英文、法文分词、词性、词元与依存：Stanza {stanza} en、fr 模型" in report(
        "french", "english"
    )
