"""20 golden queries on UD English (tests/golden/p1-queries.json), counts from engine_reference.py."""

import json

import pytest
from engine_reference import GOLDEN, counts, load_docs, words_of

from engine import cwb
from tests.engine.searching import Search, build

GOLD = json.loads(GOLDEN.read_text(encoding="utf-8"))["queries"]


def test_golden_matches_reference():
    docs = load_docs()
    assert len(GOLD) == 20
    for q in GOLD:
        assert counts(q["query"], docs) == {
            k: q[k] for k in ("hits", "sentences", "documents")
        }, q["query"]


@pytest.fixture(scope="module")
def ud_index(tmp_path_factory):
    d = tmp_path_factory.mktemp("idx")
    docs = load_docs()
    info = build(d, docs, "conllu", "ud_en")
    assert (info.documents, info.sentences) == (16, 221)
    assert info.tokens == sum(len(s) for doc in docs for s in words_of(doc))
    return d


@pytest.mark.cwb
@pytest.mark.parametrize("q", GOLD, ids=[q["query"] for q in GOLD])
def test_golden_cwb(ud_index, q):
    found = cwb.count_rows(Search(ud_index, "ud_en").rows(q["query"]))
    assert found == cwb.Counts(q["hits"], q["sentences"], q["documents"], True)
