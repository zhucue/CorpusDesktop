import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Pagination, Segmented } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { api, errorCode, errorText } from "../../api";
import { ErrorAlert, Skeleton, Tip } from "../../components/common";
import { Icon } from "../../components/Icon";
import { PageHeader } from "../../components/shell/PageHeader";
import { routes } from "../../components/shell/routes";
import { downloadFile } from "../../lib/download";
import { fmt, fmtShortTime } from "../../lib/format";
import { useMe, useProjectId } from "../../lib/data";
import type { SearchOrder, User } from "../../api";
import { postForm } from "../corpora/UploadDialog";
import { DemoGuard } from "../demo/demo";
import { loadHistory } from "../search/history";
import { readSearch, searchHref, searchParams } from "../search/links";
import { useRecipe, type Recipe, type RecipeTarget } from "./api";
import { checkHref, isRunning, recipeOfCheck, splitSearch, useCheck, type CheckLinkState, useCheckList, useCheckRows, type CauseCode, type CheckRecord, type CheckRow, type CheckSummary, type CheckTarget, type RowFilter, type RowStatus } from "./checks";
import ReplicateDrawer, { TextDownload } from "./ReplicateDrawer";
import "./check.css";


const TOOLS = ["Word", "Keyword", "N-Gram", "Collocate", "Cluster", "Plot", "KWIC"];
const MAX_MB = 50;

/** The search of an address as the recipe takes it: the definition with its order, as the search page sends it. */
function searchBody(params: URLSearchParams, projectId: string, me: User | undefined): Record<string, unknown> | "long" | null {
  const read = readSearch(params);
  // a long search comes back from this browser's search history, as on the search page
  const run = read.long ? loadHistory(me, projectId).find((h) => searchParams(h.definition, h).toString() === params.toString()) : undefined;
  if (read.long && !run) return "long";
  const definition: Record<string, unknown> = run ? run.definition : read.definition;
  const order: SearchOrder = run ?? read.order;
  if (!definition.query || !definition.scope) return null;
  const { sort, sort_mode, seed, sample } = order;
  return { ...definition, ...(sort ? { sort } : {}), ...(sort_mode ? { sort_mode } : {}), ...(seed != null ? { seed } : {}), ...(sample ? { sample } : {}), project_id: projectId };
}

/**
 * 核对 AntConc (frontend-design.md 4.16.10, contracts/p13-2.md §9.3): upload an AntConc export of a statistic or a
 * search, compare it row by row with the platform, and say why rows differ.
 */
export default function CheckPage() {
  const projectId = useProjectId();
  const [params] = useSearchParams();
  const location = useLocation();
  const checkId = params.get("check");
  const record = useCheck(checkId);
  const me = useMe().data;
  const qc = useQueryClient();
  // the history follows the record: a finished check can be deleted there
  const state = record.data?.state;
  useEffect(() => {
    if (state) void qc.invalidateQueries({ queryKey: ["antconc-checks", projectId] });
  }, [state, projectId, qc]);

  // the object: from the record, or from the address (a statistic, or the search handed over or in the address)
  const target: RecipeTarget | "long" | null = useMemo(() => {
    if (checkId) {
      const t = record.data?.target;
      if (!t) return null;
      return t.kind === "stat" ? { kind: "stat", statId: t.stat_id } : { kind: "search", body: recipeOfCheck(t.search, projectId), key: JSON.stringify(t.search) };
    }
    const stat = params.get("stat");
    if (stat) return { kind: "stat", statId: stat };
    const handed = (location.state as CheckLinkState | null)?.recipe;
    const body = handed ?? searchBody(params, projectId, me);
    if (body === "long") return "long";
    return body ? { kind: "search", body, key: JSON.stringify(body) } : null;
  }, [checkId, record.data?.target, params, location.state, projectId, me]);

  const recipe = useRecipe(typeof target === "object" && target ? target : { kind: "stat", statId: "" }, typeof target === "object" && !!target);
  const [steps, setSteps] = useState(false);
  const report = useReport(record.data);

  const actions = (
    <>
      {checkId && record.data && <Reupload record={record.data} projectId={projectId} />}
      {record.data?.state === "succeeded" && (
        <button className="btn s" type="button" disabled={report.busy} onClick={report.run}>
          {report.busy ? <span className="spin" /> : <Icon name="download" size={14} />}
          导出核对报告（.xlsx）
        </button>
      )}
    </>
  );

  return (
    <>
      <PageHeader title="核对 AntConc" actions={actions} />
      <div className="content check-page insp-host">
        <div className="check-main">
          {checkId && record.error ? (
            <ErrorAlert error={record.error} />
          ) : target === "long" ? (
            <div className="card check-card">
              <p className="check-reason">这次检索的条件不在地址里，请回到检索页重新打开</p>
              <Link className="btn s" to={routes.search(projectId)}>
                回到检索
              </Link>
            </div>
          ) : !target ? (
            checkId ? <Skeleton rows={4} /> : <ErrorAlert error={new Error("请从统计结果或检索页打开核对")} />
          ) : (
            <>
              <ObjectCard projectId={projectId} target={target} record={record.data} recipe={recipe.data} />
              {report.error && <ErrorAlert error={report.error} />}
              {checkId ? (
                record.data ? (
                  <RecordView record={record.data} recipe={recipe.data} projectId={projectId} onSteps={() => setSteps(true)} />
                ) : (
                  <Skeleton rows={6} />
                )
              ) : recipe.isPending ? (
                <Skeleton rows={4} />
              ) : recipe.error ? (
                <ErrorAlert error={recipe.error} />
              ) : !recipe.data!.checkable ? (
                <div className="card check-card">
                  <p className="check-reason">{recipe.data!.check_reason ?? recipe.data!.reason}</p>
                </div>
              ) : (
                <Upload projectId={projectId} target={target} recipe={recipe.data!} />
              )}
              <History
                projectId={projectId}
                target={target}
                searchKey={record.data?.target.kind === "search" ? record.data.target.search_key : recipe.data?.source.search_key}
                current={checkId}
              />
            </>
          )}
        </div>
        {steps && typeof target === "object" && target && <ReplicateDrawer projectId={projectId} target={target} onClose={() => setSteps(false)} checkLink={false} />}
      </div>
    </>
  );
}

/** 核对对象：name, Total Hits for a search, and 打开结果. */
function ObjectCard({ projectId, target, record, recipe }: { projectId: string; target: RecipeTarget; record?: CheckRecord; recipe?: Recipe }) {
  const name = record?.target.name ?? recipe?.source.name;
  const hits = target.kind === "search" ? recipe?.expect?.status.find((s) => s.label.startsWith("Total Hits"))?.value : null;
  const open =
    target.kind === "stat"
      ? routes.stat(projectId, target.statId)
      : (() => {
          const { definition, order } = splitSearch(target.body);
          return searchHref(projectId, definition, order);
        })();
  return (
    <div className="card check-object">
      <span className="grow">
        核对对象：<b>{name ?? "…"}</b>
        {hits && <span className="check-hits">Total Hits {hits}</span>}
      </span>
      <Link className="btn xs" to={open}>
        打开结果
      </Link>
    </div>
  );
}

/** The drop area: a .txt AntConc saved with File › Save Current Tab Results, sent with the object (§5.1). */
function Upload({ projectId, target, recipe }: { projectId: string; target: RecipeTarget; recipe: Recipe }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = async (file: File) => {
    setError(null);
    if (!/\.txt$/i.test(file.name)) return setError("无法识别：请上传 AntConc 用 File › Save Current Tab Results 保存的 .txt 文件");
    if (file.size > MAX_MB * 1024 * 1024) return setError(`文件超过 ${MAX_MB} MB，请缩小语料范围后重新运行和导出`);
    const form = new FormData();
    form.append("file", file);
    if (target.kind === "stat") form.append("stat_id", target.statId);
    else {
      const { project_id: _p, ...search } = target.body;
      const { index_version, doc_sig, created_at } = recipe.source as Recipe["source"] & { index_version?: string; doc_sig?: string };
      form.append("search", JSON.stringify({ ...search, index_version, doc_sig, created_at }));
    }
    setProgress([0, file.size]);
    try {
      const rec = await postForm<CheckRecord>(`/projects/${projectId}/antconc-checks`, form, { onProgress: (done, total) => setProgress([done, total]) });
      void qc.invalidateQueries({ queryKey: ["antconc-checks", projectId] });
      navigate(checkHref.record(projectId, rec.id));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setProgress(null);
    }
  };
  const mb = (n: number) => (n / 1024 / 1024).toFixed(1);

  return (
    <div className="card check-card">
      <DemoGuard action="antconcCheck">
        <button
          type="button"
          className={`check-drop ${over ? "over" : ""}`}
          disabled={!!progress}
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files[0];
            if (f) void send(f);
          }}
        >
          {progress ? (
            <>
              <span className="spin" />
              上传中 {mb(progress[0])} / {mb(progress[1])} MB
            </>
          ) : (
            <>
              <Icon name="upload" size={18} />
              拖入 AntConc 导出的 .txt 文件，或点击选择
            </>
          )}
        </button>
      </DemoGuard>
      <input
        ref={input}
        type="file"
        accept=".txt,text/plain"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void send(f);
        }}
      />
      <p className="check-hint">在 AntConc 中用 File › Save Current Tab Results 保存；要核对全部行，先按复现步骤第 5 步导出全部行。</p>
      <div className="check-tools">
        {TOOLS.map((t) => (
          <span key={t} className="tag">
            {t}
          </span>
        ))}
      </div>
      {error && <ErrorAlert error={new Error(error)} />}
    </div>
  );
}

/** 重新上传: back to the object's check page (a new export is compared on the result as it is now). */
function Reupload({ record, projectId }: { record: CheckRecord; projectId: string }) {
  const t = record.target;
  const to =
    t.kind === "stat"
      ? checkHref.stat(projectId, t.stat_id)
      : (() => {
          const { definition, order } = splitSearch(t.search);
          return checkHref.search(projectId, definition, order);
        })();
  const state: CheckLinkState | undefined = t.kind === "search" ? { recipe: recipeOfCheck(t.search, projectId) } : undefined;
  return (
    <Link className="btn s" to={to} state={state}>
      <Icon name="upload" size={14} />
      重新上传
    </Link>
  );
}

function useReport(record: CheckRecord | undefined) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return {
    busy,
    error,
    run: async () => {
      if (!record) return;
      setBusy(true);
      setError(null);
      try {
        await downloadFile(`/api/antconc-checks/${record.id}/report`, "核对报告.xlsx");
      } catch (e) {
        setError(e);
      } finally {
        setBusy(false);
      }
    },
  };
}

/** One record: comparing, failed (with 重试), or the summary, the causes and the rows. */
function RecordView({ record, recipe, projectId, onSteps }: { record: CheckRecord; recipe?: Recipe; projectId: string; onSteps: () => void }) {
  const qc = useQueryClient();
  const retry = useMutation({
    mutationFn: () => api.post<CheckRecord>(`/antconc-checks/${record.id}/retry`),
    onSuccess: (r) => qc.setQueryData(["antconc-check", record.id], r),
  });
  const [cause, setCause] = useState<CauseCode | null>(null);

  if (isRunning(record.state)) {
    const p = record.job?.progress;
    return (
      <div className="card check-card check-running">
        <span className="spin" />
        正在比对{p?.total ? ` ${Math.round((p.done / p.total) * 100)}%` : ""}
        <span className="check-file">{record.file_name}</span>
      </div>
    );
  }
  if (record.state !== "succeeded" || !record.summary)
    return (
      <div className="card check-card">
        <ErrorAlert error={new Error(record.error?.message ?? (record.state === "cancelled" ? "比对已取消" : "比对失败"))}>
          <button className="btn xs" type="button" disabled={retry.isPending} onClick={() => retry.mutate()}>
            重试
          </button>
        </ErrorAlert>
        {retry.error && <ErrorAlert error={retry.error} />}
      </div>
    );
  const s = record.summary;
  return (
    <>
      <Summary record={record} summary={s} />
      {s.causes.length > 0 && <Causes summary={s} recipe={recipe} projectId={projectId} picked={cause} onPick={setCause} onSteps={onSteps} />}
      <Rows record={record} summary={s} cause={cause} onCause={setCause} />
    </>
  );
}

function Summary({ record, summary: s }: { record: CheckRecord; summary: CheckSummary }) {
  const oneSide = s.antconc_only + s.platform_only;
  const notes = [
    s.range.truncated && `平台结果已保存前 ${fmt(s.range.truncated.kept)} 行，之后的 ${fmt(s.range.truncated.not_compared)} 行未比较`,
    s.range.truncated?.boundary ? `截断边界上 ${fmt(s.range.truncated.boundary)} 行无法判定` : null,
    s.range.stoplist && `停用词表「${s.range.stoplist.name}」隐藏了 ${fmt(s.range.stoplist.hidden)} 行`,
    s.range.unmapped_files ? `${fmt(s.range.unmapped_files)} 行的文件名无法对应到文档` : null,
    s.undecided ? `${fmt(s.undecided)} 行无法判定` : null,
  ].filter(Boolean) as string[];
  const allSame = s.same === s.antconc_rows && s.same === s.platform_rows && !s.undecided;
  return (
    <div className="card check-card">
      <div className="check-file-line">
        {record.file_name} · {record.tool} · 核对于 {fmtShortTime(record.created_at)}
      </div>
      {allSame ? (
        <div className="check-ok">
          <Icon name="circlecheck" size={16} />
          比较的 {fmt(s.same)} 行全部一致（整数相同，小数相差不超过半个末位）
          {s.case_only > 0 && `，其中 ${fmt(s.case_only)} 行只是大小写写法不同`}
        </div>
      ) : (
        <div className="check-metrics">
          <Metric label="对比行数" value={`AntConc ${fmt(s.antconc_rows)} / 平台 ${fmt(s.platform_rows)}`} />
          <Metric label="一致" value={`${fmt(s.same)} 行`} note={s.case_only ? `其中 ${fmt(s.case_only)} 行只是大小写写法不同` : undefined} />
          <Metric label="有差异" value={`${fmt(s.diff)} 行`} warn={s.diff > 0} />
          <Metric label="只在一边出现" value={`${fmt(oneSide)} 行`} warn={oneSide > 0} />
        </div>
      )}
      {notes.length > 0 && (
        <ul className="check-notes">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Metric({ label, value, note, warn }: { label: string; value: string; note?: string; warn?: boolean }) {
  return (
    <div className={`check-metric ${warn ? "warn" : ""}`}>
      <span className="check-metric-label">{label}</span>
      <b className="num">{value}</b>
      {note && <span className="check-metric-note">{note}</span>}
    </div>
  );
}

const formulaName = (code?: string | null) => (code === "ll2" ? "二项式" : "四项式");

/** The cards of §8.4, most rows first; a card filters the rows below, again to undo. */
function Causes({
  summary,
  recipe,
  projectId,
  picked,
  onPick,
  onSteps,
}: {
  summary: CheckSummary;
  recipe?: Recipe;
  projectId: string;
  picked: CauseCode | null;
  onPick: (c: CauseCode | null) => void;
  onSteps: () => void;
}) {
  const segmented = recipe?.corpora.find((c) => c.get === "download");
  const text = (c: CheckSummary["causes"][number]): string => {
    switch (c.code) {
      case "likelihood_formula":
        return `频次相同，似然值符合${formulaName(c.other)}（平台用${formulaName(c.other === "ll2" ? "ll4" : "ll2")}）`;
      case "likelihood_formula_partial":
        return `部分行的似然值符合${formulaName(c.other)}`;
      case "page_only":
        return `可能只导出了当前页（上传 ${fmt(summary.antconc_rows)} 行，平台 ${fmt(summary.platform_rows)} 行）`;
      case "stoplist":
        return `AntConc 中可能没有启用停用词表「${summary.range.stoplist?.name ?? ""}」`;
      case "thresholds":
        return "最低频次、最低文档数或显著性门槛可能不同";
      case "segmentation":
        return segmented?.text === "conllu" ? "可能没有用平台下载的文本建库" : "两边的分词可能不同";
      case "sort":
        return "排序设置可能不同";
      default:
        return "原因未明";
    }
  };
  const stepsLink = new Set<CauseCode>(["likelihood_formula", "likelihood_formula_partial", "stoplist", "thresholds", "sort"]);
  const causes = [...summary.causes].sort((a, b) => b.rows - a.rows);
  return (
    <div className="check-causes">
      {causes.map((c) => (
        <div key={c.code} className={`check-cause ${picked === c.code ? "on" : ""}`}>
          <button type="button" className="check-cause-main" aria-pressed={picked === c.code} onClick={() => onPick(picked === c.code ? null : c.code)}>
            {c.code !== "unknown" && <span className={`tag ${c.conclusive ? "t-info" : ""}`}>{c.conclusive ? "结论" : "可能原因"}</span>}
            <span className="check-cause-text">{text(c)}</span>
            <span className="num check-cause-rows">{fmt(c.rows)} 行</span>
          </button>
          {stepsLink.has(c.code) && (
            <button className="btn xs ghost" type="button" onClick={onSteps}>
              查看复现步骤
            </button>
          )}
          {c.code === "segmentation" && segmented && <TextDownload corpus={segmented} role={null} projectId={projectId} />}
        </div>
      ))}
    </div>
  );
}

const STATUS: Record<RowStatus, string> = {
  same: "一致",
  diff: "有差异",
  antconc_only: "只在 AntConc",
  platform_only: "只在平台",
  undecided: "无法判定",
  kpf: "KPF 不同",
  context: "语境不同",
  order: "顺序不同",
};

const CAUSE_SHORT: Record<CauseCode, string> = {
  likelihood_formula: "似然公式",
  likelihood_formula_partial: "似然公式（部分）",
  page_only: "只导出了当前页",
  stoplist: "停用词表",
  thresholds: "门槛",
  segmentation: "分词",
  sort: "排序",
  unknown: "原因未明",
};

/** AntConc's export columns under the names of the platform's result tables. */
const LABEL: Record<string, string> = {
  Type: "词",
  Headword: "词头",
  Rank: "名次",
  Freq: "频次",
  Range: "文档数",
  NormFreq: "每百万",
  NormRange: "NormRange",
  Freq_Tar: "目标频次",
  Freq_Ref: "参照频次",
  Range_Tar: "目标文档数",
  Range_Ref: "参照文档数",
  NormFreq_Tar: "目标每百万",
  NormFreq_Ref: "参照每百万",
  NormRange_Tar: "目标 NormRange",
  NormRange_Ref: "参照 NormRange",
  "Keyness (Likelihood)": "LL",
  "Keyness (Effect)": "效应量",
  Collocate: "搭配词",
  "Freq(Scaled)": "放大频次",
  FreqLR: "共现频次",
  FreqL: "左频次",
  FreqR: "右频次",
  Likelihood: "LL",
  Effect: "效应量",
  Cluster: "词串",
  FilePath: "文件",
  FileTokens: "词数",
  Dispersion: "离散度",
};

const KEY_LABEL: Record<string, string> = { Keyword: "词", Word: "词", "N-Gram": "n-gram", Collocate: "搭配词", Cluster: "词", Plot: "文件" };
const KEY_COLUMNS = new Set(["Type", "Collocate", "Cluster", "FilePath", "Headword"]);

function Rows({ record, summary: s, cause, onCause }: { record: CheckRecord; summary: CheckSummary; cause: CauseCode | null; onCause: (c: CauseCode | null) => void }) {
  const unlike = s.diff + s.antconc_only + s.platform_only + s.undecided;
  const [filter, setFilter] = useState<RowFilter>(unlike ? "diff" : "all");
  const [page, setPage] = useState(1);
  // a cause card shows its rows from the first page; the rows of a cause are never the same ones
  const [seenCause, setSeenCause] = useState(cause);
  if (cause !== seenCause) {
    setSeenCause(cause);
    setPage(1);
    if (cause && filter === "same") setFilter("diff");
  }
  const rows = useCheckRows(record.id, filter, cause, page, true);
  const counts: Record<RowFilter, number> = { all: s.same + unlike, diff: unlike, antconc_only: s.antconc_only, platform_only: s.platform_only, same: s.same };
  const names: [RowFilter, string][] = [
    ["all", "全部"],
    ["diff", "有差异"],
    ["antconc_only", "只在 AntConc"],
    ["platform_only", "只在平台"],
    ["same", "一致"],
  ];
  const kwic = record.tool === "KWIC";
  const items = rows.data?.items ?? [];
  return (
    <div className="card check-rows">
      <div className="check-rows-bar">
        <Segmented
          size="small"
          value={filter}
          onChange={(v) => {
            setFilter(v as RowFilter);
            setPage(1);
            if (v === "all") onCause(null);
          }}
          options={names.map(([value, label]) => ({ value, label: `${label} ${fmt(counts[value])}` }))}
        />
        {cause && (
          <button className="btn xs ghost" type="button" onClick={() => onCause(null)}>
            原因：{CAUSE_SHORT[cause]}
            <Icon name="x" size={12} />
          </button>
        )}
      </div>
      {rows.error ? (
        <ErrorAlert error={rows.error} />
      ) : rows.isPending ? (
        <Skeleton rows={5} />
      ) : !items.length ? (
        <p className="check-none">没有这类行</p>
      ) : (
        <div className="check-table-wrap">{kwic ? <KwicTable items={items} /> : <ListTable items={items} tool={record.tool} />}</div>
      )}
      {(rows.data?.total ?? 0) > 100 && (
        <Pagination size="small" current={page} pageSize={100} total={rows.data!.total} showSizeChanger={false} onChange={setPage} />
      )}
    </div>
  );
}

/** AntConc writes these with three decimals, also when the value is whole (NormRange 1.000). */
const DECIMAL = /^(Norm|Keyness|Likelihood$|Effect$|Dispersion$|Freq\(Scaled\)$)/;
const show = (v: unknown, column = "") =>
  v == null || v === "" ? "—" : typeof v === "number" ? (Number.isInteger(v) && !DECIMAL.test(column) ? fmt(v) : fmt(v, 3)) : String(v);

function ListTable({ items, tool }: { items: CheckRow[]; tool: string }) {
  const columns: string[] = [];
  for (const r of items)
    for (const side of [r.antconc, r.platform])
      for (const k of Object.keys(side ?? {})) if (!KEY_COLUMNS.has(k) && !columns.includes(k) && k !== "Row" && k !== "Document") columns.push(k);
  const withDiff = new Set(items.flatMap((r) => Object.keys(r.diff ?? {})));
  return (
    <table className="tbl check-table">
      <thead>
        <tr>
          <th rowSpan={2}>状态</th>
          <th rowSpan={2}>原因</th>
          <th rowSpan={2}>{KEY_LABEL[tool] ?? "键"}</th>
          {columns.map((c) => (
            <th key={c} colSpan={withDiff.has(c) ? 3 : 2} className="check-col">
              {LABEL[c] ?? c}
            </th>
          ))}
          <th rowSpan={2}>行号</th>
        </tr>
        <tr>
          {columns.flatMap((c) => [
            <th key={`${c}a`} className="check-side">
              AntConc
            </th>,
            <th key={`${c}p`} className="check-side">
              平台
            </th>,
            ...(withDiff.has(c)
              ? [
                  <th key={`${c}d`} className="check-side">
                    差值
                  </th>,
                ]
              : []),
          ])}
        </tr>
      </thead>
      <tbody>
        {items.map((r, i) => (
          <tr key={i} data-status={r.status}>
            <td className="check-status">{STATUS[r.status]}</td>
            <td>{r.cause ? CAUSE_SHORT[r.cause] : ""}</td>
            <td className="check-key">{r.key ?? "—"}</td>
            {columns.flatMap((c) => {
              const a = r.antconc?.[c];
              const p = r.platform?.[c];
              const d = r.diff?.[c];
              return [
                <td key={`${c}a`} className="num">
                  {show(a, c)}
                </td>,
                <td key={`${c}p`} className={`num ${d ? "check-off" : ""}`}>
                  {show(p, c)}
                </td>,
                ...(withDiff.has(c)
                  ? [
                      <td key={`${c}d`} className="num check-diff">
                        {d ? (d > 0 ? "+" : "") + show(d, c) : ""}
                      </td>,
                    ]
                  : []),
              ];
            })}
            <td className="num">{r.line ?? ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** KWIC: the AntConc line, and the platform's beside it where they differ. */
function KwicTable({ items }: { items: CheckRow[] }) {
  const cell = (r: CheckRow, col: string) => {
    const a = r.antconc?.[col];
    const p = r.platform?.[col];
    return (
      <>
        {a != null ? show(a) : <span className="check-none-side">—</span>}
        {p != null && r.antconc && String(p) !== String(a) && <div className="check-platform">平台：{show(p)}</div>}
        {!r.antconc && p != null && <div className="check-platform">平台：{show(p)}</div>}
      </>
    );
  };
  return (
    <table className="tbl check-table kwic-check">
      <thead>
        <tr>
          <th>状态</th>
          <th>文件</th>
          <th className="check-ctx">左语境</th>
          <th>命中</th>
          <th className="check-ctx">右语境</th>
          <th>KPF</th>
          <th>行号</th>
        </tr>
      </thead>
      <tbody>
        {items.map((r, i) => (
          <tr key={i} data-status={r.status}>
            <td className="check-status">{STATUS[r.status]}</td>
            <td>
              {show(r.antconc?.File ?? r.platform?.Document)}
              {r.platform?.Document != null && r.antconc?.File != null && <div className="check-platform">{show(r.platform.Document)}</div>}
            </td>
            <td className="check-ctx left">{cell(r, "Left Context")}</td>
            <td className="check-hit">{cell(r, "Hit")}</td>
            <td className="check-ctx">{cell(r, "Right Context")}</td>
            <td className="num">{cell(r, "KPF")}</td>
            <td className="num">{r.line ?? (r.platform?.Row != null ? `平台 ${show(r.platform.Row)}` : "")}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 本结果的核对记录: the uploader's own, newest first; a running one cannot be deleted. */
function History({ projectId, target, searchKey, current }: { projectId: string; target: RecipeTarget; searchKey?: string; current: string | null }) {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const by = target.kind === "stat" ? { stat_id: target.statId } : searchKey ? { search_key: searchKey } : null;
  const list = useCheckList(projectId, by);
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/antconc-checks/${id}`),
    onSuccess: (_, id) => {
      void qc.invalidateQueries({ queryKey: ["antconc-checks", projectId] });
      if (id === current) navigate(target.kind === "stat" ? checkHref.stat(projectId, target.statId) : routes.search(projectId), { replace: true });
    },
    onError: (e) => message.error(errorCode(e) === "CHECK_RUNNING" ? "核对进行中，完成或取消后才能删除" : errorText(e)),
  });
  const items = list.data ?? [];
  if (list.isPending && by) return <Skeleton rows={2} />;
  if (!items.length) return null;
  const sortName = (s?: string | null, m?: string | null) =>
    s ? `${{ right3: "右 3 词", left3: "左 3 词", position: "出处", random: "随机" }[s] ?? s}${m && s !== "position" ? ` · ${m === "alpha" ? "字母" : "频次"}` : ""}` : null;
  return (
    <div className="card check-history">
      <h2 className="sec-title">本结果的核对记录</h2>
      <table className="tbl">
        <tbody>
          {items.map((h) => {
            const s = h.summary;
            const unlike = s ? s.diff + s.antconc_only + s.platform_only + s.undecided : null;
            return (
              <tr key={h.id} className={h.id === current ? "on" : ""}>
                <td>{fmtShortTime(h.created_at)}</td>
                <td className="check-key">{h.file_name}</td>
                {target.kind === "search" && <td>{sortName(h.sort, h.sort_mode) ?? ""}</td>}
                <td className="num">{s ? `一致 ${fmt(s.same)} / 差异 ${fmt(unlike!)}` : isRunning(h.state) ? "比对中" : h.state === "succeeded" ? "" : "失败"}</td>
                <td className="check-acts">
                  <Link className="btn xs ghost" to={checkHref.record(projectId, h.id)}>
                    打开
                  </Link>
                  <Tip title={isRunning(h.state) ? "核对进行中，完成或取消后才能删除" : "删除"}>
                    <span className="tip-host">
                      <button className="btn xs ghost" type="button" disabled={isRunning(h.state) || remove.isPending} onClick={() => remove.mutate(h.id)}>
                        删除
                      </button>
                    </span>
                  </Tip>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export type { CheckTarget };
