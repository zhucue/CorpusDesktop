import { lazy, Suspense, useState } from "react";
import { Link, useNavigate } from "react-router";
import { roleLabels, type Corpus, type Job, type Layer, type SavedItem } from "../../api";
import { ErrorAlert, Skeleton, Tip } from "../../components/common";
import { JobLine } from "../../components/global/TaskTray";
import { Icon } from "../../components/Icon";
import { savedIcon } from "../../components/iconSets";
import { PageHeader } from "../../components/shell/AppShell";
import { routes, savedHref } from "../../components/shell/routes";
import { ScopeButton } from "../../components/shell/ScopeMenu";
import { useShell } from "../../components/shell/shell";
import { changedAt } from "../../lib/corpusReady";
import { canEdit, isActiveJob, useCorpora, useMe, useProject, useProjectId, useProjectJobs } from "../../lib/data";
import { fmt, fmtCount } from "../../lib/format";
import { useLayers } from "../annotate/data";
import { CANCELLED, layerDone } from "../annotate/model";
import { kindLabels } from "../annotate/NewLayerDialog";
import { DemoGuard, useIsDemo } from "../demo/demo";
import { useSaved } from "../results/data";
import { queryExample } from "../search/examples";
import { useOpenSearch } from "../search/links";
import { isOneWord, ONE_WORD } from "../word/oneWord";
import "./overview.css";

const UploadDialog = lazy(() => import("../corpora/UploadDialog"));

const ROWS = 5;
const JOBS = 3;

interface Loading {
  data: unknown;
  isPending: boolean;
  isFetching: boolean;
  error: unknown;
  refetch: () => unknown;
}

/** A card of the overview: its own title, count and 全部; its own skeleton, the reason it could not be read with 重试;
 * what was read before stays under it. */
function Card({ title, count, all, load, className = "", children }: { title: string; count?: string; all?: string; load: Loading; className?: string; children: React.ReactNode }) {
  return (
    <section className={`card ov-card ${className}`} aria-label={title}>
      <div className="ov-head">
        <h3>{title}</h3>
        {count && <span className="n">{count}</span>}
        {all && (
          <Link className="ov-link" to={all} aria-label={`全部${title}`}>
            全部
            <Icon name="right" size={12} />
          </Link>
        )}
      </div>
      {load.isPending ? (
        <Skeleton rows={4} />
      ) : (
        <>
          <ErrorAlert error={load.error} style={{ margin: 16 }}>
            <button className="btn xs" type="button" disabled={load.isFetching} onClick={() => void load.refetch()}>
              重试
            </button>
          </ErrorAlert>
          {load.data !== undefined && children}
        </>
      )}
    </section>
  );
}

/** "820 个搭配词" with its first number in front. */
function Summary({ text }: { text: string }) {
  const m = /[\d,]+/.exec(text);
  if (!m) return <>{text}</>;
  return (
    <>
      {text.slice(0, m.index)}
      <b>{m[0]}</b>
      {text.slice(m.index + m[0].length)}
    </>
  );
}

function SavedTable({ projectId, items }: { projectId: string; items: SavedItem[] }) {
  return (
    <table className="ov-tbl">
      <colgroup>
        <col />
        <col style={{ width: "26%" }} />
        <col className="res" />
      </colgroup>
      <thead>
        <tr>
          <th>名称</th>
          <th>语料</th>
          <th className="r">结果</th>
        </tr>
      </thead>
      <tbody>
        {items.map((s) => (
          <tr key={s.id}>
            <td>
              <Link className="ov-name" to={savedHref(projectId, s)} title={`${s.name} · ${s.saved_by_name}`}>
                <Icon name={savedIcon[s.kind]} size={14} />
                <span className="ellipsis">{s.name}</span>
              </Link>
            </td>
            <td className="sub ellipsis" title={s.scope.name}>
              {s.scope.name}
            </td>
            <td className="r sub">
              <Summary text={s.summary} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** What a corpus shows in place of its words while its documents are read or indexed: 导入中 45%, 排队第 2. */
function corpusBusy(c: Corpus, jobs: Job[]): string | null {
  const job = jobs.find((j) => j.corpus_id === c.id && isActiveJob(j) && (j.kind === "import" || j.kind === "index"));
  if (job?.state === "queued" || (!job && c.index_progress?.state === "queued")) return job?.queue_ahead == null ? "排队中" : `排队第 ${job.queue_ahead + 1}`;
  if (!job && c.status !== "importing" && c.status !== "indexing") return null;
  const what = (job?.kind ?? (c.status === "importing" ? "import" : "index")) === "import" ? "导入中" : "建索引";
  const { done, total } = job?.progress ?? c.index_progress ?? { done: 0, total: 0 };
  return total ? `${what} ${Math.round(((done ?? 0) / total) * 100)}%` : what;
}

function CorpusTable({ projectId, corpora, inScope, jobs }: { projectId: string; corpora: Corpus[]; inScope: string | undefined; jobs: Job[] }) {
  const own = corpora.filter((c) => c.project_id !== null);
  const failed = own.filter((c) => c.status === "failed");
  // the corpus in scope first, also a built-in one; then the project's own, the last changed first
  const rows = [...corpora.filter((c) => c.id === inScope), ...own.filter((c) => c.status !== "failed" && c.id !== inScope).sort((a, b) => changedAt(b).localeCompare(changedAt(a)))].slice(0, ROWS);
  return (
    <>
      {rows.length > 0 && (
        <table className="ov-tbl ov-corpora">
          <colgroup>
            <col />
            <col className="docs" />
            <col className="words" />
          </colgroup>
          <thead>
            <tr>
              <th>名称</th>
              <th className="r">文档</th>
              <th className="r" title="不含标点和数字">
                词<span className="rule">（不含标点和数字）</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id}>
                <td>
                  <Link className="ov-name" to={routes.corpus(projectId, c.id)} title={c.name}>
                    <span className="ellipsis">{c.name}</span>
                    {c.parallel && <span className="tag t-gray">平行</span>}
                  </Link>
                </td>
                <td className="r">{fmt(c.stats.documents)}</td>
                <td className="r">{corpusBusy(c, jobs) ?? fmtCount(c.stats.tokens)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {failed.length > 0 && (
        <div className="ov-foot">
          <Icon name="alert" size={14} />
          <span>{failed.length} 个导入失败</span>
          <span className="names" title={failed.map((c) => c.name).join("、")}>
            {failed.map((c) => c.name).join("、")}
          </span>
          <Link className="ov-link" to={routes.corpora(projectId)} state={{ failed: true }}>
            查看
          </Link>
        </div>
      )}
    </>
  );
}

/** Why a layer has no count to show yet, in the words of the annotation page; null when it has one. */
function layerState(l: Layer): string | null {
  if (l.status === "created" || l.status === "preannotating") return "预标中";
  if (l.status === "failed") return l.error === CANCELLED ? CANCELLED : "预标失败";
  return layerDone(l).total ? null : "没有文档";
}

function LayerRows({ projectId, layers }: { projectId: string; layers: Layer[] }) {
  return (
    <div className="ov-layers">
      <div className="hd">
        <span>标注层</span>
        <span />
        <span>进度</span>
      </div>
      {layers.map((l) => {
        const { done, total } = layerDone(l);
        const state = layerState(l);
        return (
          <Link className="ly" key={l.id} to={routes.layer(projectId, l.id)} title={l.name}>
            <span className="ln">
              <b>{l.name}</b>
              <span>
                {kindLabels[l.kind]} · {l.corpus_name}
                {l.mode === "multi" && " · 多人"}
              </span>
            </span>
            {state ? (
              <span />
            ) : (
              <span className="bar" aria-hidden>
                <i style={{ width: `${(done / total) * 100}%` }} />
              </span>
            )}
            <span className="pc">{state ?? `${fmt(done)} / ${fmt(total)}`}</span>
          </Link>
        );
      })}
    </div>
  );
}

/** 检索 and 一词概览 with the scope on screen; what is wrong with the query is said on the search page. */
function SearchBar({ projectId }: { projectId: string }) {
  const { scope, scopeInfo } = useShell();
  const open = useOpenSearch(projectId);
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const query = q.trim();
  const reason = !scope ? "请先选择语料" : !query ? "请输入查询式" : null;
  const wordReason = !scope ? "请先选择语料" : !query ? "请输入一个词" : !isOneWord(query) ? `一词概览${ONE_WORD}` : null;
  return (
    <form
      className="ov-search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        if (scope && query) open({ query, scope });
      }}
    >
      <ScopeButton />
      <label className="ov-q">
        <Icon name="search" />
        <input value={q} aria-label="查询式" data-slash placeholder={scopeInfo.corpus ? queryExample(scopeInfo.corpus) : "输入词或查询式"} autoComplete="off" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
      </label>
      <Tip title={wordReason}>
        <span className="tip-host">
          <button className="btn" type="button" disabled={!!wordReason} onClick={() => navigate(routes.word(projectId, query, scope!))}>
            一词概览
          </button>
        </span>
      </Tip>
      <Tip title={reason}>
        <span className="tip-host">
          <button className="btn p" type="submit" disabled={!!reason}>
            检索
          </button>
        </span>
      </Tip>
    </form>
  );
}

/** 概览 (contracts/p16.md 4.1): a search, the saved results, the corpora, the layers and the jobs that run. */
export default function Overview() {
  const projectId = useProjectId();
  const project = useProject();
  const me = useMe();
  const isDemo = useIsDemo();
  const { scopeInfo } = useShell();
  const saved = useSaved(projectId);
  const corpora = useCorpora(projectId);
  const layers = useLayers(projectId);
  const jobs = useProjectJobs(projectId);
  const [uploading, setUploading] = useState(false);

  const isAdmin = !!me.data?.is_admin;
  const canUpload = canEdit(project.data) || isAdmin || isDemo;
  const list = corpora.data?.items ?? [];
  const own = list.filter((c) => c.project_id !== null);
  const latest = [...(layers.data ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, ROWS);
  const active = (jobs.data?.items ?? []).filter(isActiveJob).sort((a, b) => Number(b.state === "running") - Number(a.state === "running"));

  const upload = canUpload && (
    <DemoGuard action="upload">
      <button className="btn s" type="button" onClick={() => setUploading(true)}>
        <Icon name="upload" />
        上传语料
      </button>
    </DemoGuard>
  );

  // a card without anything in it gives its place to the next one
  const left = saved.data?.total !== 0 && (
    <Card key="saved" title="保存的检索与统计" all={routes.results(projectId, "saved")} load={saved} className="fill">
      <SavedTable projectId={projectId} items={saved.data?.items ?? []} />
    </Card>
  );
  const right = [
    <Card key="corpora" title="语料" count={corpora.data && `${fmt(own.length)} 个`} all={routes.corpora(projectId)} load={corpora} className={latest.length || layers.isPending ? "" : "fill"}>
      {own.length > 0 || scopeInfo.corpus ? <CorpusTable projectId={projectId} corpora={list} inScope={scopeInfo.corpus?.id} jobs={jobs.data?.items ?? []} /> : null}
      {own.length === 0 && (
        <div className="ov-empty">
          <span>还没有上传语料</span>
          <div className="row">
            {upload}
            <Link className="btn s" to={routes.corpora(projectId, "builtin")}>
              选内置语料
            </Link>
          </div>
        </div>
      )}
    </Card>,
    (layers.isPending || !!layers.error || latest.length > 0) && (
      <Card key="layers" title="标注" count={layers.data && `${fmt(layers.data.length)} 层`} all={routes.annotate(projectId)} load={layers} className="fill">
        <LayerRows projectId={projectId} layers={latest} />
      </Card>
    ),
    active.length > 0 && (
      <Card key="jobs" title="进行中的任务" count={`${fmt(active.length)} 个`} all={routes.jobs(projectId)} load={jobs}>
        <div className="ov-jobs">
          {active.slice(0, JOBS).map((j) => (
            <JobLine key={j.id} job={j} projectId={projectId} />
          ))}
        </div>
      </Card>
    ),
  ].filter(Boolean);
  const columns = left ? [[left], right] : [right.slice(0, 1), right.slice(1)];

  return (
    <>
      <PageHeader title="概览" />
      <div className="overview">
        <div className="ov-hero">
          <h1 title={project.data?.name}>{project.data?.name}</h1>
          {project.data && !isDemo && <span className="tag t-gray">{roleLabels[project.data.role]}</span>}
          <div className="grow" />
          {upload}
        </div>
        <SearchBar projectId={projectId} />
        <div className="ov-grid">
          {columns
            .filter((c) => c.length > 0)
            .map((c, i) => (
              <div className="ov-col" key={i}>
                {c}
              </div>
            ))}
        </div>
      </div>
      {uploading && (
        <Suspense fallback={null}>
          <UploadDialog open projectId={projectId} corpora={list} isAdmin={isAdmin} onClose={() => setUploading(false)} />
        </Suspense>
      )}
    </>
  );
}
