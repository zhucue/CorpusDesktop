import { App } from "antd";
import { useNavigate } from "react-router";
import { Fragment, useEffect, useState } from "react";
import { errorCode, errorText } from "../../api";
import { ErrorAlert, Skeleton, Tip } from "../../components/common";
import { Icon } from "../../components/Icon";
import { COPIED, COPY_FAILED, copyText } from "../../lib/clipboard";
import { downloadFile } from "../../lib/download";
import { useExportJob } from "../../lib/exportJob";
import { useFitViewport } from "../../lib/fitViewport";
import { fmt } from "../../lib/format";
import { DemoGuard, useIsDemo } from "../demo/demo";
import type { BatchItemInput } from "../helper/api";
import { RunDialog } from "../helper/RunDialog";
import { checkHref, splitSearch, type CheckLinkState } from "./checks";
import { packageRequest, useRecipe, type Recipe, type RecipeCorpus, type RecipeStep, type RecipeTarget, type RecipeValue } from "./api";
import "./replicate.css";

export const REPLICATE_LABEL = "在 AntConc 中复现";

/** The entry at the end of the result card's basis line (frontend-design.md 4.16.1): opens the drawer, pressed while open. */
export function ReplicateButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button className={`btn xs ghost rp-entry ${open ? "on" : ""}`} type="button" aria-pressed={open} onClick={onClick}>
      {REPLICATE_LABEL}
    </button>
  );
}

/** 核对 AntConc beside it: off with the reason when the result cannot be checked. */
export function CheckButton({ projectId, statId, off }: { projectId: string; statId: string; off: string | null }) {
  const navigate = useNavigate();
  return (
    <Tip title={off ?? "上传 AntConc 导出的结果，与平台逐行对照"}>
      <span className="tip-host rp-entry">
        <DemoGuard action="antconcCheck">
          <button className="btn xs ghost" type="button" disabled={!!off} onClick={() => navigate(checkHref.stat(projectId, statId))}>
            核对 AntConc
          </button>
        </DemoGuard>
      </span>
    </Tip>
  );
}

/** Errors that only say what happened: recomputing or searching again is done elsewhere, so no 重试 here. */
const READ_ONLY = new Set(["RESULT_OUTDATED", "RESULT_INPUT_CHANGED", "SEARCH_EXPIRED", "SEARCH_INCOMPLETE", "CORPUS_CHANGED"]);

/**
 * 480 px drawer over the results area (frontend-design.md 4.16.9, contracts/p13-2.md §9.2): the five steps the
 * server wrote, the files to download, what AntConc shows after Start, and the package of steps.
 */
export default function ReplicateDrawer({
  projectId,
  target,
  onClose,
  onExpired,
  checkLink = true,
  run = true,
}: {
  projectId: string;
  target: RecipeTarget;
  onClose: () => void;
  /** the search on the page has expired (SEARCH_EXPIRED): the page turns read-only */
  onExpired?: (e: unknown) => void;
  /** 已有导出？去核对 (not on the check page itself) */
  checkLink?: boolean;
  /** 用桌面助手运行 (not from a batch page: the item is already in a batch) */
  run?: boolean;
}) {
  const recipe = useRecipe(target);
  const r = recipe.data;
  useEffect(() => {
    if (errorCode(recipe.error) === "SEARCH_EXPIRED") onExpired?.(recipe.error);
  }, [recipe.error]); // eslint-disable-line react-hooks/exhaustive-deps
  // as the context inspector: no taller than the window below its top, so the footer stays in view
  const fit = useFitViewport(true);
  // Esc closes it, unless something on top of it (a menu, a dialog) took the key first
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".ant-modal-wrap, .ant-dropdown:not(.ant-dropdown-hidden)")) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <aside ref={fit} className="inspector replicate" aria-label={REPLICATE_LABEL}>
      <div className="card-head">
        <h2 className="sec-title grow">{REPLICATE_LABEL}</h2>
        {r?.supported && <span className="tag t-info">AntConc {r.antconc_versions.join(" / ")}</span>}
        <button className="btn ghost icon xs" type="button" aria-label="关闭复现步骤" onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      </div>
      {/* steps from an earlier opening are not shown: the corpus may have changed since (contracts/p13-2.md §4.2) */}
      {recipe.isPending || !recipe.isFetchedAfterMount ? (
        <div className="insp-body">
          <Skeleton rows={6} />
        </div>
      ) : recipe.error ? (
        <div className="insp-body">
          {READ_ONLY.has(errorCode(recipe.error) ?? "") ? (
            <ErrorAlert error={recipe.error} />
          ) : (
            <ErrorAlert error={new Error(`无法生成复现步骤：${errorText(recipe.error)}`)}>
              <button className="btn xs" type="button" onClick={() => void recipe.refetch()}>
                重试
              </button>
            </ErrorAlert>
          )}
        </div>
      ) : !r!.supported ? (
        <div className="insp-body">
          <p className="rp-reason">{r!.reason}</p>
        </div>
      ) : (
        <>
          <div className="insp-scroll">
            <ol className="rp-steps">
              {r!.steps.map((step, i) => (
                <li key={step.id} className="rp-step">
                  <div className="rp-step-head">
                    <span className="rp-no">{i + 1}</span>
                    <h3>{step.title}</h3>
                  </div>
                  <StepBody step={step} recipe={r!} projectId={projectId} />
                </li>
              ))}
            </ol>
          </div>
          <Foot recipe={r!} target={target} projectId={projectId} checkLink={checkLink} run={run} />
        </>
      )}
    </aside>
  );
}

function StepBody({ step, recipe, projectId }: { step: RecipeStep; recipe: Recipe; projectId: string }) {
  const downloads = recipe.corpora.filter((c) => c.get === "download");
  return (
    <div className="rp-step-body">
      {step.lines.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
      {step.id === "corpus" && downloads.length > 0 && (
        <div className="rp-downloads">
          {downloads.map((c) => (
            <TextDownload key={c.role} corpus={c} role={recipe.corpora.length > 1 ? c.role : null} projectId={projectId} />
          ))}
        </div>
      )}
      {step.values.length > 0 && <Values values={step.values} />}
      {step.id === "settings" && recipe.stoplist && <Stoplist stoplist={recipe.stoplist} />}
      {step.id === "run" && recipe.expect && <Expect recipe={recipe} />}
    </div>
  );
}

/** One download per corpus to fetch: the text is prepared as an export job and downloaded when it is ready. */
export function TextDownload({ corpus, role, projectId }: { corpus: RecipeCorpus; role: RecipeCorpus["role"] | null; projectId: string }) {
  const exporter = useExportJob(projectId);
  const [refused, setRefused] = useState<string | null>(null);
  const kind = corpus.text === "segmented" ? "分词文本" : "文本";
  return (
    <div className="rp-download">
      {role && <span className="rp-role">{role === "target" ? "目标" : "参照"}</span>}
      <DemoGuard action="corpusText">
        <button
          className="btn s"
          type="button"
          disabled={exporter.busy}
          onClick={() => {
            setRefused(null);
            exporter.start({
              url: `/projects/${projectId}/corpus-text`,
              body: corpus.download!,
              label: `${corpus.name} ${kind}`,
              started: "已开始准备文本",
              // the server's words stay beside the button (CORPUS_CHANGED: close and open the steps again)
              onRefused: (e) => {
                setRefused(errorText(e));
                return true;
              },
            });
          }}
        >
          {exporter.busy ? <span className="spin" /> : <Icon name="download" size={14} />}
          {exporter.busy ? "准备中" : `下载${kind}（.zip · ${fmt(corpus.files)} 篇）`}
        </button>
      </DemoGuard>
      {refused && <span className="rp-err">{refused}</span>}
    </div>
  );
}

/** The controls grouped by where they are in AntConc: English name with the Chinese one under it, then the value. */
function Values({ values }: { values: RecipeValue[] }) {
  const areas: [string, RecipeValue[]][] = [];
  for (const v of values) {
    const last = areas[areas.length - 1];
    if (last && last[0] === v.area) last[1].push(v);
    else areas.push([v.area, [v]]);
  }
  return (
    <table className="rp-values">
      <tbody>
        {areas.map(([area, rows]) => (
          <Fragment key={area}>
            <tr className="rp-area">
              <th colSpan={2}>{area}</th>
            </tr>
            {rows.map((v, i) => (
              <tr key={i}>
                <td>
                  <span className="rp-control">{v.control}</span>
                  {v.label !== v.control && <span className="rp-label">{v.label}</span>}
                </td>
                <td className="rp-value">{v.value}</td>
              </tr>
            ))}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

/** The stoplist as the result was computed with it (later edits to the list do not change it). */
function Stoplist({ stoplist }: { stoplist: NonNullable<Recipe["stoplist"]> }) {
  const { message } = App.useApp();
  const copy = async () => {
    if (await copyText(stoplist.words.join("\n"))) message.success(COPIED);
    else message.error(COPY_FAILED);
  };
  const save = () => {
    const blob = new Blob([stoplist.words.join("\r\n") + "\r\n"], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "停用词表.txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="rp-stop">
      <span className="grow">
        停用词表「{stoplist.name}」 <span className="num">{fmt(stoplist.words.length)}</span> 词
      </span>
      <button className="btn xs" type="button" onClick={() => void copy()}>
        复制词表
      </button>
      <button className="btn xs" type="button" onClick={save}>
        下载 .txt
      </button>
    </div>
  );
}

/** 运行后应看到: written the way AntConc shows the numbers (no thousands separators, 3 decimals). */
function Expect({ recipe }: { recipe: Recipe }) {
  const e = recipe.expect!;
  return (
    <div className="rp-expect">
      <div className="rp-expect-title">运行后应看到</div>
      {e.panel.map((p) => (
        <div key={p.role} className="rp-panel">
          {p.role === "target" ? "Target Corpus" : "Reference Corpus"}：Files <span className="num">{p.files}</span>，Tokens <span className="num">{p.tokens}</span>
        </div>
      ))}
      {e.status.length > 0 && (
        <div className="rp-status">
          {e.status.map((s, i) => (
            <span key={i}>
              {s.label} <span className="num">{s.value}</span>
            </span>
          ))}
        </div>
      )}
      {e.rows.length > 0 && (
        <div className="rp-rows">
          <table>
            <thead>
              <tr>
                {e.columns.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {e.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Foot({ recipe, target, projectId, checkLink, run }: { recipe: Recipe; target: RecipeTarget; projectId: string; checkLink: boolean; run: boolean }) {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [packing, setPacking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const isDemo = useIsDemo();
  const copy = async () => {
    if (await copyText(recipe.text ?? "")) message.success(COPIED);
    else message.error(COPY_FAILED);
  };
  const pack = async () => {
    setPacking(true);
    setFailed(null);
    try {
      const { url, init } = packageRequest(target, recipe.source);
      await downloadFile(url, "复现步骤.zip", init);
    } catch (e) {
      setFailed(errorText(e));
    } finally {
      setPacking(false);
    }
  };
  return (
    <div className="insp-foot">
      {/* demo visitors cannot run the desktop helper (contracts/p13-3.md 6.2) */}
      {run && !isDemo && (
        <button className="btn s p" type="button" onClick={() => setRunning(true)}>
          <Icon name="monitor" size={14} />
          用桌面助手运行
        </button>
      )}
      <button className="btn s" type="button" onClick={() => void copy()}>
        <Icon name="copy" size={14} />
        复制步骤
      </button>
      <button className="btn s" type="button" disabled={packing} onClick={() => void pack()}>
        {packing ? <span className="spin" /> : <Icon name="download" size={14} />}
        {packing ? "打包中" : "下载复现包（.zip）"}
      </button>
      {checkLink && (
        <Tip title={recipe.checkable ? "上传 AntConc 导出的结果，与平台逐行对照" : recipe.check_reason}>
          <span className="tip-host rp-check">
            <DemoGuard action="antconcCheck">
              <button className="btn s ghost" type="button" disabled={!recipe.checkable} onClick={() => goCheck()}>
                已有导出？去核对
              </button>
            </DemoGuard>
          </span>
        </Tip>
      )}
      {failed && <span className="rp-err">{failed}</span>}
      {running && <RunDialog projectId={projectId} items={[helperItem(target, recipe)]} onClose={() => setRunning(false)} />}
    </div>
  );

  function goCheck() {
    if (target.kind === "stat") return navigate(checkHref.stat(projectId, target.statId));
    const { definition, order } = splitSearch(target.body);
    navigate(checkHref.search(projectId, definition, order), { state: { recipe: target.body } satisfies CheckLinkState });
  }
}

/** The drawer's result as one line of a batch: the statistic, or the search with the version and documents it was opened on. */
export function helperItem(target: RecipeTarget, recipe: Recipe): BatchItemInput {
  if (target.kind === "stat") return { stat_id: target.statId };
  const { project_id: _p, created_at: _c, ...search } = target.body;
  return { search: { ...search, index_version: recipe.source.index_version, doc_sig: recipe.source.doc_sig } };
}
