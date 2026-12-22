"""Export exactly the documents used by the result."""

import csv
import io
import zipfile
from datetime import datetime

from engine.replicate import corpus_text, document_filename
from services.api.db import session, transaction
from services.api.errors import ApiError
from services.api.replicate import CHANGED, CorpusTextInput, checked_documents
from services.api.storage import export_path
from services.worker.main import JobFailed


def run_corpus_text(run):
    from services.worker.tasks import _load_documents, excel_safe, source_of

    body = CorpusTextInput.model_validate(
        {k: run.params[k] for k in CorpusTextInput.model_fields}
    )
    with session() as db:
        try:
            docs = checked_documents(db, run.project_id, body)
        except ApiError:
            raise JobFailed("CORPUS_CHANGED", CHANGED) from None
    folder = body.name
    path = export_path(run.id, "zip")
    path.parent.mkdir(parents=True, exist_ok=True)
    table = io.StringIO(newline="")
    writer = csv.writer(table)
    writer.writerow(["文件名", "文档标题", "词数"])
    batch = [(d.id, d.token_count) for d in docs]
    stream = _load_documents(batch, run, stage="准备语料文本")
    try:
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
            for i, d in enumerate(docs, 1):
                run.check()
                doc_id, doc = next(stream, (None, None))
                if doc_id != str(d.id):
                    raise JobFailed("CORPUS_CHANGED", CHANGED)
                name = document_filename(i, len(docs), d.title)
                archive.writestr(f"{folder}/{name}", corpus_text(doc, source_of(doc)))
                writer.writerow([excel_safe(name), excel_safe(d.title), d.word_count])
            archive.writestr("对照表.csv", table.getvalue().encode("utf-8-sig"))
        filename = f"{folder}-文本-{datetime.now():%Y%m%d-%H%M}.zip"
        with transaction() as db:
            run.lock(db)
            run.succeed(db, {"filename": filename, "rows": len(docs)})
    except BaseException:
        path.unlink(missing_ok=True)
        raise
