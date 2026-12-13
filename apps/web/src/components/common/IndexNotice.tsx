import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { api, errorText, type Corpus, type Job, type Project } from "../../api";
import { useIsDemo } from "../../features/demo/demo";
import { corpusBlocks, type CorpusBlock } from "../../lib/corpusReady";
import { canEdit, useJobCreated, useMe } from "../../lib/data";
import { Icon } from "../Icon";

/** One line for each corpus of the range that has no index to search yet: progress, or the failure with 重建索引. */
export function IndexNotice({ corpora, projectId, project }: { corpora: (Corpus | null | undefined)[]; projectId: string; project?: Project }) {
  const blocks = corpusBlocks(corpora);
  return (
    <>
      {blocks.map((b) => (
        <NoticeLine key={b.corpus.id} block={b} projectId={projectId} project={project} />
      ))}
    </>
  );
}

function NoticeLine({ block, projectId, project }: { block: CorpusBlock; projectId: string; project?: Project }) {
  const { corpus: c, kind } = block;
  const qc = useQueryClient();
  const { message } = App.useApp();
  const me = useMe();
  const isDemo = useIsDemo();
  const jobCreated = useJobCreated();
  const fix = useMutation({
    mutationFn: () => api.post<Job>(`/corpora/${c.id}/${kind === "import" ? "retry" : "reindex"}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["corpora", projectId] });
      jobCreated(projectId);
    },
    onError: (e) => void message.error(errorText(e)),
  });
  if (kind === "wait" || kind === "empty")
    return (
      <div className="alert info" role="status">
        <Icon name="info" size={14} />
        <span className="grow tnum">{block.text}</span>
      </div>
    );
  const builtin = c.project_id === null;
  const allowed = !isDemo && (builtin ? !!me.data?.is_admin : canEdit(project));
  return (
    <div className={`alert ${kind === "none" ? "info" : "err"}`} role="alert">
      <Icon name={kind === "none" ? "info" : "alert"} size={14} />
      {/* the button beside it already says 重建索引 */}
      <span className="grow">{kind === "none" ? block.text.replace("，请重建索引", "") : block.text}</span>
      {allowed ? (
        <button className="btn xs" type="button" disabled={fix.isPending} onClick={() => fix.mutate()}>
          {fix.isPending && <span className="spin" />}
          {kind === "import" ? "重试" : "重建索引"}
        </button>
      ) : (
        <span className="nowrap">{builtin ? "请联系管理员" : `请联系课题编辑者${kind === "import" ? "" : "重建索引"}`}</span>
      )}
    </div>
  );
}
