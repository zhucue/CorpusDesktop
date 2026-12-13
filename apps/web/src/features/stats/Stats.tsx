import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Checkbox, Drawer, Dropdown, Form, Input, InputNumber, Pagination, Popconfirm, Select, Tabs } from "antd";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigationType, useSearchParams } from "react-router";
import {
  ApiError,
  MAX_PAGE_SIZE,
  api,
  errorCode,
  errorText,
  type CompareItem,
  type Corpus,
  type Filter,
  type KeywordReference,
  type Layer,
  type MetadataField,
  type Page,
  type Scope,
  type SearchDefinition,
  type SearchScope,
  type StatMethod,
  type StatResult,
  type StatSearch,
  type StoplistSnapshot,
  type StoplistSummary,
  type Subcorpus,
} from "../../api";
import { ClipText, Empty, ErrorAlert, exportTip, IndexPendingNote, OUTDATED_TEXT, OutdatedNote, Skeleton, Tip } from "../../components/common";
import { IndexNotice } from "../../components/common/IndexNotice";
import { ScopeSelect } from "../../components/common/ScopeSelect";
import { Icon, type IconName } from "../../components/Icon";
import { MethodAppendix } from "../../components/global/MethodAppendix";
import { statIcon } from "../../components/iconSets";
import { download, downloadText, type EChartHandle } from "../../components/results/EChart";
import { PageHeader } from "../../components/shell/AppShell";
import { BarLabel } from "../../components/shell/barLabel";
import { useShell } from "../../components/shell/shell";
import { corpusBlock, corpusUsable } from "../../lib/corpusReady";
import { canEdit, describeScope, sameNormalizedScope, useCorpora, useMe, useProject, useProjectId, useSubcorpora } from "../../lib/data";
import { useExportJob } from "../../lib/exportJob";
import { fmt, fmtFixed, fmtPct, fmtRelative, fmtShortTime, fmtTime } from "../../lib/format";
import { JobWait } from "../../lib/jobWait";
import { isWordlistRef, KeywordLanguageWarning, KeywordRefSelect, toKeywordRef, useReferenceWordlists } from "./KeywordRef";
import { COLLOCATION_EFFECT_OPTIONS, DISTRIBUTION_BY, distributionBy, EFFECT_OPTIONS, effectLabel, KEYWORD_ORDER, LIKELIHOOD_OPTIONS, likelihoodLabel, statEffect, THRESHOLD_OPTIONS, thresholdShortLabel, TRANSLATIONS_NOTE } from "./measures";
import { num, PAGED_METHODS, RANGE_METHODS } from "./columns";
import { cannotCount, frequencyLayers, itemText, olderSearch, scopeNames, SEARCH_METHODS, statSearch } from "./conditions";
import { requestSearch, type SearchDraft, SearchInput, SearchTags, useRanges } from "./SearchField";
import {
  type Body,
  cloneFormValues,
  fieldLabel,
  type MethodDraft,
  OffTip,
  ParamsCard,
  type ParamsFold,
  POS_OPTIONS,
  queryErrorOf,
  queryHelp,
  queryRule,
  scopeRule,
  toScope,
  useNotReady,
} from "./formParts";
import { queryExample, wordExample } from "../search/examples";
import { baseOf, useConditions } from "../search/definition";
import { filterParts, rowIndexField } from "../search/fields";
import { isP10, p10Defaults, P10MethodForm, p10Values } from "./P10Forms";
import { notesOf, P10Result } from "./P10Results";
import { StoplistSelect, useStoplists } from "./stoplists";
import { TidyExportDialog } from "./TidyExport";
import { MEASURE_LABELS, StatChart } from "./StatChart";
import { methodLabels } from "./methodLabels";
import { DocumentTable } from "./DocumentTable";
import { StatTable } from "./StatTable";
import "./stats.css";
import {
  clearDeletedMethodViews,
  clearRangeErrors,
  ensureMethodView,
  hasAnyShownMethodView,
  refreshProjectWatchedJobs,
  STAT_PAGE_SIZE,
  StatsPageJobWatchers,
  updateMethodView,
  useAllRows,
  useMethodView,
  useProjectStatsState,
  useStatPage,
  useStatResult,
  useStatsPageQuiet,
  useStatSubmit,
} from "./useStatJob";
import { defaultLayer, useLayers } from "../annotate/data";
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
/** The method tabs: these six always, 候选译法 too on a parallel range; the rest sit under 更多方法 ▾, and the one picked
 *  there shows at the end of the row while it is open. */
const COMMON_METHODS: StatMethod[] = ["frequency", "ngrams", "collocations", "keywords", "distribution", "breakdown"];
/** Methods with the 区分大小写 option (merged case variants by default, contracts/p11.md §一); 分解, 搭配 and 候选译法 have
 * it in their search. */
const CASE_METHODS = PAGED_METHODS;
/** Methods whose tables are wide: chart above the full-width table on a narrower page, else table and chart side by
 *  side with the chart staying in view (stats.css). 候选译法 has seven columns: side by side at 1280 its row buttons were cut. */
const WIDE_METHODS: StatMethod[] = ["frequency", "collocations", "keywords", "text_metrics", "translations"];
/** Methods whose form has 最低频次. */
const CUTOFF_METHODS: StatMethod[] = [...PAGED_METHODS, "word_sketch", "sketch_diff"];
/** Methods whose form offers the corpus's metadata fields. */
const FIELD_METHODS: StatMethod[] = ["frequency", "distribution", "breakdown", "translations"];
/** Methods whose parameter card offers a stoplist (frontend-design.md 4.16.4). */
const STOPLIST_METHODS: StatMethod[] = ["frequency", "ngrams", "collocations", "keywords", "translations"];

const methodIcon = (m: StatMethod): IconName => statIcon[m] ?? "barchart";

const UNIT_OPTIONS = [
  { value: "word", label: "词形" },
  { value: "lemma", label: "词元" },
];
const FREQ_UNIT_OPTIONS = [
  ...UNIT_OPTIONS,
  { value: "pos", label: "词性" },
  { value: "deprel", label: "依存关系" },
  { value: "span_label", label: "片段标签" },
  { value: "relation_label", label: "关系标签" },
];
/** Frequency units read from an annotation layer that can be chosen, and the kind of the layer. */
const UNIT_LAYER: Record<string, { kind: "dep" | "span" | "relation"; label: string; placeholder: string }> = {
  deprel: { kind: "dep", label: "依存层", placeholder: "语料自带标注" },
  span_label: { kind: "span", label: "片段层", placeholder: "最近更新的层" },
  relation_label: { kind: "relation", label: "关系层", placeholder: "最近更新的层" },
};
const isWordUnit = (unit: unknown) => unit === undefined || unit === "word" || unit === "lemma";
const TRANSLATION_MEASURES = [
  { value: "dice", label: "Dice" },
  { value: "ll", label: "LL" },
];
const BREAKDOWN_BY = [
  { value: "word", label: "按词形" },
  { value: "lemma", label: "按词元" },
  { value: "pos", label: "按词性" },
  { value: "left1", label: "左一词" },
  { value: "right1", label: "右一词" },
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

/** The full request scope (including any temporary metadata filter) a stored result was computed on. */
function resultSearchScope(stat: StatResult): SearchScope | undefined {
  const p = stat.params as Body;
  const search = stat.method === "compare" ? (p.items as { search?: { definition: SearchDefinition }; scope?: unknown }[] | undefined)?.[0] : undefined;
  return search?.search?.definition.scope ?? statSearch(stat)?.scope ?? toScope(stat.method === "keywords" ? p.target : (search?.scope ?? p.scope)) ?? toScope(stat.scope);
}

/** The range a result was computed on, as named in its summary: with its metadata filter, when it had one that is not
 * listed with the conditions of its searches. */
function resultScopeName(stat: StatResult): string {
  const raw = statSearch(stat) || stat.method === "compare" ? undefined : resultSearchScope(stat);
  const filter = raw && "filter" in raw ? filterParts(raw.filter as Filter).map(([, text]) => text) : [];
  return filter.length ? `${stat.scope.name}（${filter.join("、")}）` : scopeNames(stat);
}

/** The plain corpus / subcorpus base of a scope (without metadata filter), for the top shared scope store. */
const baseScope = (s: SearchScope | null | undefined): Scope | undefined => (s ? baseOf(s) : undefined);

function sameBaseScope(a: SearchScope | null | undefined, b: SearchScope | null | undefined): boolean {
  const ba = baseScope(a);
  const bb = baseScope(b);
  if (!ba || !bb) return false;
  return JSON.stringify(ba) === JSON.stringify(bb);
}

/** The request fields of each method: a stored result's params hold more than its request (the method, snapshots, names). */
const REQUEST_FIELDS: Record<StatMethod, string[]> = {
  frequency: ["scope", "unit", "pos", "layers", "dispersion", "parts", "min_freq", "min_range", "case_sensitive"],
  ngrams: ["scope", "n", "unit", "pos_pattern", "contains", "min_freq", "min_range", "case_sensitive"],
  collocations: ["search", "window_left", "window_right", "unit", "pos", "likelihood", "threshold", "effect", "min_freq", "min_range"],
  keywords: ["target", "unit", "likelihood", "threshold", "effect", "show_negative", "items", "min_freq", "min_range", "case_sensitive"],
  breakdown: ["search", "by", "min_freq", "min_range"],
  distribution: ["search", "by", "bins"],
  translations: ["search", "unit", "target_language", "measure", "min_freq"],
  text_metrics: ["scope", "metrics", "group_by", "sttr_window", "top"],
  vocab_profile: ["scope", "list_id", "by", "top"],
  compare: ["items", "by", "test", "top"],
  word_sketch: ["scope", "lemma", "pos", "layers", "min_freq", "top"],
  sketch_diff: ["scope", "lemma_a", "lemma_b", "pos", "layers", "min_freq", "top"],
};

/** 重算 of a result on an older index: its request exactly as stored (parameters, annotation layers and other fields
 * the card does not show, range with its filter, reference), not the parameter card. Its searches are run again: the
 * index they were counted on is gone. */
function storedRequest(stat: StatResult, projectId: string): Body {
  const p = stat.params as Body;
  const body: Body = { project_id: projectId };
  for (const k of REQUEST_FIELDS[stat.method]) if (p[k] != null) body[k] = p[k];
  const again = ({ definition }: StatSearch): StatSearch => ({ definition });
  if (body.search) body.search = again(body.search as StatSearch);
  if (stat.method === "compare") body.items = (body.items as CompareItem[]).map((x) => ({ ...x, search: again(x.search) }));
  const stoplist = (p.stoplist as StoplistSnapshot | null | undefined)?.id;
  if (stoplist) body.stoplist_id = stoplist;
  // a stored reference carries its name (and both ids for a subcorpus)
  if (p.reference) body.reference = toKeywordRef(p.reference);
  return body;
}

/** The effect size a result of an older version ranked by, under its present name. */
const effectOf = (options: readonly { value: string }[], measure: unknown): string | undefined => {
  const name = measure === "delta_p" ? "delta_p_coll" : measure;
  return options.find((o) => o.value === name)?.value;
};

/** Form values that reproduce a stored result's request (its method tab is chosen by the caller). A result of an older
 * version gives those of its parameters that still exist. */
function formValues(stat: StatResult): Body {
  const p = stat.params as Body;
  const stoplist = p.stoplist as StoplistSnapshot | null | undefined;
  const v: Body = {
    unit: p.unit,
    pos: p.pos,
    min_freq: p.min_freq,
    min_range: p.min_range,
    case_sensitive: p.case_sensitive === true,
    stoplist_id: stoplist?.id,
  };
  const search = SEARCH_METHODS.includes(stat.method) ? (statSearch(stat) ?? olderSearch(p)) : undefined;
  if (search) v.search = search;
  if (stat.method === "keywords") {
    const items = Array.isArray(p.items) && p.items.length ? p.items : undefined;
    Object.assign(v, {
      target: toScope(p.target) ?? toScope(stat.scope),
      reference: toKeywordRef(p.reference),
      items,
      likelihood: p.likelihood,
      // the threshold was not applied to chosen words
      threshold: items ? undefined : p.threshold,
      effect: p.effect ?? effectOf(EFFECT_OPTIONS, p.measure),
      show_negative: p.show_negative === true || p.direction === "negative",
    });
  } else {
    v.scope = toScope(search?.scope ?? p.scope) ?? toScope(stat.scope);
  }
  if (stat.method === "frequency") {
    const kind = UNIT_LAYER[String(p.unit)]?.kind;
    const layers = p.layers as Record<string, string | null> | null | undefined;
    Object.assign(v, { dispersion: p.dispersion === true, parts: p.parts, layer_id: kind && layers?.[kind] });
  }
  if (stat.method === "ngrams") Object.assign(v, { n: p.n, pos_pattern: Array.isArray(p.pos_pattern) ? p.pos_pattern.map((x) => x ?? "*").join(" ") : undefined, contains: p.contains });
  if (stat.method === "collocations")
    Object.assign(v, {
      window_left: p.window_left ?? p.window,
      window_right: p.window_right ?? p.window,
      likelihood: p.likelihood,
      threshold: p.threshold,
      effect: p.effect ?? effectOf(COLLOCATION_EFFECT_OPTIONS, Array.isArray(p.measures) ? p.measures[0] : undefined),
    });
  if (stat.method === "distribution") Object.assign(v, { by: p.by ?? (p.field && p.field !== "position" ? `meta:${p.field}` : p.field), bins: p.bins });
  if (stat.method === "breakdown") Object.assign(v, { by: p.by });
  if (stat.method === "translations") Object.assign(v, { measure: p.measure, target_language: p.target_language });
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== null));
}

/** What a keyword comparison compares. */
interface KeywordSides {
  target?: SearchScope | null;
  reference?: KeywordReference | null;
}

/** Warn when a keyword comparison mixes simplified and traditional corpora (meta.script). */
function ScriptWarning({ projectId, target, reference }: { projectId: string } & KeywordSides) {
  const corpora = useCorpora(projectId).data?.items ?? [];
  const subs = useSubcorpora(projectId).data?.items ?? [];
  if (!target || !reference || isWordlistRef(reference)) return null;
  const a = corpusScript(describeScope(target, corpora, subs).corpus);
  const b = corpusScript(describeScope(reference, corpora, subs).corpus);
  if (!a || !b || a === b) return null;
  return <Alert type="warning" showIcon message={`目标为${a}、参照为${b}：同一个词的简繁字形会被算作不同的词，关键词前列会是简繁差异。请选用同一字形的参照。`} />;
}

/** Read-only display of the shared top-bar target scope on the Keywords parameter card (frontend-design.md 4.16.5). */
function ReadonlyScopeField({
  scope,
  value,
  corpora,
  subcorpora,
}: {
  scope?: SearchScope | null;
  value?: SearchScope | null;
  corpora: Corpus[];
  subcorpora: Subcorpus[];
}) {
  const shown = scope !== undefined ? scope : value;
  const desc = describeScope(shown ?? null, corpora, subcorpora);
  const text = shown ? desc.name : "在顶部选择范围";
  return (
    <div
      className={`scope-readonly${shown ? "" : " muted"}`}
      role="textbox"
      aria-readonly="true"
      aria-label="目标"
      title={shown ? `${text}（由顶部范围控件修改）` : "请在顶部范围控件中选择目标语料"}
    >
      <span className="ellipsis">{text}</span>
    </div>
  );
}

/** Default parameter values of a method (contracts/p15.md §6.2), with undefined for the fields that start empty. */
function methodDefaults(method: StatMethod): Body {
  return {
    scope: undefined,
    target: undefined,
    reference: undefined,
    min_freq: method === "translations" ? 2 : 1,
    min_range: 1,
    likelihood: "ll4",
    threshold: "p05_bonf",
    effect: method === "collocations" ? "mi" : "dice",
    show_negative: false,
    unit: "word",
    pos: undefined,
    layer_id: undefined,
    dispersion: false,
    parts: "document",
    case_sensitive: false,
    measure: "dice",
    window_left: 5,
    window_right: 5,
    search: undefined,
    n: 2,
    contains: undefined,
    pos_pattern: undefined,
    bins: 10,
    by: method === "distribution" ? "document" : "word",
    target_language: undefined,
    items: undefined,
    stoplist_id: undefined,
  };
}

/** One word of letters or Chinese characters: what 包含词 and 指定词 take. */
const isOneWord = (x: string) => /^\p{L}+$/u.test(x.trim());
const BE06_TIP = "BE06 只有词形";
const ITEMS_TIP = "指定词时不适用";

/** Parameter form per method; builds the POST /stats/{method} body from contracts/p15.md §6.2. */
function MethodForm({
  method,
  projectId,
  draft,
  scope,
  onScope,
  reference,
  onReference,
  referenceNote,
  running,
  onRun,
  error,
  onErrorSeen,
  fold,
  shownSides,
}: {
  method: StatMethod;
  projectId: string;
  draft: MethodDraft;
  /** The project range: the card always computes on it. */
  scope: SearchScope | null;
  onScope: (s: Scope) => void;
  reference: KeywordReference | null;
  onReference: (s: KeywordReference | null) => void;
  referenceNote?: string;
  running: boolean;
  onRun: (body: Body) => void;
  /** Why the last 计算 was refused: one about the query shows under it. */
  error: unknown;
  onErrorSeen: () => void;
  fold?: ParamsFold;
  /** Target and reference of the keyword result on screen: while the card is folded the notes are about it. */
  shownSides?: KeywordSides;
}) {
  const [form] = Form.useForm();
  const qc = useQueryClient();
  const project = useProject();
  const isDemo = useIsDemo();
  const editable = canEdit(project.data) && !isDemo;

  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const stoplists = useStoplists(projectId, STOPLIST_METHODS.includes(method));
  const wordlists = useReferenceWordlists(method === "keywords");
  const scopeKey = method === "keywords" ? "target" : "scope";
  const watchedScope = Form.useWatch(scopeKey, form) as SearchScope | undefined;
  const effectiveRange: SearchScope | null = method === "keywords" ? scope : (watchedScope ?? scope);
  const ref = Form.useWatch("reference", form) as KeywordReference | undefined;
  const allCorpora = corpora.data?.items ?? [];
  const allSubs = subs.data?.items ?? [];
  const scopeCorpus = describeScope(effectiveRange, allCorpora, allSubs).corpus;
  const refCorpus = method === "keywords" && ref && !isWordlistRef(ref) ? describeScope(ref, allCorpora, allSubs).corpus : null;
  const corpusId = scopeCorpus?.id;

  // 候选译法 needs a parallel corpus; until the corpora load the range is not judged.
  const notParallel = method === "translations" && !!scopeCorpus && !scopeCorpus.parallel;
  const fields = useQuery({
    queryKey: ["metadata-fields", corpusId],
    queryFn: () => api.get<MetadataField[]>(`/corpora/${corpusId}/metadata-fields`),
    enabled: FIELD_METHODS.includes(method) && !!corpusId,
  });
  const fieldOptions = (fields.data ?? []).filter((f) => !rowIndexField(f.field)).map((f) => ({ value: f.field, label: fieldLabel(f.field) }));
  const languages = (fields.data ?? []).find((f) => f.field === "language")?.values ?? [];
  const unit = Form.useWatch("unit", form) as string | undefined;
  const by = Form.useWatch("by", form) as string | undefined;
  const dispersion = Form.useWatch("dispersion", form) as boolean | undefined;
  const watchedWinL = Form.useWatch("window_left", form) as number | undefined;
  const watchedWinR = Form.useWatch("window_right", form) as number | undefined;
  const kwItems = Form.useWatch("items", form) as string[] | undefined;
  // chosen words are listed whatever the threshold, the minimums and the sign
  const itemsTip = method === "keywords" && !!kwItems?.length && ITEMS_TIP;
  const be06Tip = method === "keywords" && isWordlistRef(ref) && BE06_TIP;
  const layers = useLayers(projectId);
  const unitLayer = method === "frequency" && unit ? UNIT_LAYER[unit] : undefined;
  const layerOptions = unitLayer ? (layers.data ?? []).filter((l) => l.kind === unitLayer.kind && l.status === "ready" && (!corpusId || l.corpus_id === corpusId)) : [];
  const labelUnit = unit === "span_label" || unit === "relation_label";
  const isSearch = SEARCH_METHODS.includes(method);
  const search = Form.useWatch("search", form) as SearchDraft | undefined;
  const ranges = useRanges(projectId);
  const caseOption = !isSearch && CASE_METHODS.includes(method) && isWordUnit(unit);
  const stoplistOption = STOPLIST_METHODS.includes(method) && isWordUnit(unit);

  const syncFromForm = () => {
    draft.values = cloneFormValues(form.getFieldsValue(true) as Body);
  };
  /** A value set by the page, as the user's own edit. */
  const fill = (name: string, value: unknown) => {
    form.setFieldValue(name, value);
    draft.editedOnVisit = true;
    syncFromForm();
  };

  useLayoutEffect(() => {
    const vals: Body = { ...methodDefaults(method), ...draft.values };
    // no project range: the card has none either (no fallback to the range of an opened result); 范围 is required
    vals[scopeKey] = scope ?? undefined;
    draft.values = cloneFormValues(vals);
    // Each field whole: setFieldsValue merges objects, so a corpus reference would keep an earlier `wordlist` key.
    const fields = Object.keys(vals).map((name) => ({ name, value: vals[name], errors: [] as string[] }));
    if (fields.length) form.setFields(fields);
  }, [form, draft, draft.rev]); // eslint-disable-line react-hooks/exhaustive-deps

  // The project range drives scope / target.
  useEffect(() => {
    form.setFieldValue(scopeKey, scope ?? undefined);
    syncFromForm();
  }, [scope, scopeKey, method, form, draft]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (method === "keywords" && reference && !form.getFieldValue("reference") && !draft.editedOnVisit) {
      form.setFieldValue("reference", reference);
      syncFromForm();
    }
  }, [method, reference, form, draft]); // eslint-disable-line react-hooks/exhaustive-deps

  // The reference may not equal the normalized target scope: picking the exact same scope as target clears it.
  useEffect(() => {
    if (method === "keywords" && effectiveRange && ref && !isWordlistRef(ref) && sameNormalizedScope(effectiveRange, ref)) {
      form.setFieldValue("reference", undefined);
      syncFromForm();
      onReference(null);
    }
  }, [method, effectiveRange, ref]); // eslint-disable-line react-hooks/exhaustive-deps

  // BE06 holds word forms only
  useEffect(() => {
    if (!be06Tip) return;
    form.setFieldsValue({ unit: "word", case_sensitive: false });
    syncFromForm();
  }, [be06Tip]); // eslint-disable-line react-hooks/exhaustive-deps

  const savedStoplist = draft.savedStoplist ?? null;
  useEffect(() => {
    const id = form.getFieldValue("stoplist_id") as string | undefined;
    if (id && stoplists.data?.some((s) => s.id === id) && form.getFieldError("stoplist_id").length > 0) {
      form.setFields([{ name: "stoplist_id", errors: [] }]);
    }
  }, [stoplists.data, form]);
  const stoplistExists = {
    validator: (_: unknown, id?: string) => {
      const current = qc.getQueryData<StoplistSummary[]>(["stoplists", projectId]) ?? stoplists.data;
      return !id || !current || current.some((s) => s.id === id)
        ? Promise.resolve()
        : Promise.reject(
            new Error(
              savedStoplist && savedStoplist.id === id && savedStoplist.name
                ? `停用词表「${savedStoplist.name}」已删除，请另选词表`
                : "该停用词表已删除，请另选词表",
            ),
          );
    },
  };

  /** The span layer of a count that names none: said in the request, as the search page does. */
  const spanLayer = defaultLayer(layers.data ?? [], corpusId, "span");

  const submit = () => {
    const v = form.getFieldsValue(true) as Body;
    const text = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : undefined);
    const body: Body = { project_id: projectId, min_freq: v.min_freq ?? methodDefaults(method).min_freq };
    if (RANGE_METHODS.includes(method)) body.min_range = v.min_range ?? 1;
    if (caseOption) body.case_sensitive = !!v.case_sensitive;
    if (isSearch) body.search = requestSearch(v.search as SearchDraft, (scope ?? v.scope) as Scope, ranges, layers.data ?? []);
    if (stoplistOption && v.stoplist_id) body.stoplist_id = v.stoplist_id;
    const measures = { likelihood: v.likelihood ?? "ll4", threshold: v.threshold ?? "p05_bonf", effect: v.effect };

    if (method === "keywords") Object.assign(body, { target: scope ?? v.target, reference: v.reference, unit: v.unit ?? "word", ...measures, show_negative: !!v.show_negative });
    else if (!isSearch) body.scope = scope ?? v.scope;

    if (method === "frequency") {
      Object.assign(body, { unit: v.unit ?? "word", pos: labelUnit ? undefined : v.pos || undefined, dispersion: !!v.dispersion });
      if (v.dispersion) body.parts = v.parts ?? "document";
      if (unitLayer && v.layer_id) body.layers = { [unitLayer.kind]: v.layer_id };
      else if (unit === "span_label") body.layers = spanLayer ? { span: spanLayer.id } : undefined;
    }
    if (method === "ngrams")
      Object.assign(body, {
        n: v.n ?? 2,
        unit: v.unit ?? "word",
        pos_pattern: text(v.pos_pattern)
          ?.split(/\s+/)
          .map((x) => (x === "*" ? null : x)),
        contains: text(v.contains),
      });
    if (method === "collocations")
      Object.assign(body, {
        window_left: v.window_left ?? 5,
        window_right: v.window_right ?? 5,
        unit: v.unit ?? "word",
        pos: v.pos || undefined,
        ...measures,
      });
    const items = (v.items as string[] | undefined)?.map((x) => x.trim()).filter(Boolean) ?? [];
    if (method === "keywords" && items.length) Object.assign(body, { items, threshold: "all", min_freq: 1, min_range: 1, show_negative: false });
    if (method === "distribution") {
      delete body.min_freq;
      Object.assign(body, { by: v.by ?? "document", bins: v.by === "position" ? v.bins : undefined });
    }
    if (method === "breakdown") body.by = v.by ?? "word";
    if (method === "translations") Object.assign(body, { unit: v.unit ?? "word", measure: v.measure, target_language: v.target_language || undefined });
    onRun(body);
  };

  const queryError = queryErrorOf(error);
  const setSearch = (v: SearchDraft) => {
    fill("search", v);
    if (queryError) onErrorSeen();
  };
  const zeroWindow = method === "collocations" && (watchedWinL ?? 5) === 0 && (watchedWinR ?? 5) === 0;
  const zeroWindowRule = {
    validator: () =>
      Number(form.getFieldValue("window_left") ?? 5) === 0 && Number(form.getFieldValue("window_right") ?? 5) === 0
        ? Promise.reject(new Error("左右窗口不能都为 0"))
        : Promise.resolve(),
  };

  // 候选译法 queries are one word or two: one column, so its six fields fit one row
  const searchField = (placeholder: string, className?: string, title?: string) => (
    <Form.Item
      name="search"
      label={method === "collocations" ? "节点" : "查询式"}
      className={className}
      rules={[queryRule]}
      {...queryHelp(queryError, (query) => setSearch({ ...search, query }))}
    >
      <SearchInput projectId={projectId} range={scope as Scope | null} onRange={onScope} placeholder={placeholder} title={title} />
    </Form.Item>
  );
  const unfit = isSearch && search?.query ? cannotCount(method, { query: search.query, scope: search.scope ?? (scope as SearchScope) }) : null;
  const byField = by?.startsWith("meta:") ? by : null;
  const metaOptions = fieldOptions.map((o) => ({ value: `meta:${o.value}`, label: o.label }));
  // the field of an opened result, while the fields load or when the corpus no longer has it
  if (byField && !metaOptions.some((o) => o.value === byField)) metaOptions.unshift({ value: byField, label: fieldLabel(byField.slice(5)) });
  const likelihoodFields = (effects: readonly { value: string; label: string }[]) => (
    <>
      <Form.Item name="likelihood" label="似然公式">
        <Select options={LIKELIHOOD_OPTIONS} style={{ width: 124 }} />
      </Form.Item>
      <Form.Item name="threshold" label="显著性" className="wide">
        <OffTip tip={itemsTip}>
          <Select options={THRESHOLD_OPTIONS} style={{ width: 196 }} />
        </OffTip>
      </Form.Item>
      <Form.Item name="effect" label="效应量" className={method === "collocations" ? "eff" : undefined}>
        <Select options={[...effects]} style={{ width: 120 }} popupMatchSelectWidth={false} />
      </Form.Item>
    </>
  );

  const sides: KeywordSides = fold?.collapsed && shownSides ? shownSides : { target: effectiveRange, reference: ref };
  const missingTarget = method === "keywords" && !effectiveRange;
  const missingRef = method === "keywords" && !ref;
  const goneRef = !!ref && !isWordlistRef(ref) && method === "keywords" && corpora.isSuccess && subs.isSuccess && !refCorpus;
  const sameRef = method === "keywords" && !!effectiveRange && !!ref && !isWordlistRef(ref) && sameNormalizedScope(effectiveRange, ref);
  const counted = method === "keywords" ? [scopeCorpus, refCorpus] : [scopeCorpus];
  const notReady = useNotReady(counted, error, onErrorSeen);
  const blockedReason = notParallel
    ? "仅平行语料"
    : missingTarget
      ? "先在顶部选择目标范围"
      : missingRef
        ? "先选择参照"
        : goneRef
          ? "原参照已删除，请另选参照"
          : sameRef
            ? "参照与目标相同"
            : (notReady ?? unfit?.text);

  return (
    <>
      <ParamsCard
        form={form}
        onSubmit={submit}
        running={running}
        blocked={!!blockedReason}
        blockedReason={blockedReason}
        fold={fold}
        onValuesChange={(changed) => {
          if (Object.keys(changed).some((k) => k !== "scope" && k !== "target")) draft.editedOnVisit = true;
          if (queryError && queryError.field in changed) onErrorSeen();
          syncFromForm();
        }}
        conditions={
          isSearch && (
            <SearchTags
              projectId={projectId}
              value={search}
              onChange={setSearch}
              range={scope as Scope | null}
              opened={draft.openedOn === JSON.stringify(scope)}
              caseTag={method === "distribution"}
              warn={unfit?.key}
            />
          )
        }
        checks={
          CASE_METHODS.includes(method) ? (
            <>
              {method === "frequency" && (
                <Form.Item name="dispersion" valuePropName="checked" className="chk">
                  <Checkbox>离散度</Checkbox>
                </Form.Item>
              )}
              {method === "keywords" && (
                <Form.Item name="show_negative" valuePropName="checked" className="chk">
                  <OffTip tip={itemsTip}>
                    <Checkbox>显示负关键词</Checkbox>
                  </OffTip>
                </Form.Item>
              )}
              {caseOption && (
                <Form.Item name="case_sensitive" valuePropName="checked" className="chk">
                  <OffTip tip={be06Tip}>
                    <Checkbox>区分大小写</Checkbox>
                  </OffTip>
                </Form.Item>
              )}
              {isSearch && (
                <div className="chk">
                  <Checkbox checked={!!search?.case_sensitive} onChange={(e) => setSearch({ query: "", ...search, case_sensitive: e.target.checked })}>
                    区分大小写
                  </Checkbox>
                </div>
              )}
            </>
          ) : undefined
        }
      >
        {method === "keywords" ? (
          <>
            <Form.Item name="target" label="目标" rules={scopeRule("请选择目标")}>
              <ReadonlyScopeField scope={scope} corpora={allCorpora} subcorpora={allSubs} />
            </Form.Item>
            <Form.Item
              name="reference"
              label="参照"
              help={referenceNote}
              rules={[
                ...scopeRule("请选择参照"),
                {
                  validator: (_, v?: KeywordReference) =>
                    v && !isWordlistRef(v) && sameNormalizedScope(v, scope ?? form.getFieldValue("target"))
                      ? Promise.reject(new Error("参照与目标相同"))
                      : Promise.resolve(),
                },
              ]}
            >
              <KeywordRefSelect
                projectId={projectId}
                value={ref}
                onChange={(next) => {
                  fill("reference", next);
                  onReference(next);
                }}
                exclude={effectiveRange}
                width={220}
              />
            </Form.Item>
          </>
        ) : (
          <Form.Item name="scope" label="范围" rules={scopeRule()} validateStatus={notParallel ? "error" : undefined} help={notParallel ? "仅平行语料" : undefined}>
            <ScopeSelect projectId={projectId} value={form.getFieldValue("scope")} onChange={onScope} />
          </Form.Item>
        )}
        {(method === "collocations" || method === "distribution") && searchField(queryExample(scopeCorpus), "wide")}
        {method === "breakdown" && searchField("st*e、* * * waste", "span3", "对应 AntConc 的 Cluster 及带检索词的 Word / N-Gram")}
        {method === "translations" && searchField("翻译", "wide")}
        {method === "breakdown" && (
          <Form.Item name="by" label="分解方式">
            <Select
              style={{ width: 140 }}
              loading={fields.isFetching}
              options={[...BREAKDOWN_BY, ...(metaOptions.length ? [{ label: "元数据字段", options: metaOptions }] : [])]}
            />
          </Form.Item>
        )}
        {method === "collocations" && (
          // 窗口“左 [5] — 右 [5]” (frontend-design.md 4.16.6): one field, both inputs red when both are 0
          <Form.Item label="窗口" className="wide win-pair" validateStatus={zeroWindow ? "error" : undefined} help={zeroWindow ? "左右窗口不能都为 0" : undefined}>
            <span className="win-pair-row">
              <span>左</span>
              <Form.Item name="window_left" noStyle rules={[zeroWindowRule]} dependencies={["window_right"]}>
                <InputNumber min={0} max={10} precision={0} className="mono" aria-label="左窗口" status={zeroWindow ? "error" : undefined} />
              </Form.Item>
              <span>—</span>
              <span>右</span>
              <Form.Item name="window_right" noStyle>
                <InputNumber min={0} max={10} precision={0} className="mono" aria-label="右窗口" status={zeroWindow ? "error" : undefined} />
              </Form.Item>
            </span>
          </Form.Item>
        )}
        {method === "ngrams" && (
          <Form.Item name="n" label="n">
            <Select options={[2, 3, 4].map((n) => ({ value: n, label: String(n) }))} style={{ width: 72 }} />
          </Form.Item>
        )}
        {method !== "distribution" && method !== "breakdown" && (
          <Form.Item name="unit" label="单位">
            <OffTip tip={be06Tip}>
              <Select options={method === "frequency" ? FREQ_UNIT_OPTIONS : UNIT_OPTIONS} style={{ width: method === "frequency" ? 112 : 96 }} />
            </OffTip>
          </Form.Item>
        )}
        {unitLayer && (
          <Form.Item name="layer_id" label={unitLayer.label} className="wide">
            <Select allowClear style={{ width: 180 }} placeholder={(unit === "span_label" && spanLayer?.name) || unitLayer.placeholder} options={layerOptions.map((l) => ({ value: l.id, label: l.name }))} />
          </Form.Item>
        )}
        {(method === "collocations" || (method === "frequency" && !labelUnit)) && (
          <Form.Item name="pos" label={method === "collocations" ? "搭配词词性" : "词性"}>
            <Select allowClear placeholder="全部" options={POS_OPTIONS} style={{ width: 136 }} />
          </Form.Item>
        )}
        {method === "frequency" && dispersion && (
          <Form.Item name="parts" label="部分">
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
            <Form.Item
              name="pos_pattern"
              label="词性模式"
              className="wide"
              dependencies={["n"]}
              rules={[
                {
                  validator: (_, v?: string) => {
                    const slots = (v ?? "").trim().split(/\s+/).filter(Boolean).length;
                    const n = Number(form.getFieldValue("n") ?? 2);
                    return slots && slots !== n ? Promise.reject(new Error(`请填 ${n} 个词性，不限的位置写 *`)) : Promise.resolve();
                  },
                },
              ]}
            >
              <Input className="mono" placeholder="VERB NOUN" style={{ width: 160 }} />
            </Form.Item>
            <Form.Item name="contains" label="包含词" rules={[{ validator: (_, v?: string) => (v?.trim() && !isOneWord(v) ? Promise.reject(new Error("只能填一个词")) : Promise.resolve()) }]}>
              <Input className="mono" placeholder={wordExample(scopeCorpus)} style={{ width: 120 }} allowClear />
            </Form.Item>
          </>
        )}
        {method === "collocations" && likelihoodFields(COLLOCATION_EFFECT_OPTIONS)}
        {method === "keywords" && likelihoodFields(EFFECT_OPTIONS)}
        {method === "translations" && (
          <>
            <Form.Item name="measure" label="指标">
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
            <Form.Item name="by" label="按">
              <Select
                style={{ width: 150 }}
                loading={fields.isFetching}
                options={[...DISTRIBUTION_BY, ...(metaOptions.length ? [{ label: "元数据字段", options: metaOptions }] : [])]}
              />
            </Form.Item>
            {by === "position" && (
              <Form.Item name="bins" label="区间">
                <InputNumber min={2} max={50} className="mono" style={{ width: 80 }} />
              </Form.Item>
            )}
          </>
        )}
        {method !== "distribution" && (
          <Form.Item name="min_freq" label="最低频次">
            <OffTip tip={itemsTip}>
              <InputNumber min={1} className="mono" style={{ width: 96 }} />
            </OffTip>
          </Form.Item>
        )}
        {RANGE_METHODS.includes(method) && (
          <Form.Item name="min_range" label="最低文档数">
            <OffTip tip={itemsTip}>
              <InputNumber min={1} className="mono" style={{ width: 96 }} />
            </OffTip>
          </Form.Item>
        )}
        {stoplistOption && (
          <Form.Item name="stoplist_id" label="停用词表" className="wide" rules={[stoplistExists]}>
            <StoplistSelect projectId={projectId} editable={editable} saved={savedStoplist} title={method === "translations" ? "隐藏表中的译文词，其余各行的数不变" : undefined} />
          </Form.Item>
        )}
        {method === "keywords" && (
          <Form.Item
            name="items"
            label="指定词"
            className="wide"
            rules={[
              {
                validator: (_, v?: string[]) => {
                  if ((v?.length ?? 0) > 50) return Promise.reject(new Error("最多 50 个词"));
                  const bad = v?.find((x) => !isOneWord(x));
                  return bad ? Promise.reject(new Error(`「${bad}」不是一个词`)) : Promise.resolve();
                },
              },
            ]}
          >
            <Select
              mode="tags"
              open={false}
              suffixIcon={null}
              tokenSeparators={[" ", ",", "，", "、"]}
              placeholder="输入词后回车"
              style={{ minWidth: 180, maxWidth: 320 }}
              maxTagCount="responsive"
              aria-label="指定词"
            />
          </Form.Item>
        )}
      </ParamsCard>
      <IndexNotice corpora={counted} projectId={projectId} project={project.data} />
      {method === "keywords" && (
        <>
          <KeywordLanguageWarning {...sides} corpora={allCorpora} subcorpora={allSubs} wordlists={wordlists.data ?? []} />
          <ScriptWarning projectId={projectId} {...sides} />
        </>
      )}
      <IndexPendingNote corpus={counted.find((c) => c?.index_pending && corpusUsable(c))} />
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

/** A result saved before counting was unified: its method, range and time. Its numbers are not shown; 填入参数 puts
 * the parameters that still exist into the card. */
function OutdatedResult({ stat, gone, onRefill }: { stat: StatResult; gone: string | null; onRefill: () => void }) {
  return (
    <div className="card">
      <div className="card-head res-head">
        <h2>{methodLabels[stat.method]}</h2>
      </div>
      <div className="res-meta-row">
        <div className="res-meta">
          {resultScopeName(stat)} · <span title={`计算于 ${fmtTime(stat.created_at)}`}>{fmtShortTime(stat.created_at)}</span>
          {gone && <span className="tag t-warn">{gone}</span>}
        </div>
      </div>
      <div className="card-pad">
        <OutdatedNote>
          <DemoGuard action="statsCompute">
            <button className="btn xs" type="button" onClick={onRefill}>
              填入参数
            </button>
          </DemoGuard>
        </OutdatedNote>
      </div>
    </div>
  );
}

const UNIT_NAMES: Record<string, string> = { lemma: "词元", pos: "词性", deprel: "依存关系", span_label: "片段标签", relation_label: "关系标签" };

function ResultView({
  stat,
  projectId,
  chartRef,
  onChartStateChange,
  onRerun,
  onRelaxThreshold,
  otherRange,
}: {
  stat: StatResult;
  projectId: string;
  chartRef: React.Ref<EChartHandle>;
  onChartStateChange?: (offReason: string | null) => void;
  onRerun?: () => void;
  onRelaxThreshold?: (s: StatResult) => void;
  /** The result's range is not the project's current range (null name: none chosen); 切换到此范围 switches to it, unless
   *  it is gone. */
  otherRange?: { current: string | null; gone: string | null; onSwitch: () => void } | null;
}) {
  const [view, setView] = useState<"network" | "bar">("network");
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [appendix, setAppendix] = useState(false);
  const [page, setPage] = useState(1);
  const [showHidden, setShowHidden] = useState(false);
  const exporter = useExportJob(projectId);
  const corpora = useCorpora(projectId);
  const allLayers = useLayers(projectId);
  const conditions = useStatConditions(projectId, [stat])(stat);
  const inPages = PAGED_METHODS.includes(stat.method);
  const p = stat.params as Body;
  const stoplist = p.stoplist as StoplistSnapshot | null | undefined;
  const stoplists = useStoplists(projectId, !!stoplist);
  const stoplistDeleted = !!stoplist && !!stoplists.data && !stoplists.data.some((s) => s.id === stoplist.id);

  const isDefaultSlice = !inPages || (page === 1 && !showHidden);
  const paged = useStatPage(stat.id, page, showHidden, inPages);
  const search = statSearch(stat);
  const byDocument = stat.method === "distribution" && p.by === "document";
  const whole = useAllRows(stat);
  // a query without hits has no parts to list
  const noHits = (stat.method === "breakdown" || stat.method === "distribution") && stat.totals?.hits === 0;
  const tableStat = noHits ? { ...stat, rows: [], row_count: 0 } : isDefaultSlice ? (whole.data ?? stat) : (paged.data ?? stat);
  const sliceLoading = isDefaultSlice ? !whole.data && !whole.error : paged.isPending;
  const sliceError = isDefaultSlice ? whole.error : paged.error;
  const paging = isDefaultSlice ? stat.paging : paged.data?.paging;
  // an n-gram list runs from the most frequent down: the bars of every page are drawn against its first row
  const firstHidden = useStatPage(stat.id, 1, true, stat.method === "ngrams" && showHidden);
  const topFreq = num((showHidden ? firstHidden.data : stat)?.rows[0]?.values.freq);

  const corpus = corpora.data?.items.find((c) => c.id === stat.scope.corpus_id);
  const measure = stat.method === "translations" ? String(p.measure ?? "dice") : undefined;
  const runExport = (format: "csv" | "xlsx") => exporter.start({ url: `/stats/${stat.id}/export`, body: { format }, label: format.toUpperCase() });

  const t = stat.totals;
  const n = (v: number) => <span className="num">{fmt(v)}</span>;
  /** The total of a range, as every number per million words is based on it. */
  const words = (v: number | null | undefined) => <>{n(v ?? 0)} 词（不含标点和数字）</>;
  const oldIndex = !!corpus && corpus.index_version != null && stat.index_version != null && String(corpus.index_version) !== String(stat.index_version);
  const hasItems = stat.method === "keywords" && Array.isArray(p.items) && p.items.length > 0;
  const th = String(t.threshold ?? p.threshold ?? "p05_bonf");

  /** A query between the words about it, cut short where it does not fit: 节点「energy」51 次. */
  const quoted = (before: string, query: unknown, after: React.ReactNode) => (
    <span className="meta-q">
      {before && <span>{before}</span>}
      <ClipText>「{String(query ?? "")}」</ClipText>
      <span>{after}</span>
    </span>
  );
  const parts: React.ReactNode[] = [];
  const pushIndexAge = () => {
    if (!oldIndex && corpus?.meta?.indexed_at) {
      parts.push(<span title={`索引更新于 ${fmtTime(corpus.meta.indexed_at)}`}>索引更新 {shortAge(corpus.meta.indexed_at)}</span>);
    }
  };
  /** Likelihood, the threshold with its candidates and critical value, and the effect size. */
  const pushMeasures = (candidate: string) => {
    parts.push(likelihoodLabel(t.likelihood ?? p.likelihood));
    const critical = t.critical != null && (
      <>
        LL ≥ <span className="num">{fmtFixed(t.critical, 3)}</span>
      </>
    );
    const found = (
      <>
        {n(t.m ?? 0)} 个{candidate}
      </>
    );
    if (hasItems) parts.push(<>指定 {n((p.items as unknown[]).length)} 词</>);
    else if (th === "all") parts.push(<>全部显示（{found}）</>);
    else if (th.endsWith("_bonf"))
      parts.push(
        <>
          {thresholdShortLabel(th)}（{found}
          {critical && <>，{critical}</>}）
        </>,
      );
    else
      parts.push(
        <>
          {thresholdShortLabel(th)}
          {critical && <>（{critical}）</>}
        </>,
      );
    parts.push(effectLabel(statEffect(stat)));
  };
  if (stat.method === "keywords") {
    const refInfo = (p.reference as { name?: string; wordlist?: string } | undefined) ?? {};
    parts.push(
      <>
        目标 {resultScopeName(stat)} {n(t.target_docs ?? 0)} 篇 {words(t.target_tokens)}
      </>,
    );
    parts.push(
      <>
        参照 {refInfo.name ?? "参照"} {n(t.ref_docs ?? 0)} 篇 {refInfo.wordlist ? <>{n(t.ref_tokens ?? 0)} 词（沿用 AntConc 计数，含标点）</> : words(t.ref_tokens)}
      </>,
    );
    pushMeasures("候选");
    if (p.sort) parts.push(KEYWORD_ORDER[String(p.sort)]);
  } else {
    parts.push(<ClipText>{resultScopeName(stat)}</ClipText>);
    if (t.tokens != null) parts.push(words(t.tokens));
  }
  if (stat.method === "frequency") {
    const name = UNIT_NAMES[String(p.unit)];
    parts.push(
      <>
        {n(t.types ?? 0)} {name ? `种${name}` : "词种"}
      </>,
    );
    if (!name)
      parts.push(
        <>
          TTR <span className="num">{fmtPct(t.ttr)}</span>
        </>,
      );
    if (t.docs != null) parts.push(<>{n(t.docs)} 篇</>);
    if (t.parts != null) parts.push(<>{n(t.parts)} 部分（{partsLabel(String(p.parts ?? "document"))}）</>);
    pushIndexAge();
  } else if (stat.method === "ngrams") {
    parts.push(
      <>
        <span className="num">{Number(p.n ?? 2)}</span>-gram {n(t.ngram_tokens ?? 0)} 个
      </>,
    );
    parts.push(<>种数 {n(t.types ?? 0)}</>);
    const plain = (p.unit ?? "word") === "word" && !(Array.isArray(p.pos_pattern) && p.pos_pattern.length);
    parts.push(plain ? "文档内跨句、跨标点" : "不跨句、不跨标点");
    if (typeof p.contains === "string" && p.contains) parts.push(`含“${p.contains}”`);
  } else if (stat.method === "collocations") {
    parts.push(quoted("节点", search?.query, <>{n(t.node_hits ?? 0)} 次</>));
    parts.push(
      <>
        窗口：左 {n(Number(t.window_left ?? p.window_left ?? 5))} — 右 {n(Number(t.window_right ?? p.window_right ?? 5))}，文档内跨句、跨标点
      </>,
    );
    pushMeasures("搭配词");
  } else if (stat.method === "breakdown") {
    parts.push(quoted("", search?.query, breakdownByText(String(p.by ?? "word"))));
    parts.push(<>命中 {n(t.hits ?? 0)} 次</>);
    const side = NEIGHBOUR[String(p.by)];
    parts.push(
      <>
        计入 {n(t.counted ?? t.hits ?? 0)} 次{side ? `（没有${side}的不计）` : ""}
      </>,
    );
    parts.push(<>{n(t.rows_total ?? stat.row_count)} 种</>);
  } else if (stat.method === "distribution") {
    parts.push(<>命中 {n(t.hits ?? 0)}</>);
    if (byDocument)
      parts.push(
        <>
          {n(t.documents_hit ?? 0)} 篇有命中（共 {n(t.documents ?? 0)} 篇）
        </>,
      );
    pushIndexAge();
  } else {
    // Parallel corpora: sentence pairs, not documents (a parallel corpus has one document per language side)
    const parallel = !!corpus?.parallel;
    if (parallel && !stat.scope.subcorpus_id && corpus?.stats.pairs != null) parts.push(<>{n(corpus.stats.pairs)} 句对</>);
    parts.push(...p10Meta(stat, parallel));
    if (stat.method === "translations") {
      if (t.target_language) parts.push(`译文 ${t.target_language}`);
      if (t.hit_sentences != null) parts.push(<>命中句 {n(t.hit_sentences)}</>);
      if (t.aligned_sentences != null) parts.push(<>有对齐 {n(t.aligned_sentences)}</>);
      if (t.unaligned) parts.push(<>无对齐 {n(t.unaligned)}</>);
    }
    pushIndexAge();
  }
  const dependencies = p.dependencies as { source?: string; name?: string } | undefined;
  // the window of 搭配 crosses sentences whatever its search does
  const of = stat.method === "collocations" ? "检索：" : "";
  conditions.forEach((text, i) => parts.push(<ClipText>{i === 0 ? of + text : text}</ClipText>));
  parts.push(...frequencyLayers(stat, allLayers.data));
  if (dependencies) parts.push(`依存来源 ${dependencies.source === "layer" ? `标注层「${dependencies.name ?? ""}」` : "语料自带标注"}`);
  if (p.case_sensitive === true) parts.push("区分大小写");
  // the time goes with the fact before it, so it is never alone on a line
  parts.push(
    <>
      {parts.pop()} · <span title={`计算于 ${fmtTime(stat.created_at)}`}>{shortAge(stat.created_at, true)}</span>
    </>,
  );

  // Stoplist hidden summary & switch (frontend-design.md 4.16.4)
  if (stoplist) {
    const hiddenCount = t.hidden ?? 0;
    parts.push(
      <span className="row" style={{ display: "inline-flex", gap: 8 }}>
        <span>
          停用词表「{stoplist.name}」{stoplistDeleted ? "（已删除）" : ""}隐藏 {n(hiddenCount)} 项，{stat.method === "translations" ? "其余各行的数" : "总词数"}不变
        </span>
        {hiddenCount > 0 && (
          <span
            className="meta-switch"
            onClick={() => {
              setShowHidden((v) => !v);
              setPage(1);
              setPickedKey(null);
            }}
          >
            <button type="button" role="switch" className="switch" aria-checked={showHidden} aria-label="显示已隐藏项" />
            <span>显示已隐藏项</span>
          </span>
        )}
      </span>,
    );
  }

  if ((t.excluded ?? 0) > 0) parts.push(<>{n(t.excluded!)} 行无法计算，未列出</>);
  if (t.truncated) {
    parts.push(
      <>
        已保存前 <span className="num">200,000</span> 行（共 {n(t.rows_total ?? stat.row_count)} 行）
      </>,
    );
  }
  if (stat.method !== "text_metrics" && Array.isArray(t.notes) && t.notes.length > 0) {
    for (const note of t.notes) parts.push(note);
  }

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

  const keptRows = t.truncated ? Math.min(200_000, t.rows_total ?? stat.row_count) : (t.rows_total ?? stat.row_count);
  const expectedSliceTotal = paging?.total ?? (showHidden ? keptRows : (stat.paging?.total ?? t.rows_visible ?? stat.row_count));
  const slicePageSize = paging?.page_size ?? stat.paging?.page_size ?? STAT_PAGE_SIZE;
  const shownTotal = showHidden ? (paging?.total ?? keptRows) : (t.rows_visible ?? stat.row_count);
  const isNegativeKw = stat.method === "keywords" && !!(t.negative || p.show_negative === true);

  // head: one row (method, rows count, 方法说明, 导出 ▾), then the meta line and, for a result of another range, its
  // own line with 切换到此范围
  const head = (
    <>
      <div className="card-head res-head">
        <h2>{stat.method === "ngrams" ? `${(p as { n?: number }).n ?? ""}-gram` : methodLabels[stat.method]}</h2>
        {isNegativeKw && <span className="tag t-line">负关键词</span>}
        <span className="res-count">
          <span className="num">
            {inPages ? (
              fmt(shownTotal)
            ) : (
              <>
                {fmt(tableStat.rows.length)}
                {tableStat.row_count > tableStat.rows.length ? ` / ${fmt(tableStat.row_count)}` : ""}
              </>
            )}
          </span>{" "}
          项
        </span>
        {oldIndex && (
          <span className="tag t-warn" title="结果按旧版索引计算">
            基于旧版索引
          </span>
        )}
        {/* 重算: the result's own parameters and range, whatever the current range */}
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
      {otherRange && (
        <div className="res-meta-row res-range">
          <span className="tag t-warn">{otherRange.gone ?? (otherRange.current ? `与当前范围「${otherRange.current}」不同` : "未选当前范围")}</span>
          {!otherRange.gone && (
            <button className="btn xs ghost" type="button" onClick={otherRange.onSwitch}>
              切换到此范围
            </button>
          )}
        </div>
      )}
      {stat.method === "translations" && tableStat.rows.length > 0 && <p className="res-caveat">{TRANSLATIONS_NOTE}</p>}
      {notes.length > 0 && (
        <div className="res-note" role="note">
          <Icon name="info" size={14} />
          <span>{notes.join("；")}</span>
        </div>
      )}
    </>
  );

  // Empty table state (stoplist hid all rows, empty words in scope, strict threshold, or general empty)
  const rowsTotal = t.rows_total ?? stat.row_count;
  const allHiddenByStop = !!stoplist && (t.rows_total ?? 0) > 0 && (t.rows_visible ?? 0) === 0 && !showHidden;
  const neighbour = stat.method === "breakdown" ? NEIGHBOUR[String(p.by)] : undefined;

  let emptyNode: React.ReactNode = null;
  if (tableStat.rows.length === 0) {
    if (allHiddenByStop) {
      emptyNode = (
        <Empty icon="filter" text={`全部 ${fmt(t.rows_total!)} 项都在停用词表「${stoplist!.name}」中，已隐藏`}>
          <button
            className="btn s"
            type="button"
            onClick={() => {
              setShowHidden(true);
              setPage(1);
            }}
          >
            显示已隐藏项
          </button>
        </Empty>
      );
    } else if ((stat.method === "frequency" || stat.method === "ngrams") && (t.tokens ?? 0) === 0) {
      emptyNode = <Empty icon="barchart" text="范围内没有可计数的词" />;
    } else if (stat.method === "collocations" && (t.node_hits ?? 0) === 0) {
      emptyNode = <Empty icon="barchart" text={`范围内没有「${search?.query ?? ""}」`} />;
    } else if (stat.method === "collocations") {
      emptyNode = <Empty icon="barchart" text={`在当前门槛与窗口（左 ${t.window_left ?? p.window_left ?? 5} — 右 ${t.window_right ?? p.window_right ?? 5}）下没有搭配词`} />;
    } else if (noHits) {
      emptyNode = <Empty icon="barchart" text={`范围内没有「${search?.query ?? ""}」`} />;
    } else if (neighbour && rowsTotal === 0 && Number(p.min_freq ?? 1) <= 1 && Number(p.min_range ?? 1) <= 1) {
      // the engine applies the thresholds before counting: only those of 1 leave the missing neighbour as the reason
      emptyNode = <Empty icon="barchart" text={`${fmt(t.hits!)} 次命中都没有${neighbour}`} />;
    } else if (stat.method === "breakdown") {
      emptyNode = <Empty icon="barchart" text="当前门槛下没有结果" />;
    } else if (stat.method === "keywords" && rowsTotal === 0 && th !== "all") {
      const critText = t.critical != null ? `（LL ≥ ${fmtFixed(t.critical, 3)}）` : "";
      emptyNode = (
        <Empty icon="barchart" text={`在 ${thresholdShortLabel(th)}${critText}下没有关键词`}>
          {th !== "p05" && onRelaxThreshold && (
            <DemoGuard action="statsCompute">
              <button className="btn s" type="button" onClick={() => onRelaxThreshold(stat)}>
                改为 p &lt; 0.05（不校正）
              </button>
            </DemoGuard>
          )}
        </Empty>
      );
    } else if (inPages && stat.method !== "translations") {
      emptyNode = <Empty icon="barchart" text={`当前条件下无结果（共 ${fmt(t.tokens ?? t.target_tokens ?? 0)} 词）`} />;
    } else {
      emptyNode = <Empty icon="barchart" text={`当前参数下无结果${(p as { min_freq?: number }).min_freq ? `（最低频次 ${(p as { min_freq?: number }).min_freq}）` : ""}`} />;
    }
  }

  const highlightCol = stat.method === "keywords" || stat.method === "collocations" ? "likelihood" : measure;

  const pagerNode =
    inPages && expectedSliceTotal > slicePageSize ? (
      <div className="res-pager">
        <Pagination
          size="small"
          current={paging?.page ?? page}
          pageSize={slicePageSize}
          total={expectedSliceTotal}
          showSizeChanger={false}
          onChange={(next) => {
            setPage(next);
            setPickedKey(null);
          }}
        />
      </div>
    ) : null;

  const table = (
    <div className={`card ${stat.method === "ngrams" ? "res-ngram" : ""}`} key="table">
      {head}
      {sliceError ? (
        <>
          <div className="card-pad">
            <ErrorAlert error={sliceError}>
              <button className="btn xs" type="button" disabled={paged.isFetching} onClick={() => void paged.refetch()}>
                重试
              </button>
            </ErrorAlert>
          </div>
          {pagerNode}
        </>
      ) : sliceLoading ? (
        <>
          <Skeleton rows={6} />
          {pagerNode}
        </>
      ) : tableStat.rows.length === 0 ? (
        emptyNode
      ) : byDocument ? (
        <DocumentTable stat={tableStat} projectId={projectId} />
      ) : (
        <>
          <div className="stat-scroll">
            <StatTable
              stat={tableStat}
              projectId={projectId}
              highlight={highlightCol}
              selectedKey={pickedKey}
              cellBar={stat.method === "ngrams" ? "freq" : undefined}
              cellBarMax={topFreq ?? undefined}
            />
          </div>
          {pagerNode}
        </>
      )}
    </div>
  );
  // keywords and collocations chart the table page on screen; the 前 10 charts stay on the first page, without the
  // hidden words
  const pageChart = stat.method === "keywords" || stat.method === "collocations";
  const chartStat = pageChart || (page === 1 && !showHidden) ? tableStat : stat;
  const noPositiveNetwork =
    stat.method === "collocations" && view === "network" && chartStat.rows.length > 0 && !chartStat.rows.some((r) => (num(r.values.effect) ?? 0) > 0);
  const hideChartCard =
    stat.method === "ngrams"
      ? "n-gram 结果没有图表"
      : stat.method === "word_sketch" || stat.method === "sketch_diff"
        ? "按栏显示，没有图表"
        : byDocument
          ? NO_DOCUMENT_CHART
          : isP10(stat.method)
            ? stat.rows.length === 0
              ? "没有结果，无图表"
              : null
            : sliceError
              ? "当前页读取失败，无图表"
              : pageChart && sliceLoading
                ? "计算中"
                : tableStat.rows.length === 0 || chartStat.rows.length === 0
                  ? "没有结果，无图表"
                  : null;
  const localChartOff: string | null = hideChartCard ?? (noPositiveNetwork ? "没有正关联的搭配词" : null);

  useEffect(() => {
    onChartStateChange?.(localChartOff);
    return () => onChartStateChange?.(null);
  }, [localChartOff, onChartStateChange]);

  if (isP10(stat.method)) return <P10Result stat={stat} projectId={projectId} head={head} table={table} chartRef={chartRef} />;
  if (hideChartCard) return table;

  const effectTitle = effectLabel(statEffect(stat));
  const chartTitle =
    stat.method === "frequency"
      ? `前 10 · ${stat.columns.some((c) => c.key === "per_million") ? "每百万词" : "频次"}`
      : stat.method === "collocations"
        ? `搭配强度 · ${effectTitle}${view === "bar" ? " · 共现" : ""}`
        : stat.method === "keywords"
          ? `${effectTitle} × LL`
          : stat.method === "breakdown"
            ? "前 10 · 命中数 · 占比"
            : stat.method === "translations"
              ? `前 10 · ${MEASURE_LABELS[measure ?? "dice"] ?? measure} · 共现句数`
              : distTitle(stat);
  const chart = (
    <div className={`card card-pad col gap-16 chart-card ${stat.method === "keywords" ? "chart-xy" : ""}`} key="chart">
      <div className="row between" style={{ gap: 12 }}>
        <div className="row" style={{ gap: 10, minWidth: 0, flexWrap: "wrap" }}>
          <h2>{chartTitle}</h2>
          {stat.method === "collocations" && view === "network" && !noPositiveNetwork && (
            <span className="small muted">距离 · 线宽 · 圆点大小 = {effectTitle}</span>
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
      {noPositiveNetwork ? (
        <Empty icon={methodIcon("collocations")} text="没有正关联的搭配词" />
      ) : (
        <StatChart ref={chartRef} stat={chartStat} measure={measure} view={view} onPick={setPickedKey} />
      )}
    </div>
  );
  return <div className={`res ${WIDE_METHODS.includes(stat.method) ? "res-wide" : ""}`}>{[table, chart]}</div>;
}

const NO_DOCUMENT_CHART = "每篇文档的分布没有图表";
const TEST_LABELS: Record<string, string> = { groups: "两组比较", spearman: "秩相关 Spearman" };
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
function optText(options: readonly { value: unknown; label: string }[], v: unknown): string {
  return options.find((o) => o.value === v)?.label ?? String(v ?? "");
}
const posText = (v: unknown) => optText(POS_OPTIONS, v);
const fieldText = (v: unknown) => fieldLabel(String(v ?? ""));
/** 按文档位置, 按 年份. */
const distByText = (by: unknown) => (String(by).startsWith("meta:") ? `按 ${distributionBy(by)}` : `按${distributionBy(by)}`);

/** 分解 by a neighbour of the hit: hits without one do not count. */
const NEIGHBOUR: Record<string, string> = { left1: "左一词", right1: "右一词" };

/** 按词形, 按 年份, 左一词. */
function breakdownByText(by: string): string {
  if (by.startsWith("meta:")) return `按 ${fieldText(by.slice(5))}`;
  return optText(BREAKDOWN_BY, by);
}

function partsLabel(parts: string): string {
  if (parts === "segments") return "等分 10 段";
  if (parts.startsWith("field:")) return `按 ${fieldText(parts.slice(6))}`;
  return "文档";
}

function distTitle(stat: StatResult): string {
  const by = distByText((stat.params as Body).by);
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

function SavedResults({
  open,
  onClose,
  projectId,
  onOpen,
  onDeleted,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  onOpen: (s: StatResult) => void;
  onDeleted: (deletedId: string) => void;
}) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const isDemo = useIsDemo();
  const project = useProject();
  const me = useMe();
  const list = useStatsList(projectId, open);
  const del = useMutation({
    mutationFn: (id: string) => api.del(`/stats/${id}`),
    onSuccess: (_, deletedId) => {
      qc.setQueryData<Page<StatResult>>(["stats-list", projectId], (old) =>
        old ? { ...old, items: old.items.filter((x) => x.id !== deletedId), total: Math.max(0, old.total - 1) } : old,
      );
      qc.removeQueries({ queryKey: ["stat", deletedId] });
      onDeleted(deletedId);
      void qc.invalidateQueries({ queryKey: ["stats-list", projectId] });
    },
    onError: (e) => message.error(errorText(e)),
  });
  const conditions = useStatConditions(projectId, open ? (list.data?.items ?? []).filter((s) => !s.outdated) : []);
  const canDeleteResult = (s: StatResult) =>
    !isDemo && (canEdit(project.data) || (!!me.data?.id && s.created_by === me.data.id));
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
          <div
            key={s.id}
            className="list-item"
            role="button"
            tabIndex={0}
            onClick={() => onOpen(s)}
            onKeyDown={(e) => e.target === e.currentTarget && e.key === "Enter" && onOpen(s)}
          >
            <span className="tag t-info saved-tag">
              <Icon name={methodIcon(s.method)} size={12} />
              {methodLabels[s.method]}
            </span>
            <div className="grow col" style={{ gap: 2, minWidth: 0 }}>
              <span className="li-title ellipsis">{summary(s, s.outdated ? [] : conditions(s)) || paramLine(s)}</span>
              <span className="saved-meta small muted tnum">
                <ClipText>{s.outdated ? scopeNames(s) : `${scopeNames(s)} · ${fmt(s.row_count)} 项`}</ClipText>
                {s.outdated && (
                  <Tip title={OUTDATED_TEXT}>
                    <span className="tag t-gray saved-old">旧版本</span>
                  </Tip>
                )}
                <span className="saved-time">{fmtShortTime(s.created_at)}</span>
              </span>
            </div>
            {canDeleteResult(s) && (
              <span
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <Popconfirm
                  title="删除这条结果？"
                  okText="删除"
                  okButtonProps={{ danger: true }}
                  cancelText="取消"
                  onConfirm={(e) => {
                    e?.stopPropagation();
                    del.mutate(s.id);
                  }}
                  onCancel={(e) => e?.stopPropagation()}
                >
                  <button className="btn ghost icon danger" type="button" aria-label="删除" onClick={(e) => e.stopPropagation()}>
                    <Icon name="trash" size={14} />
                  </button>
                </Popconfirm>
              </span>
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
function summary(s: StatResult, conditions: string[] = []): string {
  const p = s.params as Record<string, unknown>;
  const query = plainQuery(String(statSearch(s)?.query ?? p.query ?? p.node ?? ""));
  const stoplistName = (p.stoplist as StoplistSnapshot | null | undefined)?.name;
  const stop = stoplistName && `停用词表「${stoplistName}」`;
  const unit = optText(FREQ_UNIT_OPTIONS, p.unit);
  const pos = p.pos ? posText(p.pos) : "";
  const hasItems = Array.isArray(p.items) && p.items.length > 0;
  const measures = [
    p.likelihood != null && likelihoodLabel(p.likelihood),
    hasItems ? `指定 ${(p.items as unknown[]).length} 词` : p.threshold != null && thresholdShortLabel(p.threshold),
    p.effect != null && effectLabel(p.effect),
  ];
  if (s.method === "keywords") return joinParts(unit, ...measures, p.show_negative === true && "负关键词", stop);
  if (s.method === "ngrams")
    return joinParts(
      p.n != null && p.n !== "" && `${p.n}-gram`,
      unit,
      Array.isArray(p.pos_pattern) && p.pos_pattern.map((x) => x ?? "*").join(" "),
      Boolean(p.contains) && `含 ${p.contains}`,
      stop,
    );
  if (s.method === "collocations")
    return joinParts(query, `左 ${p.window_left ?? p.window ?? 5} — 右 ${p.window_right ?? p.window ?? 5}`, unit, pos, ...measures, ...conditions, stop);
  if (s.method === "breakdown") return joinParts(query, Boolean(p.by) && breakdownByText(String(p.by)), ...conditions);
  if (s.method === "distribution") return joinParts(query, Boolean(p.by) && distByText(p.by), ...conditions);
  if (s.method === "translations") return joinParts(query, unit, optText(TRANSLATION_MEASURES, p.measure), ...conditions, stop);
  if (s.method === "text_metrics") return p.group_by ? `按 ${fieldText(p.group_by)}` : p.sttr_window != null && p.sttr_window !== "" ? `STTR 窗口 ${p.sttr_window} 词` : "";
  if (s.method === "vocab_profile") return p.by ? `按${VOCAB_BY[String(p.by)] ?? ` ${fieldText(p.by)}`}` : "";
  if (s.method === "compare")
    return joinParts([...new Set((p.items as Body[] | undefined)?.map(itemText))].join(" / "), Boolean(p.by) && `按 ${fieldText(p.by)}`, ...conditions);
  if (s.method === "word_sketch") return joinParts(String(p.lemma ?? ""), pos);
  if (s.method === "sketch_diff") return joinParts(p.lemma_a || p.lemma_b ? `${p.lemma_a ?? ""} 对 ${p.lemma_b ?? ""}` : "", pos);
  return joinParts(unit, pos, stop);
}

/** The folded parameter card's line: range, the method's own parameters, annotation layers, cut-offs and options. */
export function paramLine(s: StatResult, conditions?: string[], layers?: Layer[]): string {
  const p = s.params as Body;
  const refName = s.method === "keywords" ? (p.reference as { name?: string } | undefined)?.name : undefined;
  const hasItems = Array.isArray(p.items) && s.method === "keywords" && p.items.length > 0;
  return joinParts(
    refName ? `${s.scope.name} 对 ${refName}` : scopeNames(s),
    summary(s, conditions),
    ...frequencyLayers(s, layers),
    s.method === "frequency" && p.dispersion === true && `离散度 · 部分 ${partsLabel(String(p.parts ?? "document"))}`,
    // only the cut-offs the method's form offers (the server stores defaults for the others)
    !hasItems && CUTOFF_METHODS.includes(s.method) && typeof p.min_freq === "number" && `最低频次 ${p.min_freq}`,
    !hasItems && RANGE_METHODS.includes(s.method) && typeof p.min_range === "number" && `最低文档数 ${p.min_range}`,
    (s.method === "word_sketch" || s.method === "sketch_diff") && typeof p.top === "number" && `每栏 ${p.top}`,
    p.case_sensitive === true && "区分大小写",
  );
}

/** Names the conditions of results' searches; those of 对比 in one text an item, with its name. */
function useStatConditions(projectId: string, stats: StatResult[]): (s: StatResult) => string[] {
  const of = (s: StatResult): { label?: string; definition?: SearchDefinition }[] =>
    s.method === "compare"
      ? ((s.params as Body).items as { label: string; search?: StatSearch }[]).map((it, i) => ({ label: itemText(it, i), definition: it.search?.definition }))
      : [{ definition: statSearch(s) }];
  const conditions = useConditions(projectId, stats.flatMap(of).map((x) => x.definition));
  return (s) =>
    of(s).flatMap(({ label, definition }) => {
      const texts = definition ? conditions(definition) : [];
      return label && texts.length ? [`${label}：${texts.join(" · ")}`] : texts;
    });
}

/** Why the chart export buttons are off; null when a chart is shown. */
function chartOffReason(stat: StatResult | undefined): string | null {
  if (!stat) return "先计算出结果";
  if (stat.outdated) return OUTDATED_TEXT;
  if (stat.method === "ngrams") return "n-gram 结果没有图表";
  if (stat.method === "word_sketch" || stat.method === "sketch_diff") return "按栏显示，没有图表";
  if (stat.method === "distribution" && (stat.params as Body).by === "document") return NO_DOCUMENT_CHART;
  if (!stat.rows.some((r) => !r.hidden) && (stat.totals?.rows_visible ?? 0) === 0) return "没有结果，无图表";
  return null;
}

export default function Stats() {
  const projectId = useProjectId();
  const qc = useQueryClient();
  useStatsPageQuiet(projectId);
  const shell = useShell();
  const { message } = App.useApp();
  const allLayers = useLayers(projectId);
  const alignLayers = (allLayers.data ?? []).filter((l) => l.kind === "alignment" && l.status === "ready");
  const stoplists = useStoplists(projectId);
  const [pageState, setPageState] = useProjectStatsState(projectId);
  const tab = pageState.tab;
  const setTab = (m: StatMethod) => setPageState((p) => (p.tab === m ? p : { ...p, tab: m }));

  const createDraft = (m: StatMethod): MethodDraft => ({
    values: cloneFormValues(isP10(m) ? p10Defaults(m) : methodDefaults(m)),
    editedOnVisit: false,
    savedStoplist: null,
    savedVocabList: null,
    rev: 0,
  });

  const writeResultIntoDraft = (d: MethodDraft, s: StatResult, nextScope: SearchScope | null | undefined, overrides?: Body) => {
    const params = s.params as { vocab_list?: MethodDraft["savedVocabList"]; stoplist?: StoplistSnapshot } | undefined;
    const full: Body = isP10(s.method) ? { ...p10Defaults(s.method), ...p10Values(s), ...overrides } : { ...methodDefaults(s.method), ...formValues(s), ...overrides };
    if (nextScope && s.method !== "compare") full[s.method === "keywords" ? "target" : "scope"] = nextScope;
    d.values = cloneFormValues(full);
    d.savedStoplist = params?.stoplist ?? null;
    d.savedVocabList = params?.vocab_list ?? null;
    d.editedOnVisit = true;
    d.askRange = null;
    d.openedOn = JSON.stringify(nextScope ?? null);
    d.rev += 1;
  };

  const view = useMethodView(projectId, tab, createDraft);

  // The parameter card computes on the project range; an opened result's own range (and filter) is only shown.
  const projectScope: SearchScope | null = shell.scope;
  const rangeNow = JSON.stringify([shell.scope, shell.scopePicks ?? 0]);
  const askRange = view.draft.askRange === rangeNow;
  const cardScope = askRange ? null : projectScope;
  const pickRange = (s: Scope) => {
    updateMethodView(qc, projectId, tab, createDraft, (prev) => {
      prev.draft.askRange = null;
      return { ...prev };
    });
    shell.setScope(s);
  };

  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const allCorpora = corpora.data?.items ?? [];
  const allSubs = subs.data?.items ?? [];
  /** Why a stored range cannot be chosen any more; null also while the lists load. */
  const goneText = (s: SearchScope | undefined): string | null => {
    const base = baseScope(s);
    if (!base || !corpora.isSuccess || !subs.isSuccess || describeScope(base, allCorpora, allSubs).corpus) return null;
    return "subcorpus_id" in base ? "原子库已删除" : "原语料已删除";
  };
  /** The same for a result: a comparison has a range per item. */
  const resultGone = (s: StatResult): string | null => {
    const items = s.method === "compare" ? (s.params as Body).items : undefined;
    const ranges = Array.isArray(items) ? (items as { search?: StatSearch; scope?: unknown }[]).map((it) => it.search?.definition.scope ?? toScope(it.scope)) : [resultSearchScope(s)];
    return ranges.map(goneText).find(Boolean) ?? null;
  };
  // 译法 only on a parallel corpus: the tab is off while the shared range is a known non-parallel one.
  const scopeCorpus = describeScope(projectScope, allCorpora, allSubs).corpus;
  const noParallel = !!scopeCorpus && !scopeCorpus.parallel;
  const disabledTab = (m: StatMethod) => m === "translations" && noParallel && tab !== "translations";
  const onTabRow = (m: StatMethod) => COMMON_METHODS.includes(m) || (m === "translations" && !!scopeCorpus?.parallel);
  const moreMethods = METHODS.filter((m) => !onTabRow(m));
  const [reference, setReference] = useState<KeywordReference | null>(
    () => (ensureMethodView(qc, projectId, "keywords", createDraft).draft.values.reference as KeywordReference | undefined) ?? null,
  );
  // 切换到此范围 left the reference empty on this range (see switchToResultScope).
  const [refNoteFor, setRefNoteFor] = useState<SearchScope | null>(null);
  // the result whose range the project is being switched to
  const [backOn, setBackOn] = useState<StatResult | null>(null);
  const [savedOpen, setSavedOpen] = useState(false);
  const [tidyOpen, setTidyOpen] = useState(false);
  const [viewChartOff, setViewChartOff] = useState<string | null>(null);
  const [chartMenu, setChartMenu] = useState(false);
  const chartRef = useRef<EChartHandle>(null);
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const statParam = params.get("stat");
  // The address this page wrote itself (the result on screen) opens nothing; nor does going back to the result the page
  // was left with, whose parameters may have been edited since.
  const navigation = useNavigationType();
  const [leftWith] = useState(() => (navigation === "POP" && view.shownStatId === statParam ? location.key : null));
  const own = navigation === "POP" ? location.key === leftWith : !!(location.state as { shown?: boolean } | null)?.shown;
  // Every other navigation carrying `?stat=` (identified by `location.key`, including re-clicking the same link) is a fresh open.
  const linkToken = statParam && !own ? `${location.key}:${statParam}` : null;
  const [dismissedLinkToken, setDismissedLinkToken] = useState<string | null>(null);
  const linkPending = linkToken && dismissedLinkToken !== linkToken ? statParam : null;
  const linked = useStatResult(linkPending);

  const applyResultToDraft = (s: StatResult, nextScope: SearchScope | null | undefined, overrides?: Body) => {
    const next = updateMethodView(qc, projectId, s.method, createDraft, (prev) => {
      writeResultIntoDraft(prev.draft, s, nextScope, overrides);
      return { ...prev };
    });
    if (s.method === "keywords") setReference((next.draft.values.reference as KeywordReference | undefined) ?? null);
  };

  /** Rule 3 — Explicit open (drawer, link, or demo first-visit landing): sets `shownStatId`, overwrites snapshot, and clears `pending`.
   * Opening only shows the result: the project range stays and the card stays on it; a result of another range says
   * so and offers 切换到此范围 (switchToResultScope). A result of an older version leaves the card as it is. */
  const openResult = (s: StatResult, handledToken?: string | null) => {
    const nextView = updateMethodView(qc, projectId, s.method, createDraft, (prev) => {
      if (!s.outdated) writeResultIntoDraft(prev.draft, s, shell.scope);
      return { shownStatId: s.id, unfolded: false, draft: prev.draft, pending: null };
    });
    if (s.method === "keywords") setReference((nextView.draft.values.reference as KeywordReference | undefined) ?? null);
    setRefNoteFor(null);
    if (handledToken ?? linkToken) setDismissedLinkToken((handledToken ?? linkToken)!);
    setTab(s.method);
  };

  /** 切换到此范围 on a result of another range: the project range becomes the result's corpus or subcorpus (not its
   * filter) and, for keywords, the card's reference is this result's. A target that was a filtered part of its
   * reference would now equal it: the reference is left empty with a note, never an earlier result's. */
  const switchToResultScope = (s: StatResult) => {
    const base = baseScope(resultSearchScope(s));
    if (!base) return;
    shell.setScope(base);
    if (statSearch(s)) setBackOn(s);
    if (s.method !== "keywords") return;
    const stored = toKeywordRef((s.params as Body).reference) ?? null;
    const ref = stored && !isWordlistRef(stored) && sameNormalizedScope(stored, base) ? null : stored;
    updateMethodView(qc, projectId, s.method, createDraft, (prev) => {
      prev.draft.values = cloneFormValues({ ...prev.draft.values, target: base, reference: ref ?? undefined });
      prev.draft.rev += 1;
      return { ...prev };
    });
    setReference(ref);
    setRefNoteFor(ref === stored ? null : base);
  };
  // The conditions that did not fit the other range come back once the card is on this one, unless another query was typed.
  useEffect(() => {
    const own = backOn && statSearch(backOn);
    if (!own || !sameBaseScope(own.scope, shell.scope)) return;
    setBackOn(null);
    updateMethodView(qc, projectId, backOn.method, createDraft, (prev) => {
      const { draft } = prev;
      if ((draft.values.search as SearchDraft | undefined)?.query === own.query) {
        draft.values = cloneFormValues({ ...draft.values, search: own });
        draft.rev += 1;
      }
      return { ...prev };
    });
  }, [backOn, shell.scope]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 填入参数 on a result of an older version: its range and the parameters that still exist go into the card; 计算 is
   * the user's. */
  const refillFrom = (s: StatResult) => {
    applyResultToDraft(s, projectScope);
    const gone = !!resultGone(s);
    // a range that is gone is left for the user to choose: the current one would count another corpus unasked
    updateMethodView(qc, projectId, s.method, createDraft, (prev) => {
      const { draft } = prev;
      if (gone && s.method === "compare") draft.values.items = (draft.values.items as Body[]).map((it) => (goneText(it.scope as SearchScope) ? { ...it, scope: undefined } : it));
      else if (gone) draft.askRange = rangeNow;
      return { ...prev };
    });
    const base = baseScope(resultSearchScope(s));
    if (s.method !== "compare" && base && !sameBaseScope(base, projectScope) && describeScope(base, allCorpora, allSubs).corpus) switchToResultScope(s);
    requestAnimationFrame(() => {
      const empty = gone && [...document.querySelectorAll(".params .scope-select")].find((x) => !x.querySelector(".ant-select-selection-item"));
      const el = empty ? empty.querySelector("input") : document.querySelector<HTMLElement>(".params-run");
      if (!el) return;
      // after a click of the mouse the browser draws no ring on an element the page focuses
      el.dataset.next = "";
      el.addEventListener("blur", () => delete el.dataset.next, { once: true });
      el.focus();
    });
  };
  useEffect(() => {
    if (linkPending && linked.data && linked.data.id === linkPending) {
      openResult(linked.data, linkToken);
    }
  }, [linked.data, linkPending, linkToken]); // eslint-disable-line react-hooks/exhaustive-deps

  // Demo visitors entering without a link land once on the newest saved result, as read on this visit
  // (contracts/p12.md §1.2, §7.2). Afterwards every method shows its usual page.
  const isDemo = useIsDemo();
  const [landing, setLanding] = useState(() => isDemo && !statParam && !pageState.demoLanded);
  const demoList = useStatsList(projectId, landing);
  const listed = landing && demoList.isFetchedAfterMount && demoList.status === "success" ? demoList.data : null;
  useEffect(() => {
    if (!listed) return;
    setLanding(false);
    setPageState((p) => ({ ...p, demoLanded: true }));
    const first = listed.items[0];
    const hasAnyShown = hasAnyShownMethodView(qc, projectId);
    if (first && !statParam && !hasAnyShown) openResult(first);
  }, [listed]); // eslint-disable-line react-hooks/exhaustive-deps

  // The result area displays ONLY `view.shownStatId` (when not loading a `?stat=` navigation or running a submission).
  const live = useStatSubmit(projectId, tab, createDraft, { quiet: "mounted" });
  const shown = useStatResult(linkPending ? undefined : view.shownStatId);
  const running = !linkPending && live.running;
  const stat = !linkPending && !running ? shown.data : undefined;
  // a result computed on another range than the project's current one (compare sets its own ranges)
  const statBase = stat && !stat.outdated && stat.method !== "compare" ? baseScope(resultSearchScope(stat)) : undefined;
  const otherRange = !!statBase && !sameBaseScope(statBase, shell.scope);
  const currentRangeName = describeScope(shell.scope, allCorpora, allSubs).name;
  // The address names the result on screen, so a reload or a copied link shows it again. Not while the user is already on
  // the way to another page.
  const pathShown = useRef("");
  useEffect(() => {
    pathShown.current = window.location.pathname;
  }, [location.pathname]);
  useEffect(() => {
    if (!stat || stat.id === statParam || window.location.pathname !== pathShown.current) return;
    const next = new URLSearchParams(params);
    next.set("stat", stat.id);
    setParams(next, { replace: true, state: { shown: true } });
  }, [stat?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const landingError = landing ? demoList.error : null;
  const rawError = linkPending ? linked.error : (live.error ?? shown.error ?? landingError);

  // a refused query shows its reason under the input, on the card
  const queryError = !linkPending ? queryErrorOf(live.error) : null;
  const error = queryError ? null : rawError;
  const loading = linkPending ? linked.isPending : (!!view.shownStatId && shown.isPending) || landing;
  const linkGone = !!linkPending && linked.error instanceof ApiError && linked.error.status === 404;

  const rangeKey = JSON.stringify(projectScope);
  useEffect(() => {
    if (pageState.range === rangeKey) return;
    if (pageState.range !== undefined) clearRangeErrors(qc, projectId);
    setPageState((p) => ({ ...p, range: rangeKey }));
  }, [rangeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = (body: Body, method: StatMethod = tab) => {
    if (linkToken) setDismissedLinkToken(linkToken);
    live.submit(body, { method });
  };

  const handleRelaxThreshold = (s: StatResult) => {
    const existingIds = stoplists.data ? new Set(stoplists.data.map((x) => x.id)) : undefined;
    const body: Body = { ...storedRequest(s, projectId), threshold: "p05" };
    const overrides: Body = { threshold: "p05" };
    if (body.stoplist_id && existingIds && !existingIds.has(String(body.stoplist_id))) {
      delete body.stoplist_id;
      overrides.stoplist_id = undefined;
    }
    applyResultToDraft(s, projectScope, overrides);
    run(body, s.method);
  };

  /** Rule 3 — Deleting the currently displayed result clears `shownStatId` and `pending` (empty state, never falling back). */
  const handleResultDeleted = (deletedId: string) => {
    clearDeletedMethodViews(qc, projectId, deletedId);
    if (statParam === deletedId) {
      if (linkToken) setDismissedLinkToken(linkToken);
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("stat");
          return next;
        },
        { replace: true },
      );
    }
  };

  const conditions = useStatConditions(projectId, stat && !stat.outdated ? [stat] : []);
  const fold =
    stat && !stat.outdated && !running
      ? {
          collapsed: !view.unfolded,
          summary: paramLine(stat, conditions(stat), allLayers.data),
          onExpand: () => updateMethodView(qc, projectId, tab, createDraft, (prev) => ({ ...prev, unfolded: true })),
          onCollapse: () => updateMethodView(qc, projectId, tab, createDraft, (prev) => ({ ...prev, unfolded: false })),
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
    const name = `${methodLabels[stat.method]}-${scopeNames(stat).replaceAll(" / ", "-")}-${stat.id.slice(0, 8)}.${kind}`;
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

  const off = running ? "计算中" : !stat ? "先计算出结果" : (viewChartOff ?? chartOffReason(stat));
  // one control for the chart image: SVG or PNG
  const chartExport = (
    <DemoGuard action="export">
      <Dropdown
        trigger={["click"]}
        disabled={!!off}
        open={chartMenu}
        onOpenChange={setChartMenu}
        menu={{
          items: [
            { key: "svg", label: "SVG" },
            { key: "png", label: "PNG" },
          ],
          onClick: ({ key }) => void exportChart(key as "svg" | "png"),
        }}
      >
        <BarLabel label="导出图表" tip={off ?? (chartMenu ? "" : "导出图表（浅色、白底）")}>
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

  const rangeBlock = corpusBlock(scopeCorpus)?.text;
  const tidyExport = (
    <DemoGuard action="export">
      <BarLabel label="导出整洁数据" tip={rangeBlock}>
        <button className="btn s" type="button" disabled={!!rangeBlock} onClick={() => setTidyOpen(true)}>
          <Icon name="filespreadsheet" size={14} />
          <span className="lbl">导出整洁数据</span>
        </button>
      </BarLabel>
    </DemoGuard>
  );

  return (
    <>
      <StatsPageJobWatchers projectId={projectId} createDraft={createDraft} />
      <PageHeader
        title="统计"
        scope
        busy={running}
        actions={
          <>
            <BarLabel label="统计结果">
              <button
                className="btn s"
                type="button"
                onClick={() => {
                  refreshProjectWatchedJobs(qc, projectId);
                  setSavedOpen(true);
                }}
              >
                <Icon name="history" size={14} />
                <span className="lbl">统计结果</span>
              </button>
            </BarLabel>
            {tidyExport}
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
              draft={view.draft}
              scope={cardScope}
              onScope={pickRange}
              running={running}
              onRun={(b) => run(b)}
              error={live.error}
              onErrorSeen={live.clearError}
              fold={fold}
            />
          ) : (
            <MethodForm
              method={tab}
              projectId={projectId}
              draft={view.draft}
              scope={cardScope}
              onScope={pickRange}
              reference={reference}
              onReference={setReference}
              referenceNote={
                !reference && refNoteFor && sameNormalizedScope(refNoteFor, projectScope)
                  ? "原结果的目标是该语料的筛选部分，参数卡不带筛选，请另选参照"
                  : undefined
              }
              running={running}
              onRun={(b) => run(b)}
              error={live.error}
              onErrorSeen={live.clearError}
              fold={fold}
              shownSides={stat?.method === "keywords" ? { target: resultSearchScope(stat), reference: toKeywordRef((stat.params as Body).reference) } : undefined}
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
                  {live.job?.id && live.job.progress ? (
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
          {!running && stat?.outdated && <OutdatedResult stat={stat} gone={resultGone(stat)} onRefill={() => refillFrom(stat)} />}
          {!running && stat && !stat.outdated && (
            <ResultView
              key={stat.id}
              stat={stat}
              projectId={projectId}
              chartRef={chartRef}
              onChartStateChange={setViewChartOff}
              onRerun={() => run(storedRequest(stat, projectId), stat.method)}
              onRelaxThreshold={handleRelaxThreshold}
              otherRange={otherRange ? { current: shell.scope ? currentRangeName : null, gone: goneText(statBase), onSwitch: () => switchToResultScope(stat) } : null}
            />
          )}
          {!running && !stat && !error && (loading ? <Skeleton rows={6} /> : <Empty icon="sigma" text="选择参数后点击计算" />)}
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
        onDeleted={handleResultDeleted}
      />
    </>
  );
}
