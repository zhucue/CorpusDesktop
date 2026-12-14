import type { Layer } from "../../../api";
import { Icon } from "../../../components/Icon";
import { useJob } from "../../../lib/data";
import { fmt } from "../../../lib/format";
import { JobWait } from "../../../lib/jobWait";
import { failedRetryBody } from "../model";
import { isPreannotating } from "../preannotation";
import type { Edit } from "./edits";

/** Under the head of the text while the layer is pre-annotated, and after that has failed (contracts/p20.md §2.5). */
export function PreannotationNote({ layer, canRetry, onRetry }: { layer: Layer; canRetry: boolean; onRetry: (body?: object) => void }) {
  const busy = isPreannotating(layer);
  const job = useJob(busy ? layer.job_id : null, 2000).data;
  const failed = layer.progress.failed_sentences ?? [];
  const retry = (text: string, body?: object) =>
    canRetry && (
      <button type="button" className="btn xs" onClick={() => onRetry(body)}>
        <Icon name="retry" size={14} />
        {text}
      </button>
    );
  if (busy) {
    const p = job?.progress;
    return (
      <div className="cd-strip" role="status">
        <span className="spin" />
        <JobWait job={job}>
          预标中{p?.total ? ` ${fmt(p.done)} / ${fmt(p.total)}${p.unit ? ` ${p.unit}` : ""}` : ""}
        </JobWait>
      </div>
    );
  }
  if (layer.status === "failed")
    return (
      <div className="cd-strip err" role="status">
        <span className="grow">{layer.error ?? "预标任务失败"}</span>
        {retry("重试")}
      </div>
    );
  const body = failedRetryBody(failed);
  if (!failed.length) return null;
  return (
    <div className="cd-strip err" role="status">
      <span className="grow">{fmt(failed.length)} 句预标失败</span>
      {body && retry("重试这些句", body)}
    </div>
  );
}

/** What could not be saved, wherever on the layer it is (contracts/p20.md §2.6). */
export function UnsavedNote({ edits, onRetry, onDiscard }: { edits: Edit[]; onRetry: (keys: number[]) => void; onDiscard: (keys: number[]) => void }) {
  if (!edits.length) return null;
  const keys = edits.map((e) => e.key);
  return (
    <div className="cd-strip err" role="alert">
      <span className="grow">{fmt(edits.length)} 处没有保存</span>
      <button type="button" className="btn xs" onClick={() => onRetry(keys)}>
        <Icon name="retry" size={14} />
        重试
      </button>
      <button type="button" className="btn xs ghost" onClick={() => onDiscard(keys)}>
        放弃
      </button>
    </div>
  );
}
