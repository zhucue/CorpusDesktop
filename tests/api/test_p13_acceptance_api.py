"""AntConc profile acceptance through the statistics endpoints (contracts/p13.md §9.1): a benchmark corpus is
imported through the upload API as the files are on disk (the production parser, real CWB and AntConc index;
part-of-speech tagging faked, the AntConc profile of English does not read it), BE06 through the admin endpoint and the item's stop list as a project stop list;
the result is read back page by page and compared with the AntConc carriers by the rules of
tests/engine/test_antconc_acceptance.py. Runs only with ANTCONC_ACCEPTANCE=1; then missing CWB or local data
fails."""

import os
import shutil
from types import SimpleNamespace

import pytest

from engine import parsers
from tests.api.conftest import drain
from tests.api.test_p13_antconc_api import (  # noqa: F401 (real: fixture)
    REAL_PARSE,
    job_of,
    real,
    submit,
)
from tests.engine import test_antconc_acceptance as acc
from tests.engine.antconc import loader


@pytest.fixture
def acceptance():
    """First of each test's fixtures (pytestmark): skip outside the acceptance run, fail without CWB."""
    if os.environ.get("ANTCONC_ACCEPTANCE") != "1":
        pytest.skip("AntConc acceptance run only (ANTCONC_ACCEPTANCE=1)")
    if not shutil.which("cqp"):
        pytest.fail("CWB not installed: acceptance cannot run")


@pytest.fixture
def real_parser(monkeypatch, fake_engine):
    """The production parser in place of the fake one tests/api/conftest.py installs."""
    monkeypatch.setattr(parsers, "parse", REAL_PARSE)


pytestmark = pytest.mark.usefixtures("acceptance", "real", "real_parser")


def _item(item_id):
    it = loader.get(item_id)
    ok, why = loader.available(it)
    if not ok:
        pytest.fail(f"{item_id}: {why}")
    return it


def _corpus(client, project, key):
    c = client.post(
        f"/api/projects/{project['id']}/corpora", json={"name": key, "language": "en"}
    ).json()
    assert parsers.parse is REAL_PARSE
    files = loader.corpus_files(key)
    r = client.post(
        f"/api/corpora/{c['id']}/documents",
        files=[("files", (p.name, p.read_bytes(), "text/plain")) for p in files],
    )
    assert r.status_code == 200, r.text
    drain()
    c = client.get(f"/api/corpora/{c['id']}").json()
    assert c["status"] == "ready" and c["antconc_index"]["state"] == "ready", c
    assert c["stats"]["documents"] == len(files)
    return {"corpus_id": c["id"]}


def _stoplist(client, project, it):
    text = (loader.ROOT / it["stoplist"]).read_text(encoding="utf-8-sig")
    r = client.post(
        f"/api/projects/{project['id']}/stoplists", json={"name": "基准", "words": text}
    )
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _be06(make_user):
    """The whole BE06 word list through the admin import (as scripts/import_builtin.py be06 sends it)."""
    d = loader.be06_dir()
    admin = make_user("admin@example.edu", admin=True)
    with (d / "files.tsv").open(encoding="utf-8-sig") as f:
        files = sum(1 for _ in f) - 1
    r = admin.post(
        "/api/admin/reference-wordlists/be06",
        files={
            "file": (
                "wordlist_lc.tsv",
                (d / "wordlist_lc.tsv").read_bytes(),
                "text/tab-separated-values",
            )
        },
        data={"files": str(files)},
    )
    assert r.status_code == 200, r.text


def _result(client, method, body):
    """Every stored row of the result (hidden ones included), read a page of 1,000 at a time."""
    job = job_of(client, submit(client, method, body))
    assert job["state"] == "succeeded", job.get("error")
    stat_id = job["result"]["stat_id"]
    rows, page = [], 1
    while True:
        view = client.get(
            f"/api/stats/{stat_id}",
            params={"page": page, "page_size": 1000, "show_hidden": "true"},
        ).json()
        rows += view["rows"]
        if len(rows) >= view["paging"]["total"]:
            break
        page += 1
    assert len(rows) == view["totals"]["rows_total"]
    return SimpleNamespace(rows=rows, totals=view["totals"])


def test_word_list_through_the_api(owner, project):
    """eeb.t2.wordlist_en: the full AntConc word list (database table) and the answer sheet."""
    it = _item("eeb.t2.wordlist_en")
    target = _corpus(owner, project, it["corpus"]["target"])
    table = _result(owner, "frequency", {"scope": target, "profile": "antconc"})
    for entry in it["expected"]:
        acc.check_word(it, table, entry)


def test_keywords_against_be06_through_the_api(owner, project, make_user):
    """eeb.t7.keywords_be06: BE06 reference, the item's stop list, default keyword settings; every row of the
    AntConc table (hidden ones included) and the answer sheet."""
    it = _item("eeb.t7.keywords_be06")
    target = _corpus(owner, project, it["corpus"]["target"])
    _be06(make_user)
    info = it["settings"]["tool_result_info"]
    assert info["keyness_measure_threshold"] == "p<0.05 (3.84 with Bonferroni)"
    assert info["effect_size_measure"] == "Dice"
    table = _result(
        owner,
        "keywords",
        {
            "target": target,
            "reference": {"wordlist": "be06"},
            "profile": "antconc",
            "likelihood": "ll4",
            "threshold": "p05_bonf",
            "effect": "dice",
            "show_negative": bool(int(info["show_negative_keywords"])),
            "stoplist_id": _stoplist(owner, project, it),
        },
    )
    assert table.totals["hidden"] > 0  # the stop list hides rows
    for entry in it["expected"]:
        acc.check_keyword(it, table, entry)
