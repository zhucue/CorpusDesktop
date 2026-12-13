import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Dropdown, Form, Input, InputNumber, Modal, Select, type MenuProps } from "antd";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import {
  api,
  errorText,
  type AlignedCondition,
  type BreakdownBy,
  type CollocateCondition,
  type Job,
  type LabelSet,
  type ParseResult,
  type SearchRequest,
  type SearchScope,
} from "../../api";
import { ErrorAlert, exportTip, Tip } from "../../components/common";
import { Icon, type IconName } from "../../components/Icon";

type MenuItem = NonNullable<MenuProps["items"]>[number];
import { useJob, useJobCreated } from "../../lib/data";
import { useQueueNotice } from "../../lib/jobWait";
import { useDebounced } from "../../lib/useDebounced";
import { useLabelSets } from "../annotate/data";
import { fieldLabel } from "./fields";
import { kindsRead } from "./links";

/* ---------- 译文条件 (contracts/p8.md §四) ---------- */

/** ?aligned=<JSON {op, query}> from stats rows and assistant links; null when missing or malformed. */
export function parseAlignedParam(s: string | null): AlignedCondition | null {
  if (!s) return null;
  try {
    const v = JSON.parse(s) as Partial<AlignedCondition>;
    return (v.op === "+" || v.op === "-") && typeof v.query === "string" && v.query.trim() ? { op: v.op, query: v.query } : null;
  } catch {
    return null;
  }
}

/** ?collocate=<JSON {word, window_left, window_right, unit?, pos?}> from collocation rows and saved queries. */
export function parseCollocateParam(s: string | null): CollocateCondition | null {
  if (!s) return null;
  try {
    const v = JSON.parse(s) as Partial<CollocateCondition>;
    const wl = typeof v.window_left === "number" && Number.isInteger(v.window_left) ? v.window_left : -1;
    const wr = typeof v.window_right === "number" && Number.isInteger(v.window_right) ? v.window_right : -1;
    if (typeof v.word !== "string" || !v.word.trim() || wl < 0 || wl > 10 || wr < 0 || wr > 10 || (wl === 0 && wr === 0)) {
      return null;
    }
    return {
      word: v.word.trim(),
      window_left: wl,
      window_right: wr,
      ...(v.unit === "lemma" ? { unit: v.unit } : {}),
      ...(typeof v.pos === "string" && v.pos ? { pos: v.pos } : {}),
    };
  } catch {
    return null;
  }
}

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

/* ---------- 分解 / 统计译法: start a statistic and open its result on the stats page ---------- */

/** POST /stats/{method}, wait for the job, then go to /stats?stat=<id>. */
function useStatLaunch(projectId: string) {
  const navigate = useNavigate();
  const { message } = App.useApp();
  const jobCreated = useJobCreated();
  const [jobId, setJobId] = useState<string | null>(null);
  const job = useJob(jobId);
  const start = useMutation({
    mutationFn: ({ method, body }: { method: string; body: object }) => api.post<Job>(`/stats/${method}`, body),
    onSuccess: (j) => {
      setJobId(j.id);
      jobCreated(projectId);
    },
    onError: (e) => message.error(errorText(e)),
  });
  const state = job.data?.state;
  useEffect(() => {
    if (!jobId || !job.data) return;
    if (state === "succeeded" && job.data.result?.stat_id) {
      setJobId(null);
      navigate(`/p/${projectId}/stats?stat=${job.data.result.stat_id}`);
    } else if (state === "failed" || state === "cancelled") {
      setJobId(null);
      message.error(job.data.error?.message ?? "统计失败");
    }
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = start.isPending || (!!jobId && (state === undefined || state === "queued" || state === "running"));
  // the 分析 button only spins: a queued statistic says where it stands
  useQueueNotice(jobId ? job.data : null, start.variables?.method === "translations" ? "统计译法" : "分解");
  return { busy, run: (method: string, body: object) => start.mutate({ method, body }) };
}

const BREAKDOWN: [BreakdownBy, string][] = [
  ["word", "按词形"],
  ["lemma", "按词元"],
  ["pos", "按词性"],
  ["left1", "按左一词"],
  ["right1", "按右一词"],
];

/** Why a tool that counts the default conditions cannot take the search on screen (contracts/p15.md §4.1). */
const ALIGNED_OFF = "含译文条件时不可用";
const LAYER_OFF = "用到标注层时不可用";
export const COLLOCATE_OFF = "含搭配条件时不可用";
/** Tools that count other things than the hits of one document-position part refuse it (contracts/p2.md B06). */
export const POSITION_OFF = "文档位置区间仅用于查看例句";
/** The search runs on one document-position part (回到例句 of a 文档位置 distribution row). */
export const hasPosition = (scope: SearchScope | null | undefined) => !!scope && "position" in scope && !!scope.position;

/** The query reads an annotation layer: `[标签]` always, `{pos=}` / `{dep=}` with a layer chosen. */
export function usesLayer(req: Pick<SearchRequest, "query" | "layers">): boolean {
  return kindsRead(req.query).some((k) => k === "span" || !!req.layers?.[k]);
}

/**
 * Why 抽样编码, 分布, 分解, 统计译法 and 整洁数据 are off for a search: they do not take these conditions yet, and
 * counting without them would give other numbers. `crossDefault`: 不跨句、不跨标点 when left to the server.
 */
export function conditionOff(
  req: SearchRequest | null | undefined,
  crossDefault: boolean | null | undefined,
  tool: "sample" | "distribution" | "breakdown" | "tidy",
): string | null {
  if (!req) return null;
  if (hasPosition(req.scope)) return POSITION_OFF;
  if (req.collocate) return COLLOCATE_OFF;
  if (req.match === "substring") return "按字符匹配时不可用";
  if (req.script_variants) return "打开简繁通查时不可用";
  if (req.no_cross != null && crossDefault != null && req.no_cross !== crossDefault) return "改过“不跨句、不跨标点”时不可用";
  if (req.aligned && (tool === "breakdown" || tool === "tidy")) return ALIGNED_OFF;
  if (tool === "tidy" && usesLayer(req)) return LAYER_OFF;
  return null;
}

/** A menu entry; `title` (why it is off, or short help) shows on hover. */
const entry = (key: string, text: string, icon: IconName, disabled: boolean, title?: string, extra: Partial<MenuItem> = {}): MenuItem =>
  ({ key, label: <span title={title}>{text}</span>, icon: <Icon name={icon} size={14} />, disabled, ...extra }) as MenuItem;

/**
 * 分析 ▾ on the result bar: 分解 (by word form, lemma, POS, neighbours or a metadata field), 统计译法 (parallel
 * ranges or with a translation condition) and 抽样编码. The statistics open on the stats page when done.
 */
export function AnalyzeMenu({
  off,
  statsOff,
  projectId,
  req,
  fields,
  translations,
  sample,
  onSample,
}: {
  /** the search on screen has expired */
  off?: boolean;
  /** why 分解 and 统计译法 are off, else null */
  statsOff: string | null;
  projectId: string;
  req: SearchRequest | null;
  fields: string[];
  translations: boolean;
  /** 抽样编码: off until the count is complete, and for a document-position part; the title says why or what it does */
  sample: { disabled: boolean; title: string };
  onSample: () => void;
}) {
  const launch = useStatLaunch(projectId);
  const blocked = !req || launch.busy || !!statsOff;
  const meta = fields.filter((f) => f !== "position");
  const items: MenuItem[] = [
    entry("breakdown", "分解", "table", blocked, statsOff ?? "命中频次分解，结果在统计页", {
      children: [
        ...BREAKDOWN.map(([k, label]) => ({ key: `by:${k}`, label })),
        ...(meta.length ? [{ type: "divider" as const }, ...meta.map((f) => ({ key: `by:meta:${f}`, label: `按${fieldLabel(f)}` }))] : []),
      ],
    }),
    ...(translations ? [entry("translations", "统计译法", "align", blocked, statsOff ?? "对齐句中的译文词，结果在统计页")] : []),
    entry("sample", "抽样编码", "pen", sample.disabled, sample.title),
  ];
  const pick = (key: string) => {
    if (key === "sample") return onSample();
    if (!req) return;
    const base = { project_id: projectId, scope: req.scope, query: req.query, ...(req.layers ? { layers: req.layers } : {}) };
    if (key === "translations") launch.run("translations", { ...base, unit: "word", measure: "dice", top: 100, min_freq: 2 });
    else if (key.startsWith("by:")) launch.run("breakdown", { ...base, by: key.slice(3), min_freq: 1, min_range: 1 });
  };
  return (
    <Dropdown trigger={["click"]} placement="bottomRight" disabled={off} menu={{ items, onClick: ({ key }) => pick(key) }}>
      <button className="btn s" type="button" aria-haspopup="menu" disabled={off}>
        {launch.busy ? <span className="spin" /> : <Icon name="sigma" size={14} />}
        分析
        <Icon name="down" size={14} />
      </button>
    </Dropdown>
  );
}

/** 导出 ▾ on the result bar: the hits (CSV / XLSX, also for a document-position part) and the tidy data of the query. */
export function ExportMenu({
  busy,
  off,
  offTip,
  hitsOff,
  tidyOff,
  onHits,
  onTidy,
}: {
  busy: boolean;
  /** no search yet */
  off: boolean;
  /** why the whole button is off (the search on screen has expired), shown on hover; else null */
  offTip?: string | null;
  /** why the hits export is off (the search on screen is still loading), else null */
  hitsOff?: string | null;
  /** why the tidy export is off, else null */
  tidyOff: string | null;
  onHits: (format: "csv" | "xlsx") => void;
  onTidy: (format: "csv" | "xlsx") => void;
}) {
  const items: MenuItem[] = [
    entry("hits:csv", "命中 CSV", "download", !!hitsOff, hitsOff ?? exportTip("导出 CSV")),
    entry("hits:xlsx", "命中 XLSX", "download", !!hitsOff, hitsOff ?? exportTip("导出 XLSX")),
    { type: "divider" },
    entry("tidy:csv", "整洁数据 CSV", "table", tidyOff != null, tidyOff ?? undefined),
    entry("tidy:xlsx", "整洁数据 XLSX", "table", tidyOff != null, tidyOff ?? undefined),
  ];
  const disabled = off || busy || !!offTip;
  const menu = (
    <Dropdown
      trigger={["click"]}
      placement="bottomRight"
      disabled={disabled}
      menu={{
        items,
        onClick: ({ key }) => {
          const [what, format] = key.split(":") as ["hits" | "tidy", "csv" | "xlsx"];
          (what === "hits" ? onHits : onTidy)(format);
        },
      }}
    >
      <button className="btn s" type="button" aria-haspopup="menu" disabled={disabled}>
        {busy ? <span className="spin" /> : <Icon name="download" size={14} />}
        导出
        <Icon name="down" size={14} />
      </button>
    </Dropdown>
  );
  return offTip ? (
    <Tip title={offTip}>
      <span className="tip-host">{menu}</span>
    </Tip>
  ) : (
    menu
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

export function SampleDialog({
  open,
  onClose,
  projectId,
  req,
  hits,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  req: SearchRequest | null;
  hits: number | null;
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
        qc.invalidateQueries({ queryKey: ["label-sets", projectId] });
        setId = s.id;
      }
      return api.post<SampleResult>(`/projects/${projectId}/samples`, {
        scope: req!.scope,
        query: req!.query,
        ...(req!.aligned ? { aligned: req!.aligned } : {}),
        ...(req!.layers ? { layers: req!.layers } : {}),
        n: v.n,
        ...(v.seed != null ? { seed: v.seed } : {}),
        layer: { name: v.name.trim(), label_set_id: setId },
      });
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["layers", projectId] });
      message.success(`已抽取 ${r.sampled} 条（共 ${r.total} 条命中，随机种子 ${r.seed}）`);
      onClose();
      navigate(`/p/${projectId}/annotate?layer=${r.layer_id}`);
    },
  });
  const shown = req?.query ?? "";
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
          <button className="btn p" type="button" disabled={create.isPending || !req} onClick={() => form.submit()}>
            {create.isPending && <span className="spin" />}
            抽样并开始编码
          </button>
        </div>
      }
    >
      {req && (
        <Form<SampleForm>
          form={form}
          layout="vertical"
          requiredMark={false}
          initialValues={{ n: Math.min(100, hits ?? 100), name: `抽样 · ${shown}`.slice(0, 200) }}
          onFinish={(v) => create.mutate(v)}
        >
          <div className="small muted" style={{ marginBottom: 12 }}>
            {shown}
            {req.aligned ? ` · 译文${req.aligned.op === "+" ? "含" : "不含"} ${req.aligned.query}` : ""}
            {hits != null ? ` · ${hits} 条命中` : ""}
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
          <ErrorAlert error={create.error ?? labelSets.error} />
        </Form>
      )}
    </Modal>
  );
}
