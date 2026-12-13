"""Job handlers. Each handler ends with one transaction that locks the job row,
writes results and marks the job succeeded, so a cancel either wins entirely or not at all."""

import contextlib
import csv
import itertools
import os
import re
import shutil
import time
import uuid
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

from docx import Document as DocxDocument
from docx.oxml.ns import qn
from docx.shared import Pt
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Font
from sqlalchemy import bindparam, func, insert, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from engine import antconc, cwb, nlp, parsers
from engine import model as em
from engine.conllu import write_conllu
from engine.methods import local_time
from engine.parsers import lines
from engine.words import project
from services.api import effective, semantic
from services.api.annotations import (
    add_document_counts,
    document_counts,
    is_zh,
    refresh_progress,
)
from services.api.annotators import layer_annotators
from services.api.corpora import queue_reindex
from services.api.db import session, transaction
from services.api.jobs import corpus_tokens, enqueue, live_index
from services.api.models import (
    Annotation,
    AnnotationLayer,
    Corpus,
    Document,
    Evidence,
    Job,
    Sentence,
    SentenceAlignment,
    StatResult,
    Token,
    User,
)
from services.api.search import (
    UPDATED,
    ExportInput,
    condition_text,
    enrich,
    plan_request,
    search_context,
)
from services.api.storage import (
    corpus_key,
    export_path,
    index_dir,
    index_stage,
    text_path,
)
from services.worker import annot_tasks, kb_tasks
from services.worker.errors import system_failure
from services.worker.main import Cancelled, JobFailed, log
from services.worker.reading import read
from services.worker.stats_tasks import (
    run_export_stats,
    run_export_tidy,
    run_stats,
)

EXPORT_PAGE = 1000
EXPORT_COUNT_TIMEOUT = 600
LOAD_BATCH = 500
# token rows read per index load round; a larger document loads alone
LOAD_TOKENS = 1_000_000
WRITE_SENTENCES = 5000  # sentences (with their tokens) per INSERT round at import
PROGRESS_SECONDS = 2.0


def source_of(doc) -> str:
    """Where the words of a stored document come from (engine.antconc.word_source)."""
    settings = getattr(doc, "import_settings", None)
    return antconc.word_source(doc.language, settings, nlp.lang_code)


def _corpus(db, corpus_id):
    corpus = db.get(Corpus, corpus_id)
    if not corpus:
        raise JobFailed("CORPUS_DELETED", "语料库已删除")
    return corpus


# ---- import ----

SEGMENTATION_UNSUPPORTED_MSG = "保留原分词只用于中文的 TXT、DOCX、PDF 与表格文件"
DUPLICATE_SKIPPED_MSG = "正文已存在，已跳过；要改分词方式，先删除该文档再上传"
NO_SPACE_WARNING = "未检测到空格，整段汉字按一个词计"
LINE_WORDS_WARNING = "词与词之间只有换行，每行按一个词、一句计"
TOKEN_TOO_LONG_MSG = "有超过 1,000 字的词，文本可能未分词，请改用自动分词"
SEGMENTED_RATIO_MIN = 0.3  # §3.3: share of Han pairs separated by whitespace above which a text is segmented
_INLINE_SPACE = re.compile(r"[^\S\r\n]")  # a space or tab, full-width spaces included


def _parse_pairs(run):
    params = run.params
    docs = []
    for i, pair in enumerate(params["pairs"]):
        indexes = {pair[key]["file"] for key in ("source", "target")}
        paths = {j: Path(params["dir"]) / params["files"][j] for j in sorted(indexes)}
        names = "、".join(p.name for p in paths.values())
        run.progress(i, len(params["pairs"]), f"解析 {names}", "对文件")
        try:
            remaining = lines.PAIR_BYTES + 1
            files = {}
            for j, path in paths.items():
                with path.open("rb") as f:
                    data = f.read(remaining)
                remaining -= len(data)
                files[j] = path.name, data
            report, both = lines.check(pair, files, params["metadata"])
        except parsers.ParseError as e:
            raise JobFailed("PARSE_ERROR", str(e)) from e
        except OSError as e:
            raise JobFailed(*system_failure(e, run.kind)) from e
        if report["problems"]:
            message = report["problems"][0]["message"]
            raise JobFailed("PAIR_INVALID", f"{names}：{message}")
        both[0].line_warnings = [f"{names}：{w['message']}" for w in report["warnings"]]
        docs.extend(both)
    return docs, []


def _parse_batch(run, warnings):
    from engine.parsers import tatoeba as tatoeba_parser

    params = run.params
    if params.get("pairs"):
        return _parse_pairs(run)
    folder = Path(params["dir"])
    names = params["files"]
    seg = params.get("segmentation") or "auto"
    is_links = any("links" in n.lower() for n in names)
    if seg == "whitespace" and is_links:
        raise JobFailed("SEGMENTATION_UNSUPPORTED", SEGMENTATION_UNSUPPORTED_MSG)
    # Tatoeba sentences + links files are parsed together as one directory.
    targets = [folder] if is_links else [folder / n for n in names]
    documents, alignments = [], []
    for i, path in enumerate(targets):
        if seg == "whitespace" and (
            path.is_dir()
            or path.suffix.lower() in (".conllu", ".tmx")
            or path.name.lower().endswith(".tsv.bz2")
            or tatoeba_parser.is_tatoeba_file(path)
        ):
            raise JobFailed("SEGMENTATION_UNSUPPORTED", SEGMENTATION_UNSUPPORTED_MSG)
        run.progress(i, len(targets), f"解析 {path.name}", "个文件")
        try:
            if not is_links and not path.stat().st_size:
                raise parsers.NoText()
            docs, links = parsers.parse(
                path,
                language=params["language"],
                metadata=params["metadata"],
                mapping=params.get("mapping"),
            )
            if not docs or not any(d.text.strip() for d in docs):
                raise parsers.NoText()
        except parsers.NoText as e:
            if len(targets) == 1 and path.suffix.lower() == ".pdf" and str(e):
                # A scan uploaded on its own retains the specific OCR explanation.
                raise JobFailed("PARSE_ERROR", str(e)) from e
            warnings.append(f"{path.name}：文件里没有文字，未导入")
            continue
        except parsers.ParseError as e:
            raise JobFailed("PARSE_ERROR", str(e)) from e
        except (
            OSError
        ) as e:  # the upload is gone or unreadable: no server path in the message
            log.exception("reading %s failed", path)
            raise JobFailed(*system_failure(e, run.kind)) from e
        except Exception as e:  # a malformed file must not surface as INTERNAL
            log.exception("parsing %s failed", path)
            raise JobFailed("PARSE_ERROR", f"{path.name} 无法解析：{e}"[:500]) from e
        if path.suffix.lower() == ".tmx":
            other = _unsupported(docs)
            if other:
                raise JobFailed(
                    "LANGUAGE_UNSUPPORTED", f"TMX 含暂不支持的语言：{'、'.join(other)}"
                )
        for d in docs:
            d._upload_file = path.name
        documents += docs
        alignments += links
    if not documents:
        raise JobFailed("EMPTY_IMPORT", "；".join(warnings) or "文件中没有可导入的文本")
    return documents, alignments


def _tokenized(doc):
    """CoNLL-U: tokens and annotation come with the file, so any language is stored as is."""
    return bool(doc.sentences) and all(s.tokens for s in doc.sentences)


def _unsupported(documents):
    """Language codes outside engine.nlp.SUPPORTED among documents that need annotation, sorted."""
    return sorted(
        {
            nlp.lang_code(d.language)
            for d in documents
            if d.language and not _tokenized(d)
        }
        - set(nlp.SUPPORTED)
    )


def _check_upload_language(params):
    """An upload whose given language is not supported fails at once, unless every file is CoNLL-U."""
    language = params.get("language")
    if not language or nlp.lang_code(language) in nlp.SUPPORTED:
        return
    if all(n.lower().endswith(".conllu") for n in params["files"]):
        return
    raise JobFailed("LANGUAGE_UNSUPPORTED", nlp.unsupported_message([language]))


def _check_languages(documents):
    """Documents to annotate: an unsupported language fails the import; documents without a language must
    be detectable (engine.nlp.language_problem), documents with one must not be mostly in another script."""
    other = _unsupported(documents)
    if other:
        raise JobFailed("LANGUAGE_UNSUPPORTED", nlp.unsupported_message(other))
    for d in documents:
        if _tokenized(d):
            continue
        problem = nlp.language_problem(d.text, d.language or None)
        if problem:
            raise JobFailed("LANGUAGE_UNSUPPORTED", f"{d.title}：{problem}")


CONLLU = {"format": "conllu"}  # import settings of documents that arrived tokenized
DUPLICATES_LISTED = 20  # duplicate documents named in the import result
HASH_LOOKUP = 5000  # hashes per lookup query


def _stored_hashes(db, corpus_id, hashes) -> set:
    """Those of hashes that documents of the corpus already have."""
    unique, found = list(set(hashes)), set()
    for i in range(0, len(unique), HASH_LOOKUP):
        found.update(
            db.scalars(
                select(Document.content_hash).where(
                    Document.corpus_id == corpus_id,
                    Document.content_hash.in_(unique[i : i + HASH_LOOKUP]),
                )
            )
        )
    return found


def _aligned_groups(documents, alignments) -> list[list[int]]:
    """Document indexes grouped by sentence alignment (TMX, Tatoeba): linked documents form one group,
    every other document is a group of its own; groups in document order."""
    if documents and hasattr(documents[0], "line_spans"):
        # Line pairs are consecutive, but have no sentence ids until annotation.
        return [[i, i + 1] for i in range(0, len(documents), 2)]
    parent = list(range(len(documents)))

    def root(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    owner = {
        s.external_id: i
        for i, d in enumerate(documents)
        for s in d.sentences
        if s.external_id
    }
    for a in alignments:
        if a.src_external_id in owner and a.tgt_external_id in owner:
            parent[root(owner[a.src_external_id])] = root(owner[a.tgt_external_id])
    groups: dict[int, list[int]] = {}
    for i in range(len(documents)):
        groups.setdefault(root(i), []).append(i)
    return sorted(groups.values())


def _document_hash(doc):
    return getattr(doc, "line_hash", None) or parsers.content_hash(doc.text)


def _skip_duplicates(db, corpus_id, documents, alignments):
    """Leave out documents whose normalized text (engine.parsers.content_hash) is already in the corpus or
    earlier in this batch. Aligned documents (the sides of a TMX or Tatoeba import) are skipped only when
    every side is a duplicate; otherwise all sides are imported, so no alignment is lost. Returns (kept
    documents, sources of the skipped ones: file or "file #row", count skipped because already in corpus)."""
    hashes = [_document_hash(d) for d in documents]
    stored = _stored_hashes(db, corpus_id, hashes)
    seen = set(stored)
    keep = [False] * len(documents)
    in_stored = [False] * len(documents)
    for group in _aligned_groups(documents, alignments):
        if all(hashes[i] in seen for i in group):
            if all(hashes[i] in stored for i in group):
                for i in group:
                    in_stored[i] = True
        else:
            for i in group:
                keep[i] = True
                doc = documents[i]
                if hasattr(doc, "line_hash") and hashes[i] in seen:
                    doc.duplicate_warning = f"{parsers.source_of(doc)} 的正文已在语料中，检索会重复计数；要替换，请先删除旧的两篇"
        seen.update(hashes[i] for i in group)
    kept = [d for d, k in zip(documents, keep) if k]
    skipped = [parsers.source_of(d) for d, k in zip(documents, keep) if not k]
    return kept, skipped, sum(in_stored)


def _write_documents(db, corpus_id, documents, written, conllu=frozenset()):
    """Insert documents/sentences/tokens; returns (sentence ids keyed by external id, words of the documents).
    conllu: id() of the documents that arrived tokenized (CoNLL-U), recorded in their protected import settings."""
    by_external, words = {}, 0
    for doc in documents:
        doc_id = uuid.uuid4()
        path = text_path(corpus_id, doc_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(doc.text, encoding="utf-8", newline="")
        written.append(path)
        if id(doc) in conllu:
            doc.import_settings = CONLLU
        settings = getattr(doc, "import_settings", None) or {}
        # the words its index will hold (contracts/p15.md §7.1)
        count = len(antconc.document_words(doc, source_of(doc)))
        words += count
        db.execute(
            insert(Document),
            {
                "id": doc_id,
                "corpus_id": corpus_id,
                "title": doc.title,
                "language": doc.language,
                "meta": doc.metadata,
                "external_id": doc.external_id,
                "text_path": str(path),
                "content_hash": _document_hash(doc),
                "import_settings": settings,
                "char_count": len(doc.text),
                "sentence_count": len(doc.sentences),
                "token_count": sum(len(s.tokens) for s in doc.sentences),
                "word_count": count,
            },
        )
        for k in range(0, len(doc.sentences), WRITE_SENTENCES):
            part = doc.sentences[k : k + WRITE_SENTENCES]
            ids = db.scalars(
                insert(Sentence).returning(Sentence.id, sort_by_parameter_order=True),
                [
                    {
                        "document_id": doc_id,
                        "idx": k + i,
                        "start_cp": s.start,
                        "end_cp": s.end,
                        "text": doc.text[s.start : s.end],
                    }
                    for i, s in enumerate(part)
                ],
            ).all()
            tokens = [
                {
                    "sentence_id": sid,
                    "idx": j,
                    "start_cp": t.start,
                    "end_cp": t.end,
                    "form": t.form,
                    "pos": t.pos,
                    "lemma": t.lemma,
                    "head": t.head,
                    "deprel": t.deprel,
                }
                for sid, s in zip(ids, part)
                for j, t in enumerate(s.tokens)
            ]
            if tokens:
                db.execute(insert(Token), tokens)
            for sid, s in zip(ids, part):
                if s.external_id:
                    by_external[s.external_id] = sid
    return by_external, words


def _upload_name(d) -> str:
    return getattr(d, "_upload_file", None) or parsers.source_of(d)


def _segmentation_warnings(documents) -> list[str]:
    """contracts/p13.md §3.6: files imported with segmentation=whitespace without a single space or tab (full-width
    spaces included): words one per line (line breaks between 30% or more of the Han pairs, §3.3), or no word
    boundaries at all."""
    by_file: dict[str, list] = {}
    for d in documents:
        by_file.setdefault(_upload_name(d), []).append(d)
    warnings = []
    for fname, docs in by_file.items():
        if any(_INLINE_SPACE.search(d.text) for d in docs):
            continue
        adjacent = newline = 0
        for d in docs:
            a, _, n = nlp.han_gaps(d.text)
            adjacent, newline = adjacent + a, newline + n
        if newline and newline / (adjacent + newline) >= SEGMENTED_RATIO_MIN:
            warnings.append(f"{fname}：{LINE_WORDS_WARNING}")
        else:
            warnings.append(f"{fname}：{NO_SPACE_WARNING}")
    return warnings


def run_import(run):
    corpus_id = uuid.UUID(run.params["corpus_id"])
    segmentation = run.params.get("segmentation") or "auto"
    zh_script = run.params.get("zh_script") or "auto"
    _check_upload_language(run.params)
    warnings = []
    documents, alignments = _parse_batch(run, warnings)
    line_import = bool(run.params.get("pairs"))
    if not line_import and (segmentation == "whitespace" or zh_script != "auto"):
        for d in documents:
            lang = d.language or nlp.detect_language(d.text)
            if _tokenized(d) or nlp.lang_code(lang) != "zh":
                raise JobFailed(
                    "SEGMENTATION_UNSUPPORTED", SEGMENTATION_UNSUPPORTED_MSG
                )
    # the same text twice (already in the corpus, or twice in this batch) is imported once; checked here so
    # duplicates are not annotated, and again under the corpus lock before writing (concurrent imports)
    with session() as db:
        documents, skipped, stored_early = _skip_duplicates(
            db, corpus_id, documents, alignments
        )
    _check_languages(documents)
    # progress in characters so one large document (Tatoeba: one per language) still advances
    chars = sum(len(d.text) for d in documents)
    done, last = 0, 0.0

    def report(offset):
        nonlocal last
        run.check()  # between Stanza chunks
        if time.monotonic() - last >= PROGRESS_SECONDS:
            last = time.monotonic()
            run.progress(done + offset, chars, "分句与标注", "字")

    def downloading(message):  # first use of a Stanza language: "下载 fr 模型"
        run.progress(done, chars, message, "字")

    # language "auto" (or a CSV row without one): detect from the text
    for d in documents:
        if not d.language:
            d.language = nlp.detect_language(d.text)

    # CoNLL-U arrives tokenized and is stored as is, whatever its language
    todo = [d for d in documents if not _tokenized(d)]
    conllu = {id(d) for d in documents if _tokenized(d)}
    for d in todo:
        if nlp.lang_code(d.language) == "zh":
            settings = getattr(d, "import_settings", {})
            script = settings.get("zh_script", zh_script)
            d.import_settings = {
                **settings,
                "segmentation": segmentation,
                "zh_script": script,
                "zh_dict": nlp.zh_dict_for(d.text, script),
            }
    done = chars - sum(len(d.text) for d in todo)
    report(0)
    try:  # Stanza batches paragraphs across documents (many short CSV rows)
        with nlp.notifying(downloading):
            nlp.annotate_many(todo, report)
    except nlp.ModelError as e:
        raise JobFailed("MODEL_UNAVAILABLE", str(e)) from e
    except ValueError as e:  # e.g. a language without an annotation model
        raise JobFailed("ANNOTATE_ERROR", str(e)[:500]) from e
    run.progress(chars, chars, "写入", "字")
    written = []
    try:
        with transaction() as db:
            run.lock(db)
            # one import writes into a corpus at a time (worker and worker-light may run two); the
            # duplicate check is repeated under this lock against what the other one wrote meanwhile
            corpus = db.get(Corpus, corpus_id, with_for_update=True)
            if not corpus:
                raise JobFailed("CORPUS_DELETED", "语料库已删除")
            documents, late, stored_late = _skip_duplicates(
                db, corpus_id, documents, alignments
            )
            # §3.6: only texts still to be written are checked, so a stored duplicate is skipped (§3.5), not failed
            chinese = [d for d in documents if nlp.lang_code(d.language) == "zh"]
            if segmentation == "whitespace":
                for d in chinese:
                    if nlp.zh_overlong_token(d.text):
                        raise JobFailed(
                            "TOKEN_TOO_LONG", f"{_upload_name(d)}：{TOKEN_TOO_LONG_MSG}"
                        )
            skipped += late
            stored_skipped = stored_early + stored_late
            total = len(documents)
            if line_import:
                alignments, aligned_lines = lines.align(documents)
            by_external, words = _write_documents(
                db, corpus_id, documents, written, conllu
            )
            pairs = {
                (by_external[a.src_external_id], by_external[a.tgt_external_id])
                for a in alignments
                if a.src_external_id in by_external and a.tgt_external_id in by_external
            }
            if pairs:
                db.execute(
                    insert(SentenceAlignment),
                    [{"src_sentence_id": s, "tgt_sentence_id": t} for s, t in pairs],
                )
            if pairs or (line_import and documents):
                corpus.parallel = True
            if corpus.language in ("auto", "") and documents:
                shares = Counter()
                for d in documents:
                    shares[nlp.lang_code(d.language)] += len(d.text)
                corpus.language = shares.most_common(1)[0][0] or corpus.language
            # nothing new (all duplicates) leaves a searchable index as it is
            if documents or not live_index(corpus):
                index_job = db.scalar(
                    select(Job).where(
                        Job.kind == "index",
                        Job.state == "queued",
                        Job.params["corpus_id"].astext == str(corpus_id),
                    )
                )
                tokens = corpus_tokens(db, corpus_id)
                if index_job is None:
                    enqueue(
                        db,
                        "index",
                        {"corpus_id": str(corpus_id), "tokens": tokens},
                        run.owner_id,
                        run.project_id,
                    )
                else:
                    index_job.params = {**index_job.params, "tokens": tokens}
            # a searchable corpus keeps serving its old index until the new one is in
            if not live_index(corpus):
                corpus.status = "indexing"
            corpus.error = None
            if segmentation == "whitespace":
                warnings.extend(_segmentation_warnings(chinese))
            result = {
                "documents": total,
                "sentences": sum(len(d.sentences) for d in documents),
                "tokens": words,
                "alignments": len(pairs),
                "skipped_duplicates": len(skipped),
                "duplicates": skipped[:DUPLICATES_LISTED],
            }
            if line_import:
                result["aligned_lines"] = aligned_lines
                for d in documents:
                    warnings.extend(getattr(d, "line_warnings", []))
                    if hasattr(d, "duplicate_warning"):
                        warnings.append(d.duplicate_warning)
            if stored_skipped:
                result["duplicate_message"] = DUPLICATE_SKIPPED_MSG
            if warnings:
                result["warnings"] = warnings
            run.succeed(db, result)
    except BaseException:
        for path in written:
            path.unlink(missing_ok=True)
        raise
    shutil.rmtree(run.params["dir"], ignore_errors=True)


# ---- index ----


def _load_batches(docs):
    """Group (id, token_count) rows into load rounds of at most LOAD_BATCH documents and LOAD_TOKENS
    tokens; a document larger than LOAD_TOKENS is a round of its own."""
    batch, tokens = [], 0
    for doc_id, n in docs:
        if batch and (len(batch) >= LOAD_BATCH or tokens + n > LOAD_TOKENS):
            yield batch
            batch, tokens = [], 0
        batch.append(doc_id)
        tokens += n
    if batch:
        yield batch


def _load_documents(docs, run):
    """Stream (document id, engine Document) from the database in the given order, one load round at a time;
    each Document carries its protected import settings as `import_settings`.
    Rows are read as plain tuples; ORM objects for millions of tokens would not fit in memory. A document
    deleted since the list was read is left out: the deletion queued another index build."""
    total, last = len(docs), time.monotonic()
    done = 0
    for batch in _load_batches(docs):
        run.progress(done, total, "建索引", "篇")
        with session() as db:
            rows = {
                r.id: r
                for r in db.execute(
                    select(
                        Document.id,
                        Document.title,
                        Document.language,
                        Document.meta,
                        Document.external_id,
                        Document.text_path,
                        Document.import_settings,
                    ).where(Document.id.in_(batch))
                )
            }
            sentences = db.execute(
                select(
                    Sentence.id,
                    Sentence.document_id,
                    Sentence.start_cp,
                    Sentence.end_cp,
                )
                .where(Sentence.document_id.in_(batch))
                .order_by(Sentence.document_id, Sentence.idx)
            ).all()
            by_sentence = {}
            for sid, *fields in db.execute(
                select(
                    Token.sentence_id,
                    Token.start_cp,
                    Token.end_cp,
                    Token.form,
                    Token.pos,
                    Token.lemma,
                    Token.head,
                    Token.deprel,
                )
                .join(Sentence, Sentence.id == Token.sentence_id)
                .where(Sentence.document_id.in_(batch))
                .order_by(Token.sentence_id, Token.idx)
                .execution_options(yield_per=50_000)
            ):
                by_sentence.setdefault(sid, []).append(em.Token(*fields))
        by_doc = {}
        for sid, doc_id, a, b in sentences:
            by_doc.setdefault(doc_id, []).append(
                em.Sentence(a, b, by_sentence.pop(sid, []))
            )
        del sentences
        for n, doc_id in enumerate(batch):
            if time.monotonic() - last >= PROGRESS_SECONDS:
                run.progress(done + n, total, "建索引", "篇")
                last = time.monotonic()
            d = rows.get(doc_id)
            try:
                text = d and Path(d.text_path).read_text(encoding="utf-8")
            except FileNotFoundError:
                text = None
            if d is None or text is None:
                log.info("index: document %s deleted meanwhile, left out", doc_id)
                continue
            doc = em.Document(
                title=d.title,
                language=d.language,
                text=text,
                metadata=d.meta,
                sentences=by_doc.pop(doc_id, []),
                external_id=d.external_id,
            )
            doc.import_settings = d.import_settings or {}  # AntConc word source (2.3)
            yield str(doc_id), doc
        done += len(batch)


def run_index(run):
    corpus_id = uuid.UUID(run.params["corpus_id"])
    with transaction() as db:
        corpus = _corpus(db, corpus_id)
        if not live_index(corpus):
            corpus.status = "indexing"
        docs = db.execute(
            select(Document.id, Document.token_count)
            .where(Document.corpus_id == corpus_id)
            .order_by(Document.created_at, Document.id)
        ).all()
    info, word_sources, word_counts = None, Counter(), {}

    def projected(stream):
        for doc_id, doc in stream:
            source = source_of(doc)
            doc = project(doc, source)
            word_sources[source] += 1
            word_counts[doc_id] = sum(len(s.tokens) for s in doc.sentences)
            yield doc_id, doc

    stream = projected(_load_documents(docs, run))
    stage = index_stage(corpus_id, run.id)
    previous = []
    first = next(stream, None)  # None: no documents, or all deleted meanwhile
    if first is not None:
        # documents and their ids from one stream (tee keeps the two in step)
        a, b = itertools.tee(itertools.chain([first], stream))
        info = cwb.build(
            stage,
            corpus_key(corpus_id),
            (doc for _, doc in a),
            (i for i, _ in b),
        )
    _drop_word_index(corpus_id)
    with transaction() as db:
        run.lock(db)
        corpus = _corpus(db, corpus_id)
        docs, sentences = db.execute(
            select(
                func.count(), func.coalesce(func.sum(Document.sentence_count), 0)
            ).where(Document.corpus_id == corpus_id)
        ).one()
        stats = {
            "documents": docs,
            "sentences": int(sentences),
            "tokens": info.tokens if info else 0,
            "word_sources": dict(word_sources),
        }
        if corpus.parallel:
            stats["pairs"] = _pair_count(db, corpus_id)
        corpus.stats = stats
        corpus.meta = corpus_profile(db, corpus, info.tagset if info else None)
        committed = corpus.index_version
        corpus.index_version = info.index_version if info else None
        corpus.status = "ready" if info and info.tokens else "empty"
        corpus.error = None
        if word_counts:
            # A deletion after encoding already queued another build. Update the surviving rows only.
            db.connection().execute(
                update(Document.__table__)
                .where(Document.id == bindparam("doc_id"))
                .values(word_count=bindparam("words")),
                [{"doc_id": uuid.UUID(d), "words": n} for d, n in word_counts.items()],
            )
        semantic.mark_stale(db, corpus)
        run.succeed(db, {**corpus.stats, "index_version": corpus.index_version})
        if info:
            db.flush()
            previous = cwb.publish(
                index_dir(corpus_id),
                corpus_key(corpus_id),
                stage,
                info.index_version,
                committed,
            )
    shutil.rmtree(stage, ignore_errors=True)
    for path in previous:
        shutil.rmtree(path, ignore_errors=True)


def _drop_word_index(corpus_id):
    """Remove the second index, of the words only, that versions before migration 0017 kept for a corpus."""
    root, key = index_dir(corpus_id), f"{corpus_key(corpus_id).lower()}_ac"
    shutil.rmtree(root / key, ignore_errors=True)
    (root / "registry" / key).unlink(missing_ok=True)


def _pair_count(db, corpus_id):
    """Count each aligned line once, other formats once per link."""
    src, tgt = SentenceAlignment.src_sentence_id, SentenceAlignment.tgt_sentence_id
    is_line = Document.import_settings["format"].astext == "lines"
    per_source = (
        select(
            is_line.label("line"),
            func.min(tgt).label("first"),
            func.count().label("links"),
        )
        .join_from(SentenceAlignment, Sentence, Sentence.id == src)
        .join(Document, Document.id == Sentence.document_id)
        .where(Document.corpus_id == corpus_id)
        .group_by(src, is_line)
    ).subquery()
    # All source sentences of a line have exactly the same target sentences.
    return int(
        db.scalar(
            select(
                func.count(per_source.c.first.distinct()).filter(per_source.c.line)
                + func.coalesce(
                    func.sum(per_source.c.links).filter(per_source.c.line.is_not(True)),
                    0,
                )
            )
        )
    )


PROFILE_SENTENCES = 3000


def corpus_profile(db, corpus, tagset):
    """corpus.meta with the index profile filled in: tagset (upos | jieba | mixed, as the query engine
    resolves POS), languages (document language codes by text share), script of the Chinese text
    (simplified | traditional | mixed; absent without enough Chinese) and indexed_at."""
    meta = {
        k: v
        for k, v in (corpus.meta or {}).items()
        if k not in ("tagset", "script", "languages", "indexed_at")
    }
    shares, raw_zh = Counter(), []
    for raw, chars in db.execute(
        select(Document.language, func.sum(Document.char_count))
        .where(Document.corpus_id == corpus.id)
        .group_by(Document.language)
    ):
        code = nlp.lang_code(raw)
        shares[code] += int(chars or 0)
        if code == "zh":
            raw_zh.append(raw)
    if not shares:
        return meta
    meta["languages"] = [c for c, _ in shares.most_common() if c]
    if tagset:
        meta["tagset"] = tagset
    if raw_zh:
        # spread the sample over the whole corpus: the first sentences can be all one script (Tatoeba)
        zh = (
            select(Sentence.id, Sentence.text)
            .join(Document, Document.id == Sentence.document_id)
            .where(Document.corpus_id == corpus.id, Document.language.in_(raw_zh))
            .subquery()
        )
        n = db.scalar(select(func.count()).select_from(zh)) or 0
        step = max(1, n // PROFILE_SENTENCES)
        sample = db.scalars(
            select(zh.c.text)
            .where(func.mod(zh.c.id, step) == 0)
            .limit(PROFILE_SENTENCES)
        ).all()
        script = nlp.detect_script("".join(sample))
        if script:
            meta["script"] = script
    meta["indexed_at"] = datetime.now(UTC).isoformat(timespec="seconds")
    return meta


# ---- export ----

FIXED_COLUMNS = [
    ("hit_id", "命中 ID"),
    ("document_title", "文档"),
    ("document_id", "文档 ID"),
    ("sentence_index", "句序"),
    ("start_cp", "起始码点"),
    ("end_cp", "结束码点"),
    ("kpf", "KPF"),
    ("left", "左语境"),
    ("match", "命中"),
    ("right", "右语境"),
    ("aligned", "对齐句"),
]


def _item_export_row(item, meta_keys):
    values = {
        **item,
        "sentence_index": item["sentence_index"] + 1,  # 句 n in the KWIC, from 1
        "aligned": "\n".join(f"[{a['language']}] {a['text']}" for a in item["aligned"]),
    }
    row = [values.get(key) for key, _ in FIXED_COLUMNS]
    row += [_cell(item["metadata"].get(k)) for k in meta_keys]
    return row


def _hit_meta_keys(db, rows: cwb.RowSet) -> list[str]:
    """Sorted metadata keys of the documents with hits."""
    doc_ids = [uuid.UUID(d) for d in rows.docs]
    keys: set[str] = set()
    for i in range(0, len(doc_ids), 2000):
        batch = doc_ids[i : i + 2000]
        keys.update(
            db.scalars(
                select(func.distinct(func.jsonb_object_keys(Document.meta))).where(
                    Document.id.in_(batch)
                )
            )
        )
    return sorted(keys)


def _cell(value):
    return (
        value if value is None or isinstance(value, str | int | float) else str(value)
    )


FORMULA_START = ("=", "+", "-", "@", "\t", "\r")


def excel_safe(value):
    """Spreadsheet formula injection: text starting with = + - @, a tab or a carriage return gets a leading
    apostrophe so Excel shows it as text; numbers and other values are unchanged."""
    if isinstance(value, str) and value.startswith(FORMULA_START):
        return "'" + value
    return value


def safe_rows(rows):
    return [[excel_safe(v) for v in row] for row in rows]


def _write_csv(path, header, rows, notice=()):
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        if notice:
            writer.writerows([[excel_safe(line)] for line in notice] + [[]])
        writer.writerow([excel_safe(h) for h in header])
        writer.writerows(safe_rows(rows))


def _write_xlsx(path, header, rows, sheet="检索结果", notice=()):
    wb = Workbook(write_only=True)
    ws = wb.create_sheet(sheet)
    title_font = Font(name="宋体", bold=True)
    for line in notice:
        ws.append([excel_safe(line)])
    if notice:
        ws.append([])
    cells = []
    for title in header:
        cell = WriteOnlyCell(ws, value=excel_safe(title))
        cell.font = title_font
        cells.append(cell)
    ws.append(cells)
    for row in rows:
        ws.append([excel_safe(v) for v in row])
    wb.save(path)


SORT_NAMES = {"position": "按出处", "right3": "右 1–3", "left3": "左 1–3"}
SORT_MODES = {"freq": "按模式频次", "alpha": "按字母"}


def _export_result_rows(rows_dir):
    """The compact RowSet of the API's finished result set named by the job (services.api.search.SearchCache), or None
    when there is none or the API has evicted it meanwhile."""
    from services.api.search import SearchCache

    if not rows_dir:
        return None
    path = Path(rows_dir).resolve()
    if path.parent != SearchCache.root().resolve():
        return None
    try:
        return cwb.read_row_set(path)
    except FileNotFoundError:
        return None


def _write_search_export_tmp(
    run,
    fmt: str,
    tmp_path: Path,
    header: list[str],
    batch_iter,
    total_hits: int,
    notice: list[str],
) -> int:
    """Stream batches of export rows to `tmp_path` (`csv` or `xlsx`), checking cancellation between batches (and
    periodically inside XLSX writes) and cleaning up openpyxl's internal worksheet temp file on abort."""
    run.check()
    written = 0
    if fmt == "csv":
        with open(tmp_path, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            if notice:
                writer.writerows([[excel_safe(line)] for line in notice] + [[]])
            writer.writerow([excel_safe(h) for h in header])
            for batch in batch_iter:
                run.check()
                for row in batch:
                    writer.writerow([excel_safe(v) for v in row])
                written += len(batch)
                run.progress(written, total_hits, "导出")
        return written

    wb = Workbook(write_only=True)
    ws = wb.create_sheet("检索结果")
    saved = False
    try:
        title_font = Font(name="宋体", bold=True)
        for line in notice:
            ws.append([excel_safe(line)])
        if notice:
            ws.append([])
        cells = []
        for title in header:
            cell = WriteOnlyCell(ws, value=excel_safe(title))
            cell.font = title_font
            cells.append(cell)
        ws.append(cells)
        for batch in batch_iter:
            run.check()
            for idx_r, row in enumerate(batch):
                if (idx_r & 127) == 0:
                    run.check()
                ws.append([excel_safe(v) for v in row])
            written += len(batch)
            run.progress(written, total_hits, "导出")
        run.check()
        wb.save(tmp_path)
        saved = True
        return written
    finally:
        if not saved:
            with contextlib.suppress(Exception):
                ws.close()
        with contextlib.suppress(Exception):
            wb.close()
        if not saved:
            w_out = getattr(getattr(ws, "_writer", None), "out", None)
            if isinstance(w_out, str):
                with contextlib.suppress(OSError):
                    os.unlink(w_out)


def _publish_search_export(
    run, fmt: str, tmp_path: Path, path: Path, written: int, total_hits: int
) -> None:
    run.check()
    filename = f"检索结果-{datetime.now():%Y%m%d-%H%M}.{fmt}"
    with transaction() as db:
        run.lock(db)
        os.replace(tmp_path, path)
        run.succeed(db, {"rows": written, "hits": total_hits, "filename": filename})


def _export_head(db, corpus, plan, req, counts: cwb.Counts, at):
    """The line above an exported search table: what was searched and counted (as the source lines)."""
    parts = [f"查询式：{req.query}", condition_text(db, plan.definition(), plan.text)]
    sort = SORT_NAMES.get(req.sort) or f"随机（种子 {req.seed}）"
    if req.sort in ("right3", "left3"):
        sort += f"（{SORT_MODES[req.sort_mode]}）"
    ctx = search_context(corpus, None)
    context = "整句" if ctx.unit == "sentence" else f"{ctx.size} 个词"
    parts += [f"排序：{sort}", f"语境：{context}"]
    parts += [f"命中：{counts.hits}", f"句：{counts.sentences}"]
    parts.append(f"文档：{counts.documents}")
    parts.append(f"导出时间：{local_time(at)}")
    parts.append(f"索引版本：{corpus.index_version or '—'}")
    return "；".join(parts)


def run_export(run):
    """Hits of a search (contracts/p15.md §5.2): params.request is the search request. The rows are the API's
    finished result set (params.rows_dir) while the index and the documents are those it was made from, else
    counted here; with a search_id nothing but that search is exported. Text and context are read and streamed
    EXPORT_PAGE rows at a time. The file opens with what was searched and counted, then the source lines."""
    req = ExportInput.model_validate(run.params["request"])
    path = export_path(run.id, req.format)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f".{path.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        counted = read(run, lambda reader: _export_hits(run, reader, req, tmp_path))
        _publish_search_export(run, req.format, tmp_path, path, *counted)
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise


def _export_hits(run, reader, req, tmp_path) -> tuple[int, int]:
    """Write the file → (rows written, hits)."""
    db = reader.db
    corpus, plan = plan_request(db, reader.user, req)
    seq = reader.plan_words(plan)
    made_from = (
        run.params.get("rows_index_version"),
        run.params.get("rows_doc_sig"),
    )
    rows = None
    if made_from == (seq.version, plan.doc_sig):
        rows = _export_result_rows(run.params.get("rows_dir"))
        if (
            rows is None
            and req.search_id
            and run.params.get("rows_dir")
            and plan.reads_annotations
        ):
            raise JobFailed("SEARCH_EXPIRED", "检索结果已失效，请重新检索")
    elif req.search_id:
        raise JobFailed("SEARCH_EXPIRED", UPDATED)
    if rows is None:
        rows = plan.rows(
            db,
            seq,
            reader.keep(plan),
            sort=req.sort,
            sort_mode=req.sort_mode,
            seed=req.seed,
            timeout=EXPORT_COUNT_TIMEOUT,
            cancel=run.cancel,
        )
    counts = cwb.count_rows(rows)
    meta_keys = _hit_meta_keys(db, rows)
    header = [title for _, title in FIXED_COLUMNS] + meta_keys
    head = _export_head(db, corpus, plan, req, counts, datetime.now(UTC))
    notice = [head, *source_notice(db, [corpus.id])]
    # files keep one context whatever the page shows (contracts/p13.md §4.7)
    ctx = search_context(corpus, None)

    def batches():
        for i in range(0, len(rows), EXPORT_PAGE):
            run.check()
            hits = enrich(db, seq.hits(rows[i : i + EXPORT_PAGE], None, ctx))
            yield [_item_export_row(item, meta_keys) for item in hits]

    written = _write_search_export_tmp(
        run, req.format, tmp_path, header, batches(), counts.hits, notice
    )
    return written, counts.hits


SOURCE_FIELDS = (
    ("license", "许可"),
    ("attribution", "署名"),
    ("source_url", "链接"),
    ("version", "版本"),
)


def source_notice(db, corpus_ids):
    """One line per corpus that has a license or attribution (Corpus.meta), for the top of exports."""
    lines = []
    for cid in dict.fromkeys(str(c) for c in corpus_ids if c):
        corpus = db.get(Corpus, uuid.UUID(cid))
        meta = (corpus.meta or {}) if corpus else {}
        if not (meta.get("license") or meta.get("attribution")):
            continue
        parts = [f"来源：{corpus.name}"]
        parts += [f"{label}：{meta[k]}" for k, label in SOURCE_FIELDS if meta.get(k)]
        lines.append("；".join(parts))
    return lines


def _finish_export(run, name, header, rows, extra=None, notice=()):
    """notice: source / license lines written above the table (csv, xlsx) or under the title (docx)."""
    fmt = run.params["format"]
    path = export_path(run.id, fmt)
    path.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "csv":
        _write_csv(path, header, rows, notice)
    elif fmt == "xlsx":
        _write_xlsx(path, header, rows, name, notice)
    else:
        _write_docx(path, name, header, rows, notice)
    filename = f"{name}-{datetime.now():%Y%m%d-%H%M}.{fmt}"
    with transaction() as db:
        run.lock(db)
        run.succeed(db, {"rows": len(rows), **(extra or {}), "filename": filename})


def _write_docx(path, title, header, rows, notice=()):
    """One block per row: the first column as a paragraph, the others as `label：value` lines. 宋体, no fills."""
    doc = DocxDocument()
    normal = doc.styles["Normal"]
    normal.font.name = "宋体"
    normal.element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")
    heading = doc.add_paragraph().add_run(title)
    heading.bold, heading.font.size = True, Pt(16)
    for line in notice:
        doc.add_paragraph(line)
    for i, row in enumerate(rows, 1):
        doc.add_paragraph(f"{i}. {row[0]}")
        for label, value in zip(header[1:], row[1:]):
            if value not in (None, ""):
                doc.add_paragraph(f"{label}：{value}")
    doc.save(path)


def run_export_evidence(run):
    with session() as db:
        items = db.scalars(
            select(Evidence)
            .where(Evidence.project_id == uuid.UUID(run.params["project_id"]))
            .order_by(Evidence.created_at, Evidence.id)
        ).all()
        # source / license lines for the corpora behind pinned hits and stat rows
        corpus_ids = []
        for e in items:
            if e.ref.get("document_id"):
                doc = db.get(Document, uuid.UUID(e.ref["document_id"]))
                corpus_ids.append(doc and doc.corpus_id)
            if e.ref.get("stat_id"):
                stat = db.get(StatResult, uuid.UUID(e.ref["stat_id"]))
                if stat:
                    reference = (stat.params or {}).get("reference") or {}
                    corpus_ids += [
                        stat.scope.get("corpus_id"),
                        reference.get("corpus_id"),
                    ]
        notice = source_notice(db, corpus_ids)
        conditions = {}
        for e in items:
            search = e.ref.get("search")
            if search:
                definition = search if e.kind == "stat_row" else search["definition"]
                conditions[e.id] = (definition["query"], condition_text(db, definition))
    run.check()
    # hits pinned with their sentence (services.api.evidence.sentence_evidence): 原文 is that sentence alone,
    # 命中 the matched text, 译文 the aligned sentences; older items and other kinds keep their text
    header = ["原文", "命中", "译文", "出处", "查询式", "检索条件", "备注"]
    rows = []
    for e in items:
        sentence, (a, b) = e.ref.get("sentence"), e.ref.get("match") or (0, 0)
        aligned = "\n".join(
            f"[{x['language']}] {x['text']}" for x in e.ref.get("aligned") or []
        )
        rows.append(
            [
                sentence or e.text,
                sentence[a:b] if sentence else None,
                aligned or None,
                e.source,
                *conditions.get(e.id, (e.ref.get("search_query"), None)),
                e.note,
            ]
        )
    if run.params["format"] != "docx":
        _finish_export(run, "证据篮", header, rows, notice=notice)
        return
    path = export_path(run.id, "docx")
    path.parent.mkdir(parents=True, exist_ok=True)
    _write_evidence_docx(path, items, header, rows, notice)
    with transaction() as db:
        run.lock(db)
        run.succeed(
            db,
            {
                "rows": len(rows),
                "filename": f"证据篮-{datetime.now():%Y%m%d-%H%M}.docx",
            },
        )


def _write_evidence_docx(path, items, header, rows, notice):
    """Like _write_docx, with the hit in bold inside its sentence and no separate 命中 line."""
    doc = DocxDocument()
    normal = doc.styles["Normal"]
    normal.font.name = "宋体"
    normal.element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")
    heading = doc.add_paragraph().add_run("证据篮")
    heading.bold, heading.font.size = True, Pt(16)
    for line in notice:
        doc.add_paragraph(line)
    for i, (e, row) in enumerate(zip(items, rows), 1):
        p = doc.add_paragraph(f"{i}. ")
        sentence, span = e.ref.get("sentence"), e.ref.get("match")
        if sentence and span:
            a, b = span
            p.add_run(sentence[:a])
            p.add_run(sentence[a:b]).bold = True
            p.add_run(sentence[b:])
        else:
            p.add_run(row[0])
        for label, value in zip(header[2:], row[2:]):
            if value not in (None, ""):
                doc.add_paragraph(f"{label}：{value}")
    doc.save(path)


def _conllu_doc_id(doc, used):
    """`# newdoc id` / sent_id prefix: the document's external id (UD sources) or its title, whitespace as
    `_`; a repeated title gets -2, -3…"""
    base = "_".join((doc.external_id or doc.title or "doc").split()) or "doc"
    out, n = base, 1
    while out in used:
        n += 1
        out = f"{base}-{n}"
    used.add(out)
    return out


def run_export_layer(run):
    """CoNLL-U of a layer's documents with effective values: this layer's confirmed / modified annotations,
    otherwise the system values in `tokens` (for the other kind always the system values). Other formats
    (brat, json, tmx, xlsx): services.worker.annot_tasks."""
    fmt = run.params.get("format", "conllu")
    if fmt != "conllu":
        return annot_tasks.EXPORTS[fmt](run, uuid.UUID(run.params["layer_id"]))
    with session() as db:
        layer = db.get(AnnotationLayer, uuid.UUID(run.params["layer_id"]))
        if not layer:
            raise JobFailed("LAYER_DELETED", "标注层已删除")
        ids = run.params.get("document_ids") or layer.document_ids
        stmt = select(Document).where(Document.corpus_id == layer.corpus_id)
        if ids:
            stmt = stmt.where(Document.id.in_(ids))
        docs = db.scalars(stmt.order_by(Document.created_at, Document.id)).all()
        layers = {"pos": None, "dep": None, layer.kind: effective.eff_layer(layer)}
        name, kind = layer.name, layer.kind
        notice = source_notice(db, [layer.corpus_id])
    parts, sentences, tokens = [f"# {line}\n" for line in notice], 0, 0
    parts.append(f"# 导出范围：{annot_tasks.EXPORT_SCOPE[kind]}\n")
    used = set()
    for i in range(0, len(docs), LOAD_BATCH):
        batch = docs[i : i + LOAD_BATCH]
        run.progress(i, len(docs), "导出")
        with session() as db:
            toks = effective.layer_tokens(db, [d.id for d in batch], layers)
            spans = db.execute(
                select(
                    Sentence.document_id,
                    Sentence.idx,
                    Sentence.start_cp,
                    Sentence.end_cp,
                )
                .where(Sentence.document_id.in_([d.id for d in batch]))
                .order_by(Sentence.document_id, Sentence.idx)
            ).all()
        by_doc = {}
        for doc_id, idx, a, b in spans:
            sent_toks = [em.Token(*t) for t in toks.get(doc_id, {}).get(idx, [])]
            by_doc.setdefault(doc_id, []).append(em.Sentence(a, b, sent_toks))
        out = []
        for d in batch:
            sents = by_doc.get(d.id, [])
            sentences += sum(1 for x in sents if x.tokens)
            tokens += sum(len(x.tokens) for x in sents)
            out.append(
                em.Document(
                    d.title,
                    d.language,
                    Path(d.text_path).read_text(encoding="utf-8"),
                    {},
                    sents,
                    _conllu_doc_id(d, used),
                )
            )
        parts.append(write_conllu(out))
    path = export_path(run.id, "conllu")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(parts), encoding="utf-8", newline="\n")
    safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in name)
    filename = f"{safe}-{datetime.now():%Y%m%d-%H%M}.conllu"
    with transaction() as db:
        run.lock(db)
        run.succeed(db, {"rows": sentences, "tokens": tokens, "filename": filename})


EXPORTS = {
    "search": run_export,
    "stats": run_export_stats,
    "tidy": run_export_tidy,
    "evidence": run_export_evidence,
    "layer": run_export_layer,
    "kb_terms": kb_tasks.run_export_terms,
    "kb_note": kb_tasks.run_export_note,
}


def run_any_export(run):
    EXPORTS[run.params.get("source", "search")](run)


# ---- pre-annotation ----


def _layer(db, layer_id, lock=False):
    layer = db.get(AnnotationLayer, layer_id, with_for_update=lock)
    if not layer:
        raise JobFailed("LAYER_DELETED", "标注层已删除")
    return layer


def _document_tokens(db, doc_id):
    return db.execute(
        select(
            Sentence.idx, Token.idx, Token.id, Token.start_cp, Token.end_cp, Token.form
        )
        .add_columns(Token.pos, Token.lemma, Token.head, Token.deprel)
        .join(Token, Token.sentence_id == Sentence.id)
        .where(Sentence.document_id == doc_id)
        .order_by(Sentence.idx, Token.idx)
    ).all()


def _parse_zh(rows, check=None, tick=None):
    """Stanza zh dependencies for a document's stored jieba tokens → {token id: (head, deprel)}. Parsed in
    chunks of nlp.BATCH sentences; check() runs before each (cancellation), tick(sentences parsed) after each."""
    sentences = {}
    for idx, _, tid, a, b, form, pos, lemma, _, _ in rows:
        sentences.setdefault(idx, []).append((tid, em.Token(a, b, form, pos, lemma)))
    sents = [
        em.Sentence(t[0][1].start, t[-1][1].end, [x for _, x in t])
        for t in sentences.values()
    ]
    for i in range(0, len(sents), nlp.BATCH):
        if check is not None:
            check()
        nlp.annotate_dependencies_zh(
            em.Document("", "zh", "", {}, sents[i : i + nlp.BATCH])
        )
        if tick is not None:
            tick(min(i + nlp.BATCH, len(sents)))
    return {tid: (t.head, t.deprel) for toks in sentences.values() for tid, t in toks}


def _preannotation(kind, doc_id, language, check=None, tick=None):
    """Pre-annotation rows of one document (read and, for Chinese dependencies, parsed outside any lock)
    and the Stanza values to write back into `tokens` ({token id: (head, deprel)} or None)."""
    with session() as db:
        rows = _document_tokens(db, doc_id)
    source, parsed = "system", None
    if (
        kind == "dep"
        and is_zh(language)
        and any(r.deprel is None or r.head is None for r in rows)
    ):
        parsed, source = _parse_zh(rows, check, tick), "model:stanza-zh"
    values = []
    for idx, t_idx, tid, _, _, _, pos, _, head, deprel in rows:
        if kind == "pos":
            label, head = pos, None
        else:
            head, label = parsed[tid] if parsed else (head, deprel)
        values.append(
            {
                "document_id": doc_id,
                "sentence_index": idx,
                "token_index": t_idx + 1,
                "label": label,
                "head": head,
                "model_label": label,
                "model_head": head,
                "source": source,
                "status": "suggested",
            }
        )
    return values, parsed


def _write_preannotation(db, layer_id, values, parsed, annotators):
    conn = db.connection()
    if parsed:  # fill the system layer where it has no dependencies yet
        conn.execute(
            update(Token)
            .where(Token.id == bindparam("tid"))
            .values(
                head=func.coalesce(Token.head, bindparam("h")),
                deprel=func.coalesce(Token.deprel, bindparam("d")),
            ),
            [{"tid": tid, "h": h, "d": d} for tid, (h, d) in parsed.items()],
        )
    if not values:
        return
    stmt = pg_insert(Annotation)
    conn.execute(
        stmt.on_conflict_do_update(
            constraint="uq_annotations_token",
            set_={
                "label": stmt.excluded.label,
                "head": stmt.excluded.head,
                "model_label": stmt.excluded.model_label,
                "model_head": stmt.excluded.model_head,
                "source": stmt.excluded.source,
                "revision": Annotation.revision + 1,
                "updated_at": func.now(),
            },
            where=Annotation.status == "suggested",
        ),
        [
            {"layer_id": layer_id, "annotator_id": a, **v}
            for a in annotators
            for v in values
        ],
    )


def run_preannotate(run):
    """Fill a layer from `tokens` (contracts/p3.md §三): pos = tokens.pos; dep = tokens.head / deprel, or for
    Chinese documents without dependencies Stanza zh over the stored jieba tokens (also written back to
    `tokens`). Re-runs only overwrite tokens still `suggested`. One transaction per document; layer.progress
    adds each document's change and is recounted once at the end. Job progress counts sentences, also within
    a document while Stanza parses it (a corpus of one large document shows progress too)."""
    layer_id = uuid.UUID(run.params["layer_id"])
    with session() as db:
        token_kind = _layer(db, layer_id).kind in ("pos", "dep")
    if not token_kind:
        return annot_tasks.run_preannotate_p5(run)
    with transaction() as db:
        layer = _layer(db, layer_id, lock=True)
        layer.status, layer.error, layer.job_id = "preannotating", None, run.id
        kind = layer.kind
        annotators = layer_annotators(layer)
        ids = run.params.get("document_ids") or layer.document_ids
        stmt = select(Document.id, Document.language, Document.sentence_count).where(
            Document.corpus_id == layer.corpus_id
        )
        if ids:
            stmt = stmt.where(Document.id.in_(ids))
        docs = db.execute(stmt.order_by(Document.created_at, Document.id)).all()
    total = sum(n or 0 for _, _, n in docs)
    reparsed = False

    def reindex(db, layer):
        """The index holds the dependencies of `tokens`, which this job has filled in."""
        if reparsed:
            user = db.get(User, run.owner_id)
            queue_reindex(db, db.get(Corpus, layer.corpus_id), user)

    try:
        done = 0
        for doc_id, language, n in docs:
            run.progress(done, total, "预标", "句")

            def tick(k, base=done):
                run.progress(base + k, total, "依存分析", "句")

            values, parsed = _preannotation(kind, doc_id, language, run.check, tick)
            with transaction() as db:
                layer = _layer(db, layer_id, lock=True)
                before = document_counts(db, layer, doc_id)
                _write_preannotation(db, layer_id, values, parsed, annotators)
                add_document_counts(layer, before, document_counts(db, layer, doc_id))
            reparsed = reparsed or bool(parsed)
            done += n or 0
        with transaction() as db:
            run.lock(db)
            layer = _layer(db, layer_id, lock=True)
            refresh_progress(db, layer)
            layer.status = "ready"
            reindex(db, layer)
            run.succeed(
                db,
                {
                    "layer_id": str(layer_id),
                    "documents": len(docs),
                    "tokens": layer.progress["total"],
                },
            )
    except BaseException as e:
        message = (
            "预标已取消"
            if isinstance(e, Cancelled)
            else (system_failure(e) or (None, getattr(e, "message", str(e))[:500]))[1]
        )
        with transaction() as db:
            layer = db.get(AnnotationLayer, layer_id, with_for_update=True)
            if layer:
                layer.status, layer.error = "failed", message
                reindex(db, layer)
        raise


HANDLERS = {
    "import": run_import,
    "index": run_index,
    "export": run_any_export,
    "stats": run_stats,
    "preannotate": run_preannotate,
    "kb_import": kb_tasks.run_kb_import,
    "kb_summarize": kb_tasks.run_kb_summarize,
    "kb_extract": kb_tasks.run_kb_extract,
}
