import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, errorText } from "../../api";
import { Empty, ErrorAlert, Skeleton } from "../../components/common";
import { Icon } from "../../components/Icon";
import { PageHeader } from "../../components/shell/AppShell";
import { useProjectId } from "../../lib/data";
import { downloadFile } from "../../lib/download";
import { fmt, fmtShortTime, fmtTime } from "../../lib/format";
import type { RecipeTarget } from "../replicate/api";
import { checkHref, recipeOfCheck } from "../replicate/checks";
import ReplicateDrawer from "../replicate/ReplicateDrawer";
import {
  BATCH_STATE,
  BATCH_TAG,
  ITEM_STATE,
  STEP,
  batchEnded,
  batchLive,
  finished,
  helperKeys,
  helperRoutes,
  lastSeen,
  total,
  useBatch,
  useBatches,
  type Batch,
  type BatchItem,
  type ItemState,
} from "./api";
import { Notes } from "./Notes";
import "./helper.css";

const ITEM_TAG: Record<ItemState, string> = { queued: "t-gray", running: "t-run", succeeded: "t-ok", failed: "t-err", cancelled: "t-gray" };
const ROLE = { target: "目标", reference: "参照" } as const;

/** the same steps the item ran, for doing it by hand */
const recipeTarget = (item: BatchItem, projectId: string): RecipeTarget => {
  const s = item.source;
  if (s.kind === "stat") return { kind: "stat", statId: s.stat_id };
  const body = recipeOfCheck(s.search, projectId);
  return { kind: "search", body, key: JSON.stringify(body) };
};

/** 真实运行截图 · 桌面助手在你的电脑上运行 AntConc 4.4.1 生成 · 2026-12-06 21:15 (P13 11.5): beside the picture, never on it. */
function Evidence({ item }: { item: BatchItem }) {
  const a = item.artifacts!;
  const m = a.manifest;
  const [full, setFull] = useState(false);
  const manifest = useQuery({
    queryKey: ["helper-manifest", item.id],
    queryFn: () => api.get<unknown>(`/helper-items/${item.id}/manifest`),
    enabled: full,
  });
  const [failed, setFailed] = useState<string | null>(null);
  const save = (url: string, name: string) => void downloadFile(url, name).catch((e) => setFailed(errorText(e)));
  return (
    <div className="hp-evidence">
      <a className="hp-shot" href={a.screenshot} target="_blank" rel="noreferrer" title="打开原图">
        <img src={a.screenshot} alt={`${item.name} 的 AntConc 截图`} />
      </a>
      <div className="hp-source">
        <p className="hp-source-line">真实运行截图 · 桌面助手在你的电脑上运行 AntConc {m.antconc_version} 生成 · {fmtTime(m.captured_at)}</p>
        <dl className="hp-readback">
          {m.corpora.map((c) => (
            <div key={c.role}>
              <dt>{ROLE[c.role]}</dt>
              <dd>
                {c.name} · {fmt(c.files)} 个文件 · {fmt(c.tokens)} 词
              </dd>
            </div>
          ))}
          <div>
            <dt>工具</dt>
            <dd>{m.tool}</dd>
          </div>
          {m.settings.map((s) => (
            <div key={`${s.area}·${s.control}`}>
              <dt title={s.area}>{s.control}</dt>
              <dd>{s.value === "" ? "空" : s.value}</dd>
            </div>
          ))}
        </dl>
        <div className="row hp-evidence-act">
          <button className="btn xs" type="button" onClick={() => save(a.screenshot, `${item.position}_${item.name}.png`)}>
            <Icon name="download" size={12} />
            下载截图
          </button>
          <button className="btn xs" type="button" onClick={() => save(a.export, `${item.position}_${item.name}.txt`)}>
            <Icon name="download" size={12} />
            下载导出
          </button>
          <button className="btn xs ghost" type="button" aria-expanded={full} onClick={() => setFull(!full)}>
            {full ? "收起完整清单" : "查看完整清单"}
          </button>
        </div>
        {failed && <span className="hp-err">{failed}</span>}
        {full && (
          <>
            <ErrorAlert error={manifest.error} />
            {manifest.data !== undefined && <pre className="hp-manifest">{JSON.stringify(manifest.data, null, 2)}</pre>}
          </>
        )}
      </div>
    </div>
  );
}

function CheckCell({ item, projectId }: { item: BatchItem; projectId: string }) {
  if (item.check_error) return <span className="hp-err">{item.check_error}</span>;
  const c = item.check;
  if (!c) return <span className="muted">{item.state === "succeeded" ? "不核对" : "—"}</span>;
  const s = c.summary;
  const unlike = s ? s.diff + s.antconc_only + s.platform_only + s.undecided : 0;
  const text =
    c.state === "queued" || c.state === "running"
      ? "核对中"
      : !s
        ? c.state === "succeeded"
          ? "查看核对"
          : "核对失败"
        : unlike === 0
          ? `全部一致（${fmt(s.same)} 行）`
          : `有 ${fmt(unlike)} 行不同`;
  return (
    <Link to={checkHref.record(projectId, c.id)} className={`hp-check${s && unlike === 0 ? " same" : ""}`}>
      {text}
    </Link>
  );
}

function ItemRow({ item, projectId }: { item: BatchItem; projectId: string }) {
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState(false);
  const state = item.state === "running" && item.step ? STEP[item.step] : ITEM_STATE[item.state];
  return (
    <>
      <tr className={open ? "open" : ""}>
        <td className="num">{item.position}</td>
        <td>
          <span className="ellipsis" title={item.name}>
            {item.name}
          </span>
        </td>
        <td>{item.tool ?? "—"}</td>
        <td>
          <span className={`tag ${ITEM_TAG[item.state]}`}>
            {item.state === "running" && <span className="spin" />}
            {state}
          </span>
          {item.failure && <div className="hp-fail">{item.failure.message}</div>}
          {item.state === "failed" && (
            <button className="btn xs ghost hp-steps" type="button" onClick={() => setSteps(true)}>
              查看手动复现步骤
            </button>
          )}
        </td>
        <td>
          <CheckCell item={item} projectId={projectId} />
        </td>
        <td>
          {item.artifacts && (
            <button className="btn xs ghost" type="button" aria-expanded={open} aria-label={`${open ? "收起" : "查看"}「${item.name}」的截图`} onClick={() => setOpen(!open)}>
              <Icon name="image" size={14} />
              {open ? "收起" : "截图"}
            </button>
          )}
        </td>
      </tr>
      {open && item.artifacts && (
        <tr className="hp-evidence-row">
          <td colSpan={6}>
            <Evidence item={item} />
          </td>
        </tr>
      )}
      {steps && <ReplicateDrawer projectId={projectId} target={recipeTarget(item, projectId)} onClose={() => setSteps(false)} run={false} />}
    </>
  );
}

function Actions({ batch }: { batch: Batch }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { modal, message } = App.useApp();
  const act = useMutation({
    mutationFn: (what: "stop" | "resume" | "retry") => api.post<Batch>(`/helper-batches/${batch.id}/${what}`),
    onSuccess: (b) => {
      qc.setQueryData(helperKeys.batch(batch.id), b);
      void qc.invalidateQueries({ queryKey: ["helper-batches"] });
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/helper-batches/${batch.id}`),
    onSuccess: () => {
      qc.removeQueries({ queryKey: helperKeys.batch(batch.id) });
      void qc.invalidateQueries({ queryKey: ["helper-batches"] });
      navigate(helperRoutes.list(batch.project_id), { replace: true });
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const [packing, setPacking] = useState(false);
  const pack = async () => {
    setPacking(true);
    try {
      await downloadFile(`/api/helper-batches/${batch.id}/screenshots`, `AntConc 截图-${batch.name}.zip`);
    } catch (e) {
      void message.error(errorText(e));
    } finally {
      setPacking(false);
    }
  };
  const s = batch.state;
  const busy = act.isPending || remove.isPending;
  return (
    <div className="row" style={{ gap: 8 }}>
      {s === "paused" && (
        <button className="btn s p" type="button" disabled={busy} onClick={() => act.mutate("resume")}>
          继续
        </button>
      )}
      {(s === "queued" || s === "running" || s === "paused") && (
        <button className="btn s" type="button" disabled={busy} onClick={() => act.mutate("stop")}>
          <Icon name="stop" size={14} />
          停止
        </button>
      )}
      {s === "done" && batch.counts.failed > 0 && (
        <button className="btn s" type="button" disabled={busy} onClick={() => act.mutate("retry")}>
          <Icon name="retry" size={14} />
          重试失败项
        </button>
      )}
      {batchEnded(s) && batch.counts.succeeded > 0 && (
        <button className="btn s" type="button" disabled={packing} onClick={() => void pack()}>
          {packing ? <span className="spin" /> : <Icon name="download" size={14} />}
          {packing ? "打包中" : "打包下载全部截图（.zip）"}
        </button>
      )}
      {batchEnded(s) && (
        <button
          className="btn s ghost danger"
          type="button"
          disabled={busy}
          onClick={() =>
            modal.confirm({
              title: `删除批次「${batch.name}」？`,
              content: "截图与导出一并删除；已生成的核对记录保留。",
              okText: "删除",
              cancelText: "取消",
              okButtonProps: { danger: true },
              onOk: () => remove.mutateAsync(),
            })
          }
        >
          删除
        </button>
      )}
    </div>
  );
}

function Detail({ batchId }: { batchId: string }) {
  const projectId = useProjectId();
  const batch = useBatch(batchId);
  const b = batch.data;
  const items = b?.items ?? [];
  const offline = b && !b.device.online && (batchLive(b.state) || b.state === "paused");
  return (
    <>
      <PageHeader title={b?.name ?? "桌面助手"} actions={b && <Actions batch={b} />} />
      <div className="content hp-page">
        <Link className="hp-back" to={helperRoutes.list(projectId)}>
          <Icon name="left" size={14} />
          全部批次
        </Link>
        <ErrorAlert error={batch.error}>
          <button className="btn xs" type="button" disabled={batch.isFetching} onClick={() => void batch.refetch()}>
            重试
          </button>
        </ErrorAlert>
        {!b ? (
          !batch.error && <Skeleton rows={6} />
        ) : (
          <>
            <section className="card hp-head" aria-label="批次">
              <span className={`tag ${BATCH_TAG[b.state]}`}>
                {(b.state === "running" || b.state === "stopping") && <span className="spin" />}
                {BATCH_STATE[b.state]}
              </span>
              <span className="tnum">
                {fmt(finished(b))} / {fmt(total(b))} 项完成
                <Notes batch={b} />
              </span>
              <span className="hp-head-device">
                <Icon name="monitor" size={14} />
                {b.device.name}
                <span className={`hp-online ${b.device.online ? "on" : ""}`}>
                  <span className="dot" />
                  {b.device.online ? "在线" : "离线"}
                </span>
              </span>
              <span className="grow" />
              <span className="small muted">
                创建于 <span title={fmtTime(b.created_at)}>{fmtShortTime(b.created_at)}</span>
              </span>
            </section>
            {b.state === "paused" && b.pause && (
              <div className="alert warn" role="alert">
                <Icon name="alert" size={14} />
                <div className="grow">{b.pause.message}</div>
              </div>
            )}
            {offline && (
              <div className="alert info" role="status">
                <Icon name="info" size={14} />
                <div className="grow">桌面助手已离线（{lastSeen(b.device.last_seen_at)}），请在这台电脑上重新运行桌面助手。</div>
              </div>
            )}
            <section className="card" aria-label="批次的项">
              <table className="tbl mid hp-items">
                <colgroup>
                  <col style={{ width: 44 }} />
                  <col />
                  <col style={{ width: 96 }} />
                  <col style={{ width: "24%" }} />
                  <col style={{ width: "22%" }} />
                  <col style={{ width: 84 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>序号</th>
                    <th>名称</th>
                    <th>工具</th>
                    <th>状态</th>
                    <th>核对</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {items.map((it) => (
                    <ItemRow key={it.id} item={it} projectId={projectId} />
                  ))}
                </tbody>
              </table>
            </section>
          </>
        )}
      </div>
    </>
  );
}

function List() {
  const projectId = useProjectId();
  const batches = useBatches(projectId);
  const list = batches.data ?? [];
  return (
    <>
      <PageHeader title="桌面助手" />
      <div className="content hp-page">
        <ErrorAlert error={batches.error}>
          <button className="btn xs" type="button" disabled={batches.isFetching} onClick={() => void batches.refetch()}>
            重试
          </button>
        </ErrorAlert>
        {batches.isPending ? (
          <section className="card">
            <Skeleton rows={4} />
          </section>
        ) : list.length === 0 ? (
          !batches.error && (
            <section className="card">
              <Empty icon="monitor" text="还没有桌面助手批次。在“最近结果”里勾选要运行的结果，或在复现步骤底部点“用桌面助手运行”。" />
            </section>
          )
        ) : (
          <section className="card" aria-label="批次">
            <table className="tbl mid hp-batches">
              <thead>
                <tr>
                  <th>批次</th>
                  <th>状态</th>
                  <th>进度</th>
                  <th>电脑</th>
                  <th>创建时间</th>
                </tr>
              </thead>
              <tbody>
                {list.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <Link to={helperRoutes.batch(projectId, b.id)} className="ellipsis" title={b.name}>
                        {b.name}
                      </Link>
                    </td>
                    <td>
                      <span className={`tag ${BATCH_TAG[b.state]}`}>{BATCH_STATE[b.state]}</span>
                    </td>
                    <td className="tnum">
                      {fmt(finished(b))} / {fmt(total(b))} 项完成
                      <Notes batch={b} />
                    </td>
                    <td>{b.device.name}</td>
                    <td title={fmtTime(b.created_at)}>{fmtShortTime(b.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </div>
    </>
  );
}

/** /p/{id}/helper and /p/{id}/helper/{batchId} (contracts/p13-3.md 6.3). */
export default function BatchPage() {
  const { batchId } = useParams();
  return batchId ? <Detail key={batchId} batchId={batchId} /> : <List />;
}
