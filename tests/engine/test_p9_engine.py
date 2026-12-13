"""P9 engine: language check at import (contracts/p9.md §九, widened to seven languages in contracts/p10.md
§八; see also test_p10_import.py) and cancellable CWB tool runs (§七)."""

import sys
import threading
import time
from pathlib import Path

import pytest

from engine import antconc, cwb, nlp, stats
from engine.parsers import parse
from tests.engine import hit_inputs
from tests.engine.searching import build

IMP = Path(__file__).parents[1] / "fixtures" / "import"


def _text(name):
    return (IMP / name).read_text(encoding="utf-8")


def test_french_and_japanese_are_detected():
    # P10: no longer rejected, detected as their own language
    assert nlp.language_problem(_text("fr.txt")) is None
    assert nlp.detect_language(_text("fr.txt")) == "fr"
    assert nlp.detect_language(_text("ja.txt")) == "ja"
    assert nlp.detect_language("Привет, как дела? Это русский текст.") == "ru"


def test_english_and_chinese_pass():
    assert nlp.language_problem(_text("en.txt")) is None
    zh = "社会语言学研究语言与社会的关系，语料库方法为翻译研究提供了新的证据。" * 20
    assert nlp.language_problem(zh) is None
    # Chinese with Latin terms, digits and full-width letters
    assert (
        nlp.language_problem("本文用 logDice（Ｒａｙｓｏｎ 2000）衡量搭配强度。")
        is None
    )
    # short Latin text: never rejected
    assert nlp.language_problem("Bonjour tout le monde, merci beaucoup.") is None


def test_tmx_parser_keeps_every_language():
    """The parser reads all languages; the import (services.worker.tasks) checks them."""
    docs, _ = parse(IMP / "en-fr.tmx", language=None, metadata={})
    assert sorted(d.language for d in docs) == ["en", "fr", "zh"]


def _sleeper():
    return [sys.executable, "-c", "import time; time.sleep(30)"]


def test_run_stops_when_cancelled():
    cancel = threading.Event()
    threading.Timer(0.3, cancel.set).start()
    started = time.monotonic()
    with pytest.raises(cwb.Cancelled):
        cwb._run(_sleeper(), cancel=cancel)
    assert time.monotonic() - started < 3


def test_run_with_cancel_passes_input_and_errors():
    echo = [
        sys.executable,
        "-c",
        "import sys; sys.stdout.write(sys.stdin.read()[::-1])",
    ]
    assert cwb._run(echo, input="abc", cancel=threading.Event()) == "cba"
    fail = [sys.executable, "-c", "import sys; sys.exit(3)"]
    with pytest.raises(cwb.CQPError):
        cwb._run(fail, cancel=threading.Event())


def test_checked_loops_raise_inside_cancellable(monkeypatch):
    monkeypatch.setattr(stats, "CHECK_EVERY", 3)
    cancel = threading.Event()
    seen = []
    with stats.cancellable(cancel):
        assert stats.cancel_event() is cancel
        with pytest.raises(cwb.Cancelled):
            for i in stats._checked(range(100)):
                seen.append(i)
                if i == 4:
                    cancel.set()
    assert seen == [0, 1, 2, 3, 4, 5]  # stopped at the next check (item 6)
    assert stats.cancel_event() is None
    assert list(stats._checked(range(5))) == [0, 1, 2, 3, 4]


@pytest.mark.cwb
def test_stats_stop_when_cancelled(tmp_path):
    docs, _ = parse(IMP.parent / "ud-en-ewt-sample.conllu", language="en", metadata={})
    build(tmp_path, docs, "conllu", "p9")
    seq = antconc.word_sequence(tmp_path, "p9")

    def items(unit):
        return antconc.IndexItems(seq, antconc.Unit.of(unit, None, "upos", False))

    cancel = threading.Event()
    with stats.cancellable(cancel):
        # not set: runs as usual
        assert antconc.frequency(items("word").word_list()).rows
        cancel.set()
        with pytest.raises(cwb.Cancelled):
            antconc.frequency(items("lemma").word_list())
        with pytest.raises(cwb.Cancelled):
            hit_inputs.collocations(seq, "the")


REFERENCES = "\n".join(
    f"Smith, J. ({1990 + i}). Corpus Linguistics and Translation Studies, Vol. {i}. "
    "Oxford University Press. Brown, K. Lexical Priming. Routledge."
    for i in range(30)
)
GLOSSARY = "\n".join(
    f"concordance{i}\tcollocation\tlemma\ttoken frequency\tkeyness\tdispersion\tsubcorpus"
    for i in range(60)
)
ZH_TERMS = (
    "本文使用 BERT、RoBERTa 与 GPT-4 模型，在 CoNLL-2003、OntoNotes 5.0、SQuAD v2.0 等 dataset 上"
    "进行 fine-tuning 实验，并对比 precision、recall 与 F1 score。"
) * 40
IPA = "ʃ ʒ ɪ ʊ ə ɛ ɔ æ ŋ θ ð ɹ ɾ ʔ ˈ ː " * 300 + "the words of " * 10


@pytest.mark.parametrize(
    ("text", "lang"),
    [(REFERENCES, "en"), (GLOSSARY, "en"), (ZH_TERMS, "zh"), (IPA, "en")],
)
def test_english_lists_terms_and_ipa_pass(text, lang):
    assert nlp.language_problem(text) is None
    assert nlp.detect_language(text) == lang
    assert nlp.language_problem(text, lang) is None


def test_not_detected_message_asks_for_language():
    assert nlp.NOT_DETECTED.startswith("未识别语言，请指定")
