"""Sampling search hits for manual coding (contracts/p8.md §五).

POST /projects/{id}/samples draws n hits (equal probability, without replacement, `seed`) from the complete
hits of a query and creates a single-mode span layer with one uncoded span per hit (label "", status
suggested), in sampling order (span ids ascend in that order). Coding is review: the coder sets a label
(modified / confirmed) or rejects the hit (not counted). Spans with label "" are left out of statistics,
agreement and exports. GET /layers/{id}/sample-summary gives the coded proportions with 95% Wilson intervals
and the estimated hit counts.
"""

import contextlib
import math
import random
import secrets
import subprocess
from datetime import UTC, datetime
from operator import attrgetter
from uuid import UUID

from fastapi import APIRouter
from pydantic import Field
from sqlalchemy import and_, select

from engine import antconc, cwb
from engine.model import Context
from services.api import effective
from services.api import search as search_api
from services.api.access import WRITE, load_subcorpus, require_project
from services.api.annotations import (
    empty_progress,
    layer_view,
    load_layer,
    refresh_progress,
)
from services.api.auth import CurrentUser, Db
from services.api.errors import ApiError, not_found
from services.api.label_sets import load_label_set
from services.api.models import AnnotationLayer, Document, Sentence, SpanAnnotation
from services.api.search import (
    COUNT_TIMEOUT,
    AlignedInput,
    LayersInput,
    Scope,
    StrictInput,
    aligned_keep,
    plan_hits,
    searches,
    too_many_text,
)
from services.api.spans import doc_texts, label_ids, span_view
from services.api.subcorpora import project_corpus
from services.api.views import SCHEMA, is_outdated

router = APIRouter(prefix="/api")

Z95 = 1.959963984540054


class SampleLayerInput(StrictInput):
    name: str = Field(min_length=1, max_length=200)
    label_set_id: UUID


class SampleInput(StrictInput):
    scope: Scope
    query: str = Field(min_length=1, max_length=1000)
    aligned: AlignedInput | None = None
    layers: LayersInput | None = None
    n: int = Field(ge=1, le=500)
    seed: int | None = Field(default=None, ge=0, lt=2**31)
    layer: SampleLayerInput


def wilson(k: int, n: int, z: float = Z95) -> tuple[float, float] | tuple[None, None]:
    """95% Wilson score interval of k successes in n trials (Wilson 1927)."""
    if n <= 0:
        return None, None
    p = k / n
    d = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / d
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return max(0.0, centre - half), min(1.0, centre + half)


def _incomplete(message="检索计数未完成，请在计数完成后再抽样"):
    return ApiError(409, "SEARCH_INCOMPLETE", message)


def full_hits(db, user, body: SampleInput):
    """(corpus, every hit of the query in corpus order, a function turning chosen ones into (document id str, sentence
    index, start_cp, end_cp)). A finished result set of the same hits is reused; otherwise the search runs with
    COUNT_TIMEOUT. 409 SEARCH_INCOMPLETE when that is not enough or there are too many hits."""
    corpus, plan = plan_hits(
        db, user, body.scope, body.query, aligned=body.aligned, layers=body.layers
    )
    try:
        seq = plan.words()
        rows = None
        path = (
            None
            if plan.reads_annotations
            else searches.done_rows(plan.key(seq.version))
        )
        if path is not None:
            with contextlib.suppress(FileNotFoundError):
                rows = cwb.read_row_set(path)
        if rows is None:
            keep = aligned_keep(db, plan, COUNT_TIMEOUT)
            rows = plan.rows(db, seq, keep, timeout=COUNT_TIMEOUT)
    except subprocess.TimeoutExpired:
        raise _incomplete() from None
    except cwb.TooManyHits as e:
        raise _incomplete(too_many_text(e)) from None
    except antconc.IndexChanged:
        raise ApiError(409, "INDEX_UPDATING", antconc.INDEX_UPDATING_MESSAGE) from None

    def to_hits(chosen):
        hits = seq.hits(chosen, None, Context(unit="sentence", size=0))
        return [(h.doc_id, h.sentence_index, h.start_cp, h.end_cp) for h in hits]

    # a seed draws the same hits whatever order the stored result set has
    order = attrgetter("match", "matchend", "start", "end", "doc_id")
    return corpus, sorted(rows, key=order), to_hits


def _check_scope(db, project_id, scope: Scope, user):
    if scope.subcorpus_id:
        sub = load_subcorpus(db, scope.subcorpus_id, user)
        if sub.project_id != project_id:
            raise not_found("子库")
    else:
        project_corpus(db, project_id, scope.corpus_id)


@router.post("/projects/{project_id}/samples")
def create_sample(project_id: UUID, body: SampleInput, user: CurrentUser, db: Db):
    require_project(db, project_id, user, WRITE)  # the rule for creating layers
    _check_scope(db, project_id, body.scope, user)
    label_set = load_label_set(db, body.layer.label_set_id, user)
    if label_set.project_id not in (None, project_id):
        raise not_found("标签集")
    if label_set.kind != "span":
        raise ApiError(422, "VALIDATION_ERROR", "抽样编码须使用片段标签集")
    corpus, rows, to_hits = full_hits(db, user, body)
    total = len(rows)
    if total == 0:
        raise ApiError(422, "NO_HITS", "没有命中，无法抽样")
    seed = body.seed if body.seed is not None else secrets.randbelow(2**31)
    picked = random.Random(seed).sample(range(total), min(body.n, total))
    hits = to_hits([rows[i] for i in picked])
    now = datetime.now(UTC)
    layer = AnnotationLayer(
        project_id=project_id,
        corpus_id=corpus.id,
        kind="span",
        name=body.layer.name.strip(),
        label_set_id=label_set.id,
        source_model="human",
        status="ready",
        progress=empty_progress(),
        document_ids=sorted({h[0] for h in hits}),
        created_by=user.id,
        mode="single",
        annotators=[user.id],
        meta={
            "sample": {
                "schema": SCHEMA,
                "query": body.query,
                "scope": body.scope.model_dump(mode="json", exclude_none=True),
                "aligned": body.aligned.model_dump() if body.aligned else None,
                "n": body.n,
                "seed": seed,
                "total_hits": total,
                "created_at": now.isoformat(),
            }
        },
    )
    db.add(layer)
    db.flush()
    db.add_all(
        SpanAnnotation(
            layer_id=layer.id,
            annotator_id=user.id,
            document_id=UUID(doc),
            sentence_index=idx,
            start_cp=start,
            end_cp=end,
            label="",
            attrs={},
            model_label="",  # not hand-made: cannot be deleted, only rejected
            source=f"sample:{seed}",
            status="suggested",
            revision=1,
            updated_by=user.id,
            updated_at=now,
        )
        for doc, idx, start, end in hits
    )
    db.flush()
    refresh_progress(db, layer)
    db.commit()
    return {
        "layer_id": layer.id,
        "sampled": len(hits),
        "total": total,
        "seed": seed,
        "layer": layer_view(db, layer),
    }


def _sample_layer(db, layer_id, user):
    layer = load_layer(db, layer_id, user)
    sample = (layer.meta or {}).get("sample")
    if layer.kind != "span" or not sample:
        raise ApiError(422, "NOT_SAMPLE", "该层不是抽样层")
    return layer, sample


def _spans(db, layer):
    return db.scalars(
        select(SpanAnnotation)
        .where(SpanAnnotation.layer_id == layer.id)
        .order_by(SpanAnnotation.id)
    ).all()


def summary(db, layer, sample) -> dict:
    """An outdated sample was drawn from hits counted by earlier rules: it estimates nothing."""
    outdated = is_outdated(sample)
    spans = _spans(db, layer)
    coded = [s for s in spans if s.status in effective.HUMAN and s.label != ""]
    rejected = sum(s.status == "rejected" for s in spans)
    labels = label_ids(db, layer)
    counts = {}
    for s in coded:
        counts[s.label] = counts.get(s.label, 0) + 1
    order = list(labels) + sorted(k for k in counts if k not in labels)
    n, total = len(coded), sample["total_hits"]
    out = []
    for k in order:
        c = counts.get(k, 0)
        lo, hi = wilson(c, n)
        pct = c / n if n else None
        out.append(
            {
                "label": k,
                "name": labels.get(k, {}).get("name", k),
                "count": c,
                "pct": pct,
                "ci_low": lo,
                "ci_high": hi,
                "estimate": None if pct is None or outdated else round(pct * total),
            }
        )
    return {
        "total_hits": total,
        "sampled": len(spans),
        "coded": n,
        "rejected": rejected,
        "seed": sample.get("seed"),
        "outdated": outdated,
        "labels": out,
    }


@router.get("/layers/{layer_id}/sample-summary")
def sample_summary(layer_id: UUID, user: CurrentUser, db: Db):
    layer, sample = _sample_layer(db, layer_id, user)
    return summary(db, layer, sample)


@router.get("/layers/{layer_id}/sample-items")
def sample_items(layer_id: UUID, user: CurrentUser, db: Db):
    """The sampled spans in sampling order, each with the sentences its hit runs through as one text and, in parallel
    corpora, the sentences aligned to them (as in search hits)."""
    layer, _ = _sample_layer(db, layer_id, user)
    spans = _spans(db, layer)
    by_span = {}  # span id → its sentences in order
    for span_id, s in db.execute(
        select(SpanAnnotation.id, Sentence)
        .join(
            Sentence,
            and_(
                Sentence.document_id == SpanAnnotation.document_id,
                # no more sentences than characters: the index on idx answers this in a document of any length
                Sentence.idx.between(
                    SpanAnnotation.sentence_index,
                    SpanAnnotation.sentence_index
                    + SpanAnnotation.end_cp
                    - SpanAnnotation.start_cp,
                ),
                Sentence.start_cp < SpanAnnotation.end_cp,
            ),
        )
        .where(SpanAnnotation.layer_id == layer.id)
        .order_by(SpanAnnotation.id, Sentence.idx)
    ):
        by_span.setdefault(span_id, []).append(s)
    aligned = search_api.aligned_texts(
        db, {s.id for found in by_span.values() for s in found}
    )
    titles = dict(
        db.execute(
            select(Document.id, Document.title).where(
                Document.id.in_({s.document_id for s in spans})
            )
        ).all()
    )
    across = {s.document_id for s in spans if len(by_span.get(s.id, ())) > 1}
    texts = doc_texts(db, across)
    items = []
    for i, s in enumerate(spans):
        found, view = by_span.get(s.id, []), span_view(s)
        stretch = None
        if found:
            a, b, text = found[0].start_cp, found[-1].end_cp, found[0].text
            if len(found) > 1:
                text = texts[s.document_id][a:b]
            stretch = {"start_cp": a, "end_cp": b, "text": text}
            view["text"] = text[s.start_cp - a : s.end_cp - a]
        items.append(
            {
                "n": i + 1,
                "span": view,
                "document_title": titles.get(s.document_id, ""),
                "sentence": stretch,
                "sentence_end_index": found[-1].idx if found else s.sentence_index,
                "aligned": [x for one in found for x in aligned.get(one.id, [])],
            }
        )
    return {"items": items}
