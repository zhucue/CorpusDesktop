"""REFI-QDA exports. Preview and worker resolve the same effective layer data."""

from collections import defaultdict
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func, select

from services.api import effective, search
from services.api.access import load_corpus, load_subcorpus, require_project
from services.api.annotations import load_layer
from services.api.auth import CurrentUser, Db
from services.api.corpora import document_order
from services.api.errors import ApiError, not_found
from services.api.jobs import enqueue
from services.api.metadata import field_types, validate_filter
from services.api.models import Document, LabelSet, SpanAnnotation
from services.api.views import job_view

router = APIRouter(prefix="/api")


class Subset(BaseModel):
    model_config = ConfigDict(extra="forbid")
    subcorpus_id: UUID


class Preview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    corpus_id: UUID
    documents: Literal["coded", "all"] | Subset
    layer_ids: list[UUID]


class Export(Preview):
    software: Literal["maxqda", "atlas", "nvivo", "qualcoder", "other"]


@dataclass
class Selection:
    corpus: str
    scope: str
    documents: list[dict]
    layers: list[dict]
    spans: dict[str, list[dict]]
    skipped: dict[str, int]

    def summary(self):
        return {
            "documents": len(self.documents),
            "characters": sum(d["characters"] for d in self.documents),
            "codes": sum(len(layer["labels"]) for layer in self.layers),
            "segments": sum(map(len, self.spans.values())),
            "skipped": self.skipped,
        }


def select_data(db, project_id, user, body):
    require_project(db, project_id, user)
    corpus = load_corpus(db, body.corpus_id, user)
    if corpus.project_id not in (None, project_id):
        raise not_found("语料库")
    if body.documents == "coded" and not body.layer_ids:
        raise ApiError(422, "VALIDATION_ERROR", "请选择片段标注层")
    layers = []
    spans = defaultdict(list)
    skipped = {"suggested": 0, "uncoded": 0, "outside": 0}
    for key in dict.fromkeys(body.layer_ids):
        layer = load_layer(db, key, user)
        if layer.project_id != project_id:
            raise not_found("标注层")
        if layer.kind != "span" or layer.corpus_id != corpus.id:
            raise ApiError(422, "VALIDATION_ERROR", "请选择该语料的片段标注层")
        labels = list(db.get(LabelSet, layer.label_set_id).labels)
        used = set()
        for row in effective.effective_spans(db, effective.eff_layer(layer)):
            if row["label"]:
                used.add(row["label"])
                spans[str(row["document_id"])].append({**row, "layer_id": str(key)})
        labels.extend(
            {"id": k, "name": k}
            for k in sorted(used - {label["id"] for label in labels})
        )
        layers.append({"id": str(key), "name": layer.name, "labels": labels})
        count = (
            select(func.count())
            .select_from(SpanAnnotation)
            .where(SpanAnnotation.layer_id == key)
        )
        if "sample" in layer.meta:
            skipped["uncoded"] += db.scalar(
                count.where(
                    (SpanAnnotation.status.not_in(effective.HUMAN))
                    | (SpanAnnotation.label == "")
                )
            )
        else:
            skipped["suggested"] += db.scalar(
                count.where(SpanAnnotation.status == "suggested")
            )

    stmt = select(Document).where(Document.corpus_id == corpus.id)
    scope = "全部文档"
    if isinstance(body.documents, Subset):
        sub = load_subcorpus(db, body.documents.subcorpus_id, user)
        if sub.project_id != project_id:
            raise not_found("子库")
        if sub.corpus_id != corpus.id:
            raise ApiError(422, "VALIDATION_ERROR", "请选择该语料的子库")
        validate_filter(sub.filter, field_types(db, corpus.id))
        # Exports work before indexing too: use existing documents as the available set.
        available = {str(i) for i in db.scalars(stmt.with_only_columns(Document.id))}
        ids, _, _ = search.scope_documents(
            db, corpus, search.Scope(subcorpus_id=sub.id), available
        )
        stmt = stmt.where(Document.id.in_(ids))
        scope = f"子库「{sub.name}」"
    elif body.documents == "coded":
        stmt = stmt.where(Document.id.in_(spans.keys()))
        scope = "有编码的文档"
    docs = [
        {
            "id": str(d.id),
            "title": d.title,
            "language": d.language,
            "metadata": d.meta,
            "characters": d.char_count,
            "path": d.text_path,
        }
        for d in db.scalars(stmt.order_by(*document_order()))
    ]
    if not docs:
        raise ApiError(422, "VALIDATION_ERROR", "没有可导出的文档")
    for key in spans.keys() - {d["id"] for d in docs}:
        skipped["outside"] += len(spans.pop(key))
    return Selection(corpus.name, scope, docs, layers, spans, skipped)


@router.post("/projects/{project_id}/qdpx/preview")
def preview(project_id: UUID, body: Preview, user: CurrentUser, db: Db):
    return select_data(db, project_id, user, body).summary()


@router.post("/projects/{project_id}/qdpx")
def export(project_id: UUID, body: Export, user: CurrentUser, db: Db):
    select_data(db, project_id, user, body)
    params = {
        "source": "qdpx",
        "format": "qdpx",
        "request": body.model_dump(mode="json"),
    }
    job = enqueue(db, "export", params, user.id, project_id)
    db.commit()
    return job_view(job)
