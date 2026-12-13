"""Effective annotations in PostgreSQL (contracts/p3.md §二–§三), shared by search, statistics and export.

Effective value of a token for a layer: the annotation's label / head when its status is confirmed or modified;
for a pos layer a rejected annotation means no tag (NULL); otherwise the system value in `tokens` (pos, head,
deprel). Without a layer the system value is used. annotations.token_index is tokens.idx + 1.

Queries (engine.query) reach layers through QueryLayers, documents by id: which tokens satisfy `{pos=}` / `{dep=}`
(pos values arrive already expanded for the corpus tagset) and which spans carry `[标签]`. engine.antconc turns
tokens and spans into words (contracts/p15.md §5.6); attributes without a layer are answered by the index.

P5 (contracts/p5.md): layers with mode = multi keep one set of annotations per annotator. Their effective value
for a target is the adjudication when there is one, else the value all annotators agree on (each annotator's
confirmed / modified value; tokens without agreement fall back to the system value, spans / relations / sentence
pairs without agreement are not effective). In single mode the annotations are shared (annotator = layer creator).
Effective spans and relations: status confirmed or modified. Effective alignments: confirmed or modified, or
still suggested when imported (source = system, from sentence_alignments).
"""

import subprocess
from bisect import bisect_right
from collections import defaultdict
from typing import NamedTuple
from uuid import UUID

from sqlalchemy import (
    Integer,
    Text,
    and_,
    bindparam,
    case,
    cast,
    func,
    null,
    or_,
    select,
    union_all,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import aliased

from services.api.access import require_project
from services.api.errors import ApiError
from services.api.metadata import filter_clause
from services.api.models import (
    Adjudication,
    AlignmentAnnotation,
    Annotation,
    AnnotationLayer,
    Document,
    LabelSet,
    RelationAnnotation,
    Sentence,
    SpanAnnotation,
    Token,
)

HUMAN = ("confirmed", "modified")
LAYER_NAMES = {"pos": "词性", "dep": "依存", "span": "片段", "relation": "关系"}


class EffLayer(NamedTuple):
    """What effective-value queries need to know about a layer; str() is the layer id (cache keys)."""

    id: UUID
    kind: str
    mode: str
    annotators: tuple
    created_by: UUID
    label_set_id: UUID | None
    name: str
    base_layer_id: UUID | None
    level: str | None
    corpus_id: UUID | None = None
    project_id: UUID | None = None

    def __str__(self):
        return str(self.id)


def eff_layer(layer) -> EffLayer:
    multi = layer.mode == "multi"
    return EffLayer(
        layer.id,
        layer.kind,
        layer.mode,
        tuple(layer.annotators or [layer.created_by]) if multi else (layer.created_by,),
        layer.created_by,
        layer.label_set_id,
        layer.name,
        layer.base_layer_id,
        layer.level,
        layer.corpus_id,
        layer.project_id,
    )


def effective_status(model):
    """Rows that count for a layer: confirmed / modified, or imported (source system) and not yet reviewed."""
    return or_(
        model.status.in_(HUMAN),
        and_(model.status == "suggested", model.source == "system"),
    )


BATCH = 20000


def check_layers(db, layers, corpus, user) -> dict:
    """SearchRequest.layers → {"pos", "dep", "span", "relation": EffLayer|None}; each layer must be of that kind,
    on this corpus and readable by the user."""
    out = dict.fromkeys(LAYER_NAMES)
    for kind in out:
        layer_id = getattr(layers, kind, None) if layers else None
        if layer_id is None:
            continue
        layer = db.get(AnnotationLayer, layer_id)
        if not layer or layer.kind != kind or layer.corpus_id != corpus.id:
            raise ApiError(
                422,
                "INVALID_LAYER",
                f"所用的{LAYER_NAMES[kind]}标注层已删除，请重新选择"
                if not layer
                else f"请选择该语料库的{LAYER_NAMES[kind]}标注层",
                {"field": f"layers.{kind}"},
            )
        require_project(db, layer.project_id, user)
        out[kind] = eff_layer(layer)
    return out


def default_layer(db, corpus, user, kind):
    """The most recently updated layer of a kind on the corpus in one of the user's projects (or None)."""
    from services.api.access import token_project
    from services.api.models import Project, ProjectMember

    stmt = (
        select(AnnotationLayer)
        .join(
            ProjectMember,
            and_(
                ProjectMember.project_id == AnnotationLayer.project_id,
                ProjectMember.user_id == user.id,
            ),
        )
        .join(Project, Project.id == AnnotationLayer.project_id)
        .where(
            AnnotationLayer.kind == kind,
            AnnotationLayer.corpus_id == corpus.id,
            Project.deleted_at.is_(
                None
            ),  # soft-deleted projects are gone (access.project_role)
        )
        .order_by(AnnotationLayer.updated_at.desc(), AnnotationLayer.id)
        .limit(1)
    )
    if kind == "span":
        stmt = stmt.where(AnnotationLayer.meta["sample"].is_(None))
    if token_project(user) is not None:
        stmt = stmt.where(AnnotationLayer.project_id == token_project(user))
    layer = db.scalar(stmt)
    return eff_layer(layer) if layer else None


def _multi_tokens(layer: EffLayer):
    """Effective token rows of a multi-annotator layer: adjudications, else values every annotator agrees on."""
    a, j = Annotation, Adjudication
    rejected = a.status == "rejected"
    label = case((rejected, null()), else_=a.label)
    value = func.concat(
        func.coalesce(label, "∅"), "|", func.coalesce(cast(a.head, Text), "")
    )
    key = func.concat(
        cast(a.document_id, Text), ":", a.sentence_index, ":", a.token_index
    )
    adjudicated = select(j.target_key).where(
        j.layer_id == layer.id, j.target_kind == "token"
    )
    consensus = (
        select(
            a.document_id.label("document_id"),
            a.sentence_index.label("sentence_index"),
            a.token_index.label("token_index"),
            func.min(label).label("label"),
            func.min(a.head).label("head"),
            case((func.bool_and(rejected), "rejected"), else_="confirmed").label(
                "status"
            ),
        )
        .where(
            a.layer_id == layer.id,
            a.annotator_id.in_(layer.annotators),
            a.status != "suggested",
            key.not_in(adjudicated),
        )
        .group_by(a.document_id, a.sentence_index, a.token_index)
        .having(
            func.count(a.annotator_id.distinct()) == len(layer.annotators),
            func.count(value.distinct()) == 1,
        )
    )
    final_label = j.final["label"].astext
    adjudications = select(
        cast(func.split_part(j.target_key, ":", 1), PG_UUID),
        cast(func.split_part(j.target_key, ":", 2), Integer),
        cast(func.split_part(j.target_key, ":", 3), Integer),
        final_label,
        cast(j.final["head"].astext, Integer),
        case((final_label.is_(None), "rejected"), else_="confirmed"),
    ).where(j.layer_id == layer.id, j.target_kind == "token")
    return union_all(consensus, adjudications).subquery()


def _join_layer(stmt, layer):
    if getattr(layer, "mode", "single") == "multi":
        sq = _multi_tokens(layer)
        a, cond = sq.c, []
    else:
        a = aliased(Annotation)
        cond = [a.layer_id == getattr(layer, "id", layer)]
        sq = a
    stmt = stmt.outerjoin(
        sq,
        and_(
            *cond,
            a.document_id == Sentence.document_id,
            a.sentence_index == Sentence.idx,
            a.token_index == Token.idx + 1,
        ),
    )
    return stmt, a


def effective(stmt, layers):
    """Outer-join the layers onto a statement over Token ⋈ Sentence; returns (stmt, {pos, dep, head, lemma})."""
    cols = {
        "pos": Token.pos,
        "dep": Token.deprel,
        "head": Token.head,
        "lemma": Token.lemma,
    }
    if layers.get("pos"):
        stmt, a = _join_layer(stmt, layers["pos"])
        cols["pos"] = case(
            (a.status.in_(HUMAN), a.label),
            (a.status == "rejected", null()),
            else_=Token.pos,
        )
    if layers.get("dep"):
        stmt, a = _join_layer(stmt, layers["dep"])
        cols["dep"] = case((a.status.in_(HUMAN), a.label), else_=Token.deprel)
        cols["head"] = case((a.status.in_(HUMAN), a.head), else_=Token.head)
    return stmt, cols


class QueryLayers:
    """engine.antconc.LayerSource: the effective values of the layers a query reads, in the documents of a scope."""

    def __init__(self, db, layers: dict, document_ids: list[str]):
        """layers: {kind: EffLayer} of the layers the query reads."""
        self.db, self.layers = db, layers
        self.document_ids = document_ids
        self.attrs = frozenset({"pos", "dep"} & layers.keys())

    def tokens(self, atom, keys=None):
        """See engine.antconc.LayerSource.tokens."""
        wanted = {k: v for k, v in atom.attrs.items() if k in self.attrs}
        yield from self._read(wanted, "dep" in wanted, keys)

    def values(self, kind, wanted, keys=None):
        """See engine.antconc.LayerSource.values."""
        yield from self._read(wanted, kind == "dep", keys, kind, stream=True)

    def _read(self, wanted, head, keys, kind=None, stream=False):
        if keys is None:
            yield from self._tokens(wanted, head, self._in_scope, kind, stream)
            return
        keys = sorted(keys)
        for i in range(0, len(keys), BATCH):
            docs, sents, toks = zip(*keys[i : i + BATCH])
            c = select(
                func.unnest(
                    cast(bindparam(None, list(docs), ARRAY(Text)), ARRAY(PG_UUID))
                ).label("doc"),
                func.unnest(bindparam(None, list(sents), ARRAY(Integer))).label("s"),
                func.unnest(bindparam(None, list(toks), ARRAY(Integer))).label("t"),
            ).subquery()
            on = and_(
                Sentence.document_id == c.c.doc,
                Sentence.idx == c.c.s,
                Token.idx == c.c.t - 1,
            )
            yield from self._tokens(
                wanted, head, lambda q, c=c, on=on: q.join(c, on), kind
            )

    def _in_scope(self, stmt):
        docs = cast(bindparam(None, self.document_ids, ARRAY(Text)), ARRAY(PG_UUID))
        return stmt.where(Sentence.document_id == func.any(docs))

    def _tokens(self, wanted, head, limit, kind=None, stream=False):
        stmt = limit(
            select(Sentence.document_id, Sentence.idx, Token.idx + 1)
            .select_from(Token)
            .join(Sentence, Sentence.id == Token.sentence_id)
        )
        stmt, cols = effective(stmt, self.layers)
        value = cols[kind] if kind else null()
        stmt = stmt.add_columns(cols["head"] if head else null(), value)
        stmt = stmt.where(*(cols[k].in_(v) for k, v in wanted.items()))
        if kind:
            stmt = stmt.where(value.is_not(None))
        if stream:
            stmt = stmt.execution_options(yield_per=BATCH)
        for doc, *token in self.db.execute(stmt.order_by(Sentence.document_id)):
            yield str(doc), *token

    def spans(self, atom):
        """See engine.antconc.LayerSource.spans; those of the whole corpus, the caller drops other documents."""
        layer = self.layers["span"]
        labels = resolve_labels(self.db, layer, atom.span["path"])
        spans = effective_spans(self.db, layer, None, labels, atom.span["attrs"])
        missing = defaultdict(set)
        for s in spans:
            if s["sentence_index"] is None:
                missing[s["document_id"]].add(s["start_cp"])
        found = {d: sentence_of(self.db, d, cps) for d, cps in missing.items()}
        for s in spans:
            doc, start, n = s["document_id"], s["start_cp"], s["sentence_index"]
            yield str(doc), start, s["end_cp"], found[doc][start] if n is None else n


def scope_clauses(corpus, filt, fields):
    where = [Document.corpus_id == corpus.id]
    if filt:
        where.append(filter_clause(filt, fields))
    return where


def statement_timeout(db, seconds):
    """Context manager: statements inside it run under PostgreSQL statement_timeout = seconds, in a savepoint;
    a statement cancelled for it raises subprocess.TimeoutExpired (the savepoint is rolled back, so the session
    stays usable)."""
    return _StatementTimeout(db, seconds)


class _StatementTimeout:
    def __init__(self, db, seconds):
        self.db, self.seconds = db, seconds

    def __enter__(self):
        self.nested = self.db.begin_nested()
        self.before = self.db.scalar(select(func.current_setting("statement_timeout")))
        ms = str(max(1, int(self.seconds * 1000)))
        self.db.execute(select(func.set_config("statement_timeout", ms, True)))

    def __exit__(self, kind, exc, tb):
        if (
            exc is None
        ):  # back to the value before (the savepoint keeps a local setting)
            self.db.execute(
                select(func.set_config("statement_timeout", self.before, True))
            )
            self.nested.commit()
            return False
        self.nested.rollback()
        if (
            isinstance(exc, OperationalError)
            and getattr(exc.orig, "sqlstate", None) == "57014"
        ):
            raise subprocess.TimeoutExpired("postgresql", self.seconds) from exc
        return False


def layer_tokens(db, document_ids, layers):
    """Effective tokens of documents: {document_id: {sentence_index: [(start, end, form, pos, lemma, head, deprel)]}}."""
    stmt = (
        select(
            Sentence.document_id, Sentence.idx, Token.start_cp, Token.end_cp, Token.form
        )
        .select_from(Token)
        .join(Sentence, Sentence.id == Token.sentence_id)
    )
    stmt, cols = effective(stmt, layers)
    stmt = stmt.add_columns(
        cols["pos"], cols["lemma"], cols["head"], cols["dep"]
    ).where(Sentence.document_id.in_([UUID(str(d)) for d in document_ids]))
    out = {}
    for doc, idx, *tok in db.execute(
        stmt.order_by(Sentence.document_id, Sentence.idx, Token.idx)
    ):
        out.setdefault(doc, {}).setdefault(idx, []).append(tok)
    return out


def dependencies(db, document_ids, layer) -> dict:
    """{document id: {sentence: {token number: (number of the head token or 0, deprel)}}}: the effective dependencies of
    a layer, tokens without one left out."""
    stmt = (
        select(Sentence.document_id, Sentence.idx, Token.idx + 1)
        .select_from(Token)
        .join(Sentence, Sentence.id == Token.sentence_id)
    )
    stmt, cols = effective(stmt, {"dep": layer})
    stmt = stmt.add_columns(cols["head"], cols["dep"]).where(
        Sentence.document_id.in_([UUID(d) for d in document_ids]),
        cols["head"].is_not(None),
    )
    out = {}
    for doc, n, token, head, deprel in db.execute(stmt):
        sentence = out.setdefault(str(doc), {}).setdefault(n, {})
        sentence[token] = head, deprel
    return out


# ---------------------------------------------------------------- P5: spans, relations, alignments


def span_key(document_id, start, end) -> str:
    return f"{document_id}:{start}-{end}"


def parse_span_key(key: str) -> tuple[UUID, int, int]:
    doc, _, rng = key.rpartition(":")
    a, _, b = rng.partition("-")
    return UUID(doc), int(a), int(b)


def relation_key(from_key: str, to_key: str) -> str:
    return f"{from_key}>{to_key}"


def sentence_key(document_id, sentence_index) -> str:
    return f"{document_id}:{sentence_index}"


def pair_key(src_doc, src_idx, tgt_doc, tgt_idx) -> str:
    return f"{src_doc}:{src_idx}>{tgt_doc}:{tgt_idx}"


def _adjudications(db, layer, kind) -> dict:
    return dict(
        db.execute(
            select(Adjudication.target_key, Adjudication.final).where(
                Adjudication.layer_id == layer.id, Adjudication.target_kind == kind
            )
        ).all()
    )


def label_tree(db, label_set_id) -> dict:
    """{label id: {"name", "parent"}} of a label set."""
    s = db.get(LabelSet, label_set_id) if label_set_id else None
    return {
        x["id"]: {"name": x.get("name", x["id"]), "parent": x.get("parent")}
        for x in (s.labels if s else [])
    }


def resolve_labels(db, layer, path) -> set[str]:
    """`[A]` / `[A:B]` → label ids: the label matching the last element (id or name) and its descendants;
    with two elements the first is the layer name, the label set name or an ancestor label."""
    tree = label_tree(db, layer.label_set_id)
    set_name = db.scalar(select(LabelSet.name).where(LabelSet.id == layer.label_set_id))

    def find(x):
        return [k for k, v in tree.items() if x in (k, v["name"])]

    def ancestors(k):
        seen = []
        while (k := tree.get(k, {}).get("parent")) and k not in seen:
            seen.append(k)
        return seen

    *head, last = path
    found = find(last)
    if head:
        outer = head[0]
        if outer not in (layer.name, set_name):
            parents = set(find(outer))
            found = [k for k in found if parents & set(ancestors(k))]
    if not found:
        raise ApiError(
            422, "INVALID_LABEL", f"片段层 {layer.name} 的标签集中没有 {':'.join(path)}"
        )
    return {k for k in tree if k in found or set(found) & set(ancestors(k))}


def _attrs_match(attrs, wanted) -> bool:
    return all(str((attrs or {}).get(k)) in values for k, values in wanted.items())


def _span_dict(s) -> dict:
    return {
        "id": s.id,
        "document_id": s.document_id,
        "sentence_index": s.sentence_index,
        "start_cp": s.start_cp,
        "end_cp": s.end_cp,
        "label": s.label,
        "attrs": s.attrs or {},
    }


def annotator_spans(db, layer, annotators=None, document_ids=None, statuses=HUMAN):
    """Span rows of the layer (optionally of some annotators / documents / statuses)."""
    stmt = select(SpanAnnotation).where(SpanAnnotation.layer_id == layer.id)
    if annotators is not None:
        stmt = stmt.where(SpanAnnotation.annotator_id.in_(list(annotators)))
    if document_ids is not None:
        stmt = stmt.where(SpanAnnotation.document_id.in_(list(document_ids)))
    if statuses is not None:
        stmt = stmt.where(SpanAnnotation.status.in_(statuses))
    return db.scalars(
        stmt.order_by(
            SpanAnnotation.document_id, SpanAnnotation.start_cp, SpanAnnotation.id
        )
    ).all()


def effective_spans(db, layer, document_ids=None, labels=None, attrs=None) -> list:
    """Effective spans [{id, document_id, sentence_index, start_cp, end_cp, label, attrs}] by document and
    position; labels (ids) and attrs ({key: values}) filter them."""
    if layer.mode != "multi":
        stmt = select(SpanAnnotation).where(
            SpanAnnotation.layer_id == layer.id, SpanAnnotation.status.in_(HUMAN)
        )
        if document_ids is not None:
            stmt = stmt.where(SpanAnnotation.document_id.in_(list(document_ids)))
        if labels is not None:
            stmt = stmt.where(SpanAnnotation.label.in_(list(labels)))
        for key, values in (attrs or {}).items():
            stmt = stmt.where(SpanAnnotation.attrs[key].astext.in_(list(values)))
        rows = db.scalars(
            stmt.order_by(
                SpanAnnotation.document_id, SpanAnnotation.start_cp, SpanAnnotation.id
            )
        ).all()
        return [{**_span_dict(s), "note": s.note} for s in rows]
    by_key = defaultdict(lambda: defaultdict(dict))
    sample = {}
    for s in annotator_spans(db, layer, layer.annotators, document_ids):
        k = span_key(s.document_id, s.start_cp, s.end_cp)
        by_key[k][s.annotator_id][s.label] = s
        sample.setdefault(k, s)
    out = []
    adjudicated = _adjudications(db, layer, "span")
    for k, final in adjudicated.items():
        doc, a, b = parse_span_key(k)
        if final.get("label") and (document_ids is None or doc in set(document_ids)):
            first = sample.get(k)
            out.append(
                {
                    "id": first.id if first else None,
                    "document_id": doc,
                    "sentence_index": first.sentence_index if first else None,
                    "start_cp": a,
                    "end_cp": b,
                    "label": final["label"],
                    "attrs": final.get("attrs") or {},
                }
            )
    n = len(layer.annotators)
    for k, per in by_key.items():
        if k in adjudicated or len(per) != n:
            continue
        label_sets = [frozenset(v) for v in per.values()]
        if len(set(label_sets)) != 1:
            continue
        for label in sorted(label_sets[0]):
            out.append(_span_dict(next(iter(per.values()))[label]))
    out = [
        s
        for s in out
        if (labels is None or s["label"] in labels)
        and _attrs_match(s["attrs"], attrs or {})
    ]
    out.sort(key=lambda s: (str(s["document_id"]), s["start_cp"], s["end_cp"]))
    # An agreed or adjudicated span has no shared annotator note.
    for row in out:
        row["note"] = None
    return out


def effective_relations(db, layer, spans=None, endpoints=False) -> list:
    """Effective relations of a relation layer → [{id, label, from: span, to: span}], endpoints among the
    effective spans of the base layer (`spans`, computed when omitted). endpoints=True (exports): a relation
    whose endpoint span is not effective is kept with that span row, marked "effective": False."""
    base = db.get(AnnotationLayer, layer.base_layer_id)
    if base is None:
        return []
    if spans is None:
        spans = effective_spans(db, eff_layer(base))
    by_extent = {}
    for s in spans:
        by_extent.setdefault(span_key(s["document_id"], s["start_cp"], s["end_cp"]), s)
    f, t = aliased(SpanAnnotation), aliased(SpanAnnotation)
    stmt = (
        select(RelationAnnotation, f, t)
        .join(f, f.id == RelationAnnotation.from_span_id)
        .join(t, t.id == RelationAnnotation.to_span_id)
        .where(
            RelationAnnotation.layer_id == layer.id,
            RelationAnnotation.status.in_(HUMAN),
        )
        .order_by(RelationAnnotation.id)
    )
    if layer.mode == "multi":
        stmt = stmt.where(RelationAnnotation.annotator_id.in_(list(layer.annotators)))
    per = defaultdict(lambda: defaultdict(set))
    first, rows = {}, {}
    for r, a, b in db.execute(stmt).all():
        ka = span_key(a.document_id, a.start_cp, a.end_cp)
        kb = span_key(b.document_id, b.start_cp, b.end_cp)
        k = relation_key(ka, kb)
        per[k][r.annotator_id].add(r.label)
        first.setdefault((k, r.label), r.id)
        rows.setdefault(ka, a)
        rows.setdefault(kb, b)
    chosen = []
    if layer.mode != "multi":
        chosen = [
            (k, label) for k, v in per.items() for ls in v.values() for label in ls
        ]
    else:
        adjudicated = _adjudications(db, layer, "relation")
        for k, final in adjudicated.items():
            if final.get("label"):
                chosen.append((k, final["label"]))
        for k, v in per.items():
            sets = [frozenset(x) for x in v.values()]
            if (
                k not in adjudicated
                and len(v) == len(layer.annotators)
                and len(set(sets)) == 1
            ):
                chosen += [(k, label) for label in sorted(sets[0])]

    def end(key):
        if key in by_extent:
            return by_extent[key]
        if endpoints and key in rows:
            return {
                **_span_dict(rows[key]),
                "status": rows[key].status,
                "effective": False,
            }
        return None

    out = []
    for k, label in chosen:
        a, _, b = k.partition(">")
        if end(a) and end(b):
            out.append(
                {
                    "id": first.get((k, label)),
                    "label": label,
                    "from": end(a),
                    "to": end(b),
                }
            )
    out.sort(
        key=lambda r: (
            str(r["from"]["document_id"]),
            r["from"]["start_cp"],
            r["to"]["start_cp"],
        )
    )
    return out


def _pairs_of(rows):
    """Alignment rows → {pair key: {"pair": (src doc, src idx, tgt doc, tgt idx), "links": set, "score"}}."""
    out = {}
    for r in rows:
        pk = pair_key(
            r.src_document_id,
            r.src_sentence_index,
            r.tgt_document_id,
            r.tgt_sentence_index,
        )
        entry = out.setdefault(
            pk,
            {
                "pair": (
                    r.src_document_id,
                    r.src_sentence_index,
                    r.tgt_document_id,
                    r.tgt_sentence_index,
                ),
                "links": set(),
                "score": None,
                "has_pair_row": False,
            },
        )
        if r.src_tokens:
            entry["links"].add(
                (tuple(sorted(r.src_tokens)), tuple(sorted(r.tgt_tokens)))
            )
        else:
            entry["has_pair_row"] = True
            entry["score"] = r.score
    return out


def _alignment_view(entry) -> dict:
    sd, si, td, ti = entry["pair"]
    return {
        "src_document_id": sd,
        "src_sentence_index": si,
        "tgt_document_id": td,
        "tgt_sentence_index": ti,
        "links": sorted(entry["links"]),
        "score": entry["score"],
    }


def effective_alignments(db, layer, src_document_ids=None) -> list:
    """Effective sentence pairs [{src_document_id, src_sentence_index, tgt_document_id, tgt_sentence_index,
    links: [(src tokens, tgt tokens)], score}] in source order. A pair is effective when its pair row is, or (word
    layers) when it has effective links; links are those of effective link rows."""
    stmt = select(AlignmentAnnotation).where(
        AlignmentAnnotation.layer_id == layer.id, effective_status(AlignmentAnnotation)
    )
    if src_document_ids is not None:
        stmt = stmt.where(
            AlignmentAnnotation.src_document_id.in_(list(src_document_ids))
        )
    if layer.mode != "multi":
        pairs = _pairs_of(db.scalars(stmt).all())
        out = [_alignment_view(e) for e in pairs.values()]
    else:
        out = _multi_alignments(
            db,
            layer,
            db.scalars(
                stmt.where(AlignmentAnnotation.annotator_id.in_(list(layer.annotators)))
            ).all(),
            src_document_ids,
        )
    out.sort(
        key=lambda p: (
            str(p["src_document_id"]),
            p["src_sentence_index"],
            str(p["tgt_document_id"]),
            p["tgt_sentence_index"],
        )
    )
    return out


def _multi_alignments(db, layer, rows, src_document_ids):
    """Consensus per source sentence (its set of target sentences) and, in word layers, per pair (its links);
    adjudications decide where they exist."""
    by_annotator = defaultdict(list)
    for r in rows:
        by_annotator[r.annotator_id].append(r)
    pairs = {a: _pairs_of(rs) for a, rs in by_annotator.items()}
    n = len(layer.annotators)
    targets = defaultdict(dict)  # src key → annotator → frozenset of (tgt doc, tgt idx)
    for a, ps in pairs.items():
        for e in ps.values():
            sd, si, td, ti = e["pair"]
            targets[sentence_key(sd, si)].setdefault(a, set()).add((td, ti))
    adjudicated = _adjudications(db, layer, "alignment")
    chosen = []  # (src doc, src idx, tgt doc, tgt idx)
    for sk, final in adjudicated.items():
        if ">" in sk:
            continue
        doc, _, idx = sk.rpartition(":")
        for td, ti in final.get("tgt") or []:
            chosen.append((UUID(doc), int(idx), UUID(str(td)), int(ti)))
    for sk, per in targets.items():
        if sk in adjudicated or len(per) != n:
            continue
        sets = [frozenset(v) for v in per.values()]
        if len(set(sets)) == 1:
            doc, _, idx = sk.rpartition(":")
            chosen += [
                (UUID(doc), int(idx), td, ti) for td, ti in sorted(sets[0], key=str)
            ]
    out = []
    for sd, si, td, ti in chosen:
        if src_document_ids is not None and sd not in set(src_document_ids):
            continue
        pk = pair_key(sd, si, td, ti)
        if pk in adjudicated:
            links = {
                (tuple(sorted(x["src"])), tuple(sorted(x["tgt"])))
                for x in adjudicated[pk].get("links") or []
            }
        else:
            sets = [
                frozenset(ps[pk]["links"]) if pk in ps else frozenset()
                for ps in pairs.values()
            ]
            links = set(sets[0]) if len(pairs) == n and len(set(sets)) == 1 else set()
        score = next((ps[pk]["score"] for ps in pairs.values() if pk in ps), None)
        out.append(
            _alignment_view({"pair": (sd, si, td, ti), "links": links, "score": score})
        )
    return out


def sentence_of(db, document_id, cps) -> dict:
    """{code point: sentence index} of the sentences holding each code point of a document."""
    rows = db.execute(
        select(Sentence.idx, Sentence.start_cp, Sentence.end_cp)
        .where(Sentence.document_id == document_id)
        .order_by(Sentence.idx)
    ).all()
    # Between sentences a position belongs to the next one.
    ends = [b for _, _, b in rows]
    out = {
        cp: rows[min(bisect_right(ends, cp), len(rows) - 1)][0] if rows else 0
        for cp in cps
    }
    return out


def label_items(db, layer, document_ids):
    """(label, document id, start, end) of the effective spans of a span layer, or of where the effective relations of
    a relation layer begin, in documents, those of a document together."""
    docs = {UUID(str(d)) for d in document_ids}
    if layer.kind == "span":
        found = ((s["label"], s) for s in effective_spans(db, layer, docs))
    else:
        found = ((r["label"], r["from"]) for r in effective_relations(db, layer))
    for label, s in found:
        if s["document_id"] in docs:
            yield label, str(s["document_id"]), s["start_cp"], s["end_cp"]


def effective_status_value(row) -> bool:
    """Python form of effective_status for one loaded row."""
    return row.status in HUMAN or (row.status == "suggested" and row.source == "system")
