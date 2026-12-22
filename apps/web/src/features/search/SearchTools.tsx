import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Dropdown, Form, Input, InputNumber, Modal, Select, type MenuProps } from "antd";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import {
  ApiError,
  api,
  errorCode,
  errorText,
  type BreakdownBy,
  type Job,
  type LabelSet,
  type ParseResult,
  type SearchRef,
  type SearchSample,
  type StatMethod,
  type SearchScope,
} from "../../api";
import { ErrorAlert, exportTip, Tip } from "../../components/common";
import { Icon, type IconName } from "../../components/Icon";
import { BarLabel } from "../../components/shell/barLabel";
import { routes } from "../../components/shell/routes";

type MenuItem = NonNullable<MenuProps["items"]>[number];
import { useJob, useJobCreated } from "../../lib/data";
import { useQueueNotice } from "../../lib/jobWait";
import { fmt } from "../../lib/format";
import { useDebounced } from "../../lib/useDebounced";
import { DemoGuard, promptDemo, useIsDemo } from "../demo/demo";
import { REPLICATE_LABEL } from "../replicate/ReplicateDrawer";
import { useLabelSets } from "../annotate/data";
import { useSearchText } from "./definition";
import { fieldLabel } from "./fields";
import { cannotCount } from "../stats/conditions";

/* ---------- 译文条件 (contracts/p8.md §四) ---------- */

/** The rewritten query of an error (contracts/p15.md §5.3): one click searches it. */
export function SuggestButton({ query, onSearch }: { query: string; onSearch: (query: string) => void }) {
  return (
    <button className="btn xs" type="button" onClick={() => onSearch(query)}>
      检索「{query}」
    </button>
  );
}

/** The translation condition parsed as its own query, so its errors show under its box. */
export function useAlignedParse(query: string, scope: SearchScope | null) {
  const q = useDebounced(query.trim(), 300);
  const parse = useQuery({
    queryKey: ["parse", "word", q, scope ? JSON.stringify(scope) : "", ""],
    queryFn: () => api.post<ParseResult>("/search/parse", { query: q, match: "word", ...(scope ? { scope } : {}) }),
    enabled: q.length > 0,
    staleTime: Infinity,
    meta: { background: true },
  });
  return q && q === query.trim() ? parse.data : undefined;
}

/** A syntax error names its place; a word that is none is quoted or marked already. */
export const parseErrorText = (e: NonNullable<ParseResult["error"]>) => (e.code === "QUERY_NOT_WORD" ? e.message : `第 ${e.position + 1} 个字符：${e.message}`);

/** 译文条件 of a parallel corpus: 含 / 不含 + query; empty = no condition. */
export function AlignedInput({
  op,
  query,
  onOp,
  onQuery,
  parse,
  refused,
  onSubmit,
  onSuggest,
}: {
  op: "+" | "-";
  query: string;
  onOp: (op: "+" | "-") => void;
  onQuery: (q: string) => void;
  /** useAlignedParse of the box */
  parse: ParseResult | undefined;
  /** refused together with the main query, by the parse or by the search */
  refused: { message: string; suggestion?: string | null } | null;
  onSubmit: () => void;
  /** search with the rewritten condition */
  onSuggest: (q: string) => void;
}) {
  const own = parse && !parse.ok ? parse.error : null;
  const bad = own ? { message: parseErrorText(own), suggestion: own.suggestion } : refused;
  return (
    <div className="col gap-4">
      <div className="row" style={{ gap: 8 }}>
        <span className="small muted">译文条件</span>
        <Select
          size="small"
          value={op}
          onChange={onOp}
          style={{ width: 76 }}
          aria-label="译文条件方式"
          options={[
            { value: "+", label: "含" },
            { value: "-", label: "不含" },
          ]}
        />
        <Input
          size="small"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onPressEnter={onSubmit}
          placeholder="对齐句中的查询式，如 translate"
          status={bad ? "error" : undefined}
          aria-label="译文条件查询式"
          allowClear
          style={{ maxWidth: 360 }}
        />
      </div>
      {bad && (
        <div className="parse">
          <span className="bad" role="alert">
            <Icon name="alert" size={14} />
            {bad.message}
          </span>
          {bad.suggestion && <SuggestButton query={bad.suggestion} onSearch={onSuggest} />}
        </div>
      )}
    </div>
  );
}

/** The index changed, or the result is gone: the interface says which, and asks for a new search. */
export const isExpired = (e: unknown) => errorCode(e) === "SEARCH_EXPIRED";

/* ---------- 分解 / 每篇文档的分布 / 候选译法: start a statistic and open its result in its tab ---------- */

/** POST /stats/{method}, wait for the job, then open its result. */
function useStatLaunch(projectId: string, onExpired: (e: unknown, searchId: string | undefined) => void) {
  const navigate = useNavigate();
  const { message } = App.useApp();
  const jobCreated = useJobCreated();
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const start = useMutation({
    mutationFn: ({ method, body }: { method: string; body: object; searchId?: string }) => api.post<Job>(`/stats/${method}`, { ...body, origin: "search" }),
    onSuccess: (j) => {
      setJobId(j.id);
      jobCreated(projectId);
    },
    onError: (e, { searchId }) => (isExpired(e) ? onExpired(e, searchId) : message.error(errorText(e))),
  });
  const state = job.data?.state;
  useEffect(() => {
    if (!jobId || !job.data) return;
    if (state === "succeeded" && job.data.result?.stat_id) {
      setJobId(null);
      navigate(routes.stat(projectId, job.data.result.stat_id));
    } else if (state === "failed" || state === "cancelled") {
      setJobId(null);
      const e = job.data.error;
      if (e?.code === "SEARCH_EXPIRED") onExpired(new ApiError(409, e.code, e.message), start.variables?.searchId);
      else message.error(e?.message ?? "统计失败");
    }
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = start.isPending || (!!jobId && (state === undefined || state === "queued" || state === "running"));
  // the 分析 button only spins: a queued statistic says where it stands
  useQueueNotice(jobId ? job.data : null, TOOL_NAMES[start.variables?.method ?? ""] ?? "分解");
  return { busy, run: (method: string, body: object, searchId?: string) => start.mutate({ method, body, searchId }) };
}

const TOOL_NAMES: Record<string, string> = { translations: "候选译法", distribution: "每篇文档的分布" };
const BREAKDOWN: [BreakdownBy, string][] = [
  ["word", "按词形"],
  ["lemma", "按词元"],
  ["pos", "按词性"],
  ["left1", "按左一词"],
  ["right1", "按右一词"],
];

/** Tools that take no document-position part. */
export const POSITION_OFF = "文档位置区间仅用于查看例句";

/** A menu entry; `title` (why it is off, or short help) shows on hover. */
const entry = (key: string, text: string, icon: IconName, disabled: boolean, title?: string, extra: Partial<MenuItem> = {}): MenuItem =>
  ({ key, label: <span title={title}>{text}</span>, icon: <Icon name={icon} size={14} />, disabled, ...extra }) as MenuItem;

/**
 * 分析 ▾ on the result bar: 分解 (by word form, lemma, POS, neighbours or a metadata field), 每篇文档的分布, 候选译法
 * (parallel ranges or with a translation condition) and 抽样编码, each of the search on screen with all its conditions.
 * The statistics open in their tabs when done.
 */
export function AnalyzeMenu({
  off,
  projectId,
  search,
  hits,
  fields,
  translations,
  sample,
  onSample,
  onExpired,
}: {
  /** why the whole button is off (the search on screen has expired), shown on hover; else null */
  off?: string | null;
  projectId: string;
  /** the search on screen, as the server settled it; null while it runs. A statistic on another index is refused. */
  search: SearchRef | null;
  /** all hits, where the rows on screen are a sample of them: the statistics count these */
  hits?: number | null;
  fields: string[];
  translations: boolean;
  /** 抽样编码: off until the count is complete; the title says why or what it does */
  sample: { disabled: boolean; title: string };
  onSample: () => void;
  onExpired: (e: unknown, searchId: string | undefined) => void;
}) {
  const launch = useStatLaunch(projectId, onExpired);
  const meta = fields.filter((f) => f !== "position");
  const stat = (method: StatMethod, text: string, icon: IconName, title: string, extra?: Partial<MenuItem>) => {
    const why = search && cannotCount(method, search.definition)?.text;
    return entry(method, text, icon, !search || launch.busy || !!why, why ?? title, extra);
  };
  const items: MenuItem[] = [
    ...(hits != null ? [{ type: "group" as const, label: `按全部命中 ${fmt(hits)} 次计算` }] : []),
    stat("breakdown", "分解", "table", "命中频次分解，结果在「命中分解」", {
      children: [
        ...BREAKDOWN.map(([k, label]) => ({ key: `by:${k}`, label })),
        ...(meta.length ? [{ type: "divider" as const }, ...meta.map((f) => ({ key: `by:meta:${f}`, label: `按${fieldLabel(f)}` }))] : []),
      ],
    }),
    stat("distribution", "每篇文档的分布", "barchart", "各篇的命中、每百万词和离散度，结果在「分布」"),
    ...(translations ? [stat("translations", "候选译法", "align", "对齐句中的译文词，结果在「候选译法」")] : []),
    entry("sample", "抽样编码", "pen", sample.disabled, sample.title),
  ];
  const pick = (key: string) => {
    if (key === "sample") return onSample();
    if (!search) return;
    const base = { project_id: projectId, search: { definition: search.definition, index_version: search.index_version } };
    if (key === "translations") launch.run("translations", { ...base, unit: "word", measure: "dice", min_freq: 2 }, search.search_id);
    else if (key === "distribution") launch.run("distribution", { ...base, by: "document" }, search.search_id);
    else if (key.startsWith("by:")) launch.run("breakdown", { ...base, by: key.slice(3), min_freq: 1, min_range: 1 }, search.search_id);
  };
  return (
    <Dropdown trigger={["click"]} placement="bottomRight" disabled={!!off} menu={{ items, onClick: ({ key }) => pick(key) }}>
      <BarLabel label="分析" tip={off}>
        <button className="btn s" type="button" aria-haspopup="menu" disabled={!!off}>
          {launch.busy ? <span className="spin" /> : <Icon name="sigma" size={14} />}
          <span className="lbl">分析</span>
          <Icon name="down" size={14} />
        </button>
      </BarLabel>
    </Dropdown>
  );
}

/** A control that is off says why on hover; one that is on stays as it is. */
export function OffTip({ why, children }: { why: string | null | undefined; children: React.ReactElement }) {
  return why ? (
    <Tip title={why}>
      <span className="tip-host">{children}</span>
    </Tip>
  ) : (
    children
  );
}

/**
 * 导出 ▾ on the result bar: the hits (CSV / XLSX) and the tidy data, both of the search on screen; after a divider,
 * 在 AntConc 中复现 (contracts/p13-2.md §9.1). A demo visitor opens the menu; the exports ask to sign in (§9.4).
 */
export function ExportMenu({
  busy,
  off,
  offTip,
  itemsOff,
  onHits,
  onTidy,
  replicate,
  check,
}: {
  busy: boolean;
  /** no search yet */
  off: boolean;
  /** why the whole button is off (the search on screen has expired), shown on hover; else null */
  offTip?: string | null;
  /** why nothing can be exported yet (the search on screen is still loading), else null */
  itemsOff?: string | null;
  onHits: (format: "csv" | "xlsx") => void;
  onTidy: (format: "csv" | "xlsx") => void;
  /** 在 AntConc 中复现: why it is off (the count is running or failed), else null */
  replicate: { off: string | null; onOpen: () => void };
  /** 核对 AntConc: the same wait for the count */
  check: { off: string | null; onOpen: () => void };
}) {
  const isDemo = useIsDemo();
  const replicateOff = itemsOff ?? replicate.off;
  const checkOff = itemsOff ?? check.off;
  const items: MenuItem[] = [
    entry("hits:csv", "命中 CSV", "download", !!itemsOff, itemsOff ?? exportTip("导出 CSV")),
    entry("hits:xlsx", "命中 XLSX", "download", !!itemsOff, itemsOff ?? exportTip("导出 XLSX")),
    { type: "divider" },
    entry("tidy:csv", "整洁数据 CSV", "table", !!itemsOff, itemsOff ?? undefined),
    entry("tidy:xlsx", "整洁数据 XLSX", "table", !!itemsOff, itemsOff ?? undefined),
    { type: "divider" },
    entry("replicate", REPLICATE_LABEL, "listordered", !!replicateOff, replicateOff ?? undefined),
    entry("check", "核对 AntConc", "diff", !!checkOff, checkOff ?? undefined),
  ];
  const disabled = off || busy || !!offTip;
  return (
    <Dropdown
      trigger={["click"]}
      placement="bottomRight"
      disabled={disabled}
      menu={{
        items,
        onClick: ({ key }) => {
          if (key === "replicate") return replicate.onOpen();
          // the visitor's sign-in prompt opens by the button once the menu has closed
          if (isDemo) return void setTimeout(() => promptDemo(key === "check" ? CHECK_DEMO_KEY : EXPORT_DEMO_KEY));
          if (key === "check") return check.onOpen();
          const [what, format] = key.split(":") as ["hits" | "tidy", "csv" | "xlsx"];
          (what === "hits" ? onHits : onTidy)(format);
        },
      }}
    >
      <BarLabel label="导出" tip={offTip}>
        <button className="btn s" type="button" aria-haspopup="menu" disabled={disabled}>
          {busy ? <span className="spin" /> : <Icon name="download" size={14} />}
          <span className="lbl">导出</span>
          <Icon name="down" size={14} />
        </button>
      </BarLabel>
    </Dropdown>
  );
}

const EXPORT_DEMO_KEY = "search-export";
const CHECK_DEMO_KEY = "search-check";

/** Where a demo visitor's sign-in prompts for the search exports and 核对 AntConc open: beside 导出 ▾, nothing else. */
export function ExportDemoAnchor() {
  return (
    <>
      <DemoGuard action="export">
        <span className="demo-anchor" data-demo-key={EXPORT_DEMO_KEY} aria-hidden="true" />
      </DemoGuard>
      <DemoGuard action="antconcCheck">
        <span className="demo-anchor" data-demo-key={CHECK_DEMO_KEY} aria-hidden="true" />
      </DemoGuard>
    </>
  );
}

/* ---------- 抽样编码 (contracts/p8.md §五) ---------- */

interface SampleResult {
  layer_id: string;
  sampled: number;
  total: number;
  seed: number;
}

/** Label ids from names: whitespace removed, repeats numbered. */
export function labelsFromText(text: string): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  const used = new Set<string>();
  for (const raw of text.split(/[\n,，、]/)) {
    const name = raw.trim();
    if (!name) continue;
    let id = name.replace(/\s+/g, "_").slice(0, 60);
    for (let k = 2; used.has(id); k++) id = `${name.replace(/\s+/g, "_").slice(0, 56)}_${k}`;
    used.add(id);
    out.push({ id, name: name.slice(0, 100) });
  }
  return out;
}

type SampleForm = { n: number; seed?: number | null; label_set_id?: string; new_set_name?: string; new_labels?: string; name: string };

/** 抽样编码 draws from all hits of the search on screen, under all its conditions. */
export function SampleDialog({
  open,
  onClose,
  projectId,
  search,
  hits,
  sample,
  madeSet,
  onSetMade,
  onExpired,
  onSearchAgain,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  search: SearchRef | null;
  hits: number | null;
  /** The sample on screen: coding starts from the same hits. */
  sample?: SearchSample | null;
  /** The label set made for a sample that was then refused: the next try takes it. */
  madeSet?: string;
  onSetMade: (id: string) => void;
  onExpired: (e: unknown, searchId: string | undefined) => void;
  onSearchAgain: () => void;
}) {
  const [form] = Form.useForm<SampleForm>();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const labelSets = useLabelSets(projectId);
  const spanSets = (labelSets.data ?? []).filter((s) => s.kind === "span");
  const [newSet, setNewSet] = useState(false);
  const create = useMutation({
    mutationFn: async (v: SampleForm) => {
      let setId = v.label_set_id;
      if (newSet) {
        const labels = labelsFromText(v.new_labels ?? "");
        const s = await api.post<LabelSet>(`/projects/${projectId}/label-sets`, { name: (v.new_set_name ?? "").trim(), kind: "span", labels });
        qc.setQueryData<LabelSet[]>(["label-sets", projectId], (old) => old && [...old, s]);
        qc.invalidateQueries({ queryKey: ["label-sets", projectId] });
        setId = s.id;
        onSetMade(s.id);
        setNewSet(false);
        form.setFieldValue("label_set_id", s.id);
      }
      return api.post<SampleResult>(`/projects/${projectId}/samples`, {
        search,
        n: v.n,
        ...(v.seed != null ? { seed: v.seed } : {}),
        layer: { name: v.name.trim(), label_set_id: setId },
      });
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["layers", projectId] });
      message.success(`已抽取 ${fmt(r.sampled)} 条（共 ${fmt(r.total)} 条命中，种子 ${r.seed}）`);
      onClose();
      navigate(`/p/${projectId}/annotate?layer=${r.layer_id}`);
    },
    onError: (e) => {
      if (isExpired(e)) onExpired(e, search?.search_id);
    },
  });
  // a reopened dialog starts over
  const { reset } = create;
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);
  const text = useSearchText(projectId, search?.definition);
  return (
    <Modal
      title="抽样编码"
      open={open}
      onCancel={onClose}
      destroyOnHidden
      footer={
        <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
          <button className="btn" type="button" onClick={onClose}>
            取消
          </button>
          <button className="btn p" type="button" disabled={create.isPending || !search} onClick={() => form.submit()}>
            {create.isPending && <span className="spin" />}
            抽样并开始编码
          </button>
        </div>
      }
    >
      {search && (
        <Form<SampleForm>
          form={form}
          layout="vertical"
          requiredMark={false}
          initialValues={{ n: Math.min(sample?.size ?? 100, hits ?? 100), seed: sample?.seed, label_set_id: madeSet, name: `抽样 · ${search.definition.query}`.slice(0, 200) }}
          onFinish={(v) => create.mutate(v)}
        >
          <div className="sample-of">
            <span className="grow">{text}</span>
            {hits != null && (
              <span className="sample-all">
                全部命中 <b className="num">{fmt(hits)}</b>
              </span>
            )}
          </div>
          <div className="row" style={{ gap: 12 }}>
            <Form.Item name="n" label="抽取条数" rules={[{ required: true, message: "请输入条数" }]} style={{ flex: 1 }}>
              <InputNumber min={1} max={500} precision={0} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="seed" label="随机种子" style={{ flex: 1 }}>
              <InputNumber min={0} max={2147483647} precision={0} placeholder="随机" style={{ width: "100%" }} />
            </Form.Item>
          </div>
          {newSet ? (
            <>
              <Form.Item name="new_set_name" label="新标签集名称" rules={[{ required: true, whitespace: true, message: "请输入名称" }]}>
                <Input maxLength={200} />
              </Form.Item>
              <Form.Item
                name="new_labels"
                label="标签（每行一个，或用逗号分隔）"
                rules={[{ validator: (_, v) => (labelsFromText(v ?? "").length ? Promise.resolve() : Promise.reject(new Error("至少一个标签"))) }]}
              >
                <Input.TextArea rows={3} placeholder={"字面\n比喻"} />
              </Form.Item>
              <button className="btn xs ghost" type="button" style={{ marginBottom: 12 }} onClick={() => setNewSet(false)}>
                选择已有标签集
              </button>
            </>
          ) : (
            <Form.Item label="标签集" required>
              <div className="row" style={{ gap: 8 }}>
                <Form.Item name="label_set_id" noStyle rules={[{ required: true, message: "请选择标签集" }]}>
                  <Select
                    loading={labelSets.isPending}
                    options={spanSets.map((s) => ({ value: s.id, label: s.name }))}
                    placeholder="片段标签集"
                    style={{ flex: 1 }}
                    aria-label="标签集"
                  />
                </Form.Item>
                <button className="btn" type="button" onClick={() => setNewSet(true)}>
                  <Icon name="plus" size={14} />
                  新建
                </button>
              </div>
            </Form.Item>
          )}
          <Form.Item name="name" label="层名" rules={[{ required: true, whitespace: true, message: "请输入层名" }]}>
            <Input maxLength={200} />
          </Form.Item>
          <ErrorAlert error={create.error ?? labelSets.error}>
            {isExpired(create.error) && (
              <button
                className="btn xs"
                type="button"
                onClick={() => {
                  onClose();
                  onSearchAgain();
                }}
              >
                重新检索
              </button>
            )}
          </ErrorAlert>
        </Form>
      )}
    </Modal>
  );
}
