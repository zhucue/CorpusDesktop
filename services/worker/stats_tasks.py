"""Statistics jobs (contracts/p15.md §六), tidy data and the exports of statistics. A job reads one version of the
corpora and their annotations (services.worker.reading); the tables come from the engine."""

import csv
import io
import itertools
import json
import re
import time
import uuid
import zipfile
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Font
from sqlalchemy import select, tuple_
from sqlalchemy.orm import aliased

from engine import antconc, cwb, nlp, query, stats
from engine.methods import METHODS, local_time
from services.api import effective, reference_wordlists
from services.api.db import session, transaction
from services.api.errors import ApiError
from services.api.metadata import field_types
from services.api.models import (
    Document,
    ReferenceWordlist,
    Sentence,
    SentenceAlignment,
    StatResult,
    Subcorpus,
    VocabEntry,
    VocabList,
)
from services.api.search import (
    LayersInput,
    Scope,
    condition_text,
    resolve_scope,
    scope_filter,
)
from services.api.stats import (
    LABEL_UNITS,
    PAGED,
    compact_row,
    expand_row,
    iter_visible_rows,
    unlink_rows,
    write_rows,
)
from services.api.storage import export_path, stats_path
from services.worker.main import JobFailed
from services.worker.reading import Reader, read, search_failures

PROGRESS_SECONDS = 2.0
LAYER_DOC_BATCH = 200  # documents per read of a dependency layer's effective tokens
SIDES = {"target": "目标", "reference": "参照"}
UNITS = {
    "word": "词形",
    "lemma": "词元",
    "pos": "词性",
    "deprel": "依存关系",
    "span_label": "片段标签",
    "relation_label": "关系标签",
}
BY = {**UNITS, "left1": "左一词", "right1": "右一词"}
LIKELIHOODS = {"ll4": "四项式对数似然", "ll2": "二项式对数似然"}
EFFECTS = {
    "dice": "Dice",
    "log_ratio": "Log Ratio",
    "pct_diff": "%DIFF",
    "odds_ratio": "Odds Ratio",
    "mi": "MI",
    "mi3": "MI3",
    "t": "T",
    "z": "Z",
    "logdice": "LogDice",
    "delta_p_node": "ΔP 搭配词→节点",
    "delta_p_coll": "ΔP 节点→搭配词",
}
THRESHOLDS = {
    "all": "全部显示",
    "p05": "p < 0.05",
    "p01": "p < 0.01",
    "p001": "p < 0.001",
    "p0001": "p < 0.0001",
}
MEASURES = {"dice": "Dice", "ll": "LL"}  # translations
TESTS = {
    "wilcoxon": "Wilcoxon 符号秩",
    "mann_whitney": "Mann-Whitney U",
    "spearman": "Spearman ρ",
}
WORDS = "不含标点和数字"
# measures between 0 and 1 in the results that are not paged
FINE = {"ttr", "sttr", "lexical_density"}


def scope_info(db, scope: Scope, corpus) -> dict:
    sub = db.get(Subcorpus, scope.subcorpus_id) if scope.subcorpus_id else None
    info = {
        "corpus_id": str(corpus.id),
        "subcorpus_id": str(sub.id) if sub else None,
        "name": sub.name if sub else corpus.name,
    }
    if scope.filter is not None:
        info["filter"] = scope.filter
    if scope.document_id:
        info["document_id"] = str(scope.document_id)
    return info


class Side:
    """A scope of a statistic: its documents, their words, and what the result says of it."""

    def __init__(self, reader: Reader, scope: Scope):
        db = reader.db
        self.corpus = resolve_scope(db, scope, reader.user, position=True)
        self.scope = scope
        self.info = scope_info(db, scope, self.corpus)
        self.fields = field_types(db, self.corpus.id)
        self.filter = scope_filter(db, scope)
        where = effective.scope_clauses(self.corpus, self.filter, self.fields)
        if scope.document_id:
            where.append(Document.id == scope.document_id)
        rows = db.execute(
            select(Document.id, Document.title, Document.language, Document.meta)
            .where(*where)
            .order_by(Document.created_at, Document.id)
        )
        # {document id: (title, language, metadata)} in corpus order
        docs = {str(i): (t, lg, m or {}) for i, t, lg, m in rows}
        self.seq = reader.words(self.corpus.id, list(docs))
        self.docs = {doc: docs[doc] for doc, _, _ in self.seq.entries}
        self.language = nlp.lang_code(self.corpus.language)

    def sizes(self, part):
        return {d: stats.part_size(n, part) for d, _, n in self.seq.entries}

    @property
    def snapshot(self) -> dict:
        out = {**self.info, "index_version": self.seq.version}
        if self.scope.subcorpus_id:
            out["subcorpus_filter"] = self.filter
        return out

    @property
    def search_scope(self) -> dict:
        return self.scope.model_dump(mode="json", exclude_none=True)

    def with_value(self, field: str, value) -> dict:
        """The scope of a row that stands for a metadata value."""
        return {
            "corpus_id": str(self.corpus.id),
            "filter": {**self.filter, field: value},
            **{
                k: v
                for k, v in self.search_scope.items()
                if k in ("document_id", "position")
            },
        }

    def values(self, field: str) -> dict:
        return {d: meta.get(field) for d, (_, _, meta) in self.docs.items()}

    def numeric(self, field: str) -> bool:
        return self.fields.get(field) == "number"

    def metric_docs(self):
        """engine.metrics.Doc of the documents, with the annotations of the index."""
        from engine.metrics import Doc

        for doc_id, sentences in stats.documents(self.seq):
            yield Doc(doc_id, *self.docs[doc_id], sentences)


def _layer_ids(layers: dict) -> dict:
    return {kind: str(layer.id) for kind, layer in layers.items()}


def _link_layers(table, layers: dict):
    """Rows whose query reads annotation layers name them."""
    for row in table.rows if layers else ():
        if row.get("search_query"):
            row["search_layers"] = _layer_ids(layers)
    return table


def _dependencies(params, layer) -> None:
    """Records where the dependencies of a result come from."""
    params["dependencies"] = (
        {"source": "layer", "layer_id": str(layer.id), "name": layer.name}
        if layer
        else {"source": "index"}
    )


def _stop_words(p):
    return (p.get("stoplist") or {}).get("words")


# ---------------------------------------------------------------- frequency, keywords, n-grams, collocates, breakdown


def _frequency(reader, run, side, params):
    p, seq = run.params, side.seq
    asked = LayersInput.model_validate(p.get("layers") or {})
    layers = effective.check_layers(reader.db, asked, side.corpus, reader.user)
    if p["unit"] in LABEL_UNITS:
        used, items, link = _labels(reader, side, p["unit"], layers)
    else:
        kinds = [
            *(["pos"] if p["unit"] == "pos" or p["pos"] else []),
            *(["dep"] if p["unit"] == "deprel" else []),
        ]
        used = {kind: layers[kind] for kind in kinds if layers[kind]}
        unit = antconc.Unit.of(
            p["unit"], p["pos"], seq.tagset, p["case_sensitive"], used
        )
        if used:
            source = effective.QueryLayers(reader.db, used, list(side.docs))
            items = antconc.LayerItems(
                seq, lambda: seq.layer_items(unit, source), bool(unit.spelled)
            )
        else:
            items = antconc.IndexItems(seq, unit)
        if p["unit"] == "deprel":
            _dependencies(params, used.get("dep"))

        def link(item):
            return unit.slot(item, seq.tagset)

    parts = None
    if p["dispersion"]:
        field = p["parts"].removeprefix("field:")
        values = side.values(field) if field != p["parts"] else None

        def parts(wanted):
            return stats.part_counts(items, p["parts"], wanted, values)

    table = antconc.frequency(
        items.word_list(),
        p["min_freq"],
        p["min_range"],
        _stop_words(p),
        unit=p["unit"],
        case_sensitive=p["case_sensitive"],
        ttr=p["unit"] == "word" and not p["pos"],
        link=link,
        parts=parts,
    )
    return _link_layers(table, used)


def _labels(reader, side, unit, layers):
    """The spans or relations of a layer as items, each at the word its span counts at."""
    kind = unit.split("_")[0]
    layer = layers[kind]
    if layer is None:
        raise JobFailed("INVALID_LAYER", f"缺少 {kind} 标注层")

    def found():
        for label, doc, start, end in effective.label_items(
            reader.db, layer, side.docs
        ):
            number = side.seq.word_number(doc, start, end)
            if number is not None:
                yield label, doc, number

    def link(label):
        """`[标签]` when it finds the spans of this label only: it also finds those of the labels below it."""
        if kind != "span":
            return None
        text = f"[{label}]"
        try:
            slots = query.parse(text, side.seq.tagset).anchor.slots
            span = slots[0][0].span if len(slots) == 1 else None
            same = span and (tuple(span["path"]), span["attrs"]) == ((label,), {})
            if same and effective.resolve_labels(reader.db, layer, (label,)) == {label}:
                return text
        except (query.QueryError, ApiError):
            pass
        return None

    return {kind: layer}, antconc.LayerItems(side.seq, found), link


def _word_list_side(db, list_id) -> tuple[antconc.WordList, dict, dict, str]:
    row = db.get(ReferenceWordlist, list_id)
    if row is None or row.status != "ready":
        raise JobFailed("BE06_NOT_READY", reference_wordlists.NOT_READY)
    entries = reference_wordlists.entries(db, list_id)
    info = {"wordlist": list_id, "name": row.name}
    return (
        antconc.WordList(entries, row.tokens, row.files, None, row.version),
        info,
        {**info, "version": row.version},
        reference_wordlists.LISTS[list_id]["language"],
    )


def _keywords(reader, run, side, params):
    p, ref = run.params, run.params["reference"]
    unit = antconc.Unit.of(p["unit"], None, side.seq.tagset, p["case_sensitive"])
    if ref.get("wordlist"):
        words, info, snapshot, language = _word_list_side(reader.db, ref["wordlist"])
    else:
        other = Side(reader, Scope.model_validate(ref))
        words, info = other.seq.word_list(unit), other.info
        snapshot, language = other.snapshot, other.language
    params["reference"] = info
    params["snapshot"]["reference"] = snapshot
    try:
        table = antconc.keywords(
            side.seq.word_list(unit),
            words,
            likelihood=p["likelihood"],
            threshold=p["threshold"],
            effect=p["effect"],
            show_negative=p["show_negative"],
            min_freq=p["min_freq"],
            min_range=p["min_range"],
            stopwords=_stop_words(p),
            items=p["items"],
            unit=unit,
            link=lambda item: unit.slot(item, side.seq.tagset),
        )
    except antconc.EmptyWords as e:
        name = (side.info if e.side == "target" else info)["name"]
        raise JobFailed(
            "EMPTY_WORDS", f"{SIDES[e.side]}「{name}」中没有可计数的词"
        ) from None
    if side.language and language and side.language != language:
        note = f"目标（{side.language}）与参照（{language}）语言不同"
        table.totals["notes"] = [note]
    return table


def _ngrams(reader, run, side, params):
    p = run.params
    return antconc.ngrams(
        side.seq,
        n=p["n"],
        min_freq=p["min_freq"],
        min_range=p["min_range"],
        contains=p["contains"],
        stopwords=_stop_words(p),
        unit=antconc.Unit.of(p["unit"], None, side.seq.tagset, p["case_sensitive"]),
        pos_pattern=p["pos_pattern"],
    )


def _collocations(reader, run, side, params):
    p = run.params
    plan = reader.plan(p["search"])
    return antconc.collocations(
        side.seq,
        node=plan.request.query,
        hits=reader.hits(plan, max_hits=None),
        window_left=p["window_left"],
        window_right=p["window_right"],
        min_freq=p["min_freq"],
        min_range=p["min_range"],
        likelihood=p["likelihood"],
        threshold=p["threshold"],
        effect=p["effect"],
        stopwords=_stop_words(p),
        unit=antconc.Unit.of(p["unit"], p["pos"], side.seq.tagset, plan.case_sensitive),
    )


def _breakdown(reader, run, side, params):
    p = run.params
    field = p["by"].removeprefix("meta:")
    plan = reader.plan(p["search"])
    hits = reader.hits(plan, max_hits=None)
    used = dict(plan.used_layers)
    if p["by"] == "pos" and plan.layers["pos"]:
        used["pos"] = plan.layers["pos"]
    layers = effective.QueryLayers(reader.db, used, plan.doc_ids) if used else None
    with plan.limit(reader.db, stats.TIMEOUT):
        table = antconc.breakdown(
            side.seq,
            query_text=plan.request.query,
            hits=hits,
            parsed=plan.original,
            no_cross=plan.no_cross,
            tokens=sum(side.sizes(plan.part).values()),
            match=plan.match,
            script_variants=plan.request.script_variants,
            aligned=bool(plan.aligned),
            collocate=bool(plan.collocate),
            position=bool(plan.part),
            by=p["by"],
            min_freq=p["min_freq"],
            min_range=p["min_range"],
            doc_meta={d: meta for d, (_, _, meta) in side.docs.items()},
            numeric=side.numeric(field),
            case_sensitive=plan.case_sensitive,
            layers=layers,
        )
    for row in table.rows:
        if "bin_value" in row:
            row["search_scope"] = side.with_value(field, row.pop("bin_value"))
    return _link_layers(table, used)


# ---------------------------------------------------------------- distribution, translations, comparison


def _distribution(reader, run, side, params):
    p = run.params
    field = p["by"].removeprefix("meta:")
    plan = reader.plan(p["search"])
    hits = reader.hits(plan, max_hits=None)
    if p["by"] == "document":
        table = stats.plot(
            side.seq,
            hits,
            plan.request.query,
            {d: t for d, (t, _, _) in side.docs.items()},
        )
        for row in table.rows:
            row["search_scope"] = {**side.search_scope, "document_id": row["key"]}
        return table
    table = stats.distribution(
        side.seq,
        hits,
        plan.request.query,
        field,
        p["bins"],
        values=side.values(field) if p["by"].startswith("meta:") else None,
        numeric=side.numeric(field),
    )
    for row in table.rows:
        if p["by"] == "position":
            row["search_scope"] = {
                **side.search_scope,
                "position": {"bin": row.pop("bin_index"), "bins": p["bins"]},
            }
        else:
            row["search_scope"] = side.with_value(field, row.pop("bin_value"))
    return table


def _chunks(items, size=2000):
    items = list(items)
    return [items[i : i + size] for i in range(0, len(items), size)]


def _documents_in(db, corpus, language) -> list[str]:
    """Ids of the documents of a corpus in a language."""
    ids = select(Document.id).where(
        Document.corpus_id == corpus.id, Document.language == language
    )
    return [str(i) for i in db.scalars(ids)]


def _values(seq, unit, targets: dict, wanted=None, names=None) -> dict:
    """{(document id, sentence): the words or lemmas of a sentence} of the sentences in targets ({…: sentences}), only
    those in wanted when given. names: engine.translations.Spellings to note how each is written."""
    sentences = defaultdict(set)
    for doc, n in set().union(*targets.values()):
        sentences[doc].add(n)
    out = {}
    for doc, found in stats.sentences(seq, sentences):
        for n, words in found.items():
            values = out[doc, n] = set()
            for word in words:
                value = word.form if unit.name == "word" else word.lemma
                if value is None:
                    continue
                key = value if unit.case_sensitive else value.lower()
                if wanted is None or key in wanted:
                    values.add(key)
                if names is not None:
                    names.add(key, value)
    return out


def _translations(reader, run, side, params):
    """Translation statistics (contracts/p8.md §四, engine.translations): the hits' sentences and the words of the
    sentences aligned to them in the target language, then N and b over the scope."""
    from engine import translations

    db, p = reader.db, run.params
    plan = reader.plan(p["search"])
    rows = reader.hits(plan)
    keys = {(uuid.UUID(r.doc_id), r.sentence) for r in rows}
    sentence_doc = {}  # hit sentence id → document id
    for chunk in _chunks(keys):
        sentence_doc.update(
            db.execute(
                select(Sentence.id, Sentence.document_id).where(
                    tuple_(Sentence.document_id, Sentence.idx).in_(chunk)
                )
            ).all()
        )
    other_s, other_d, link = aliased(Sentence), aliased(Document), SentenceAlignment
    sides = (
        (link.src_sentence_id, link.tgt_sentence_id),
        (link.tgt_sentence_id, link.src_sentence_id),
    )
    # (sentence, the document, number and language of a sentence aligned to it)
    aligned = [
        select(mine, other_s.document_id, other_s.idx, other_d.language)
        .select_from(link)
        .join(other_s, other_s.id == other)
        .join(other_d, other_d.id == other_s.document_id)
        for mine, other in sides
    ]
    # An import commits both sides before the index containing them is ready.
    indexed = side.seq.ix.by_id
    links = []
    for chunk in _chunks(sentence_doc):
        for (mine, _), stmt in zip(sides, aligned):
            links.extend(
                row
                for row in db.execute(stmt.where(mine.in_(chunk)))
                if str(row[1]) in indexed
            )
    lang = p.get("target_language")
    if lang is None:
        others = Counter(
            lg for h, *_, lg in links if lg != side.docs[str(sentence_doc[h])][1]
        )
        lang = others.most_common(1)[0][0] if others else None
    params["target_language"] = lang
    hit_targets = {h: set() for h in sentence_doc}
    for h, doc, n, lg in links:
        if lg == lang:
            hit_targets[h].add((str(doc), n))
    # the scope's sentences aligned to a target-language sentence: N, and b(w) those whose aligned ones hold w
    where = effective.scope_clauses(side.corpus, side.filter, side.fields)
    if side.scope.document_id:
        where.append(Document.id == side.scope.document_id)
    universe = defaultdict(set)
    for (mine, _), stmt in zip(sides, aligned) if lang else ():
        stmt = stmt.join(Sentence, Sentence.id == mine)
        stmt = stmt.join(Document, Document.id == Sentence.document_id)
        stmt = stmt.add_columns(Sentence.document_id)
        for s, doc, n, _, source in db.execute(
            stmt.where(*where, other_d.language == lang)
        ):
            if str(source) in side.docs and str(doc) in indexed:
                universe[s].add((str(doc), n))
    targets = reader.words(side.corpus.id, _documents_in(db, side.corpus, lang))
    unit = antconc.Unit(p["unit"], case_sensitive=plan.case_sensitive)
    names = translations.Spellings()
    a, n = translations.cooccurrence(
        hit_targets, _values(targets, unit, hit_targets, names=names)
    )
    wanted = set(translations.candidates(a, p["min_freq"]))
    b, total = translations.cooccurrence(
        universe, _values(targets, unit, universe, wanted)
    )
    totals = {
        **stats.totals(side.seq),
        "hits": len(rows),
        "hit_sentences": len(sentence_doc),
        "aligned_sentences": n,
        "unaligned": len(sentence_doc) - n,
        "target_language": lang,
        "scope_aligned_sentences": total,
    }
    table = translations.table(
        a,
        n,
        b,
        total,
        query_text=plan.request.query,
        no_cross=plan.no_cross,
        script_variants=plan.request.script_variants,
        unit=unit,
        tagset=targets.tagset,
        measure=p["measure"],
        stopwords=_stop_words(p),
        min_freq=p["min_freq"],
        totals=totals,
        spellings={k: names.all(k) for k in a},
    )
    return table


def _compare(reader, run, side, params):
    """Each item's hits per document, as search counts them, and the words per document of its scope."""
    from engine import compare

    p = run.params
    by, items, numeric = p["by"], [], bool(p["by"])
    for item in p["items"]:
        run.check()
        plan = reader.plan(item["search"])
        one = Side(reader, plan.request.scope)
        hits = Counter(r.doc_id for r in reader.hits(plan))
        numeric = numeric and one.numeric(by)
        items.append(
            {
                "label": item["label"],
                "scope_name": one.info["name"],
                "query": plan.request.query,
                "hits": hits,
                "sizes": one.sizes(plan.part),
                "meta": {d: meta for d, (_, _, meta) in one.docs.items()} if by else {},
                "search_query": plan.request.query,
                "search_scope": one.search_scope,
                "search_layers": _layer_ids(plan.used_layers),
                "corpus_id": str(one.corpus.id),
                "base_filter": one.filter,
            }
        )
    params["item_scopes"] = [it["scope_name"] for it in items]
    parallel = False
    if (
        len(items) == 2
        and not by
        and side.corpus.parallel
        and items[0]["corpus_id"] == items[1]["corpus_id"]
    ):
        a, b = (set(i["sizes"]) for i in items)
        if a and b and a.isdisjoint(b):
            src, tgt = aliased(Sentence), aliased(Sentence)
            links = (
                select(SentenceAlignment.src_sentence_id)
                .join(src, src.id == SentenceAlignment.src_sentence_id)
                .join(tgt, tgt.id == SentenceAlignment.tgt_sentence_id)
                .where(
                    (src.document_id.in_(a) & tgt.document_id.in_(b))
                    | (src.document_id.in_(b) & tgt.document_id.in_(a))
                )
            )
            parallel = reader.db.scalar(links.limit(1)) is not None
    return compare.table(items, by, numeric, p["test"], parallel=parallel)


# ---------------------------------------------------------------- P10 statistics (contracts/p10.md §一、二、五)


def _ticker(run, total):
    """check() for the engine's per-document loops: cancellation, and progress every PROGRESS_SECONDS."""
    state = {"done": 0, "last": time.monotonic()}

    def check():
        run.check()
        state["done"] += 1
        if time.monotonic() - state["last"] >= PROGRESS_SECONDS:
            state["last"] = time.monotonic()
            run.progress(state["done"], total, "计算", "篇")

    return check


def _text_metrics(reader, run, side, params):
    from engine import metrics

    p = run.params
    table = metrics.table(
        side.metric_docs(),
        p["metrics"],
        p["group_by"],
        p["sttr_window"],
        check=_ticker(run, len(side.docs)),
    )
    table.totals = {**stats.totals(side.seq), **table.totals}
    return table


def _vocab_profile(reader, run, side, params):
    from engine import vocab

    db, p = reader.db, run.params
    v = db.get(VocabList, uuid.UUID(p["list_id"]))
    if v is None:
        raise JobFailed("VOCAB_DELETED", "词表已删除")
    levels = select(VocabEntry.form, VocabEntry.level).where(VocabEntry.list_id == v.id)
    params["vocab_list"] = {
        "id": str(v.id),
        "name": v.name,
        "language": v.language,
        "source": v.source,
        "license": v.license,
        "builtin": v.project_id is None,
    }
    table = vocab.profile(
        side.metric_docs(),
        dict(db.execute(levels).all()),
        list(v.levels),
        v.language,
        p["by"],
        check=_ticker(run, len(side.docs)),
    )
    table.totals = {**stats.totals(side.seq), **table.totals}
    return table


def _layer_docs(db, side, layer):
    """engine.metrics.Doc of the documents with the effective dependencies of a layer."""
    from engine.metrics import Doc

    documents = stats.sentences(side.seq)
    for chunk in _chunks([d for d, _, _ in side.seq.entries], LAYER_DOC_BATCH):
        found = effective.dependencies(db, chunk, layer)
        for doc_id, sentences in itertools.islice(documents, len(chunk)):
            own = found.get(doc_id, {})
            linked = [stats.relinked(s, own.get(n, {})) for n, s in sentences.items()]
            yield Doc(doc_id, *side.docs[doc_id], linked)


def _sketch(reader, run, side, params):
    """Word Sketch and sketch diff, on the dependency layer of layers.dep (set by the api for corpora without
    dependencies in the index), else on the index."""
    from engine import sketch

    p = run.params
    tags = set(query.resolve_pos(p["pos"], side.seq.tagset)) if p["pos"] else None
    asked = LayersInput.model_validate(p.get("layers") or {})
    layers = effective.check_layers(reader.db, asked, side.corpus, reader.user)
    dep = layers["dep"]
    _dependencies(params, dep)
    docs = _layer_docs(reader.db, side, dep) if dep else side.metric_docs()
    options = (tags, p["min_freq"], p["top"], _ticker(run, len(side.docs)))
    options += (dep and str(dep.id),)
    if p["method"] == "word_sketch":
        table = sketch.sketch(docs, p["lemma"].strip(), *options)
    else:
        table = sketch.diff(docs, p["lemma_a"].strip(), p["lemma_b"].strip(), *options)
        # A dependency edge can only be approximated by a same-sentence search.
        # Check each distinct query once before publishing either frequency link.
        counts = {}
        for row in table.rows:
            for field, freq in (
                ("search_query", "freq_a"),
                ("search_query_b", "freq_b"),
            ):
                text = row[field]
                if not text:
                    continue
                if text not in counts:
                    definition = {"scope": p["scope"], "query": text}
                    if dep:
                        definition["layers"] = row["search_layers"]
                    try:
                        counts[text] = len(
                            reader.hits(reader.plan({"definition": definition}))
                        )
                    except (ApiError, ValueError, cwb.TooManyHits):
                        counts[text] = None
                if counts[text] != row["values"][freq]:
                    row[field] = None
    table.totals = {**stats.totals(side.seq), **table.totals}
    return table


COMPUTE = {
    "frequency": _frequency,
    "keywords": _keywords,
    "ngrams": _ngrams,
    "collocations": _collocations,
    "breakdown": _breakdown,
    "distribution": _distribution,
    "translations": _translations,
    "compare": _compare,
    "text_metrics": _text_metrics,
    "vocab_profile": _vocab_profile,
    "word_sketch": _sketch,
    "sketch_diff": _sketch,
}


# ---------------------------------------------------------------- the job


def run_stats(run):
    p = run.params
    method = p["method"]
    run.progress(0, None, "计算")

    def compute(reader):
        params = {
            k: v for k, v in p.items() if k not in {"method", "index_version", "origin"}
        }
        if method == "compare":
            scope = p["items"][0]["search"]["definition"]["scope"]
        elif "search" in p:
            scope = p["search"]["definition"]["scope"]
        else:
            scope = p["target"] if method == "keywords" else p["scope"]
        side = Side(reader, Scope.model_validate(scope))
        if method in PAGED:
            params["snapshot"] = {"target": side.snapshot}
        try:
            table = COMPUTE[method](reader, run, side, params)
        except ValueError as e:  # includes query.QueryError
            raise JobFailed("STATS_INVALID", str(e)) from e
        for row in table.rows:
            compact_row(method, params, row)
        return table, {
            "params": params,
            "scope": side.info,
            "index_version": side.seq.version,
        }

    table, read_from = read(run, compute)
    stat_id = uuid.uuid4()
    path = stats_path(stat_id)
    if method in PAGED:
        write_rows(path, table.rows)
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps({"rows": table.rows}, ensure_ascii=False), encoding="utf-8"
        )
    try:
        with transaction() as db:
            run.lock(db)
            db.add(
                StatResult(
                    id=stat_id,
                    project_id=run.project_id,
                    method=method,
                    origin=p.get("origin"),
                    **read_from,
                    totals=table.totals,
                    columns=table.columns,
                    rows_path=str(path),
                    row_count=table.row_count,
                    created_by=run.owner_id,
                )
            )
            run.succeed(db, {"stat_id": str(stat_id)})
    except BaseException:
        unlink_rows(path)
        raise


# ---------------------------------------------------------------- export of a result


def _likelihood_parts(p: dict, totals: dict) -> list[str]:
    parts = [LIKELIHOODS[p["likelihood"]]]
    if not p.get("items"):
        threshold = p["threshold"]
        name = THRESHOLDS[threshold.removesuffix("_bonf")]
        if threshold.endswith("_bonf"):
            name += "（Bonferroni）"
        extra = f"，m = {totals.get('m', 0):,}"
        if (critical := totals.get("critical")) is not None:
            extra += f"，临界值 {critical:.3f}"
        parts.append(f"门槛 {name}{extra}")
    parts.append(f"效应量 {EFFECTS[p['effect']]}")
    return parts


def _conditions(method, p: dict, totals: dict, db) -> list[str]:
    """The parameters of a result, for the first line of its export."""
    parts = []
    if method == "ngrams":
        parts.append(f"n = {p['n']}")
    if method == "collocations":
        parts.append(f"窗口 左 {p['window_left']} / 右 {p['window_right']}")

    def describe(search):
        d = search["definition"]
        return f"查询式 {d['query']}；{condition_text(db, d)}"

    if "search" in p:
        parts.append(describe(p["search"]))
    if p.get("unit"):
        parts.append(f"单位 {UNITS[p['unit']]}")
    if p.get("pos"):
        parts.append(f"词性 {p['pos']}")
    if any(p.get("pos_pattern") or ()):
        parts.append("词性模式 " + " ".join(t or "*" for t in p["pos_pattern"]))
    if p.get("contains"):
        parts.append(f"包含词 {p['contains']}")
    if method in ("keywords", "collocations"):
        parts += _likelihood_parts(p, totals)
    if method == "keywords":
        if p.get("items"):
            parts.append("指定词 " + "、".join(p["items"]))
        elif p["show_negative"]:
            parts.append("负关键词")
    if method == "translations":
        parts.append(f"指标 {MEASURES[p['measure']]}")
        if p.get("target_language"):
            parts.append(f"译文语言 {p['target_language']}")
    if method == "breakdown":
        parts.append(f"按 {BY.get(p['by']) or p['by'].removeprefix('meta:')}")
    if method == "text_metrics":
        if p.get("group_by"):
            parts.append(f"按 {p['group_by']} 分组")
        parts.append(f"STTR 窗口 {p['sttr_window']}")
    if method == "vocab_profile":
        vl = p["vocab_list"]
        names = {"corpus": "全部", "document": "每篇文档"}
        parts.append(f"词表 {vl['name']}（{vl['license'] or '—'}）")
        parts.append(f"按 {names.get(p['by'], p['by'])}")
    if method == "compare":
        items = "、".join(f"{i['label']}：{describe(i['search'])}" for i in p["items"])
        parts.append(f"对比项 {items}")
        if p.get("by"):
            parts.append(f"按 {p['by']}")
        test = totals.get("test") or {}
        if not test.get("reason") and test.get("method") in TESTS:
            parts.append(f"检验 {TESTS[test['method']]}")
    if method == "word_sketch":
        parts.append(f"词元 {p['lemma']}")
    if method == "sketch_diff":
        parts.append(f"词元 {p['lemma_a']} 对 {p['lemma_b']}")
    if dep := p.get("dependencies"):
        layer = dep["source"] == "layer"
        parts.append(f"依存来源 {f'标注层 {dep["name"]}' if layer else '语料自带标注'}")
    if p.get("dispersion"):
        names = {"document": "文档", "segments": "等分 10 段"}
        kind = p["parts"]
        parts.append(f"离散度部分 {names.get(kind) or kind.removeprefix('field:')}")
    if method == "distribution":
        if p["by"] == "position":
            parts += ["按 文档位置", f"区间 {p['bins']}"]
        else:
            parts.append("按 " + ("文档" if p["by"] == "document" else p["by"][5:]))
    if p.get("min_freq") is not None and not p.get("items"):
        parts.append(f"最低频次 {p['min_freq']}")
        if "min_range" in p:
            parts.append(f"最低文档数 {p['min_range']}")
    if p.get("top"):
        parts.append(f"显示前 {p['top']}")
    if "search" not in p and (p.get("unit") or p.get("by")) in (
        "word",
        "lemma",
        "left1",
        "right1",
    ):
        parts.append(f"区分大小写：{'是' if p['case_sensitive'] else '否'}")
    return parts


def _counted(method, p: dict, name: str, totals: dict) -> list[str]:
    """What the scopes of a result hold."""
    if method == "keywords":
        ref, note = p["reference"], WORDS
        if ref.get("wordlist"):
            note = "沿用 AntConc 内置 BE06 的计数，含标点"
        return [
            f"目标：{name}，{totals['target_docs']:,} 篇，{totals['target_tokens']:,} 词（{WORDS}）",
            f"参照：{ref['name']}，{totals['ref_docs']:,} 篇，{totals['ref_tokens']:,} 词（{note}）",
        ]
    docs = totals.get("docs", totals.get("documents"))
    line = f"范围：{name}" + (f"，{docs:,} 篇" if docs is not None else "")
    if "tokens" in totals:
        line += f"，{totals['tokens']:,} 词（{WORDS}）"
    if method == "frequency":
        line += f"，{totals['types']:,} 种"
        if totals.get("ttr") is not None:
            line += f"，TTR {totals['ttr'] * 100:.2f}%"
    elif method == "ngrams":
        line += f"，{p['n']}-gram {totals['ngram_tokens']:,} 个"
        line += f"，{totals['types']:,} 种"
    elif method == "collocations":
        line += f"，节点命中 {totals['node_hits']:,} 次"
        line += f"（列联表放大倍数 S = {totals['scale']}）"
    elif method == "breakdown":
        line += f"，命中 {totals['hits']:,} 次，计入 {totals['counted']:,} 次"
    return [line]


def _head(stat, db=None) -> list[str]:
    p, method, totals = stat.params, stat.method, stat.totals or {}
    conditions = "；".join(_conditions(method, p, totals, db))
    head = [f"统计：{METHODS[method]}（{conditions}）"]
    if method == "translations":
        head.append("说明：按对齐句内共现排序，需核对例句")
    head += _counted(method, p, stat.scope.get("name", ""), totals)
    if totals.get("excluded"):
        head.append(
            f"{totals['excluded']:,} 行因列联表负数格或分母为 0 无法计算，未列出"
        )
    if stoplist := p.get("stoplist"):
        hidden = totals.get("hidden", 0)
        head.append(f"停用词表「{stoplist['name']}」隐藏 {hidden:,} 项，总词数不变")
    if totals.get("truncated"):
        limit = f"只保存并导出前 {antconc.ROW_LIMIT:,} 行"
        head.append(f"结果共 {totals['rows_total']:,} 行，{limit}")
    head += totals.get("notes") or []
    version = stat.index_version or "—"
    if reference := (p.get("snapshot") or {}).get("reference"):
        other = reference.get("index_version") or f"词表 {reference['version']}"
        version = f"目标 {version}，参照 {other}"
    head.append(f"索引版本：{version}；计算时间：{local_time(stat.created_at)}")
    return head


def number_text(v: float, places: int = 3) -> str:
    """Text of a decimal as on the page: zero-padded, with an ASCII minus; what rounds to zero takes no sign."""
    s = f"{v:.{places}f}"
    return s.removeprefix("-") if float(s) == 0 else s


def _places(params: dict, key: str) -> int:
    """Decimals of a column of a paged result; ΔP values are small."""
    return 4 if key == "effect" and params["effect"].startswith("delta_p") else 3


def _title_cells(ws, titles) -> list:
    from services.worker.tasks import excel_safe

    font, cells = Font(name="宋体", bold=True), []
    for title in titles:
        cell = WriteOnlyCell(ws, value=excel_safe(title))
        cell.font = font
        cells.append(cell)
    return cells


def _write_paged_csv(path, header, rows, places, notice) -> int:
    from services.worker.tasks import excel_safe

    count = 0
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerows([[excel_safe(line)] for line in notice] + [[]])
        writer.writerow([excel_safe(h) for h in header])
        for row in rows:
            count += 1
            writer.writerow(
                [
                    number_text(v, n) if isinstance(v, float) else excel_safe(v)
                    for v, n in zip(row, places)
                ]
            )
    return count


def _write_paged_xlsx(path, header, rows, places, sheet, notice) -> int:
    """Unrounded numbers with the decimals of the page as cell format; titles in 宋体, no fills."""
    from services.worker.tasks import excel_safe

    wb = Workbook(write_only=True)
    ws = wb.create_sheet(sheet)
    for line in notice:
        ws.append([excel_safe(line)])
    ws.append([])
    ws.append(_title_cells(ws, header))
    count = 0
    for row in rows:
        count += 1
        out = []
        for v, n in zip(row, places):
            if isinstance(v, float):
                cell = WriteOnlyCell(ws, value=v)
                cell.number_format = "0." + "0" * n
                out.append(cell)
            else:
                out.append(excel_safe(v))
        ws.append(out)
    wb.save(path)
    return count


def run_export_stats(run):
    """The visible rows of a result under what was counted and the source and license lines. The paged results are
    written as they are read, with the decimals of the page; the others carry the query of each row."""
    from services.worker.tasks import _finish_export, _write_docx, source_notice

    with session() as db:
        stat = db.get(StatResult, uuid.UUID(run.params["stat_id"]))
        if not stat:
            raise JobFailed("STAT_DELETED", "统计结果已删除")
        method, params = stat.method, stat.params
        columns, path = stat.columns, Path(stat.rows_path)
        reference = params.get("reference") or {}
        corpora = [stat.scope.get("corpus_id"), reference.get("corpus_id")]
        notice = [*_head(stat, db), *source_notice(db, corpora)]
    run.check()
    name, header = f"统计-{METHODS[method]}", [c["label"] for c in columns]
    keys = [c["key"] for c in columns]
    if method not in PAGED:
        header.append("查询式")
        data = json.loads(path.read_text(encoding="utf-8"))["rows"]
        rows = [_plain_row(keys, expand_row(stat, r)) for r in data]
        _finish_export(run, name, header, rows, notice=notice)
        return
    plot = method == "distribution" and params["by"] == "document"
    if plot:
        header.extend(f"第 {i} 段" for i in range(1, 11))
    if method == "translations":
        header.extend(["查询式", "译文条件"])

    def visible_rows():
        for r in iter_visible_rows(path):
            values = [r["values"].get(k) for k in keys]
            if plot:
                values.extend(r["values"]["segments"])
            if method == "translations":
                search = expand_row(stat, r).get("search") or {}
                condition = search.get("aligned")
                values.extend(
                    [
                        search.get("query"),
                        condition and f"{condition['op']}{condition['query']}",
                    ]
                )
            yield values

    rows = visible_rows()
    places = [_places(params, k) for k in keys] + [0] * (len(header) - len(keys))
    fmt = run.params["format"]
    out = export_path(run.id, fmt)
    out.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "csv":
        exported = _write_paged_csv(out, header, rows, places, notice)
    elif fmt == "xlsx":
        exported = _write_paged_xlsx(out, header, rows, places, name, notice)
    else:
        text = [
            [
                number_text(v, n) if isinstance(v, float) else v
                for v, n in zip(row, places)
            ]
            for row in rows
        ]
        exported = len(text)
        _write_docx(out, name, header, text, notice)
    filename = f"{name}-{datetime.now():%Y%m%d-%H%M}.{fmt}"
    with transaction() as db:
        run.lock(db)
        run.succeed(db, {"rows": exported, "filename": filename})


def _plain_row(keys, row) -> list:
    """Values of a row that is not paged, then its query: decimals at 2 places, 4 for FINE."""
    from services.worker.tasks import _cell

    out = []
    for k in keys:
        v = _cell(row["values"].get(k))
        out.append(round(v, 4 if k in FINE else 2) if isinstance(v, float) else v)
    search = row.get("search") or {}
    out.append(search.get("query"))
    return out


# ---------------------------------------------------------------- tidy data

TIDY_NAME = "tidy_data"
TIDY_METRIC_UNITS = {
    "words": "词",
    "mean_sentence_length": "词/句",
    "mean_dependency_distance": "词",
    "flesch_kincaid_grade": "年级",
}


def _snake(text):
    return re.sub(r"[^\w]+", "_", str(text).strip().lower()).strip("_") or "field"


def run_export_tidy(run):
    """Tidy data (contracts/p10.md §三): one row per document of the scope (corpus order) with its metadata
    fields, words and sentences, per query hits and hits per million words (counted as search counts them),
    and with metrics=true the text metrics (engine.metrics, STTR window 1000). The codebook lists every
    column: name, meaning, unit, query. csv: zip of tidy_data.csv and tidy_data.codebook.csv (UTF-8, no BOM)
    plus source.txt when the corpus has a license; xlsx: sheets data, codebook (and source)."""
    from engine import metrics
    from services.worker.tasks import _cell, safe_rows, source_notice

    p = run.params

    def compute(reader):
        side = Side(reader, Scope.model_validate(p["scope"]))
        counts, queries = [], []
        for i, search in enumerate(p["searches"]):
            run.progress(i, len(p["searches"]), f"统计查询 {i + 1}")
            definition = search["definition"]
            q = definition["query"]
            try:
                with search_failures():
                    plan = reader.plan(search)
                    counts.append(
                        (
                            Counter(r.doc_id for r in reader.hits(plan)),
                            side.sizes(plan.part),
                        )
                    )
                    queries.append(
                        f"查询式：{q}；{condition_text(reader.db, definition)}"
                    )
            except JobFailed as e:
                if e.code == "SEARCH_EXPIRED":
                    raise
                raise JobFailed(e.code, f"{q}：{e.message}") from e
        measured = {}
        if p["metrics"]:
            run.progress(0, len(side.docs), "计算文本指标", "篇")
            check = _ticker(run, len(side.docs))
            for doc in side.metric_docs():
                check()
                measured[doc.id] = metrics.document_metrics(doc)
        docs = [
            (doc, *side.docs[doc], words, sentences)
            for (doc, _, words), sentences in zip(
                side.seq.entries, side.seq.sentence_counts
            )
        ]
        return (
            docs,
            queries,
            counts,
            measured,
            source_notice(reader.db, [side.corpus.id]),
        )

    docs, queries, counts, measured, notice = read(run, compute)
    meta_keys = sorted({k for _, _, _, meta, _, _ in docs for k in meta})
    columns = [  # (name, meaning, unit, query)
        ("document_id", "文档 ID", "", ""),
        ("title", "文档标题", "", ""),
        ("language", "语言代码", "", ""),
    ]
    used = {c[0] for c in columns}
    for k in meta_keys:
        name, n = f"meta_{_snake(k)}", 2
        while name in used:
            name, n = f"meta_{_snake(k)}_{n}", n + 1
        used.add(name)
        columns.append((name, f"元数据字段：{k}", "", ""))
    columns += [
        ("tokens", f"词数，{WORDS}", "词", ""),
        ("sentences", "句数", "句", ""),
    ]
    for i, q in enumerate(queries, 1):
        per_million = f"查询 {i} 每百万词命中数 = 命中数 / 词数 × 10⁶"
        columns += [
            (f"q{i}_hits", f"查询 {i} 的命中数（同检索计数）", "次", q),
            (f"q{i}_pm", per_million, "次/百万词", q),
        ]
    shown = [m for m in metrics.METRICS if m != "sentences"] if p["metrics"] else []
    columns += [(m, metrics.LABELS[m], TIDY_METRIC_UNITS.get(m, ""), "") for m in shown]
    rows = []
    for doc, title, language, meta, words, sentences in docs:
        row = [doc, title, language, *(_cell(meta.get(k)) for k in meta_keys)]
        row += [words, sentences]
        for hits, sizes in counts:
            n = sizes[doc]
            row += [hits[doc], hits[doc] / n * 1e6 if n else None]
        row += [measured[doc][m] for m in shown]
        rows.append(row)
    run.check()
    header = [c[0] for c in columns]
    book_header = ["column", "description", "unit", "query"]
    book = [list(c) for c in columns]
    fmt = p["format"]
    path = export_path(run.id, fmt)
    path.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "zip":

        def csv_bytes(head, body):
            buf = io.StringIO(newline="")
            csv.writer(buf).writerows(safe_rows([head, *body]))
            return buf.getvalue().encode("utf-8")

        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr(f"{TIDY_NAME}.csv", csv_bytes(header, rows))
            z.writestr(f"{TIDY_NAME}.codebook.csv", csv_bytes(book_header, book))
            if notice:
                z.writestr("source.txt", "\n".join(notice) + "\n")
    else:
        wb = Workbook(write_only=True)
        sheets = [("data", header, rows), ("codebook", book_header, book)]
        if notice:
            sheets.append(("source", ["source"], [[line] for line in notice]))
        for name, head, body in sheets:
            ws = wb.create_sheet(name)
            ws.append(_title_cells(ws, head))
            for r in safe_rows(body):
                ws.append(r)
        wb.save(path)
    filename = f"整洁数据-{datetime.now():%Y%m%d-%H%M}.{fmt}"
    result = {"rows": len(rows), "columns": len(columns), "filename": filename}
    with transaction() as db:
        run.lock(db)
        run.succeed(db, result)
