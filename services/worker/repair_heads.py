"""One-off repair of stored dependency heads (contracts/p15.md §7.3).

Until 2026-12 a supplied sentence that Stanza split into several (Tatoeba, TMX and other sentence-aligned imports)
was stored with the heads of its later parts still numbered from the start of each part. Such a sentence has more
than one root. Each one is annotated again with the corrected engine.nlp; when its tokens come back the same
(position, form, pos, lemma), tokens.head and tokens.deprel are rewritten. Dependency layers were pre-filled from
tokens.head: there `head` and `model_head` change where they still hold the old value, one by one; what a person
entered stays. Tokens and layers of a batch change in one transaction, so a second run, also after an
interruption, finds nothing left to change there.

Skipped: documents imported from CoNLL-U, whose annotations are the file's own, and languages not annotated by
Stanza. The indexes are not rebuilt here.

With the workers stopped, the api upgraded and the new worker image built:
docker compose --env-file deploy/.env -f deploy/compose.yaml run --rm --no-deps worker python -m services.worker.repair_heads --dry-run
"""

import argparse
from collections import Counter

from sqlalchemy import bindparam, func, select, text, tuple_, update

from engine import model as em
from engine import nlp
from services.api.db import session, transaction
from services.api.models import (
    Annotation,
    AnnotationLayer,
    Corpus,
    Document,
    Sentence,
    Token,
)

BATCH = 500  # sentences annotated, compared and written together

CONLLU = "CoNLL-U 导入"
NOT_STANZA = "不由 Stanza 标注"
DIFFERENT = "重新标注的分词不同"


def several_roots(db):
    """Sentences with more than one root, in corpus and text order."""
    ids = (
        select(Token.sentence_id)
        .where(Token.head == 0)
        .group_by(Token.sentence_id)
        .having(func.count() > 1)
    )
    return db.execute(
        select(
            Sentence.id,
            Sentence.document_id,
            Sentence.idx,
            Sentence.start_cp,
            Sentence.text,
            Document.language,
            Document.import_settings["format"].astext.label("format"),
            Corpus.id.label("corpus_id"),
            Corpus.name,
        )
        .join(Document, Document.id == Sentence.document_id)
        .join(Corpus, Corpus.id == Document.corpus_id)
        .where(Sentence.id.in_(ids))
        .order_by(Corpus.created_at, Corpus.id, Sentence.document_id, Sentence.idx)
    ).all()


def annotated(language, texts):
    """Tokens of each text, annotated as supplied sentences; offsets within the text."""
    spans, at = [], 0
    for t in texts:
        spans.append(em.Sentence(at, at + len(t), []))
        at += len(t) + 1
    nlp.annotate(em.Document("", language, "\n".join(texts), {}, spans))
    for span in spans:
        for t in span.tokens:
            t.start -= span.start
            t.end -= span.start
    return [span.tokens for span in spans]


def repair(rows, language, dry_run=False):
    """Counters of one batch of sentences of one corpus and language."""
    new = annotated(language, [r.text for r in rows])
    count = Counter()
    with transaction() as db:
        if dry_run:  # the database itself refuses a write
            db.execute(text("SET TRANSACTION READ ONLY"))
        stored = {}
        for t in db.execute(
            select(Token.__table__)
            .where(Token.sentence_id.in_([r.id for r in rows]))
            .order_by(Token.sentence_id, Token.idx)
        ):
            stored.setdefault(t.sentence_id, []).append(t)
        tokens = []  # values to write
        heads = {}  # (document, sentence, token number) → (old head, new head)
        for row, after in zip(rows, new, strict=True):
            before = stored.get(row.id, [])
            base = row.start_cp
            if [
                (t.start_cp - base, t.end_cp - base, t.form, t.pos, t.lemma)
                for t in before
            ] != [(t.start, t.end, t.form, t.pos, t.lemma) for t in after]:
                count[DIFFERENT] += 1
                continue
            changed = [
                (old, t)
                for old, t in zip(before, after)
                if (old.head, old.deprel) != (t.head, t.deprel)
            ]
            count["repaired" if changed else "unchanged"] += 1
            for old, t in changed:
                count["tokens"] += 1
                count["deprels"] += old.deprel != t.deprel
                tokens.append({"tid": old.id, "h": t.head, "d": t.deprel})
                if old.head != t.head:
                    key = (row.document_id, row.idx, old.idx + 1)
                    heads[key] = (old.head, t.head)
        layers = _layer_values(db, rows[0].corpus_id, heads, count)
        if not dry_run:
            _write(db, tokens, layers)
    return count


def _layer_values(db, corpus_id, heads, count):
    """The annotations of the corpus's dependency layers that still hold an old head, with the values to write."""
    if not heads:
        return []
    out, layers = [], set()
    for a in db.execute(
        select(
            Annotation.id,
            Annotation.layer_id,
            Annotation.document_id,
            Annotation.sentence_index,
            Annotation.token_index,
            Annotation.head,
            Annotation.model_head,
        )
        .join(AnnotationLayer, AnnotationLayer.id == Annotation.layer_id)
        .where(
            AnnotationLayer.corpus_id == corpus_id,
            AnnotationLayer.kind == "dep",
            tuple_(Annotation.document_id, Annotation.sentence_index).in_(
                {(doc, sentence) for doc, sentence, _ in heads}
            ),
        )
    ):
        change = heads.get((a.document_id, a.sentence_index, a.token_index))
        if change is None:
            continue
        old, new = change
        head = new if a.head == old else a.head
        model_head = new if a.model_head == old else a.model_head
        count["layer_head"] += head != a.head
        count["layer_model_head"] += model_head != a.model_head
        count["layer_kept"] += a.head not in (old, new)
        if (head, model_head) != (a.head, a.model_head):
            layers.add(a.layer_id)
            out.append({"aid": a.id, "h": head, "m": model_head})
    count["layer_rows"] += len(out)
    for layer_id in layers:
        count[("layer", layer_id)] = 1
    return out


def _write(db, tokens, layers):
    conn = db.connection()
    if tokens:
        conn.execute(
            update(Token)
            .where(Token.id == bindparam("tid"))
            .values(head=bindparam("h"), deprel=bindparam("d")),
            tokens,
        )
    if layers:
        conn.execute(
            update(Annotation)
            .where(Annotation.id == bindparam("aid"))
            .values(
                head=bindparam("h"),
                model_head=bindparam("m"),
                revision=Annotation.revision + 1,
                updated_at=func.now(),
            ),
            layers,
        )


def run(dry_run=False, say=print):
    """Every corpus; returns {corpus id: Counter}."""
    with session() as db:
        rows = several_roots(db)
    groups, counts, names = {}, {}, {}
    for r in rows:
        names[r.corpus_id] = r.name
        count = counts.setdefault(r.corpus_id, Counter())
        count["sentences"] += 1
        if r.format == "conllu":
            count[CONLLU] += 1
        elif nlp.lang_code(r.language) not in nlp.STANZA_PROCESSORS:
            count[NOT_STANZA] += 1
        else:
            groups.setdefault((r.corpus_id, r.language), []).append(r)
    for (corpus_id, language), todo in groups.items():
        for i in range(0, len(todo), BATCH):
            counts[corpus_id] += repair(todo[i : i + BATCH], language, dry_run)
            done = min(i + BATCH, len(todo))
            say(f"{names[corpus_id]}：{done:,} / {len(todo):,} 句")
    say("试运行，没有写入" if dry_run else "已写入")
    for corpus_id, count in counts.items():
        say(report(names[corpus_id], corpus_id, count, dry_run))
    if not counts:
        say("没有含多个根的句子")
    return counts


def report(name, corpus_id, c, dry_run=False):
    verb = "需修正" if dry_run else "已修正"
    skipped = {k: c[k] for k in (CONLLU, NOT_STANZA, DIFFERENT)}
    reasons = "，".join(f"{k} {n:,}" for k, n in skipped.items() if n)
    layers = sum(1 for k in c if isinstance(k, tuple))
    return (
        f"{name}（{corpus_id}）\n"
        f"  含多个根的句子 {c['sentences']:,}：{verb} {c['repaired']:,}，无需改动 {c['unchanged']:,}，"
        f"跳过 {sum(skipped.values()):,}{f'（{reasons}）' if reasons else ''}\n"
        f"  分词：{verb} {c['tokens']:,}，其中关系也不同 {c['deprels']:,}\n"
        f"  依存标注层：{layers:,} 层 {verb} {c['layer_rows']:,} 条"
        f"（head {c['layer_head']:,}，model_head {c['layer_model_head']:,}），"
        f"head 已由人工改过而保留 {c['layer_kept']:,} 条"
    )


def main():
    parser = argparse.ArgumentParser(description="修正已存的依存支配词序号")
    parser.add_argument("--dry-run", action="store_true", help="只统计，不写入")
    run(parser.parse_args().dry_run)


if __name__ == "__main__":
    main()
