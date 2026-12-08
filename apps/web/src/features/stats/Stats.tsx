import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Checkbox, Drawer, Dropdown, Form, Input, InputNumber, Popconfirm, Select, Tabs } from "antd";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ApiError, MAX_PAGE_SIZE, api, errorCode, errorText, type StatMethod, type Corpus, type MetadataField, type Page, type Scope, type StatResult } from "../../api";
import { Empty, ErrorAlert, exportTip, IndexPendingNote, Skeleton } from "../../components/common";
import { ScopeSelect } from "../../components/common/ScopeSelect";
import { Icon, type IconName } from "../../components/Icon";
import { MethodAppendix } from "../../components/global/MethodAppendix";
import { statIcon } from "../../components/iconSets";
import { download, downloadText, type EChartHandle } from "../../components/results/EChart";
import { PageHeader } from "../../components/shell/AppShell";
import { BarLabel } from "../../components/shell/barLabel";
import { useShell } from "../../components/shell/shell";
import { describeScope, sameScope, useCorpora, useProjectId, useSubcorpora } from "../../lib/data";
import { useExportJob } from "../../lib/exportJob";
import { fmt, fmtRelative, fmtShortTime, fmtTime } from "../../lib/format";
import { JobWait } from "../../lib/jobWait";
import { measureKey } from "./columns";
import { type Body, fieldLabel, ParamsCard, type ParamsFold, POS_OPTIONS, scopeRule, toScope } from "./formParts";
import { isP10, P10MethodForm } from "./P10Forms";
import { notesOf, P10Result } from "./P10Results";
import { TidyExportDialog } from "./TidyExport";
import { MEASURE_LABELS, StatChart } from "./StatChart";
import { methodLabels } from "./methodLabels";
import { StatTable } from "./StatTable";
import "./stats.css";
import { useStatJob, useStatResult } from "./useStatJob";
import { useLayers } from "../annotate/data";
import { AlignmentStatsCard } from "../annotate/AlignStats";
import { DemoGuard, useIsDemo } from "../demo/demo";
import { plainQuery } from "../search/script";

const METHODS: StatMethod[] = [
  "frequency",
  "ngrams",
  "collocations",
  "keywords",
  "distribution",
  "breakdown",
  "translations",
  "text_metrics",
  "vocab_profile",
  "compare",
  "word_sketch",
  "sketch_diff",
];
/** The method tabs: these six always, 译法 too on a parallel range; the rest sit under 更多方法 ▾, and the one picked
 *  there shows at the end of the row while it is open. */
const COMMON_METHODS: StatMethod[] = ["frequency", "ngrams", "collocations", "keywords", "distribution", "breakdown"];
/** Methods with the 排除标点和数字 option (word / lemma units). */
const PUNCT_METHODS: StatMethod[] = ["frequency", "ngrams", "collocations", "keywords", "translations"];
/** Methods with the 区分大小写 option (word / lemma values; merged case variants by default, contracts/p11.md §一). */
const CASE_METHODS: StatMethod[] = ["frequency", "ngrams", "collocations", "keywords", "breakdown", "translations"];
/** Methods whose tables are wide: chart above the full-width table on a narrower page, else table and chart side by
 *  side with the chart staying in view (stats.css). 译法 has seven columns: side by side at 1280 its row buttons were cut. */
const WIDE_METHODS: StatMethod[] = ["frequency", "collocations", "keywords", "text_metrics", "translations"];
/** Methods whose form has 最低频次 and 显示. */
const CUTOFF_METHODS: StatMethod[] = ["frequency", "ngrams", "collocations", "keywords", "breakdown", "translations", "word_sketch", "sketch_diff"];
/** Methods whose form offers the corpus's metadata fields. */
const FIELD_METHODS: StatMethod[] = ["frequency", "distribution", "breakdown", "translations"];

const methodIcon = (m: StatMethod): IconName => statIcon[m] ?? "barchart";

const UNIT_OPTIONS = [
  { value: "word", label: "词形" },
  { value: "lemma", label: "词元" },
];
const FREQ_UNIT_OPTIONS = [...UNIT_OPTIONS, { value: "pos", label: "词性" }, { value: "span_label", label: "片段标签" }, { value: "relation_label", label: "关系标签" }];
const TRANSLATION_MEASURES = [
  { value: "dice", label: "Dice" },
  { value: "ll", label: "LL" },
];
const TOP_OPTIONS = [50, 100, 200].map((n) => ({ value: n, label: `前 ${n}` }));
const MEASURES = ["logdice", "mi", "t", "ll", "mi3", "delta_p", "z"].map((m) => ({ value: m, label: MEASURE_LABELS[m] }));
const DEFAULT_MEASURES = ["logdice", "mi", "t", "ll"];
const KEYWORD_MEASURES = [
  { value: "ll", label: "LL" },
  { value: "log_ratio", label: "Log Ratio" },
  { value: "pct_diff", label: "%DIFF" },
  { value: "odds_ratio", label: "Odds Ratio" },
];
const DIRECTIONS = [
  { value: "positive", label: "正（目标多）" },
  { value: "negative", label: "负（参照多）" },
  { value: "both", label: "双向" },
];
const BREAKDOWN_BY = [
  { value: "word", label: "词形" },
  { value: "lemma", label: "词元" },
  { value: "pos", label: "词性" },
  { value: "left1", label: "左一词" },
  { value: "right1", label: "右一词" },
  { value: "meta", label: "元数据字段" },
];
/** Simplified / traditional script of a corpus (`meta.script`), as 简体 / 繁体; null when unknown. */
function corpusScript(c: Corpus | null | undefined): "简体" | "繁体" | null {
  const s = (c?.meta as { script?: unknown } | undefined)?.script;
  if (typeof s !== "string") return null;
  const v = s.toLowerCase();
  if (["simplified", "hans", "zh-hans", "zh-cn", "简体", "简"].includes(v)) return "简体";
  if (["traditional", "hant", "zh-hant", "zh-tw", "zh-hk", "繁体", "繁"].includes(v)) return "繁体";
  return null;
}

/** The plain corpus / subcorpus scope a stored result was computed on (target for keywords), for the shared scope. */
function resultScope(stat: StatResult): Scope | undefined {
  const p = stat.params as Body;
  const first = stat.method === "compare" && Array.isArray(p.items) ? (p.items as Body[])[0]?.scope : undefined;
  const s = toScope(stat.method === "keywords" ? p.target : (first ?? p.scope)) ?? toScope(stat.scope);
  return s && !("filter" in s) ? s : undefined;
}

/** Form values that reproduce a stored result's request (its method tab is chosen by the caller). */
function formValues(stat: StatResult): Body {
  const p = stat.params as Body;
  const v: Body = { unit: p.unit, pos: p.pos ?? undefined, min_freq: p.min_freq, top: p.top, exclude_punct: p.exclude_punct ?? false, case_sensitive: p.case_sensitive === true };
  const lay = p.layers as { span?: string; relation?: string } | undefined;
  if (lay?.span || lay?.relation) v.layer_id = lay.span ?? lay.relation;
  if (stat.method === "keywords") Object.assign(v, { target: toScope(p.target) ?? toScope(stat.scope), reference: toScope(p.reference), measure: p.measure });
  else v.scope = toScope(p.scope) ?? toScope(stat.scope);
  if (stat.method === "ngrams") Object.assign(v, { n: p.n, pos_pattern: Array.isArray(p.pos_pattern) ? p.pos_pattern.join(" ") : undefined, contains: p.contains ?? undefined });
  if (stat.method === "collocations")
    Object.assign(v, { node: p.node, window: p.window, measure: Array.isArray(p.measures) ? p.measures[0] : undefined, measures: Array.isArray(p.measures) ? p.measures : undefined });
  if (stat.method === "distribution") Object.assign(v, { query: p.query ?? undefined, field: p.field, bins: p.bins });
  if (stat.method === "frequency" && typeof p.parts === "string") v.parts = p.parts;
  if (stat.method === "keywords") Object.assign(v, { direction: p.direction ?? undefined, items: Array.isArray(p.items) && p.items.length ? p.items : undefined });
  if (stat.method === "breakdown") {
    const by = String(p.by ?? "word");
    Object.assign(v, { query: p.query ?? undefined, by: by.startsWith("meta:") ? "meta" : by, by_field: by.startsWith("meta:") ? by.slice(5) : undefined });
  }
  if (stat.method === "translations") Object.assign(v, { query: p.query ?? undefined, measure: p.measure, target_language: p.target_language ?? undefined });
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== null));
}

/** Warn when a keyword comparison mixes simplified and traditional corpora (meta.script). */
function ScriptWarning({ projectId, target, reference }: { projectId: string; target?: Scope | null; reference?: Scope | null }) {
  const corpora = useCorpora(projectId).data?.items ?? [];
  const subs = useSubcorpora(projectId).data?.items ?? [];
  if (!target || !reference) return null;
  const a = corpusScript(describeScope(target, corpora, subs).corpus);
  const b = corpusScript(describeScope(reference, corpora, subs).corpus);
  if (!a || !b || a === b) return null;
  return <Alert type="warning" showIcon message={`目标为${a}、参照为${b}：同一个词的简繁字形会被算作不同的词，关键词前列会是简繁差异。请选用同一字形的参照。`} />;
}

/** Parameter form per method; builds the POST /stats/{method} body from contracts/p2.md §三. */
function MethodForm({
  method,
  projectId,
  scope,
  onScope,
  reference,
  onReference,
  initial,
  running,
  onRun,
  fold,
  submitRef,
}: {
  method: StatMethod;
  projectId: string;
  /** The project's shared scope (lib/scope); the keyword target uses it too. */
  scope: Scope | null;
  onScope: (s: Scope) => void;
  reference: Scope | null;
  onReference: (s: Scope | null) => void;
  initial?: StatResult;
  running: boolean;
  onRun: (body: Body) => void;
  fold?: ParamsFold;
  submitRef?: React.MutableRefObject<(() => void) | null>;
}) {
  const [form] = Form.useForm();
  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const scopeKey = method === "keywords" ? "target" : "scope";
  const formScope = Form.useWatch(scopeKey, form) as Scope | undefined;
  const ref = Form.useWatch("reference", form) as Scope | undefined;
  const scopeCorpus = describeScope(formScope ?? null, corpora.data?.items ?? [], subs.data?.items ?? []).corpus;
  const corpusId = scopeCorpus?.id;
  // 译法 needs a parallel corpus; until the corpora load the range is not judged.
  const notParallel = method === "translations" && !!scopeCorpus && !scopeCorpus.parallel;
  const fields = useQuery({
    queryKey: ["metadata-fields", corpusId],
    queryFn: () => api.get<MetadataField[]>(`/corpora/${corpusId}/metadata-fields`),
    enabled: FIELD_METHODS.includes(method) && !!corpusId,
  });
  const fieldOptions = (fields.data ?? []).map((f) => ({ value: f.field, label: fieldLabel(f.field) }));
  const languages = (fields.data ?? []).find((f) => f.field === "language")?.values ?? [];
  const field = Form.useWatch("field", form);
  const unit = Form.useWatch("unit", form) as string | undefined;
  const by = Form.useWatch("by", form) as string | undefined;
  const kwItems = Form.useWatch("items", form) as string[] | undefined;
  const chosenMeasures = (Form.useWatch("measures", form) as string[] | undefined) ?? DEFAULT_MEASURES;
  const itemsMode = method === "keywords" && !!kwItems?.length;
  const dispersion = method === "frequency" && (unit === undefined || unit === "word" || unit === "lemma" || unit === "pos");
  const layers = useLayers(projectId);
  const labelUnit = method === "frequency" && (unit === "span_label" || unit === "relation_label");
  const unitLayers = (layers.data ?? []).filter((l) => l.kind === (unit === "relation_label" ? "relation" : "span") && l.status === "ready" && (!corpusId || l.corpus_id === corpusId));
  const punctOption = PUNCT_METHODS.includes(method) && (unit === undefined || unit === "word" || unit === "lemma");
  const caseOption =
    CASE_METHODS.includes(method) &&
    (method === "breakdown" ? by === undefined || ["word", "lemma", "left1", "right1"].includes(by) : unit === undefined || unit === "word" || unit === "lemma");

  // The range follows the shared scope (palette, breadcrumb, other tabs, search); declared before the
  // opened-result effect so an opened result's own (possibly filtered) scope wins on mount.
  useEffect(() => {
    if (scope) form.setFieldValue(scopeKey, scope);
  }, [scope, scopeKey, form]);
  useEffect(() => {
    if (method === "keywords" && reference && !form.getFieldValue("reference")) form.setFieldValue("reference", reference);
  }, [method, reference, form]);
  // An opened result (?stat=, 统计结果 drawer) shows the parameters it was computed with.
  useEffect(() => {
    if (initial && initial.method === method) form.setFieldsValue(formValues(initial));
  }, [initial?.id, method]); // eslint-disable-line react-hooks/exhaustive-deps
  // The reference may not be the target: picking the reference's corpus as target clears it.
  useEffect(() => {
    if (method === "keywords" && formScope && ref && sameScope(formScope, ref)) {
      form.setFieldValue("reference", undefined);
      onReference(null);
    }
  }, [method, formScope, ref]); // eslint-disable-line react-hooks/exhaustive-deps

  // The sort measure is one of the chosen measures.
  const sortMeasure = Form.useWatch("measure", form) as string | undefined;
  useEffect(() => {
    if (method === "collocations" && sortMeasure && chosenMeasures.length && !chosenMeasures.includes(sortMeasure)) form.setFieldValue("measure", chosenMeasures[0]);
  }, [method, sortMeasure, chosenMeasures.join(" ")]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = () => {
    const v = form.getFieldsValue(true) as Body;
    const body: Body = { project_id: projectId };
    const punct = punctOption ? !!v.exclude_punct : undefined;
    if (caseOption) body.case_sensitive = !!v.case_sensitive;
    if (method === "frequency") {
      const spanUnit = v.unit === "span_label" || v.unit === "relation_label";
      Object.assign(body, { scope: v.scope, unit: v.unit, pos: spanUnit ? undefined : v.pos || undefined, top: v.top, min_freq: v.min_freq, exclude_punct: punct });
      if (spanUnit && v.layer_id) body.layers = { [v.unit === "span_label" ? "span" : "relation"]: v.layer_id };
      if (dispersion) Object.assign(body, { parts: v.parts ?? "document", dispersion: true });
    }
    if (method === "ngrams")
      Object.assign(body, {
        scope: v.scope,
        n: v.n,
        unit: v.unit,
        pos_pattern: typeof v.pos_pattern === "string" && v.pos_pattern.trim() ? v.pos_pattern.trim().split(/\s+/) : undefined,
        contains: typeof v.contains === "string" && v.contains.trim() ? v.contains.trim() : undefined,
        top: v.top,
        min_freq: v.min_freq,
        exclude_punct: punct,
      });
    if (method === "collocations") {
      const chosen = (v.measures as string[] | undefined)?.length ? (v.measures as string[]) : DEFAULT_MEASURES;
      const sortBy = chosen.includes(v.measure as string) ? (v.measure as string) : chosen[0];
      // The first measure orders the rows (contracts/p2.md §三).
      const order = [sortBy, ...chosen.filter((m) => m !== sortBy)];
      Object.assign(body, { scope: v.scope, node: String(v.node).trim(), window: v.window, unit: v.unit, pos: v.pos || undefined, measures: order, min_freq: v.min_freq, top: v.top, exclude_punct: punct });
    }
    if (method === "keywords") {
      const items = (v.items as string[] | undefined)?.map((x) => x.trim()).filter(Boolean) ?? [];
      Object.assign(body, { target: v.target, reference: v.reference, unit: v.unit, measure: v.measure, min_freq: v.min_freq, top: v.top, exclude_punct: punct, direction: v.direction ?? "positive" });
      if (items.length) body.items = items;
    }
    if (method === "distribution") Object.assign(body, { scope: v.scope, query: String(v.query).trim(), field: v.field, bins: v.field === "position" ? v.bins : undefined });
    if (method === "breakdown")
      Object.assign(body, { scope: v.scope, query: String(v.query).trim(), by: v.by === "meta" ? `meta:${v.by_field}` : v.by, top: v.top, min_freq: v.min_freq });
    if (method === "translations")
      Object.assign(body, {
        scope: v.scope,
        query: String(v.query).trim(),
        unit: v.unit,
        measure: v.measure,
        target_language: v.target_language || undefined,
        top: v.top,
        min_freq: v.min_freq,
        exclude_punct: punct,
      });
    onRun(body);
  };

  const minFreq = (n: number) => (
    <Form.Item name="min_freq" label="最低频次" initialValue={n}>
      <InputNumber min={1} className="mono" style={{ width: 96 }} disabled={itemsMode} />
    </Form.Item>
  );
  const top = (n: number) => (
    <Form.Item name="top" label="显示" initialValue={n}>
      <Select options={TOP_OPTIONS} style={{ width: 96 }} />
    </Form.Item>
  );
  // 译法 queries are one word or two: one column, so its six fields fit one row
  const queryField = (placeholder: string) => (
    <Form.Item name="query" label="查询式" className={method === "translations" ? undefined : "wide"} rules={[{ required: true, whitespace: true, message: "请输入查询式" }]}>
      <Input className="mono" style={{ width: 200 }} placeholder={placeholder} />
    </Form.Item>
  );
  const defaultMinFreq = method === "frequency" || method === "breakdown" ? 1 : method === "ngrams" || method === "translations" ? 2 : 3;

  return (
    <>
      <ParamsCard
        form={form}
        onSubmit={submit}
        running={running}
        blocked={notParallel}
        fold={fold}
        submitRef={submitRef}
        checks={
          punctOption || caseOption ? (
          <>
            {punctOption && (
              <Form.Item name="exclude_punct" valuePropName="checked" initialValue={true} className="chk">
                <Checkbox>排除标点和数字</Checkbox>
              </Form.Item>
            )}
            {caseOption && (
              <Form.Item name="case_sensitive" valuePropName="checked" initialValue={false} className="chk">
                <Checkbox>区分大小写</Checkbox>
              </Form.Item>
            )}
          </>
          ) : undefined
        }
      >
        {method === "keywords" ? (
          <>
            <Form.Item name="target" label="目标" rules={scopeRule("请选择目标")}>
              <ScopeSelect projectId={projectId} value={form.getFieldValue("target")} onChange={onScope} width={200} />
            </Form.Item>
            <Form.Item
              name="reference"
              label="参照"
              rules={[
                ...scopeRule("请选择参照"),
                { validator: (_, v) => (v && sameScope(v, form.getFieldValue("target")) ? Promise.reject(new Error("参照与目标相同")) : Promise.resolve()) },
              ]}
            >
              <ScopeSelect projectId={projectId} value={form.getFieldValue("reference")} onChange={onReference} exclude={formScope} width={200} />
            </Form.Item>
          </>
        ) : (
          <Form.Item name="scope" label="范围" rules={scopeRule()} validateStatus={notParallel ? "error" : undefined} help={notParallel ? "仅平行语料" : undefined}>
            <ScopeSelect projectId={projectId} value={form.getFieldValue("scope")} onChange={onScope} />
          </Form.Item>
        )}
        {method === "collocations" && (
          <Form.Item name="node" label="节点词" className="wide" rules={[{ required: true, whitespace: true, message: "请输入查询式" }]}>
            <Input className="mono" style={{ width: 150 }} placeholder="翻译/v" />
          </Form.Item>
        )}
        {method === "distribution" && queryField("翻译/v +文化")}
        {method === "breakdown" && queryField("翻译/v")}
        {method === "translations" && queryField("翻译")}
        {method === "breakdown" && (
          <>
            <Form.Item name="by" label="按" initialValue="word">
              <Select options={BREAKDOWN_BY} style={{ width: 120 }} />
            </Form.Item>
            {by === "meta" && (
              <Form.Item name="by_field" label="字段" rules={[{ required: true, message: "请选择字段" }]}>
                <Select style={{ width: 140 }} loading={fields.isFetching} options={fieldOptions} />
              </Form.Item>
            )}
          </>
        )}
        {method === "ngrams" && (
          <Form.Item name="n" label="n" initialValue={2}>
            <Select options={[2, 3, 4].map((n) => ({ value: n, label: String(n) }))} style={{ width: 72 }} />
          </Form.Item>
        )}
        {method !== "distribution" && method !== "breakdown" && (
          <Form.Item name="unit" label="单位" initialValue="word">
            <Select
              options={method === "frequency" ? FREQ_UNIT_OPTIONS : UNIT_OPTIONS}
              style={{ width: method === "frequency" ? 112 : 96 }}
            />
          </Form.Item>
        )}
        {labelUnit && (
          <Form.Item name="layer_id" label={unit === "relation_label" ? "关系层" : "片段层"} className="wide">
            <Select allowClear style={{ width: 180 }} placeholder="最近更新的层" options={unitLayers.map((l) => ({ value: l.id, label: l.name }))} />
          </Form.Item>
        )}
        {(method === "collocations" || (method === "frequency" && !labelUnit)) && (
          <Form.Item name="pos" label={method === "collocations" ? "搭配词词性" : "词性"}>
            <Select allowClear placeholder="全部" options={POS_OPTIONS} style={{ width: 136 }} />
          </Form.Item>
        )}
        {dispersion && (
          <Form.Item name="parts" label="部分" initialValue="document">
            <Select
              style={{ width: 140 }}
              loading={fields.isFetching}
              options={[
                { value: "document", label: "文档" },
                { value: "segments", label: "等分 10 段" },
                ...(fieldOptions.length ? [{ label: "元数据字段", options: fieldOptions.map((o) => ({ value: `field:${o.value}`, label: o.label })) }] : []),
              ]}
            />
          </Form.Item>
        )}
        {method === "ngrams" && (
          <>
            <Form.Item name="contains" label="包含词">
              <Input className="mono" placeholder="文化" style={{ width: 120 }} allowClear />
            </Form.Item>
            <Form.Item name="pos_pattern" label="词性模式" className="wide">
              <Input className="mono" placeholder="VERB NOUN" style={{ width: 160 }} />
            </Form.Item>
          </>
        )}
        {method === "collocations" && (
          <>
            <Form.Item name="window" label="窗口 ±" initialValue={5}>
              <InputNumber min={1} max={10} className="mono" style={{ width: 80 }} />
            </Form.Item>
            <Form.Item name="measures" label="指标" className="span3" initialValue={DEFAULT_MEASURES} rules={[{ required: true, message: "至少选一个指标" }]}>
              <Select mode="multiple" options={MEASURES} style={{ minWidth: 200, maxWidth: 360 }} maxTagCount="responsive" />
            </Form.Item>
            <Form.Item name="measure" label="排序指标" initialValue="logdice">
              <Select options={MEASURES.filter((m) => chosenMeasures.includes(m.value))} style={{ width: 104 }} />
            </Form.Item>
          </>
        )}
        {method === "keywords" && (
          <>
            <Form.Item name="measure" label="排序指标" initialValue="ll">
              <Select options={KEYWORD_MEASURES} style={{ width: 120 }} />
            </Form.Item>
            <Form.Item name="direction" label="方向" initialValue="positive">
              <Select options={DIRECTIONS} style={{ width: 128 }} disabled={itemsMode} />
            </Form.Item>
            <Form.Item
              name="items"
              label="指定词对比"
              rules={[{ validator: (_, v?: string[]) => ((v?.length ?? 0) > 50 ? Promise.reject(new Error("最多 50 个词")) : Promise.resolve()) }]}
            >
              <Select
                mode="tags"
                open={false}
                suffixIcon={null}
                tokenSeparators={[" ", ",", "，", "、"]}
                placeholder="输入词后回车"
                style={{ minWidth: 180, maxWidth: 320 }}
                maxTagCount="responsive"
                aria-label="指定词对比"
              />
            </Form.Item>
          </>
        )}
        {method === "translations" && (
          <>
            <Form.Item name="measure" label="指标" initialValue="dice">
              <Select options={TRANSLATION_MEASURES} style={{ width: 96 }} />
            </Form.Item>
            {languages.length > 0 && (
              <Form.Item name="target_language" label="译文语言">
                <Select allowClear placeholder="另一侧" style={{ width: 112 }} options={languages.map((l) => ({ value: String(l), label: String(l) }))} />
              </Form.Item>
            )}
          </>
        )}
        {method === "distribution" && (
          <>
            <Form.Item name="field" label="按" initialValue="position" rules={[{ required: true }]}>
              <Select style={{ width: 150 }} loading={fields.isFetching} options={[DIST_POSITION, ...fieldOptions]} />
            </Form.Item>
            {field === "position" && (
              <Form.Item name="bins" label="区间" initialValue={10}>
                <InputNumber min={2} max={50} className="mono" style={{ width: 80 }} />
              </Form.Item>
            )}
          </>
        )}
        {method !== "distribution" && minFreq(defaultMinFreq)}
        {method !== "distribution" && top(method === "translations" ? 100 : 200)}
      </ParamsCard>
      {method === "keywords" && <ScriptWarning projectId={projectId} target={formScope} reference={ref} />}
      <IndexPendingNote corpus={scopeCorpus?.index_pending ? scopeCorpus : method === "keywords" ? describeScope(ref ?? null, corpora.data?.items ?? [], subs.data?.items ?? []).corpus : null} />
    </>
  );
}

/** Meta-line dates, short (the exact time is on hover). Index age: 3 天前 within 30 days, then the day; computed at:
 *  the time today, else the day. The day is 10-28, or 2025-10-28 in another year. */
function shortAge(s: string, clock = false): string {
  const d = new Date(s);
  const pad = (x: number) => String(x).padStart(2, "0");
  if (clock && d.toDateString() === new Date().toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (!clock && Date.now() - d.getTime() < 30 * 86_400_000) return fmtRelative(s);
  const md = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return d.getFullYear() === new Date().getFullYear() ? md : `${d.getFullYear()}-${md}`;
}

function ResultView({ stat, projectId, chartRef, onRerun }: { stat: StatResult; projectId: string; chartRef: React.Ref<EChartHandle>; onRerun?: () => void }) {
  const [view, setView] = useState<"network" | "bar">("network");
  const [picked, setPicked] = useState<number | null>(null);
  const [appendix, setAppendix] = useState(false);
  const exporter = useExportJob(projectId);
  const corpora = useCorpora(projectId);
  const corpus = corpora.data?.items.find((c) => c.id === stat.scope.corpus_id);
  const p = stat.params as Body;
  const measure =
    stat.method === "collocations"
      ? String(((p as { measures?: string[] }).measures ?? ["logdice"])[0])
      : stat.method === "translations"
        ? String(p.measure ?? "dice")
        : undefined;
  const runExport = (format: "csv" | "xlsx") => exporter.start({ url: `/stats/${stat.id}/export`, body: { format }, label: format.toUpperCase() });

  const t = stat.totals;
  const n = (v: number) => <span className="num">{fmt(v)}</span>;
  // Token totals count every token, punctuation included, also when punctuation is left out of the rows; with
  // 已排除标点和数字 on the same line saying so, the short form leaves （含标点） to the hover.
  const parts: React.ReactNode[] = [stat.scope.name];
  if (t.tokens != null)
    parts.push(
      <span title={`${fmt(t.tokens)} 词（含标点）`}>
        {n(t.tokens)} 词{p.exclude_punct === true ? "" : "（含标点）"}
        {stat.method === "keywords" && t.reference && <> 对 {n(t.reference.tokens)} 词</>}
      </span>,
    );
  // Parallel corpora: sentence pairs, not documents (a parallel corpus has one document per language side)
  const parallel = !!corpus?.parallel;
  if (parallel && !stat.scope.subcorpus_id && corpus?.stats.pairs != null) parts.push(<>{n(corpus.stats.pairs)} 句对</>);
  parts.push(...p10Meta(stat, parallel));
  if (stat.method === "collocations" && t.node_hits != null) parts.push(<>节点 {n(t.node_hits)} 次</>);
  if ((stat.method === "distribution" || stat.method === "breakdown") && t.hits != null) parts.push(<>{n(t.hits)} 命中</>);
  if (stat.method === "breakdown" && typeof p.by === "string") parts.push(`按${breakdownByLabel(p.by)}`);
  if (stat.method === "frequency" && t.parts != null) parts.push(<>{n(t.parts)} 部分（{partsLabel(String(p.parts ?? "document"))}）</>);
  if (stat.method === "keywords" && Array.isArray(p.items) && p.items.length) parts.push(`指定 ${p.items.length} 词`);
  else if (stat.method === "keywords" && p.direction && p.direction !== "positive") parts.push(DIRECTIONS.find((d) => d.value === p.direction)?.label ?? String(p.direction));
  if (stat.method === "translations") {
    if (t.target_language) parts.push(`译文 ${t.target_language}`);
    if (t.hit_sentences != null) parts.push(<>命中句 {n(t.hit_sentences)}</>);
    if (t.aligned_sentences != null) parts.push(<>有对齐 {n(t.aligned_sentences)}</>);
    if (t.unaligned) parts.push(<>无对齐 {n(t.unaligned)}</>);
  }
  if (stat.method === "ngrams" && typeof p.contains === "string" && p.contains) parts.push(`含“${p.contains}”`);
  if (p.case_sensitive === true) parts.push("区分大小写");
  if (p.exclude_punct === true) parts.push(<>已排除标点和数字{t.excluded_tokens != null && <> {n(t.excluded_tokens)} 词</>}</>);
  // Data version in words (the index hash means nothing to users): computed on an older index (a warning in the head),
  // or when the index was built.
  const oldIndex = !!corpus && corpus.index_version != null && String(corpus.index_version) !== String(stat.index_version);
  if (!oldIndex && corpus?.meta?.indexed_at) parts.push(<span title={`索引更新于 ${fmtTime(corpus.meta.indexed_at)}`}>索引 {shortAge(corpus.meta.indexed_at)}</span>);
  parts.push(<span title={`计算于 ${fmtTime(stat.created_at)}`}>{shortAge(stat.created_at, true)}</span>);
  // one compact line under the head: range, totals, options that change the numbers, data version, time
  // A wrapped line never starts with a dot: each separator sits left of its fact and is clipped at the line start.
  const meta = (
    <div className="res-meta-row">
      <div className="meta-clip">
        <div className="res-meta meta-line">
          {parts.map((x, i) => (
            <span key={i}>
              {i > 0 && <i className="sep">· </i>}
              {x}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
  const notes = stat.method === "text_metrics" ? notesOf(stat) : [];

  // head: one row (method, rows shown / total, 方法说明, 导出 ▾), then the meta line
  const head = (
    <>
      <div className="card-head res-head">
        <h2>{stat.method === "ngrams" ? `${(p as { n?: number }).n ?? ""}-gram` : methodLabels[stat.method]}</h2>
        <span className="res-count">
          <span className="num">
            {fmt(stat.rows.length)}
            {stat.row_count > stat.rows.length ? ` / ${fmt(stat.row_count)}` : ""}
          </span>{" "}
          项
        </span>
        {oldIndex && (
          <span className="tag t-warn" title="结果按旧版索引计算">
            基于旧版索引
          </span>
        )}
        {oldIndex && onRerun && (
          <DemoGuard action="statsCompute">
            <button className="btn xs ghost" type="button" onClick={onRerun}>
              重算
            </button>
          </DemoGuard>
        )}
        <div className="grow" />
        <span className="head-btns">
          <DemoGuard action="methods">
            <button className="btn xs" type="button" onClick={() => setAppendix(true)}>
              方法说明
            </button>
          </DemoGuard>
          <DemoGuard action="export">
            <Dropdown
              trigger={["click"]}
              placement="bottomRight"
              disabled={exporter.busy}
              menu={{
                items: (["csv", "xlsx"] as const).map((f) => ({ key: f, label: <span title={exportTip(`导出 ${f.toUpperCase()}`)}>{f.toUpperCase()}</span> })),
                onClick: ({ key }) => runExport(key as "csv" | "xlsx"),
              }}
            >
              <button className="btn xs" type="button" disabled={exporter.busy} aria-haspopup="menu">
                {exporter.busy ? <span className="spin" /> : null}
                导出
                <Icon name="down" size={12} />
              </button>
            </Dropdown>
          </DemoGuard>
        </span>
        {appendix && <MethodAppendix projectId={projectId} statIds={[stat.id]} onClose={() => setAppendix(false)} />}
      </div>
      {meta}
      {notes.length > 0 && (
        <div className="res-note" role="note">
          <Icon name="info" size={14} />
          <span>{notes.join("；")}</span>
        </div>
      )}
    </>
  );
  const table = (
    <div className={`card ${stat.method === "ngrams" ? "res-ngram" : ""}`} key="table">
      {head}
      {stat.rows.length === 0 ? (
        <Empty icon="barchart" text={`当前参数下无结果${(p as { min_freq?: number }).min_freq ? `（最低频次 ${(p as { min_freq?: number }).min_freq}）` : ""}`} />
      ) : (
        <div className="stat-scroll">
          <StatTable stat={stat} projectId={projectId} highlight={measure && measureKey(measure)} selected={picked} cellBar={stat.method === "ngrams" ? "freq" : undefined} />
        </div>
      )}
    </div>
  );
  if (isP10(stat.method)) return <P10Result stat={stat} projectId={projectId} head={head} table={table} chartRef={chartRef} />;
  if (stat.method === "ngrams" || stat.rows.length === 0) return table;

  const chartTitle =
    stat.method === "frequency"
      ? `前 10 · ${stat.columns.some((c) => c.key === "per_million") ? "每百万词" : "频次"}`
      : stat.method === "collocations"
        ? // the bar labels read 强度 · 共现次数
          `搭配强度 · ${MEASURE_LABELS[measure ?? "logdice"] ?? measure}${view === "bar" ? " · 共现" : ""}`
        : stat.method === "keywords"
          ? "Log Ratio × LL"
          : stat.method === "breakdown"
            ? "前 10 · 命中数 · 占比"
            : stat.method === "translations"
              ? `前 10 · ${MEASURE_LABELS[measure ?? "dice"] ?? measure} · 共现句数`
              : distTitle(stat);
  const chart = (
    <div className="card card-pad col gap-16 chart-card" key="chart">
      <div className="row between" style={{ gap: 12 }}>
        <div className="row" style={{ gap: 10, minWidth: 0, flexWrap: "wrap" }}>
          <h2>{chartTitle}</h2>
          {stat.method === "collocations" && view === "network" && measure && (
            <span className="small muted">距离 · 线宽 · 圆点大小 = {MEASURE_LABELS[measure] ?? measure}</span>
          )}
        </div>
        {stat.method === "collocations" && (
          <div className="seg-mini" role="tablist" aria-label="图表">
            <button type="button" role="tab" aria-selected={view === "network"} onClick={() => setView("network")}>
              网络
            </button>
            <button type="button" role="tab" aria-selected={view === "bar"} onClick={() => setView("bar")}>
              条形
            </button>
          </div>
        )}
      </div>
      <StatChart ref={chartRef} stat={stat} measure={measure} view={view} onPick={setPicked} />
    </div>
  );
  return <div className={`res ${WIDE_METHODS.includes(stat.method) ? "res-wide" : ""}`}>{[table, chart]}</div>;
}

const TEST_LABELS: Record<string, string> = { mann_whitney: "Mann-Whitney U", spearman: "Spearman" };
const VOCAB_BY: Record<string, string> = { corpus: "整体", document: "每篇" };

/** Result header facts of the P10 methods (parameters that change how to read the numbers). */
function p10Meta(stat: StatResult, parallel: boolean): React.ReactNode[] {
  const p = stat.params as Body;
  const t = stat.totals;
  const out: React.ReactNode[] = [];
  if (stat.method === "text_metrics") {
    if (t.documents != null && !parallel) out.push(`${fmt(t.documents)} 篇`);
    if (p.sttr_window) out.push(`STTR 窗口 ${fmt(Number(p.sttr_window))} 词`);
    if (p.group_by) out.push(`按 ${fieldText(p.group_by)}`);
  }
  if (stat.method === "vocab_profile" && typeof p.by === "string") out.push(`按${VOCAB_BY[p.by] ?? ` ${fieldText(p.by)}`}`);
  if (stat.method === "compare") {
    if (Array.isArray(p.items)) out.push(`${p.items.length} 项`);
    if (p.by) out.push(`按 ${fieldText(p.by)}`);
    if (typeof p.test === "string" && TEST_LABELS[p.test]) out.push(TEST_LABELS[p.test]);
  }
  if (stat.method === "word_sketch" && p.lemma) out.push(`词元 ${p.lemma}${p.pos ? ` · ${posText(p.pos)}` : ""}`);
  if (stat.method === "sketch_diff" && p.lemma_a) out.push(`${p.lemma_a} 对 ${p.lemma_b}${p.pos ? ` · ${posText(p.pos)}` : ""}`);
  if ((stat.method === "word_sketch" || stat.method === "sketch_diff") && p.min_freq) out.push(`最低频次 ${p.min_freq}`);
  return out;
}

/* Saved parameters read as the form names them (词形, Dice, 动词 VERB, 年份 year); values without an option, such
 * as queries and lemmas, as they are. */
const DIST_POSITION = { value: "position", label: "文档位置" };
function optText(options: readonly { value: unknown; label: string }[], v: unknown): string {
  return options.find((o) => o.value === v)?.label ?? String(v ?? "");
}
const posText = (v: unknown) => optText(POS_OPTIONS, v);
const fieldText = (v: unknown) => fieldLabel(String(v ?? ""));
const distByText = (field: unknown) => (field === DIST_POSITION.value ? DIST_POSITION.label : ` ${fieldText(field)}`);

function breakdownByLabel(by: string): string {
  if (by.startsWith("meta:")) return ` ${fieldText(by.slice(5))}`;
  return BREAKDOWN_BY.find((b) => b.value === by)?.label ?? by;
}

function partsLabel(parts: string): string {
  if (parts === "segments") return "等分 10 段";
  if (parts.startsWith("field:")) return `按 ${fieldText(parts.slice(6))}`;
  return "文档";
}

function distTitle(stat: StatResult): string {
  const by = `按${distByText((stat.params as { field?: string }).field)}`;
  return stat.rows.some((r) => r.values.per_million != null) ? `每百万词 · ${by}` : `词数 · ${by}`;
}

/** Saved results of the project, newest first (统计结果 drawer; the demo visitor's landing). */
function useStatsList(projectId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["stats-list", projectId],
    queryFn: () => api.get<Page<StatResult>>(`/projects/${projectId}/stats`, { page_size: MAX_PAGE_SIZE }),
    enabled,
  });
}

function SavedResults({ open, onClose, projectId, onOpen }: { open: boolean; onClose: () => void; projectId: string; onOpen: (s: StatResult) => void }) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const isDemo = useIsDemo();
  const list = useStatsList(projectId, open);
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/stats/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["stats-list", projectId] }),
    onError: (e) => message.error(errorText(e)),
  });
  return (
    <Drawer open={open} onClose={onClose} width={420} title="统计结果">
      <ErrorAlert error={list.error}>
        <button className="btn xs" type="button" disabled={list.isFetching} onClick={() => void list.refetch()}>
          重试
        </button>
      </ErrorAlert>
      {list.isPending && !list.error && <Skeleton />}
      {list.data?.items.length === 0 && <Empty icon="barchart" text="暂无统计结果" />}
      <div className="col" style={{ gap: 4 }}>
        {list.data?.items.map((s) => (
          <div key={s.id} className="list-item" role="button" tabIndex={0} onClick={() => onOpen(s)} onKeyDown={(e) => e.key === "Enter" && onOpen(s)}>
            <span className="tag t-info saved-tag">
              <Icon name={methodIcon(s.method)} size={12} />
              {methodLabels[s.method]}
            </span>
            <div className="grow col" style={{ gap: 2, minWidth: 0 }}>
              <span className="li-title ellipsis">{summary(s) || paramLine(s)}</span>
              <span className="saved-meta small muted tnum">
                <span className="ellipsis">
                  {s.scope.name} · {fmt(s.row_count)} 项
                </span>
                <span className="saved-time">{fmtShortTime(s.created_at)}</span>
              </span>
            </div>
            {!isDemo && (
              <Popconfirm title="删除这条结果？" okText="删除" okButtonProps={{ danger: true }} cancelText="取消" onConfirm={() => del.mutate(s.id)}>
                <button className="btn ghost icon danger" type="button" aria-label="删除" onClick={(e) => e.stopPropagation()}>
                  <Icon name="trash" size={14} />
                </button>
              </Popconfirm>
            )}
          </div>
        ))}
      </div>
    </Drawer>
  );
}

/** Join non-empty fragments with ` · `, dropping empty or whitespace-only items so `· ·` never appears. */
export function joinParts(...parts: (string | false | null | undefined)[]): string {
  return parts
    .map((x) => (typeof x === "string" ? x.trim() : ""))
    .filter(Boolean)
    .join(" · ");
}

/** One line of a saved result's parameters (统计结果 drawer), in the form's own names; queries as the user wrote them. */
function summary(s: StatResult): string {
  const p = s.params as Record<string, unknown>;
  const q = (v: unknown) => plainQuery(String(v ?? ""));
  const unit = optText(FREQ_UNIT_OPTIONS, p.unit);
  const pos = p.pos ? posText(p.pos) : "";
  if (s.method === "collocations") return joinParts(q(p.node), p.window != null && p.window !== "" && `±${p.window}`);
  if (s.method === "distribution") return joinParts(p.query ? q(p.query) : "全部", p.field != null && p.field !== "" && `按${distByText(p.field)}`);
  if (s.method === "ngrams") return joinParts(p.n != null && p.n !== "" && `${p.n}-gram`, unit, Boolean(p.contains) && `含 ${p.contains}`);
  if (s.method === "keywords") return joinParts(optText(KEYWORD_MEASURES, p.measure), unit, Array.isArray(p.items) && p.items.length > 0 && `指定 ${p.items.length} 词`);
  if (s.method === "breakdown") return joinParts(q(p.query), Boolean(p.by) && `按${breakdownByLabel(String(p.by))}`);
  if (s.method === "translations") return joinParts(q(p.query), unit, optText(TRANSLATION_MEASURES, p.measure));
  if (s.method === "text_metrics") return p.group_by ? `按 ${fieldText(p.group_by)}` : p.sttr_window != null && p.sttr_window !== "" ? `STTR 窗口 ${p.sttr_window} 词` : "";
  if (s.method === "vocab_profile") return p.by ? `按${VOCAB_BY[String(p.by)] ?? ` ${fieldText(p.by)}`}` : "";
  if (s.method === "compare")
    return joinParts(Array.isArray(p.items) ? (p.items as Body[]).map((i) => String(i.label ?? "").trim()).filter(Boolean).join(" / ") : "", Boolean(p.by) && `按 ${fieldText(p.by)}`);
  if (s.method === "word_sketch") return joinParts(String(p.lemma ?? ""), pos);
  if (s.method === "sketch_diff") return joinParts(p.lemma_a || p.lemma_b ? `${p.lemma_a ?? ""} 对 ${p.lemma_b ?? ""}` : "", pos);
  return joinParts(unit, pos);
}

/** The folded parameter card's line: range, the method's own parameters, cut-offs and options. */
export function paramLine(s: StatResult): string {
  const p = s.params as Body;
  const refName = s.method === "keywords" ? (p.reference as { name?: string } | undefined)?.name : undefined;
  return joinParts(
    refName ? `${s.scope.name} 对 ${refName}` : s.scope.name,
    summary(s),
    s.method === "frequency" && typeof p.parts === "string" && p.parts && `部分 ${partsLabel(p.parts)}`,
    // only the cut-offs the method's form offers (the server stores defaults for the others)
    CUTOFF_METHODS.includes(s.method) && typeof p.min_freq === "number" && `最低频次 ${p.min_freq}`,
    CUTOFF_METHODS.includes(s.method) && typeof p.top === "number" && (s.method === "word_sketch" || s.method === "sketch_diff" ? `每栏 ${p.top}` : `显示前 ${p.top}`),
    p.exclude_punct === true && "排除标点和数字",
    p.case_sensitive === true && "区分大小写",
  );
}

/** Why the chart export buttons are off; null when a chart is shown. */
function chartOffReason(stat: StatResult | undefined): string | null {
  if (!stat) return "先计算出结果";
  if (stat.method === "ngrams") return "n-gram 结果没有图表";
  if (stat.method === "word_sketch" || stat.method === "sketch_diff") return "按栏显示，没有图表";
  if (stat.rows.length === 0) return "没有结果，无图表";
  return null;
}

export default function Stats() {
  const projectId = useProjectId();
  const shell = useShell();
  const { message } = App.useApp();
  const allLayers = useLayers(projectId);
  const alignLayers = (allLayers.data ?? []).filter((l) => l.kind === "alignment" && l.status === "ready");
  const [tab, setTab] = useState<StatMethod>("frequency");
  const [runs, setRuns] = useState<Partial<Record<StatMethod, { body: Body; n: number }>>>({});
  const [opened, setOpened] = useState<Partial<Record<StatMethod, string>>>({});
  /** 调整参数 opened the folded parameter card of a method; a new run or result folds it again. */
  const [unfolded, setUnfolded] = useState<Partial<Record<StatMethod, boolean>>>({});
  const submitRef = useRef<(() => void) | null>(null);
  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  // 译法 only on a parallel corpus: the tab is off while the shared range is a known non-parallel one.
  const scopeCorpus = describeScope(shell.scope, corpora.data?.items ?? [], subs.data?.items ?? []).corpus;
  const noParallel = !!scopeCorpus && !scopeCorpus.parallel;
  const disabledTab = (m: StatMethod) => m === "translations" && noParallel && tab !== "translations";
  const onTabRow = (m: StatMethod) => COMMON_METHODS.includes(m) || (m === "translations" && !!scopeCorpus?.parallel);
  const moreMethods = METHODS.filter((m) => !onTabRow(m));
  const [reference, setReference] = useState<Scope | null>(null);
  const [savedOpen, setSavedOpen] = useState(false);
  const [tidyOpen, setTidyOpen] = useState(false);
  const chartRef = useRef<EChartHandle>(null);
  const [params] = useSearchParams();
  const statParam = params.get("stat");
  const linked = useStatResult(statParam);
  // A ?stat= link owns the result area from the moment it changes until its result opens: its loading and its failure
  // show there, never the result opened before (contracts/p12.md §7.2).
  const [link, setLink] = useState({ id: statParam, pending: !!statParam });
  if (link.id !== statParam) setLink({ id: statParam, pending: !!statParam });
  const linkPending = link.pending ? statParam : null;

  /** Show a stored result: its tab, its parameters, and its range as the shared scope. */
  const openResult = (s: StatResult) => {
    setLink((l) => ({ ...l, pending: false }));
    setTab(s.method);
    setOpened((o) => ({ ...o, [s.method]: s.id }));
    setUnfolded((u) => ({ ...u, [s.method]: false }));
    const sc = resultScope(s);
    if (sc) shell.setScope(sc);
    if (s.method === "keywords") setReference(toScope((s.params as Body).reference) ?? null);
  };
  useEffect(() => {
    if (linked.data && linked.data.id === linkPending) openResult(linked.data);
  }, [linked.data, linkPending]); // eslint-disable-line react-hooks/exhaustive-deps

  // Demo visitors entering without a link land once on the newest saved result, as read on this visit
  // (contracts/p12.md §1.2, §7.2). Afterwards every method shows its usual page.
  const isDemo = useIsDemo();
  const [landing, setLanding] = useState(() => isDemo && !statParam);
  const demoList = useStatsList(projectId, landing);
  const listed = landing && demoList.isFetchedAfterMount && demoList.status === "success" ? demoList.data : null;
  useEffect(() => {
    if (!listed) return;
    setLanding(false);
    const first = listed.items[0];
    if (first && !statParam && !Object.values(opened).some(Boolean)) openResult(first);
  }, [listed]); // eslint-disable-line react-hooks/exhaustive-deps

  // The result shows on this page: no completion toast while it is open (the tray still lists the job).
  const live = useStatJob(tab, runs[tab]?.body ?? null, projectId, runs[tab]?.n ?? 0, { quiet: "mounted" });
  const savedId = linkPending ? undefined : opened[tab];
  const saved = useStatResult(savedId);
  const stat = linkPending ? undefined : savedId ? saved.data : live.stat;
  const running = !linkPending && !savedId && live.running;
  const landingError = landing ? demoList.error : null;
  const error = linkPending ? linked.error : savedId ? saved.error : (live.error ?? landingError);
  const loading = linkPending ? linked.isPending : savedId ? saved.isPending : landing;
  const linkGone = !!linkPending && linked.error instanceof ApiError && linked.error.status === 404;
  const run = (body: Body) => {
    setLink((l) => ({ ...l, pending: false }));
    setOpened((o) => ({ ...o, [tab]: undefined }));
    setUnfolded((u) => ({ ...u, [tab]: false }));
    setRuns((r) => ({ ...r, [tab]: { body, n: (r[tab]?.n ?? 0) + 1 } }));
  };
  const fold =
    stat && !running
      ? {
          collapsed: !unfolded[tab],
          summary: paramLine(stat),
          onExpand: () => setUnfolded((u) => ({ ...u, [tab]: true })),
          onCollapse: () => setUnfolded((u) => ({ ...u, [tab]: false })),
        }
      : undefined;

  const disabledRef = useRef(disabledTab);
  disabledRef.current = disabledTab;
  // 1–9 switch to the first nine methods.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, .ant-select")) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= Math.min(9, METHODS.length) && !disabledRef.current(METHODS[n - 1])) setTab(METHODS[n - 1]);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  async function exportChart(kind: "svg" | "png") {
    const h = chartRef.current;
    if (!h || !stat) return;
    const name = `${methodLabels[stat.method]}-${stat.scope.name}-${stat.id.slice(0, 8)}.${kind}`;
    try {
      if (kind === "svg") {
        const svg = h.svg();
        if (svg) downloadText(svg, "image/svg+xml", name);
      } else {
        const url = await h.png();
        if (url) download(url, name);
      }
    } catch (e) {
      message.error(`图表导出失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const off = running ? "计算中" : chartOffReason(stat);
  // one control for the chart image: SVG or PNG
  const chartExport = (
    <DemoGuard action="export">
      <Dropdown
        trigger={["click"]}
        disabled={!!off}
        menu={{
          items: [
            { key: "svg", label: "SVG" },
            { key: "png", label: "PNG" },
          ],
          onClick: ({ key }) => void exportChart(key as "svg" | "png"),
        }}
      >
        <BarLabel label="导出图表" tip={off ?? "导出图表（浅色、白底）"}>
          <button className="btn s" type="button" disabled={!!off} aria-haspopup="menu">
            <Icon name="download" size={14} />
            <span className="lbl">导出图表</span>
            <Icon name="down" size={12} />
          </button>
        </BarLabel>
      </Dropdown>
    </DemoGuard>
  );
  const moreMenu = (
    <Dropdown
      trigger={["click"]}
      placement="bottomRight"
      menu={{
        items: moreMethods.map((m) => ({
          key: m,
          icon: <Icon name={methodIcon(m)} size={14} />,
          label: disabledTab(m) ? <span title="仅平行语料">{methodLabels[m]}</span> : methodLabels[m],
          disabled: disabledTab(m),
        })),
        selectable: true,
        selectedKeys: [tab],
        onClick: ({ key }) => setTab(key as StatMethod),
      }}
    >
      {/* the method picked here shows as a tab of its own; the button stays neutral */}
      <button className="btn s more-methods" type="button" aria-haspopup="menu">
        更多方法
        <Icon name="down" size={14} />
      </button>
    </Dropdown>
  );
  return (
    <>
      <PageHeader
        title="统计"
        busy={running}
        actions={
          <>
            <BarLabel label="统计结果">
              <button className="btn s" type="button" onClick={() => setSavedOpen(true)}>
                <Icon name="history" size={14} />
                <span className="lbl">统计结果</span>
              </button>
            </BarLabel>
            <DemoGuard action="export">
              <BarLabel label="导出整洁数据">
                <button className="btn s" type="button" onClick={() => setTidyOpen(true)}>
                  <Icon name="filespreadsheet" size={14} />
                  <span className="lbl">导出整洁数据</span>
                </button>
              </BarLabel>
            </DemoGuard>
            {chartExport}
          </>
        }
      />
      <div className="content">
        <Tabs
          activeKey={tab}
          onChange={(k) => setTab(k as StatMethod)}
          items={METHODS.filter((m) => onTabRow(m) || m === tab).map((m) => ({
            key: m,
            disabled: disabledTab(m),
            label: methodLabels[m],
            icon: <Icon name={methodIcon(m)} size={14} />,
          }))}
          tabBarExtraContent={{ right: moreMenu }}
          className="stat-tabs"
        />
        <div className="col gap-20 panel-in stat-body" key={tab}>
          {isP10(tab) ? (
            <P10MethodForm
              method={tab}
              projectId={projectId}
              scope={shell.scope}
              onScope={shell.setScope}
              initial={savedId ? saved.data : undefined}
              running={running}
              onRun={run}
              fold={fold}
              submitRef={submitRef}
            />
          ) : (
            <MethodForm
              method={tab}
              projectId={projectId}
              scope={shell.scope}
              onScope={shell.setScope}
              reference={reference}
              onReference={setReference}
              initial={savedId ? saved.data : undefined}
              running={running}
              onRun={run}
              fold={fold}
              submitRef={submitRef}
            />
          )}
          {linkGone ? (
            <Empty icon="searchx" text="统计结果不存在或已删除">
              <button className="btn s" type="button" onClick={() => setSavedOpen(true)}>
                统计结果
              </button>
            </Empty>
          ) : error ? (
            <ErrorAlert error={error}>
              {errorCode(error) === "NO_DEPENDENCIES" && (
                <Link className="btn xs" to={`/p/${projectId}/annotate?kind=dep`}>
                  去标注页建依存层
                </Link>
              )}
              {(linkPending || landingError) && (
                <button className="btn xs" type="button" onClick={() => void (linkPending ? linked.refetch() : demoList.refetch())}>
                  重试
                </button>
              )}
            </ErrorAlert>
          ) : null}
          {running && (
            <div className="card">
              <div className="card-head">
                <h2>结果</h2>
                <span className="res-meta">
                  {live.job ? (
                    <>
                      任务 #{live.job.id.slice(0, 8)} ·{" "}
                      <JobWait job={live.job}>
                        <span className="tnum">
                          计算中{live.job.progress.total ? ` · ${fmt(live.job.progress.done)} / ${fmt(live.job.progress.total)}` : ""}
                        </span>
                      </JobWait>
                    </>
                  ) : (
                    "提交中"
                  )}
                </span>
              </div>
              <Skeleton rows={6} />
            </div>
          )}
          {!running && stat && <ResultView key={stat.id} stat={stat} projectId={projectId} chartRef={chartRef} onRerun={() => submitRef.current?.()} />}
          {!running && !stat && !error && (loading ? <Skeleton rows={6} /> : <Empty icon="sigma" text="设置参数后点“计算”" />)}
          {tab === "frequency" && alignLayers.length > 0 && <AlignmentStatsCard projectId={projectId} layers={alignLayers} />}
        </div>
      </div>
      <TidyExportDialog open={tidyOpen} onClose={() => setTidyOpen(false)} projectId={projectId} scope={shell.scope} />
      <SavedResults
        open={savedOpen}
        onClose={() => setSavedOpen(false)}
        projectId={projectId}
        onOpen={(s) => {
          openResult(s);
          setSavedOpen(false);
        }}
      />
    </>
  );
}
