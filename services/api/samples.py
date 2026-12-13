"""Sampling search hits for manual coding (contracts/p15-a.md §四).

POST /projects/{id}/samples draws n hits (equal probability, without replacement, `seed`) from the complete
hits of a query and creates a single-mode span layer with one uncoded span per hit (label "", status
suggested), in sampling order (span ids ascend in that order). Coding is review: the coder sets a label
(modified / confirmed) or rejects the hit (not counted). Spans with label "" are left out of statistics,
agreement and exports. GET /layers/{id}/sample-summary gives the coded proportions with 95% Wilson intervals
and the estimated hit counts.
"""

import math
import random
import secrets
from collections import Counter
from datetime import UTC, datetime
from operator import attrgetter
from uuid import UUID

from fastapi import APIRouter
from pydantic import Field
from sqlalchemy import and_, select

from engine import antconc
from engine.model import Context
from services.api import effective
from services.api import search as search_api
from services.api.access import WRITE, require_project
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
from services.api.search import UPDATED, SearchRef, StrictInput, search_hits
from services.api.spans import doc_texts, label_ids, span_view
from services.api.views import SEARCH_SCHEMA

router = APIRouter(prefix="/api")

Z95 = 1.959963984540054


class SampleLayerInput(StrictInput):
    name: str = Field(min_length=1, max_length=200)
    label_set_id: UUID


class SampleInput(StrictInput):
    search: SearchRef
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


@router.post("/projects/{project_id}/samples")
def create_sample(project_id: UUID, body: SampleInput, user: CurrentUser, db: Db):
    require_project(db, project_id, user, WRITE)  # the rule for creating layers
    label_set = load_label_set(db, body.layer.label_set_id, user)
    if label_set.project_id not in (None, project_id):
        raise not_found("标签集")
    if label_set.kind != "span":
        raise ApiError(422, "VALIDATION_ERROR", "抽样编码须使用片段标签集")
    corpus, seq, rows, record = search_hits(
        db, user, body.search, project_id, require_complete=True
    )
    total = record["counts"]["hits"]
    if total == 0:
        raise ApiError(422, "NO_HITS", "没有命中，无法抽样")
    seed = body.seed if body.seed is not None else secrets.randbelow(2**31)
    picked = random.Random(seed).sample(range(total), min(body.n, total))
    # A seed draws the same hits whatever the presentation order.
    order = attrgetter("match", "matchend", "start", "end", "doc_id")
    ordered = sorted(rows, key=order)
    try:
        hits = seq.hits(
            [ordered[i] for i in picked], None, Context(unit="sentence", size=0)
        )
    except antconc.IndexChanged:
        raise ApiError(409, "SEARCH_EXPIRED", UPDATED) from None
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
        document_ids=sorted({h.doc_id for h in hits}),
        created_by=user.id,
        mode="single",
        annotators=[user.id],
        meta={
            "sample": {
                "schema": SEARCH_SCHEMA,
                "search": record,
                "n": len(hits),
                "seed": seed,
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
            document_id=UUID(h.doc_id),
            sentence_index=h.sentence_index,
            start_cp=h.start_cp,
            end_cp=h.end_cp,
            label="",
            attrs={},
            model_label="",  # not hand-made: cannot be deleted, only rejected
            source=f"sample:{seed}",
            status="suggested",
            revision=1,
            updated_by=user.id,
            updated_at=now,
        )
        for h in hits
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
    spans = _spans(db, layer)
    counts = Counter(s.label for s in spans if s.status in effective.HUMAN and s.label)
    rejected = sum(s.status == "rejected" for s in spans)
    return proportions(
        sample,
        sample["n"] if sample.get("search") else len(spans),
        counts,
        rejected,
        label_ids(db, layer),
    )


def proportions(sample, sampled, counts, rejected, labels):
    """Valid examples are the denominator for proportions. Exclusions count in the sampling base."""
    record = sample.get("search")
    total = record["counts"]["hits"] if record else None
    valid = sum(counts.values())
    reviewed = valid + rejected
    exhaustive = total is not None and reviewed == total
    complete = total is not None and reviewed == sampled and reviewed > 0
    intervals = complete and not exhaustive

    def estimate(count):
        # Round halves up, without float rounding or the ties-to-even rule.
        return (2 * total * count + reviewed) // (2 * reviewed) if complete else None

    rows = []
    for key in list(labels) + sorted(counts.keys() - labels.keys()):
        count = counts.get(key, 0)
        lo = hi = low = high = None
        if intervals:
            lo, hi = wilson(count, valid)
            lower, upper = wilson(count, reviewed)
            low = max(count, math.floor(total * lower))
            high = min(total - reviewed + count, math.ceil(total * upper))
        rows.append(
            {
                "label": key,
                "name": labels.get(key, {}).get("name", key),
                "count": count,
                "pct": count / valid if valid else None,
                "ci_low": lo,
                "ci_high": hi,
                "estimate": estimate(count),
                "estimate_low": low,
                "estimate_high": high,
            }
        )
    return {
        "total_hits": total,
        "sampled": sampled,
        "reviewed": reviewed,
        "valid": valid,
        "rejected": rejected,
        "seed": sample.get("seed"),
        "exhaustive": exhaustive,
        "estimate_valid": estimate(valid),
        "outdated": record is None,
        "labels": rows,
    }


@router.get("/layers/{layer_id}/sample-summary")
def sample_summary(layer_id: UUID, user: CurrentUser, db: Db):
    layer, sample = _sample_layer(db, layer_id, user)
    return summary(db, layer, sample)


@router.get("/layers/{layer_id}/sample-items")
def sample_items(layer_id: UUID, user: CurrentUser, db: Db):
    """The sampled spans in sampling order, each with the sentences its hit runs through as one text and, in parallel
    corpora, the sentences aligned to them (as in search hits)."""
    layer, sample = _sample_layer(db, layer_id, user)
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
    return {"items": items, "search": (sample.get("search") or {}).get("definition")}
