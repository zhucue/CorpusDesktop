import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Spin, type InputRef } from "antd";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { api, type Corpus, type Job, type ParseResult, type Scope, type SearchRequest, type SearchResult, type SearchScope } from "../../api";
import { CorpusStatusTag, Count, Empty, ErrorAlert, Progress, QueryChip, Skeleton, Tip } from "../../components/common";
import { BrandMark } from "../../components/common/BrandMark";
import { jobErrorText } from "../../components/global/TaskTray";
import { Icon } from "../../components/Icon";
import { KwicTable } from "../../components/results/Kwic";
import { AccountButton } from "../../components/shell/AccountMenu";
import { ProjectNameField, useCreateProject } from "../../components/shell/NewProjectDialog";
import { ProjectSwitch } from "../../components/shell/ProjectMenu";
import { routes } from "../../components/shell/routes";
import { askOnOpen } from "../../components/shell/shell";
import { corpusUsable } from "../../lib/corpusReady";
import { isActiveJob, useCorpora, useProjectJobs, useProjects } from "../../lib/data";
import { fmt, fmtCount } from "../../lib/format";
import { queueLabel } from "../../lib/jobWait";
import { useProjectScope } from "../../lib/scope";
import { useAgentHealth } from "../assistant/useAgentChat";
import { corpusLanguages } from "../corpora/CorpusMeta";
import { useCountPoll, type SearchPage } from "../search/countPoll";
import { queryExample, queryExamples } from "../search/examples";
import { useOpenSearch } from "../search/links";
import "./onboarding.css";

const UploadDialog = lazy(() => import("../corpora/UploadDialog"));

const STEPS = ["建课题", "选语料", "第一次检索"];

/**
 * The guide of someone without a project (contracts/p16.md 4.2). The address holds the project and the step, so a
 * reload stays; the corpus chosen is the project's scope, which 概览 and 检索 go on with.
 */
export default function Onboarding() {
  const [params] = useSearchParams();
  const projects = useProjects();
  const projectId = params.get("project");
  const step = Number(params.get("step"));
  if (projectId) {
    if (step === 2) return <PickCorpus projectId={projectId} />;
    if (step === 3) return <FirstSearch projectId={projectId} />;
    return <Navigate to={routes.overview(projectId)} replace />;
  }
  if (projects.isPending) return <Spin style={{ display: "block", marginTop: 120 }} />;
  if (projects.data?.items.length) return <Navigate to={routes.home} replace />;
  return <CreateProject />;
}

/** The page around a step: 跳过此步 at the lower left, the step's own buttons at the lower right. */
function Frame({ step, projectId, onSkip, actions, children }: { step: 1 | 2 | 3; projectId?: string; onSkip: () => void; actions: React.ReactNode; children: React.ReactNode }) {
  const navigate = useNavigate();
  return (
    <div className="ob-page dotgrid">
      <header className="ob-top">
        <BrandMark />
        <b>语料研究平台</b>
        <div className="grow" />
        <ProjectSwitch />
        <AccountButton side="below" />
      </header>
      <main className="ob">
        <ol className="stepper" aria-label="引导步骤" style={{ ["--p" as string]: (step - 1) / (STEPS.length - 1) }}>
          <span className="fill" aria-hidden />
          {STEPS.map((s, i) => {
            const n = i + 1;
            const done = n < step;
            return (
              <li key={s}>
                {/* a project is made once; the corpus can be picked again */}
                <button className={`st ${n === step ? "cur" : ""} ${done ? "done" : ""}`} type="button" aria-current={n === step ? "step" : undefined} disabled={!(done && n === 2)} onClick={() => navigate(routes.onboardingStep(projectId!, 2))}>
                  <span className="dotn">{done ? <Icon name="check" size={14} label="已完成" /> : n}</span>
                  {s}
                </button>
              </li>
            );
          })}
        </ol>
        <section className="card ob-card rise" key={step}>
          <div className="pane">
            <h2>{STEPS[step - 1]}</h2>
            {children}
          </div>
          <div className="ob-foot">
            <button className="btn ghost" type="button" onClick={onSkip}>
              跳过此步
            </button>
            <div className="grow" />
            {actions}
          </div>
        </section>
      </main>
    </div>
  );
}

function CreateProject() {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [skipped, setSkipped] = useState(false);
  const field = useRef<InputRef>(null);
  useEffect(() => field.current?.focus(), []);
  const create = useCreateProject((p) => navigate(routes.onboardingStep(p.id, 2), { replace: true }));
  const ready = !!name.trim() && !create.isPending;
  return (
    <Frame
      step={1}
      onSkip={() => setSkipped(true)}
      actions={
        <>
          {skipped && <span role="status">没有课题不能使用其他功能</span>}
          <button className="btn p" type="submit" form="ob-project" disabled={!ready}>
            {create.isPending && <span className="spin" />}
            新建
          </button>
        </>
      }
    >
      <form
        id="ob-project"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) create.mutate(name);
        }}
      >
        <ProjectNameField
          ref={field}
          value={name}
          error={create.error}
          onChange={(v) => {
            setName(v);
            create.reset();
          }}
        />
      </form>
    </Frame>
  );
}

const corpusOf = (scope: Scope | null, corpora: Corpus[]) => (scope && "corpus_id" in scope ? corpora.find((c) => c.id === scope.corpus_id) : undefined);

function PickCorpus({ projectId }: { projectId: string }) {
  const navigate = useNavigate();
  const corpora = useCorpora(projectId);
  const [scope, setScope] = useProjectScope(projectId);
  const [uploading, setUploading] = useState(false);
  const items = corpora.data?.items;
  const own = (items ?? []).filter((c) => c.project_id !== null);
  const builtin = (items ?? []).filter((c) => c.project_id === null && corpusUsable(c));
  const picked = corpusOf(scope, items ?? []);

  // a corpus uploaded here is the one to go on with
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!items) return;
    const fresh = known.current && own.find((c) => !known.current!.has(c.id));
    if (fresh) setScope({ corpus_id: fresh.id });
    known.current = new Set(own.map((c) => c.id));
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  const next = () => navigate(routes.onboardingStep(projectId, 3));
  const reason = picked && corpusUsable(picked) ? null : "请选择语料，或等导入完成";
  return (
    <Frame
      step={2}
      projectId={projectId}
      onSkip={next}
      actions={
        <Tip title={reason}>
          <span className="tip-host">
            <button className="btn p" type="button" disabled={!!reason} onClick={next}>
              下一步
              <Icon name="right" size={14} />
            </button>
          </span>
        </Tip>
      }
    >
      <ErrorAlert error={corpora.error}>
        <button className="btn xs" type="button" disabled={corpora.isFetching} onClick={() => void corpora.refetch()}>
          重试
        </button>
      </ErrorAlert>
      {corpora.isPending ? (
        <Skeleton rows={3} />
      ) : (
        <div className="opt-grid" role="radiogroup" aria-label="语料">
          {[...own, ...builtin].map((c) => (
            <button key={c.id} className="opt" type="button" role="radio" aria-checked={picked?.id === c.id} onClick={() => setScope({ corpus_id: c.id })}>
              <b className="ellipsis" title={c.name}>
                {c.name}
              </b>
              {c.project_id === null ? <span className="tag t-gray opt-tag">内置</span> : <CorpusStatusTag status={c.status} />}
              {corpusUsable(c) && (
                <span className="small sub tnum">
                  {fmt(c.stats.sentences)} 句 · {fmtCount(c.stats.tokens)} 词 · {corpusLanguages(c)}
                  {c.parallel ? " · 平行" : ""}
                </span>
              )}
            </button>
          ))}
          <button className="opt opt-up" type="button" onClick={() => setUploading(true)}>
            <Icon name="upload" size={18} />
            <b>上传文件</b>
          </button>
        </div>
      )}
      {own
        .filter((c) => !corpusUsable(c))
        .map((c) => (
          <ImportProgress key={c.id} projectId={projectId} corpus={c} />
        ))}
      {uploading && (
        <Suspense fallback={null}>
          <UploadDialog open projectId={projectId} corpora={items ?? []} onClose={() => setUploading(false)} />
        </Suspense>
      )}
    </Frame>
  );
}

/** A corpus on its way: how far its import and its index are, or why one of them failed, with 重试. */
function ImportProgress({ projectId, corpus }: { projectId: string; corpus: Corpus }) {
  const qc = useQueryClient();
  const jobs = useProjectJobs(projectId);
  const retry = useMutation({
    mutationFn: (j: Job) => api.post<Job>(`/jobs/${j.id}/retry`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["jobs", projectId] });
      void qc.invalidateQueries({ queryKey: ["corpora", projectId] });
    },
  });
  const latest = (kind: Job["kind"]) => jobs.data?.items.find((j) => j.corpus_id === corpus.id && j.kind === kind);
  const load = latest("import");
  const found = latest("index");
  const index = found && load && found.created_at >= load.created_at ? found : undefined;
  return (
    <div className="ob-import" role="group" aria-label={`导入「${corpus.name}」`}>
      <b className="ellipsis">{corpus.name}</b>
      <StageRow label="导入" job={load} retrying={retry.isPending} onRetry={retry.mutate} />
      <StageRow label="建索引" job={index} retrying={retry.isPending} onRetry={retry.mutate} />
      <ErrorAlert error={retry.error} />
    </div>
  );
}

function StageRow({ label, job, retrying, onRetry }: { label: string; job: Job | undefined; retrying: boolean; onRetry: (j: Job) => void }) {
  const total = job?.progress.total ?? null;
  // no bar before the stage has started (no job yet, or queued): the place in the queue takes the row
  const started = !!job && job.state !== "queued";
  return (
    <div className="stage-row">
      <span>{label}</span>
      {started && <Progress done={job.progress.done} total={total} state={job.state} />}
      <span className="tnum" style={started ? undefined : { gridColumn: "2 / -1" }}>
        {!job
          ? "等待"
          : job.state === "queued"
            ? queueLabel(job)
            : job.state === "failed"
              ? "失败"
              : job.state === "succeeded"
                ? "完成"
                : job.state === "cancelled"
                  ? "已取消"
                  : total
                    ? `${fmt(job.progress.done)} / ${fmt(total)}`
                    : `已处理 ${fmt(job.progress.done)}`}
      </span>
      {job && !isActiveJob(job) && job.state !== "succeeded" && (
        <div className="alert err" style={{ gridColumn: "1 / -1" }}>
          <Icon name="alert" size={14} />
          <span className="grow">{job.state === "failed" ? jobErrorText(job.error) : "任务已取消"}</span>
          <button className="btn xs" type="button" disabled={retrying} onClick={() => onRetry(job)}>
            重试
          </button>
        </div>
      )}
    </div>
  );
}

const POS_NAMES: Record<string, string> = { v: "动词", n: "名词", a: "形容词", d: "副词", VERB: "动词", NOUN: "名词", ADJ: "形容词", ADV: "副词" };

/** The explanation line under the query: what the parser reads from it, as typed. */
function QueryExplain({ query }: { query: string }) {
  const [shown, setShown] = useState(query);
  useEffect(() => {
    const t = setTimeout(() => setShown(query), 300);
    return () => clearTimeout(t);
  }, [query]);
  const parse = useQuery({
    queryKey: ["parse", shown],
    queryFn: () => api.post<ParseResult>("/search/parse", { query: shown }),
    enabled: !!shown,
    staleTime: Infinity,
    meta: { background: true },
  });
  const p = shown === query ? parse.data : undefined;
  if (!query || !p) return <p className="hint" />;
  if (!p.ok) return <p className="hint" style={{ color: "var(--err)" }}>第 {(p.error?.position ?? 0) + 1} 个字符：{p.error?.message}</p>;
  const attrs = [...p.anchor.matchAll(/\/([A-Za-z]+)\b/g)].map((m) => POS_NAMES[m[1]] ?? m[1]);
  return (
    <p className="hint">
      <QueryChip q={p.anchor} />
      {attrs.length ? `限定${attrs.join("、")}` : "查找该词"}
      {p.conditions.map((c, i) => (
        <span key={i} className="row" style={{ gap: 6 }}>
          ，<QueryChip q={c.text} />
          {c.op === "+" ? "须同句出现" : "同句不出现"}
        </span>
      ))}
    </p>
  );
}

/**
 * The first example with a hit in the corpus, so the first search is never empty; "" when none has one (a very short
 * text). An example the corpus rejects (no POS tags) is passed over; when every request failed, the first one.
 */
async function firstQuery(corpus: Corpus): Promise<string> {
  let answered = false;
  for (const query of queryExamples(corpus)) {
    try {
      const r = await api.post<SearchResult>("/search", { scope: { corpus_id: corpus.id }, query, context: { unit: "char", size: 10 }, sort: "position", page: 1, page_size: 1 });
      answered = true;
      if (r.items.length > 0 || r.counts.hits > 0) return query;
    } catch {
      /* the next one */
    }
  }
  return answered ? "" : queryExample(corpus);
}

/** The first page of the search page's own defaults, so 在检索中打开 shows the same hits first. */
const firstRows = (query: string, scope: SearchScope): SearchRequest => ({ query, scope, context: { unit: "char", size: 30 }, sort: "right3", sort_mode: "freq", page: 1, page_size: 5 });
const post = (body: SearchRequest) => api.post<SearchPage>("/search", body);

function FirstSearch({ projectId }: { projectId: string }) {
  const navigate = useNavigate();
  const openSearch = useOpenSearch(projectId);
  const health = useAgentHealth();
  const corpora = useCorpora(projectId);
  const [scope] = useProjectScope(projectId);
  const corpus = corpusOf(scope, corpora.data?.items ?? []);
  const usable = !!corpus && corpusUsable(corpus);
  const [typed, setTyped] = useState<string | null>(null);
  const prefill = useQuery({
    queryKey: ["onboarding-prefill", corpus?.id],
    queryFn: () => firstQuery(corpus!),
    enabled: usable,
    staleTime: Infinity,
    meta: { background: true },
  });
  const query = typed ?? prefill.data ?? "";
  const [req, setReq] = useState<SearchRequest | null>(null);
  const search = useQuery({ queryKey: ["onboarding-search", req], queryFn: () => post(req!), enabled: !!req, staleTime: Infinity, retry: false });
  const polled = useCountPoll({ req, result: search.data, placeholder: false, post, refetch: setReq, expired: () => {}, isExpired: () => false });
  const result = search.data;
  const counts = polled.counts ?? result?.counts;
  const pending = counts?.failed ? "计数失败" : counts?.complete ? undefined : "计算中";
  const reason = !corpora.isPending && !usable ? "请先在上一步选择语料，或等导入完成" : null;

  const open = () => req && openSearch({ query: req.query, scope: req.scope });
  const ask = () => {
    askOnOpen(corpus?.language === "en" ? "List the 10 most frequent verbs in this corpus." : "统计这个语料库里最常见的 10 个动词，并画频次图");
    open();
  };
  return (
    <Frame
      step={3}
      projectId={projectId}
      onSkip={() => navigate(routes.overview(projectId))}
      actions={
        result && (
          <>
            {health.data?.ok && (
              <button className="btn" type="button" onClick={ask}>
                <Icon name="spark" size={14} />
                问助手
              </button>
            )}
            <button className="btn" type="button" onClick={open}>
              在检索中打开
            </button>
            <button className="btn p" type="button" onClick={() => navigate(routes.overview(projectId))}>
              进入课题
            </button>
          </>
        )
      }
    >
      <form
        className="row"
        style={{ gap: 10 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim() && corpus && usable) setReq(firstRows(query.trim(), { corpus_id: corpus.id }));
        }}
      >
        <input
          className="query-input"
          aria-label="查询式"
          value={query}
          onChange={(e) => setTyped(e.target.value)}
          placeholder={prefill.isFetching ? "正在挑选示例查询" : usable ? "输入语料里有的一个词" : undefined}
          autoComplete="off"
          spellCheck={false}
        />
        <Tip title={reason}>
          <span className="tip-host">
            <button className="btn p lg" type="submit" disabled={!query.trim() || !usable || search.isFetching}>
              {search.isFetching ? <span className="spin" /> : <Icon name="search" />}
              检索
            </button>
          </span>
        </Tip>
      </form>
      <QueryExplain query={query.trim()} />
      <ErrorAlert error={search.error ?? polled.error} />
      {result && counts && (
        <>
          <div className="row" style={{ gap: 28 }}>
            <div>
              <div className="stat-label">命中</div>
              <Count value={counts.hits} unit="次" pending={pending} />
            </div>
            <div>
              <div className="stat-label">句</div>
              <Count value={counts.sentences} unit="句" pending={pending} />
            </div>
          </div>
          {result.items.length ? (
            <div className="card" style={{ overflow: "hidden" }}>
              <KwicTable compact rows={result.items.map((h) => ({ id: h.hit_id, left: h.left, match: h.match, right: h.right, span: [h.start_cp, h.end_cp], textMap: h.text_map, source: h.document_title }))} />
            </div>
          ) : (
            <Empty icon="searchx" text="没有命中" />
          )}
        </>
      )}
    </Frame>
  );
}
