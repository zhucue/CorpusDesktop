"""P13 phase 1, slice 3 (contracts/p13.md §3.3, §3.4, §9.3): whitespace-preserving Chinese import, sentence
splitting only between tokens, dictionary POS backfill without re-cutting, traditional dictionary for both
whitespace and auto segmentation, index version fingerprint, the token length limit, and two-layer counts.

eeb_zh_icu is local benchmark data: its test runs only in the acceptance run (ANTCONC_ACCEPTANCE=1), which fails
without CWB, the manifest or the corpus. The other tests use public samples and run on a clean checkout; their CWB
parts skip without CWB in development and fail without it in the acceptance run."""

import re
import shutil
from pathlib import Path

import pytest

from engine import antconc, cwb, nlp
from engine.model import Document
from engine.query import JIEBA_TAGS
from engine.words import project
from tests.engine import test_antconc_acceptance as acc
from tests.engine.antconc import loader
from tests.engine.test_nlp import FIX, check_zh, sents


def cwb_only(test):
    """Needs CWB: skipped without it in development, failing without it in the acceptance run."""
    return test if acc.ACCEPTANCE else pytest.mark.cwb(test)


def _benchmark_corpus(item_id: str, key: str) -> list[Path]:
    """Files of a local benchmark corpus; outside the acceptance run the test skips, inside it a missing CWB,
    manifest, item or corpus fails (as in tests/engine/test_antconc_acceptance.py)."""
    if not acc.ACCEPTANCE:
        pytest.skip("local benchmark data: acceptance run only (ANTCONC_ACCEPTANCE=1)")
    if not shutil.which("cqp"):
        pytest.fail("CWB not installed: acceptance cannot run")
    if not loader.manifest()["items"]:
        pytest.fail("AntConc manifest is empty or missing: acceptance cannot run")
    try:
        it = loader.get(item_id)
    except KeyError:
        pytest.fail(f"{item_id} missing from the manifest")
    acc._available(it)
    return loader.corpus_files(key)


def _spaced_han_ratio(text: str) -> tuple[float, int]:
    """§3.3 rule: share of Han pairs separated by whitespace (line breaks included) among adjacent and separated pairs."""
    adjacent, inline, newline = nlp.han_gaps(text)
    total = adjacent + inline + newline
    return ((inline + newline) / total if total else 0.0), total


def test_whitespace_tokenization_sentence_splitting_and_pos():
    text = (
        "  我们 研究 语言。  \n"
        "甲。乙 丙 2026 3.14 靐龘 …… ！\n"
        "为什么 ？ 」 生命 延续\n"
        "能源꞉ZHNOUN 效率"
    )
    doc = Document("seg", "zh", text, {}, [])
    doc.import_settings = {"segmentation": "whitespace", "zh_script": "hans"}
    nlp.annotate(doc)
    check_zh(doc)

    # Every non-whitespace run is kept intact as a single platform token (never split internally).
    all_forms = [t.form for s in doc.sentences for t in s.tokens]
    assert all_forms == re.findall(r"\S+", text)
    assert "语言。" in all_forms
    assert "甲。乙" in all_forms
    assert "能源꞉ZHNOUN" in all_forms

    # Sentence splitting occurs ONLY between tokens:
    # - "语言。" ends with sentence-final punctuation -> ends sentence 1;
    # - "甲。乙" has internal "。" -> MUST NOT split inside or after "甲。乙";
    # - "？ 」" absorbs trailing closing quote token "」" into the question sentence;
    # - final line without punctuation still forms one sentence.
    assert sents(doc) == [
        "我们 研究 语言。",
        "甲。乙 丙 2026 3.14 靐龘 …… ！",
        "为什么 ？ 」",
        "生命 延续",
        "能源꞉ZHNOUN 效率",
    ]

    pos_by_form = {t.form: t.pos for s in doc.sentences for t in s.tokens}
    assert pos_by_form["我们"] == "r"
    assert pos_by_form["效率"] == "n"
    # OOV / attached punctuation / POS-encoded tokens outside jieba dict -> "x"
    assert pos_by_form["靐龘"] == "x"
    assert pos_by_form["语言。"] == "x"
    assert pos_by_form["甲。乙"] == "x"
    assert pos_by_form["能源꞉ZHNOUN"] == "x"
    # Pure punctuation / symbols -> "w"; pure numbers -> "m"
    assert pos_by_form["……"] == "w"
    assert pos_by_form["！"] == "w"
    assert pos_by_form["？"] == "w"
    assert pos_by_form["」"] == "w"
    assert pos_by_form["2026"] == "m"
    assert pos_by_form["3.14"] == "m"
    assert set(pos_by_form.values()) <= set(JIEBA_TAGS)


def test_sentences_end_at_each_final_token_and_whole_numbers_are_m():
    """§3.4: only tokens made of final punctuation or closing quotes join the sentence before them; m only for an
    integer, a valid thousands grouping or a decimal, with an optional trailing percent sign."""
    doc = Document("s", "zh", "甲。 乙。 丙。 丁\n他 说 好 。 」 」 对 ！", {}, [])
    doc.import_settings = {"segmentation": "whitespace", "zh_script": "hans"}
    nlp.annotate(doc)
    assert sents(doc) == ["甲。", "乙。", "丙。", "丁", "他 说 好 。 」 」", "对 ！"]
    for word in ("2026", "1,234", "3.14", "1,234.56%", "5％", "0.5"):
        assert nlp.zh_whitespace_tag(word) == "m", word
    for word in ("3，", "1.2.3", "3%5", "12,34", "1234,567"):
        assert nlp.zh_whitespace_tag(word) == "x", word


def test_signed_and_full_width_numbers_are_m():
    """§3.4: one leading sign is allowed, and full-width digits and punctuation are read as half-width before the
    same check (thousands grouping, trailing percent sign); the stored form is the original."""
    for word in ("-12", "-3.14", "-5%", "+2", "-1,234.56%", "１，２３４．５６％", "－５％", "＋２", "１２３４"):
        assert nlp.zh_whitespace_tag(word) == "m", word
    for word in ("--5", "+-2", "5-", "-3，", "１，２３", "１．２．３", "３％５"):
        assert nlp.zh_whitespace_tag(word) == "x", word
    for word in ("-", "+", "-%", "－"):
        assert nlp.zh_whitespace_tag(word) == "w", word
    text = "增长 -5% ， 达到 １，２３４．５６％ 和 +2 。"
    doc = Document("n", "zh", text, {}, [])
    doc.import_settings = {"segmentation": "whitespace", "zh_script": "hans"}
    nlp.annotate(doc)
    pos = {t.form: t.pos for s in doc.sentences for t in s.tokens}
    assert [t.form for s in doc.sentences for t in s.tokens] == text.split()
    assert (pos["-5%"], pos["１，２３４．５６％"], pos["+2"]) == ("m", "m", "m")


@cwb_only
def test_two_long_words_differing_in_the_last_character(tmp_path):
    """§3.6: tokens up to 1,000 characters are kept whole in the index (two words that differ only in the last
    character stay two words); a longer token is reported so the import can fail."""
    a, b = "甲" * 999 + "乙", "甲" * 999 + "丙"
    assert not nlp.zh_overlong_token(f"{a} {b}")
    assert nlp.zh_overlong_token(f"前言 {'甲' * 1001} 。")
    d = Document("long", "zh", f"{a} {b} {a} 。", {}, [])
    d.import_settings = {"segmentation": "whitespace", "zh_script": "hans", "zh_dict": "hans"}
    nlp.annotate(d)
    assert [t.form for s in d.sentences for t in s.tokens] == [a, b, a, "。"]
    cwb.build(tmp_path, "long", [project(d, "text")], ["d1"])
    assert {a, b} <= set(cwb.lexicon(tmp_path, "long", "word"))
    freq = antconc.frequency(antconc.word_sequence(tmp_path, "long").word_list())
    assert {r["key"]: r["values"]["freq"] for r in freq.rows} == {a: 2, b: 1}


def test_traditional_dictionary_whitespace_and_auto():
    trad_spaced = "環境 保護 與 全國 運動會 推動 電動 汽車 發展 。"
    simp_spaced = "环境 保护 与 全国 运动会 推动 电动 汽车 发展 。"
    assert nlp.zh_dict_for(trad_spaced, "auto") == "hant"
    assert nlp.zh_dict_for(simp_spaced, "auto") == "hans"
    assert nlp.zh_dict_for(simp_spaced, "hant") == "hant"
    assert nlp.zh_dict_for(trad_spaced, "hans") == "hans"

    # 1. Whitespace mode with traditional dictionary tags traditional words from dictionary (not OOV "x")
    doc_ws = Document("trad_ws", "zh", trad_spaced, {}, [])
    nlp.annotate(doc_ws, segmentation="whitespace", zh_script="auto")
    check_zh(doc_ws)
    ws_pos = {t.form: t.pos for s in doc_ws.sentences for t in s.tokens}
    for word in ("環境", "保護", "全國", "運動會", "推動", "電動", "汽車", "發展"):
        assert ws_pos[word] != "x", (word, ws_pos[word])
    assert ws_pos["。"] == "w"

    # When forced to simplified dictionary, traditional-only forms fall back to "x"
    doc_ws_hans = Document("trad_on_hans", "zh", trad_spaced, {}, [])
    nlp.annotate(doc_ws_hans, segmentation="whitespace", zh_script="hans")
    hans_pos = {t.form: t.pos for s in doc_ws_hans.sentences for t in s.tokens}
    assert hans_pos["環境"] == "x" and hans_pos["運動會"] == "x"

    # 2. Automatic segmentation of Traditional Chinese uses the traditional dictionary: the same cuts and tags as
    # the simplified text gets from the simplified dictionary (the simplified dictionary splits 環境保護 etc.)
    simp_unseg = "环境保护署与全国运动会推动电动汽车发展，研究社会语言学问题。"
    trad_unseg = "環境保護署與全國運動會推動電動汽車發展，研究社會語言學問題。"
    doc_simp = Document("simp_auto", "zh", simp_unseg, {}, [])
    nlp.annotate(doc_simp)
    doc_auto = Document("trad_auto", "zh", trad_unseg, {}, [])
    nlp.annotate(doc_auto)  # default segmentation="auto", zh_script="auto" -> detects traditional -> hant dict
    check_zh(doc_auto)

    def cuts(d):
        return [(t.start, t.end, t.pos) for s in d.sentences for t in s.tokens]

    assert cuts(doc_auto) == cuts(doc_simp)
    auto_forms = [t.form for s in doc_auto.sentences for t in s.tokens]
    for expected_word in ("環境保護", "全國運動會", "推動", "電動汽車", "發展", "研究", "社會", "語言學", "問題"):
        assert expected_word in auto_forms, auto_forms
    doc_forced = Document("trad_on_hans_auto", "zh", trad_unseg, {}, [])
    nlp.annotate(doc_forced, zh_script="hans")
    assert cuts(doc_forced) != cuts(doc_simp)


@cwb_only
def test_index_fingerprint_includes_dictionary_and_segmentation(tmp_path):
    import jieba

    default = nlp.jieba_fingerprint()
    # the default (simplified dictionary, automatic segmentation) is the fingerprint used before §三
    assert re.fullmatch(rf"jieba {re.escape(jieba.__version__)} dict [0-9a-f]{{16}} hmm=off", default)
    assert nlp.jieba_fingerprint(("hans",), ("auto",)) == nlp.jieba_fingerprint((), ()) == default
    fp_hant = nlp.jieba_fingerprint(("hant",), ())
    fp_ws = nlp.jieba_fingerprint((), ("whitespace",))
    fp_both = nlp.jieba_fingerprint(("hans", "hant"), ("auto", "whitespace"))
    assert len({default, fp_hant, fp_ws, fp_both}) == 4
    assert " hant " in fp_hant and " seg whitespace " in fp_ws

    def version(settings, i):
        d = Document("d", "zh", "你 好 。", {}, [])
        d.import_settings = dict(settings)
        nlp.annotate(d)
        for s in d.sentences:  # the same tokens and tags: only the fingerprint can tell them apart
            for t in s.tokens:
                t.pos = "n"
        doc = project(d, antconc.word_source("zh", settings, nlp.lang_code))
        return cwb.build(tmp_path / f"idx_{i}", "c", [doc], ["doc1"]).index_version

    legacy = version({}, 0)  # stored before the dictionary was recorded: cut with the simplified one
    variants = [
        {"segmentation": "auto", "zh_script": "auto", "zh_dict": "hans"},
        {"segmentation": "auto", "zh_script": "hant", "zh_dict": "hant"},
        {"segmentation": "whitespace", "zh_script": "hans", "zh_dict": "hans"},
        {"segmentation": "whitespace", "zh_script": "hant", "zh_dict": "hant"},
    ]
    versions = [version(v, i) for i, v in enumerate(variants, 1)]
    assert versions[0] == legacy  # already indexed Chinese corpora keep their version
    assert len(set(versions)) == 4


def test_two_layers_and_detection_on_public_samples():
    """'甲。乙' is 1 platform token, 1 sentence and 2 AntConc words; the §3.3 rule does not select keeping the
    segmentation on the repository's unsegmented Chinese sample, and does on spaced and one-word-per-line text."""
    sample_doc = Document("p", "zh", "甲。乙", {}, [])
    sample_doc.import_settings = {"segmentation": "whitespace", "zh_script": "hans", "zh_dict": "hans"}
    nlp.annotate(sample_doc)
    assert len(sample_doc.sentences) == 1
    assert [t.form for t in sample_doc.sentences[0].tokens] == ["甲。乙"]
    src = antconc.word_source("zh", sample_doc.import_settings, nlp.lang_code)
    assert src == "text"
    assert [w for w, _, _ in antconc.document_words(sample_doc, src)] == ["甲", "乙"]

    ratio_unseg, pairs_unseg = _spaced_han_ratio((FIX / "sample.txt").read_text(encoding="utf-8"))
    assert pairs_unseg >= 20 and ratio_unseg < 0.30
    assert _spaced_han_ratio("环境 保护 与 全国 运动会 推动 电动 汽车 发展 。")[0] >= 0.30
    assert _spaced_han_ratio("研究\n语言\n标注\n方法")[0] >= 0.30


def test_eeb_zh_icu_two_layer_counts_and_detection_rule(tmp_path):
    """§9.3 导入: eeb_zh_icu imported with segmentation='whitespace' & zh_script='hant' has platform token count
    equal to whitespace-delimited strings and AntConc word count 32,938 / 2,869 types, in the main index too
    (contracts/p15.md §1.1); §3.3 auto-detection selects whitespace on eeb_zh_icu."""
    files = _benchmark_corpus("eeb.t1.size", "eeb_zh_icu")
    assert len(files) == 50

    # §3.3 auto-detection on first 5 files (64 KB sample each)
    sample_seg = "\n".join(p.read_bytes()[:65536].decode("utf-8-sig", errors="ignore") for p in files[:5])
    ratio_seg, pairs_seg = _spaced_han_ratio(sample_seg)
    assert pairs_seg >= 20 and ratio_seg >= 0.30

    docs = []
    expected_platform_tokens = 0
    for p in files:
        text = loader.read_text(p)
        expected_platform_tokens += len(re.findall(r"\S+", text))
        d = Document(p.stem, "zh", text, {}, [])
        d.import_settings = {"segmentation": "whitespace", "zh_script": "hant", "zh_dict": "hant"}
        nlp.annotate(d)
        docs.append((p.name, d))

    assert (
        sum(len(s.tokens) for _, d in docs for s in d.sentences)
        == expected_platform_tokens
    )
    projected = [project(d, "text") for _, d in docs]
    assert (
        cwb.build(tmp_path, "eeb_zh", projected, [name for name, _ in docs]).tokens
        == 32938
    )

    sources = [
        antconc.word_source("zh", d.import_settings, nlp.lang_code) for _, d in docs
    ]
    words = [antconc.document_words(d, s) for (_, d), s in zip(docs, sources)]
    assert sum(map(len, words)) == 32938
    wl = antconc.word_sequence(tmp_path, "eeb_zh").word_list()
    freq = antconc.frequency(wl)
    assert freq.totals["tokens"] == 32938
    assert freq.totals["types"] == 2869
