"""Create one downloadable project using the regular export job lifecycle."""

from pathlib import Path

from sqlalchemy import select

from engine.qdpx import write_project
from services.api.db import session, transaction
from services.api.errors import ApiError
from services.api.models import AnnotationLayer, User
from services.api.qdpx import Export, select_data
from services.api.storage import export_path
from services.worker.annot_tasks import _notice, _safe, _stamp
from services.worker.main import JobFailed


def run_export_qdpx(run):
    body = Export.model_validate(run.params["request"])
    run.check()
    with session() as db:
        if body.layer_ids:
            existing = set(
                db.scalars(
                    select(AnnotationLayer.id).where(
                        AnnotationLayer.id.in_(body.layer_ids)
                    )
                )
            )
            if set(body.layer_ids) - existing:
                raise JobFailed("LAYER_DELETED", "标注层已删除")
        user = db.get(User, run.owner_id)
        try:
            data = select_data(db, run.project_id, user, body)
        except ApiError as exc:
            raise JobFailed(exc.code, exc.message) from exc
        author = user.display_name
        lines = _notice(db, body.corpus_id) or ["来源：" + data.corpus]
    lines.extend(
        [
            "范围：" + data.scope,
            "仅导出正文、文档变量和已确认或修改的片段。多人标注只导出一致或已仲裁的结果。",
            "不含未校对的建议、已拒绝的片段、未编码或已排除的抽样、其他标注层、句对齐及原文件版式。",
        ]
    )
    name = data.corpus
    if len(data.layers) == 1:
        name += " · " + data.layers[0]["name"]
    total = len(data.documents)

    def progress(i):
        run.check()
        if i % 25 == 0 or i == total:
            run.progress(i, total, "正在导出", "篇")

    path = export_path(run.id, "qdpx")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".qdpx.part")
    run.progress(0, total, "正在导出", "篇")
    try:
        write_project(
            tmp,
            name=name,
            description="\n".join(lines),
            user_id=run.owner_id,
            user_name=author,
            documents=data.documents,
            layers=data.layers,
            spans=data.spans,
            read_text=lambda doc: Path(doc["path"]).read_text(encoding="utf-8"),
            newline="\r\n" if body.software in ("maxqda", "atlas") else "\n",
            progress=progress,
        )
        result = data.summary()
        with transaction() as db:
            run.lock(db)
            tmp.replace(path)
            run.succeed(
                db,
                {
                    "documents": total,
                    "codes": result["codes"],
                    "segments": result["segments"],
                    "filename": f"{_safe(data.corpus)}-{_stamp()}.qdpx",
                },
            )
    finally:
        tmp.unlink(missing_ok=True)
