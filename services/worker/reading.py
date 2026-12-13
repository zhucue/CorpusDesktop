"""How a job reads a corpus: the database as it was when reading began, and the index version recorded there. An index
replaced meanwhile starts the reading over once (contracts/p15.md §7.1)."""

import contextlib
import subprocess

from engine import antconc, cwb, stats
from services.api.db import session
from services.api.errors import ApiError
from services.api.jobs import index_missing
from services.api.models import Corpus, User
from services.api.search import (
    MAX_HITS,
    AlignedInput,
    HitPlan,
    LayersInput,
    Scope,
    aligned_keep,
    plan_hits,
    too_many_text,
)
from services.api.storage import corpus_key, index_dir
from services.worker.main import JobFailed

CONDITION_TIMEOUT = 600  # seconds for the sentences of a translation condition


class Reader:
    """One reading: db sees one state of the database, and every word sequence is of the version it names."""

    def __init__(self, db, run):
        self.db, self.cancel = db, run.cancel
        self.user = db.get(User, run.owner_id)
        self._opened: dict[tuple, antconc.CwbWordSequence] = {}

    def words(self, corpus_id, doc_ids: list[str]) -> antconc.CwbWordSequence:
        """The words of these documents of a corpus."""
        key = corpus_id, tuple(doc_ids)
        if key not in self._opened:
            corpus = self.db.get(Corpus, corpus_id)
            try:
                seq = antconc.word_sequence(
                    index_dir(corpus_id), corpus_key(corpus_id), doc_ids
                )
            except antconc.NotBuilt:
                raise index_missing(corpus.name) from None
            if seq.version != corpus.index_version:
                raise antconc.IndexChanged(str(corpus_id))
            self._opened[key] = seq
        return self._opened[key]

    def plan_words(self, plan: HitPlan) -> antconc.CwbWordSequence:
        return self.words(plan.corpus_id, plan.doc_ids)

    def keep(self, plan: HitPlan):
        """services.api.search.aligned_keep of a plan."""
        other = plan.aligned and self.plan_words(plan.aligned[1])
        return aligned_keep(self.db, plan, CONDITION_TIMEOUT, self.cancel, other)

    def plan(self, scope: Scope, text: str, layers=None, aligned=None) -> HitPlan:
        """The plan of a statistic's query; layers, aligned: as stored with the job."""
        _, plan = plan_hits(
            self.db,
            self.user,
            scope,
            text,
            layers=layers and LayersInput.model_validate(layers),
            aligned=aligned and AlignedInput.model_validate(aligned),
        )
        return plan

    def hits(self, plan: HitPlan, max_hits=MAX_HITS) -> cwb.RowSet:
        """Every hit of a plan in corpus order."""
        return plan.rows(
            self.db,
            self.plan_words(plan),
            self.keep(plan),
            timeout=stats.TIMEOUT,
            cancel=self.cancel,
            max_hits=max_hits,
        )

    def verify(self) -> None:
        for seq in self._opened.values():
            seq.verify_unchanged()


@contextlib.contextmanager
def search_failures():
    """What stops a search fails the job with the reason search gives. antconc.IndexChanged passes."""
    try:
        yield
    except ApiError as e:
        raise JobFailed(e.code, e.message) from e
    except subprocess.TimeoutExpired as e:
        raise JobFailed("TIMEOUT", "检索超时，请缩小范围或加条件") from e
    except cwb.TooManyHits as e:
        raise JobFailed("TOO_MANY_HITS", too_many_text(e)) from e


def read(run, compute):
    """compute(Reader), which must not write to the database. Scans and loops stop soon after a cancel."""
    for last in (False, True):
        try:
            with stats.cancellable(run.cancel), session() as db, search_failures():
                db.connection(execution_options={"isolation_level": "REPEATABLE READ"})
                reader = Reader(db, run)
                result = compute(reader)
                reader.verify()
                return result
        except antconc.IndexChanged as e:
            if last:
                raise JobFailed("INDEX_UPDATING", antconc.INDEX_UPDATING_MESSAGE) from e
