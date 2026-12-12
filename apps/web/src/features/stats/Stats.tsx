import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Checkbox, Drawer, Dropdown, Form, Input, InputNumber, Pagination, Popconfirm, Segmented, Select, Tabs } from "antd";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import {
  ApiError,
  MAX_PAGE_SIZE,
  api,
  errorCode,
  errorText,
  type Corpus,
  type KeywordReference,
  type MetadataField,
  type Page,
  type Scope,
  type SearchScope,
  type StatMethod,
  type StatProfile,
  type StatResult,
  type StoplistSnapshot,
  type StoplistSummary,
  type Subcorpus,
} from "../../api";
import { Empty, ErrorAlert, exportTip, IndexPendingNote, Skeleton, Tip } from "../../components/common";
import { ScopeSelect } from "../../components/common/ScopeSelect";
import { Icon, type IconName } from "../../components/Icon";
import { MethodAppendix } from "../../components/global/MethodAppendix";
import { statIcon } from "../../components/iconSets";
import { download, downloadText, type EChartHandle } from "../../components/results/EChart";
import { PageHeader } from "../../components/shell/AppShell";
import { BarLabel } from "../../components/shell/barLabel";
import { useShell } from "../../components/shell/shell";
import { canEdit, describeScope, sameNormalizedScope, useCorpora, useMe, useProject, useProjectId, useSubcorpora } from "../../lib/data";
import { useExportJob } from "../../lib/exportJob";
import { fmt, fmtFixed, fmtPct, fmtRelative, fmtShortTime, fmtTime } from "../../lib/format";
import { JobWait } from "../../lib/jobWait";
import {
  AntconcIndexNotice,
  antconcIndexBlockReason,
  checkAntconcQuery,
  COLLOCATION_EFFECT_OPTIONS,
  EFFECT_OPTIONS,
  effectLabel,
  isWordlistRef,
  KeywordLanguageWarning,
  KeywordRefSelect,
  LIKELIHOOD_OPTIONS,
  likelihoodLabel,
  PROFILE_COMPARE_TIP,
  PROFILE_METHODS,
  PROFILE_OPTIONS,
  PROFILE_TAG_METHODS,
  recomputeOffReason,
  THRESHOLD_OPTIONS,
  thresholdShortLabel,
  toKeywordRef,
  useReferenceWordlists,
} from "./antconc";
import { measureKey, num, statProfile } from "./columns";
import { type Body, cloneFormValues, fieldLabel, type MethodDraft, ParamsCard, type ParamsFold, POS_OPTIONS, scopeRule, toScope } from "./formParts";
import { queryExample } from "../search/examples";
import { filterText, rowIndexField } from "../search/fields";
import { isP10, p10Defaults, P10MethodForm, p10Values } from "./P10Forms";
import { notesOf, P10Result } from "./P10Results";
import { StoplistSelect, useStoplists } from "./stoplists";
import { TidyExportDialog } from "./TidyExport";
import { MEASURE_LABELS, StatChart } from "./StatChart";
import { methodLabels } from "./methodLabels";
import { StatTable } from "./StatTable";
import "./stats.css";
import {
  ANTCONC_PAGE_SIZE,
  clearDeletedMethodViews,
  ensureMethodView,
  hasAnyShownMethodView,
  refreshProjectWatchedJobs,
  StatsPageJobWatchers,
  type StatSubmitContext,
  type StatSubmitKind,
  updateMethodView,
  useMethodView,
  useProjectStatsState,
  useStatPage,
  useStatResult,
  useStatsPageQuiet,
  useStatSubmit,
} from "./useStatJob";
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
/** Methods with the 排除标点和数字 option (word / lemma units, platform profile). */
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
/** Methods whose parameter card offers a stoplist (both profiles, frontend-design.md 4.16.4). */
const STOPLIST_METHODS: StatMethod[] = ["frequency", "ngrams", "collocations", "keywords"];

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

/** The full request scope (including any temporary metadata filter) a stored result was computed on. */
function resultSearchScope(stat: StatResult): SearchScope | undefined {
  const p = stat.params as Body;
  const first = stat.method === "compare" && Array.isArray(p.items) ? (p.items as Body[])[0]?.scope : undefined;
  return (toScope(stat.method === "keywords" ? p.target : (first ?? p.scope)) ?? toScope(stat.scope)) as SearchScope | undefined;
}

/** The range a result was computed on, as named in its summary: with its metadata filter, when it had one. */
function resultScopeName(stat: StatResult): string {
  const raw = resultSearchScope(stat);
  const filter = raw && "filter" in raw ? raw.filter : null;
  return filter && Object.keys(filter).length > 0 ? `${stat.scope.name}（${filterText(filter)}）` : stat.scope.name;
}

/** The plain corpus / subcorpus base of a scope (without metadata filter), for the top shared scope store. */
function baseScope(s: SearchScope | null | undefined): Scope | undefined {
  if (!s) return undefined;
  if ("subcorpus_id" in s && s.subcorpus_id) return { subcorpus_id: s.subcorpus_id };
  if ("corpus_id" in s && s.corpus_id) return { corpus_id: s.corpus_id };
  return undefined;
}

function sameBaseScope(a: SearchScope | null | undefined, b: SearchScope | null | undefined): boolean {
  const ba = baseScope(a);
  const bb = baseScope(b);
  if (!ba || !bb) return false;
  return JSON.stringify(ba) === JSON.stringify(bb);
}

/** What a stored result's params hold besides its request: the job's records (input snapshots, the stop list read,
 * the word list and item names, the result it was recomputed from) and the method. */
const STORED_ONLY = new Set(["method", "snapshot", "stoplist", "recompute", "recomputed_from", "vocab_list", "item_scopes", "query_layers"]);

/** 重算 of a result on an older index: its request exactly as stored (parameters, annotation layers and other fields
 * the card does not show, range with its filter, reference), not the parameter card. */
function storedRequest(stat: StatResult, projectId: string): Body {
  const p = stat.params as Body;
  const body: Body = Object.fromEntries(Object.entries(p).filter(([k]) => !STORED_ONLY.has(k)));
  const stoplist = (p.stoplist as StoplistSnapshot | null | undefined)?.id;
  if (stoplist) body.stoplist_id = stoplist;
  // a stored reference carries its name (and both ids for a subcorpus)
  if (p.reference) body.reference = toKeywordRef(p.reference);
  return { ...body, project_id: projectId };
}

/** Form values that reproduce a stored result's request (its method tab is chosen by the caller). */
function formValues(stat: StatResult): Body {
  const p = stat.params as Body;
  const profile = statProfile(stat);
  const stoplist = p.stoplist as StoplistSnapshot | null | undefined;
  const v: Body = {
    unit: p.unit ?? "word",
    pos: p.pos ?? undefined,
    min_freq: p.min_freq,
    min_range: typeof p.min_range === "number" ? p.min_range : undefined,
    top: p.top,
    exclude_punct: p.exclude_punct ?? true,
    case_sensitive: p.case_sensitive === true,
    stoplist_id: stoplist?.id,
  };
  const lay = p.layers as { span?: string; relation?: string } | undefined;
  if (lay?.span || lay?.relation) v.layer_id = lay.span ?? lay.relation;
  if (stat.method === "keywords") {
    Object.assign(v, {
      target: toScope(p.target) ?? toScope(stat.scope),
      reference: toKeywordRef(p.reference),
      measure: p.measure ?? "ll",
      direction: p.direction ?? "positive",
      items: Array.isArray(p.items) && p.items.length ? p.items : undefined,
      likelihood: p.likelihood ?? (profile === "antconc" ? "ll4" : "ll2"),
      threshold: p.threshold ?? (profile === "antconc" ? "p05_bonf" : "all"),
      effect: p.effect ?? "dice",
      show_negative: p.show_negative === true,
    });
  } else {
    v.scope = toScope(p.scope) ?? toScope(stat.scope);
  }
  if (stat.method === "ngrams") Object.assign(v, { n: p.n, pos_pattern: Array.isArray(p.pos_pattern) ? p.pos_pattern.join(" ") : undefined, contains: p.contains ?? undefined });
  if (stat.method === "collocations") {
    if (profile === "antconc") {
      Object.assign(v, {
        node: p.node,
        window_left: p.window_left ?? 5,
        window_right: p.window_right ?? 5,
        likelihood: p.likelihood ?? "ll4",
        threshold: p.threshold ?? "p05_bonf",
        effect: p.effect ?? "mi",
      });
    } else {
      Object.assign(v, {
        node: p.node,
        window: p.window,
        measure: Array.isArray(p.measures) ? p.measures[0] : undefined,
        measures: Array.isArray(p.measures) ? p.measures : undefined,
      });
    }
  }
  if (stat.method === "distribution") Object.assign(v, { query: p.query ?? undefined, field: p.field, bins: p.bins });
  if (stat.method === "frequency" && typeof p.parts === "string") v.parts = p.parts;
  if (stat.method === "breakdown") {
    const by = String(p.by ?? "word");
    if (profile === "antconc") {
      Object.assign(v, { query: p.query ?? undefined, by });
    } else {
      Object.assign(v, { query: p.query ?? undefined, by: by.startsWith("meta:") ? "meta" : by, by_field: by.startsWith("meta:") ? by.slice(5) : undefined });
    }
  }
  if (stat.method === "translations") Object.assign(v, { query: p.query ?? undefined, measure: p.measure, target_language: p.target_language ?? undefined });
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== null));
}

/** Warn when a keyword comparison mixes simplified and traditional corpora (meta.script). */
function ScriptWarning({ projectId, target, reference }: { projectId: string; target?: SearchScope | null; reference?: KeywordReference | null }) {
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

/** Default parameter values of a method for a profile (including undefined resets for optional fields). */
function profileDefaults(method: StatMethod, profile: StatProfile) {
  const minFreq =
    method === "frequency" || method === "breakdown"
      ? 1
      : method === "ngrams"
        ? profile === "antconc"
          ? 1
          : 2
        : method === "translations"
          ? 2
          : (method === "keywords" || method === "collocations") && profile === "antconc"
            ? 1
            : 3;
  return {
    scope: undefined,
    target: undefined,
    reference: undefined,
    min_freq: minFreq,
    min_range: 1,
    likelihood: profile === "antconc" ? "ll4" : "ll2",
    threshold: profile === "antconc" ? "p05_bonf" : "all",
    effect: method === "collocations" ? "mi" : "dice",
    show_negative: false,
    unit: "word",
    pos: undefined,
    layer_id: undefined,
    parts: "document",
    top: method === "translations" ? 100 : 200,
    exclude_punct: true,
    case_sensitive: false,
    measure: method === "collocations" ? "logdice" : method === "translations" ? "dice" : "ll",
    measures: DEFAULT_MEASURES,
    window: 5,
    window_left: 5,
    window_right: 5,
    node: undefined,
    n: 2,
    contains: undefined,
    pos_pattern: undefined,
    query: undefined,
    field: "position",
    bins: 10,
    by: "word",
    by_field: undefined,
    target_language: undefined,
    direction: "positive",
    items: undefined,
    stoplist_id: undefined,
  };
}

const SINGLE_PROFILE_FIELDS = [
  "unit",
  "pos",
  "pos_pattern",
  "layer_id",
  "parts",
  "top",
  "exclude_punct",
  "case_sensitive",
  "measure",
  "measures",
  "direction",
  "items",
  "effect",
  "show_negative",
] as const;

/** Parameter form per method; builds the POST /stats/{method} body from contracts/p2.md §三 & contracts/p13.md. */
function MethodForm({
  method,
  projectId,
  draft,
  defaultProfile,
  onProfileChange,
  scope,
  onScope,
  reference,
  onReference,
  referenceNote,
  running,
  onRun,
  fold,
}: {
  method: StatMethod;
  projectId: string;
  draft: MethodDraft;
  defaultProfile: StatProfile;
  onProfileChange?: (p: StatProfile) => void;
  /** The project range: the card always computes on it. */
  scope: SearchScope | null;
  onScope: (s: Scope) => void;
  reference: KeywordReference | null;
  onReference: (s: KeywordReference | null) => void;
  referenceNote?: string;
  running: boolean;
  onRun: (body: Body) => void;
  fold?: ParamsFold;
}) {
  const [form] = Form.useForm();
  const qc = useQueryClient();
  const project = useProject();
  const me = useMe();
  const isDemo = useIsDemo();
  const editable = canEdit(project.data) && !isDemo;
  const hasProfile = PROFILE_METHODS.includes(method);
  const [profile, setProfile] = useState<StatProfile>(() => (hasProfile ? draft.profile : "platform"));
  const effectiveProfile: StatProfile = hasProfile ? profile : "platform";
  const isAntconc = effectiveProfile === "antconc";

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

  // 译法 needs a parallel corpus; until the corpora load the range is not judged.
  const notParallel = method === "translations" && !!scopeCorpus && !scopeCorpus.parallel;
  const fields = useQuery({
    queryKey: ["metadata-fields", corpusId],
    queryFn: () => api.get<MetadataField[]>(`/corpora/${corpusId}/metadata-fields`),
    enabled: FIELD_METHODS.includes(method) && (!isAntconc || method === "breakdown") && !!corpusId,
  });
  const fieldOptions = (fields.data ?? []).filter((f) => !rowIndexField(f.field)).map((f) => ({ value: f.field, label: fieldLabel(f.field) }));
  const languages = (fields.data ?? []).find((f) => f.field === "language")?.values ?? [];
  const field = Form.useWatch("field", form);
  const unit = Form.useWatch("unit", form) as string | undefined;
  const by = Form.useWatch("by", form) as string | undefined;
  const watchedNode = Form.useWatch("node", form) as string | undefined;
  const watchedQuery = Form.useWatch("query", form) as string | undefined;
  const watchedWinL = Form.useWatch("window_left", form) as number | undefined;
  const watchedWinR = Form.useWatch("window_right", form) as number | undefined;
  const kwItems = Form.useWatch("items", form) as string[] | undefined;
  const chosenMeasures = (Form.useWatch("measures", form) as string[] | undefined) ?? DEFAULT_MEASURES;
  const itemsMode = !isAntconc && method === "keywords" && !!kwItems?.length;
  const dispersion = !isAntconc && method === "frequency" && (unit === undefined || unit === "word" || unit === "lemma" || unit === "pos");
  const layers = useLayers(projectId);
  const labelUnit = !isAntconc && method === "frequency" && (unit === "span_label" || unit === "relation_label");
  const unitLayers = (layers.data ?? []).filter((l) => l.kind === (unit === "relation_label" ? "relation" : "span") && l.status === "ready" && (!corpusId || l.corpus_id === corpusId));
  const punctOption = !isAntconc && PUNCT_METHODS.includes(method) && (unit === undefined || unit === "word" || unit === "lemma");
  const caseOption =
    !isAntconc &&
    CASE_METHODS.includes(method) &&
    (method === "breakdown" ? by === undefined || ["word", "lemma", "left1", "right1"].includes(by) : unit === undefined || unit === "word" || unit === "lemma");

  const syncFromForm = () => {
    draft.values = cloneFormValues(form.getFieldsValue(true) as Body);
  };

  const applyProfileSwitch = (next: StatProfile, userInitiated = true) => {
    if (!hasProfile) return;
    if (userInitiated) {
      draft.profileFixed = true;
      draft.editedOnVisit = true;
    }
    draft.profile = next;
    setProfile(next);
    onProfileChange?.(next);
    const defs = profileDefaults(method, next);
    const touched = draft.touched;
    const patch: Body = {};
    // Single-profile fields reset to the new profile's defaults (frontend-design.md 4.16.1).
    for (const k of SINGLE_PROFILE_FIELDS) {
      patch[k] = defs[k];
      touched.delete(k);
    }
    // Untouched shared parameters switch to the new profile's defaults; touched ones stay.
    if (!touched.has("min_freq")) patch.min_freq = defs.min_freq;
    if (!touched.has("min_range")) patch.min_range = defs.min_range;
    if (method === "keywords") {
      if (!touched.has("likelihood")) patch.likelihood = defs.likelihood;
      if (!touched.has("threshold")) patch.threshold = defs.threshold;
      const curRef = form.getFieldValue("reference") as KeywordReference | undefined;
      if (next === "platform" && isWordlistRef(curRef)) {
        patch.reference = undefined;
        touched.delete("reference");
        onReference(null);
      }
    }
    if (method === "collocations") {
      patch.likelihood = defs.likelihood;
      patch.threshold = defs.threshold;
      touched.delete("likelihood");
      touched.delete("threshold");
      if (next === "antconc") {
        if (touched.has("window") && !touched.has("window_left") && !touched.has("window_right")) {
          const w = Number(form.getFieldValue("window") ?? 5);
          if (Number.isFinite(w) && w >= 0 && w <= 10) {
            patch.window_left = w;
            patch.window_right = w;
            touched.add("window_left");
            touched.add("window_right");
          }
        } else {
          if (!touched.has("window_left")) patch.window_left = defs.window_left;
          if (!touched.has("window_right")) patch.window_right = defs.window_right;
        }
      } else {
        const wl = Number(form.getFieldValue("window_left") ?? 5);
        const wr = Number(form.getFieldValue("window_right") ?? 5);
        if ((touched.has("window_left") || touched.has("window_right")) && wl === wr && wl >= 1 && wl <= 10) {
          patch.window = wl;
          touched.add("window");
        } else if (!touched.has("window")) {
          patch.window = defs.window;
        }
      }
    }
    if (method === "breakdown") {
      const curBy = String(form.getFieldValue("by") ?? "word");
      const curField = form.getFieldValue("by_field") as string | undefined;
      if (next === "antconc") {
        if (curBy === "meta" && curField) {
          patch.by = `meta:${curField}`;
          patch.by_field = undefined;
        } else if (curBy === "lemma" || curBy === "pos" || curBy === "meta") {
          patch.by = "word";
          patch.by_field = undefined;
          touched.delete("by");
          touched.delete("by_field");
        }
      } else if (curBy.startsWith("meta:")) {
        patch.by = "meta";
        patch.by_field = curBy.slice(5);
      }
    }
    form.setFieldsValue(patch);
    const clearNames = ["node", "query", "window_left", "window_right"].map((name) => ({ name, errors: [] as string[] }));
    form.setFields(clearNames);
    syncFromForm();
  };

  useLayoutEffect(() => {
    const nextProf: StatProfile = hasProfile ? draft.profile : "platform";
    setProfile(nextProf);
    onProfileChange?.(nextProf);
    const vals: Body = { ...profileDefaults(method, nextProf), ...draft.values };
    // no project range: the card has none either (no fallback to the range of an opened result); 范围 is required
    vals[scopeKey] = scope ?? undefined;
    draft.values = cloneFormValues(vals);
    // Each field whole: setFieldsValue merges objects, so a corpus reference would keep an earlier `wordlist` key.
    const fields = Object.keys(vals).map((name) => ({ name, value: vals[name], errors: [] as string[] }));
    if (fields.length) form.setFields(fields);
  }, [form, draft, draft.rev]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    onProfileChange?.(effectiveProfile);
  }, [effectiveProfile]); // eslint-disable-line react-hooks/exhaustive-deps

  // Follow the project's default profile once it loads, unless the user already edited or opened a result.
  useEffect(() => {
    if (!hasProfile || draft.profileFixed || draft.touched.size > 0 || draft.editedOnVisit) return;
    if (defaultProfile !== profile) applyProfileSwitch(defaultProfile, false);
  }, [defaultProfile]); // eslint-disable-line react-hooks/exhaustive-deps

  // The project range drives scope / target.
  useEffect(() => {
    form.setFieldValue(scopeKey, scope ?? undefined);
    syncFromForm();
  }, [scope, scopeKey, method, form, draft]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (method === "keywords" && reference && !form.getFieldValue("reference") && !draft.editedOnVisit) {
      if (!(effectiveProfile === "platform" && isWordlistRef(reference))) {
        form.setFieldValue("reference", reference);
        syncFromForm();
      }
    }
  }, [method, reference, effectiveProfile, form, draft]); // eslint-disable-line react-hooks/exhaustive-deps

  // The reference may not equal the normalized target scope: picking the exact same scope as target clears it.
  useEffect(() => {
    if (method === "keywords" && effectiveRange && ref && !isWordlistRef(ref) && sameNormalizedScope(effectiveRange, ref)) {
      form.setFieldValue("reference", undefined);
      syncFromForm();
      onReference(null);
    }
  }, [method, effectiveRange, ref]); // eslint-disable-line react-hooks/exhaustive-deps

  // The sort measure is one of the chosen measures.
  const sortMeasure = Form.useWatch("measure", form) as string | undefined;
  useEffect(() => {
    if (method === "collocations" && sortMeasure && chosenMeasures.length && !chosenMeasures.includes(sortMeasure)) {
      form.setFieldValue("measure", chosenMeasures[0]);
      syncFromForm();
    }
  }, [method, sortMeasure, chosenMeasures.join(" ")]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const submit = () => {
    const v = form.getFieldsValue(true) as Body;
    const submitScope = scope ?? v.scope;
    const submitTarget = scope ?? v.target;
    const body: Body = { project_id: projectId };

    if (method === "frequency" && isAntconc) {
      Object.assign(body, {
        profile: "antconc",
        scope: submitScope,
        min_freq: v.min_freq ?? 1,
        min_range: v.min_range ?? 1,
      });
      if (v.stoplist_id) body.stoplist_id = v.stoplist_id;
      onRun(body);
      return;
    }

    if (method === "keywords" && isAntconc) {
      Object.assign(body, {
        profile: "antconc",
        target: submitTarget,
        reference: v.reference,
        likelihood: v.likelihood ?? "ll4",
        threshold: v.threshold ?? "p05_bonf",
        effect: v.effect ?? "dice",
        show_negative: !!v.show_negative,
        min_freq: v.min_freq ?? 1,
        min_range: v.min_range ?? 1,
      });
      if (v.stoplist_id) body.stoplist_id = v.stoplist_id;
      onRun(body);
      return;
    }

    if (method === "ngrams" && isAntconc) {
      Object.assign(body, {
        profile: "antconc",
        scope: submitScope,
        n: v.n ?? 2,
        contains: typeof v.contains === "string" && v.contains.trim() ? v.contains.trim() : undefined,
        min_freq: v.min_freq ?? 1,
        min_range: v.min_range ?? 1,
      });
      if (v.stoplist_id) body.stoplist_id = v.stoplist_id;
      onRun(body);
      return;
    }

    if (method === "collocations" && isAntconc) {
      Object.assign(body, {
        profile: "antconc",
        scope: submitScope,
        node: String(v.node ?? "").trim(),
        window_left: v.window_left ?? 5,
        window_right: v.window_right ?? 5,
        min_freq: v.min_freq ?? 1,
        min_range: v.min_range ?? 1,
        likelihood: v.likelihood ?? "ll4",
        threshold: v.threshold ?? "p05_bonf",
        effect: v.effect ?? "mi",
      });
      if (v.stoplist_id) body.stoplist_id = v.stoplist_id;
      onRun(body);
      return;
    }

    if (method === "breakdown" && isAntconc) {
      const rawBy = String(v.by ?? "word");
      const finalBy = rawBy === "meta" && v.by_field ? `meta:${v.by_field}` : rawBy;
      Object.assign(body, {
        profile: "antconc",
        scope: submitScope,
        query: String(v.query ?? "").trim(),
        by: finalBy,
        min_freq: v.min_freq ?? 1,
        min_range: v.min_range ?? 1,
      });
      onRun(body);
      return;
    }

    const punct = punctOption ? !!v.exclude_punct : undefined;
    if (caseOption) body.case_sensitive = !!v.case_sensitive;
    if (method === "frequency") {
      const spanUnit = v.unit === "span_label" || v.unit === "relation_label";
      Object.assign(body, {
        profile: "platform",
        scope: submitScope,
        unit: v.unit ?? "word",
        pos: spanUnit ? undefined : v.pos || undefined,
        top: v.top ?? 200,
        min_freq: v.min_freq ?? 1,
        exclude_punct: punct,
      });
      if (v.stoplist_id) body.stoplist_id = v.stoplist_id;
      if (spanUnit && v.layer_id) body.layers = { [v.unit === "span_label" ? "span" : "relation"]: v.layer_id };
      if (dispersion) Object.assign(body, { parts: v.parts ?? "document", dispersion: true });
    }
    if (method === "ngrams") {
      Object.assign(body, {
        profile: "platform",
        scope: submitScope,
        n: v.n,
        unit: v.unit,
        pos_pattern: typeof v.pos_pattern === "string" && v.pos_pattern.trim() ? v.pos_pattern.trim().split(/\s+/) : undefined,
        contains: typeof v.contains === "string" && v.contains.trim() ? v.contains.trim() : undefined,
        top: v.top,
        min_freq: v.min_freq,
        exclude_punct: punct,
      });
      if (v.stoplist_id) body.stoplist_id = v.stoplist_id;
    }
    if (method === "collocations") {
      const chosen = (v.measures as string[] | undefined)?.length ? (v.measures as string[]) : DEFAULT_MEASURES;
      const sortBy = chosen.includes(v.measure as string) ? (v.measure as string) : chosen[0];
      // The first measure orders the rows (contracts/p2.md §三).
      const order = [sortBy, ...chosen.filter((m) => m !== sortBy)];
      Object.assign(body, {
        profile: "platform",
        scope: submitScope,
        node: String(v.node).trim(),
        window: v.window,
        unit: v.unit,
        pos: v.pos || undefined,
        measures: order,
        min_freq: v.min_freq,
        top: v.top,
        exclude_punct: punct,
      });
      if (v.stoplist_id) body.stoplist_id = v.stoplist_id;
    }
    if (method === "keywords") {
      const items = (v.items as string[] | undefined)?.map((x) => x.trim()).filter(Boolean) ?? [];
      Object.assign(body, {
        profile: "platform",
        target: submitTarget,
        reference: v.reference,
        unit: v.unit ?? "word",
        likelihood: v.likelihood ?? "ll2",
        threshold: items.length ? "all" : (v.threshold ?? "all"),
        measure: v.measure ?? "ll",
        min_freq: v.min_freq ?? 3,
        top: v.top ?? 200,
        exclude_punct: punct,
        direction: v.direction ?? "positive",
      });
      if (v.stoplist_id) body.stoplist_id = v.stoplist_id;
      if (items.length) body.items = items;
    }
    if (method === "distribution") Object.assign(body, { scope: submitScope, query: String(v.query).trim(), field: v.field, bins: v.field === "position" ? v.bins : undefined });
    if (method === "breakdown")
      Object.assign(body, { profile: "platform", scope: submitScope, query: String(v.query).trim(), by: v.by === "meta" ? `meta:${v.by_field}` : v.by, top: v.top, min_freq: v.min_freq });
    if (method === "translations")
      Object.assign(body, {
        scope: submitScope,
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
  const minRange = (
    <Form.Item name="min_range" label="最低文档数" initialValue={1}>
      <InputNumber min={1} className="mono" style={{ width: 96 }} />
    </Form.Item>
  );
  const stoplistField = (
    <Form.Item name="stoplist_id" label="停用词表" className="wide" rules={[stoplistExists]}>
      <StoplistSelect projectId={projectId} editable={editable} saved={savedStoplist} />
    </Form.Item>
  );
  const top = (n: number) => (
    <Form.Item name="top" label="显示" initialValue={n}>
      <Select options={TOP_OPTIONS} style={{ width: 96 }} />
    </Form.Item>
  );
  const antconcQueryRule = {
    validator: (_: unknown, val?: string) => {
      if (!isAntconc || !val || !val.trim()) return Promise.resolve();
      const res = checkAntconcQuery(val);
      return res.ok ? Promise.resolve() : Promise.reject(new Error(res.message));
    },
  };
  const unsupportedHelp = (
    <span>
      AntConc 口径不支持词性等条件{" "}
      <button type="button" className="wordlink" onClick={() => applyProfileSwitch("platform", true)}>
        切换到平台口径
      </button>
    </span>
  );
  const isUnsupportedQuery = (val?: string) => {
    if (!isAntconc || !val?.trim()) return false;
    const res = checkAntconcQuery(val);
    return !res.ok && res.code === "ANTCONC_QUERY_UNSUPPORTED";
  };
  const nodeUnsupported = method === "collocations" && isUnsupportedQuery(watchedNode);
  const queryUnsupported = method === "breakdown" && isUnsupportedQuery(watchedQuery);
  const zeroWindow = isAntconc && method === "collocations" && (watchedWinL ?? 5) === 0 && (watchedWinR ?? 5) === 0;
  const zeroWindowRule = {
    validator: () => {
      if (!isAntconc || method !== "collocations") return Promise.resolve();
      const wl = Number(form.getFieldValue("window_left") ?? 5);
      const wr = Number(form.getFieldValue("window_right") ?? 5);
      return wl === 0 && wr === 0 ? Promise.reject(new Error("左右窗口不能都为 0")) : Promise.resolve();
    },
  };

  // 译法 queries are one word or two: one column, so its six fields fit one row
  const queryField = (placeholder: string, wideCls?: string) => (
    <Form.Item
      name="query"
      label="查询式"
      className={wideCls ?? (method === "translations" ? undefined : "wide")}
      rules={[{ required: true, whitespace: true, message: "请输入查询式" }, ...(isAntconc && method === "breakdown" ? [antconcQueryRule] : [])]}
      validateStatus={queryUnsupported ? "error" : undefined}
      help={queryUnsupported ? unsupportedHelp : undefined}
    >
      <Input className="mono" style={{ width: 200 }} placeholder={placeholder} />
    </Form.Item>
  );
  const defaultMinFreq =
    method === "frequency" || method === "breakdown"
      ? 1
      : method === "ngrams"
        ? isAntconc
          ? 1
          : 2
        : method === "translations"
          ? 2
          : (method === "keywords" || method === "collocations") && isAntconc
            ? 1
            : 3;

  const antconcMetaOptions = (() => {
    const opts = fieldOptions.map((o) => ({ value: `meta:${o.value}`, label: o.label }));
    if (isAntconc && method === "breakdown" && typeof by === "string" && by.startsWith("meta:") && !opts.some((o) => o.value === by)) {
      opts.unshift({ value: by, label: fieldLabel(by.slice(5)) });
    }
    return opts;
  })();

  const missingTarget = method === "keywords" && !effectiveRange;
  const missingRef = method === "keywords" && !ref;
  const sameRef = method === "keywords" && !!effectiveRange && !!ref && !isWordlistRef(ref) && sameNormalizedScope(effectiveRange, ref);
  const indexBlock = antconcIndexBlockReason(effectiveProfile, method === "keywords" ? [scopeCorpus, refCorpus] : [scopeCorpus]);
  const blockedReason = notParallel
    ? "仅平行语料"
    : missingTarget
      ? "先在顶部选择目标范围"
      : missingRef
        ? "先选择参照"
        : sameRef
          ? "参照与目标相同"
          : indexBlock;

  const showFoot = hasProfile || punctOption || caseOption;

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
          for (const k of Object.keys(changed)) {
            if (k === "scope" || k === "target") continue;
            draft.touched.add(k);
            draft.editedOnVisit = true;
          }
          syncFromForm();
        }}
        checks={
          showFoot ? (
            <>
              {hasProfile && (
                <span className="profile-bar">
                  <Segmented
                    size="small"
                    value={effectiveProfile}
                    options={PROFILE_OPTIONS}
                    onChange={(v) => applyProfileSwitch(v as StatProfile, true)}
                  />
                  <Tip title={PROFILE_COMPARE_TIP}>
                    <button type="button" className="profile-help" aria-label="口径对照">
                      ?
                    </button>
                  </Tip>
                </span>
              )}
              {isAntconc && method === "keywords" && (
                <Form.Item name="show_negative" valuePropName="checked" initialValue={false} className="chk">
                  <Checkbox>显示负关键词</Checkbox>
                </Form.Item>
              )}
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
                profile={effectiveProfile}
                value={ref}
                onChange={(next) => {
                  form.setFieldValue("reference", next);
                  draft.touched.add("reference");
                  draft.editedOnVisit = true;
                  syncFromForm();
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
        {method === "collocations" && (
          <Form.Item
            name="node"
            label={isAntconc ? "节点" : "节点词"}
            className="wide"
            rules={[{ required: true, whitespace: true, message: "请输入查询式" }, ...(isAntconc ? [antconcQueryRule] : [])]}
            validateStatus={nodeUnsupported ? "error" : undefined}
            help={nodeUnsupported ? unsupportedHelp : undefined}
          >
            <Input className="mono" style={{ width: 150 }} placeholder={isAntconc ? "waste / st*e" : "翻译/v"} />
          </Form.Item>
        )}
        {method === "distribution" && queryField(queryExample(scopeCorpus, effectiveProfile))}
        {method === "breakdown" &&
          queryField(
            isAntconc ? "对应 AntConc 的 Cluster 及带检索词的 Word / N-Gram，如 st*e、* * * waste" : "翻译/v",
            isAntconc ? "span3" : "wide",
          )}
        {method === "translations" && queryField("翻译")}
        {method === "breakdown" &&
          (isAntconc ? (
            <Form.Item name="by" label="分解方式" initialValue="word">
              <Select
                style={{ width: 140 }}
                loading={fields.isFetching}
                options={[
                  { value: "word", label: "按词形" },
                  { value: "left1", label: "左一词" },
                  { value: "right1", label: "右一词" },
                  ...(antconcMetaOptions.length ? [{ label: "元数据字段", options: antconcMetaOptions }] : []),
                ]}
              />
            </Form.Item>
          ) : (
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
          ))}
        {method === "ngrams" && (
          <Form.Item name="n" label="n" initialValue={2}>
            <Select options={[2, 3, 4].map((n) => ({ value: n, label: String(n) }))} style={{ width: 72 }} />
          </Form.Item>
        )}
        {!isAntconc && method !== "distribution" && method !== "breakdown" && (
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
        {!isAntconc && (method === "collocations" || (method === "frequency" && !labelUnit)) && (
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
              <Input className="mono" placeholder={isAntconc ? "waste" : "文化"} style={{ width: 120 }} allowClear />
            </Form.Item>
            {!isAntconc && (
              <Form.Item name="pos_pattern" label="词性模式" className="wide">
                <Input className="mono" placeholder="VERB NOUN" style={{ width: 160 }} />
              </Form.Item>
            )}
          </>
        )}
        {method === "collocations" &&
          (isAntconc ? (
            <>
              {/* 窗口“左 [5] — 右 [5]” (frontend-design.md 4.16.6): one field, both inputs red when both are 0 */}
              <Form.Item label="窗口" className="wide win-pair" validateStatus={zeroWindow ? "error" : undefined} help={zeroWindow ? "左右窗口不能都为 0" : undefined}>
                <span className="win-pair-row">
                  <span>左</span>
                  <Form.Item name="window_left" noStyle initialValue={5} rules={[zeroWindowRule]} dependencies={["window_right"]}>
                    <InputNumber min={0} max={10} precision={0} className="mono" aria-label="左窗口" status={zeroWindow ? "error" : undefined} />
                  </Form.Item>
                  <span>—</span>
                  <span>右</span>
                  <Form.Item name="window_right" noStyle initialValue={5}>
                    <InputNumber min={0} max={10} precision={0} className="mono" aria-label="右窗口" status={zeroWindow ? "error" : undefined} />
                  </Form.Item>
                </span>
              </Form.Item>
              <Form.Item name="likelihood" label="似然公式" initialValue="ll4">
                <Select options={LIKELIHOOD_OPTIONS} style={{ width: 124 }} />
              </Form.Item>
              <Form.Item name="threshold" label="显著性" className="wide" initialValue="p05_bonf">
                <Select options={THRESHOLD_OPTIONS} style={{ width: 196 }} />
              </Form.Item>
              <Form.Item name="effect" label="效应量" initialValue="mi">
                <Select options={COLLOCATION_EFFECT_OPTIONS} style={{ width: 120 }} />
              </Form.Item>
            </>
          ) : (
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
          ))}
        {method === "keywords" && (
          <>
            <Form.Item name="likelihood" label="似然公式" initialValue={isAntconc ? "ll4" : "ll2"}>
              <Select options={LIKELIHOOD_OPTIONS} style={{ width: 124 }} />
            </Form.Item>
            <Form.Item name="threshold" label="显著性" className="wide" initialValue={isAntconc ? "p05_bonf" : "all"}>
              <Select options={THRESHOLD_OPTIONS} style={{ width: 196 }} disabled={itemsMode} />
            </Form.Item>
            {isAntconc ? (
              <Form.Item name="effect" label="效应量" initialValue="dice">
                <Select options={EFFECT_OPTIONS} style={{ width: 120 }} />
              </Form.Item>
            ) : (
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
                  className="wide"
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
        {isAntconc && PROFILE_METHODS.includes(method) && minRange}
        {!isAntconc && method !== "distribution" && top(method === "translations" ? 100 : 200)}
        {STOPLIST_METHODS.includes(method) && stoplistField}
      </ParamsCard>
      {hasProfile && (
        <AntconcIndexNotice
          profile={effectiveProfile}
          corpora={method === "keywords" ? [scopeCorpus, refCorpus] : [scopeCorpus]}
          projectId={projectId}
          project={project.data}
          me={me.data}
          isDemo={isDemo}
        />
      )}
      {method === "keywords" && (
        <>
          <KeywordLanguageWarning
            target={effectiveRange}
            reference={ref}
            corpora={allCorpora}
            subcorpora={allSubs}
            wordlists={wordlists.data ?? []}
          />
          <ScriptWarning projectId={projectId} target={effectiveRange} reference={ref} />
        </>
      )}
      <IndexPendingNote corpus={scopeCorpus?.index_pending ? scopeCorpus : method === "keywords" ? refCorpus : null} />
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

function ResultView({
  stat,
  projectId,
  chartRef,
  recomputeBlockedReason,
  onChartStateChange,
  onRerun,
  onRecompute,
  onRelaxThreshold,
  otherRange,
}: {
  stat: StatResult;
  projectId: string;
  chartRef: React.Ref<EChartHandle>;
  recomputeBlockedReason?: string | null;
  onChartStateChange?: (offReason: string | null) => void;
  onRerun?: () => void;
  onRecompute?: (s: StatResult) => void;
  onRelaxThreshold?: (s: StatResult) => void;
  /** The result's range is not the project's current range (null name: none chosen); 切换到此范围 switches to it. */
  otherRange?: { current: string | null; onSwitch: () => void } | null;
}) {
  const [view, setView] = useState<"network" | "bar">("network");
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [appendix, setAppendix] = useState(false);
  const [page, setPage] = useState(1);
  const [showHidden, setShowHidden] = useState(false);
  const exporter = useExportJob(projectId);
  const corpora = useCorpora(projectId);
  const profile = statProfile(stat);
  const isAntconc = profile === "antconc";
  const hasProfileTag = PROFILE_TAG_METHODS.includes(stat.method);
  const p = stat.params as Body;
  const stoplist = p.stoplist as StoplistSnapshot | null | undefined;
  const stoplists = useStoplists(projectId, !!stoplist);
  const stoplistDeleted = !!stoplist && !!stoplists.data && !stoplists.data.some((s) => s.id === stoplist.id);

  const isDefaultSlice = page === 1 && !showHidden;
  const paged = useStatPage(stat.id, page, showHidden, isAntconc);
  const sliceLoading = isAntconc && !isDefaultSlice && paged.isPending;
  const sliceError = isAntconc && !isDefaultSlice ? paged.error : null;
  const pageStat = isAntconc ? (isDefaultSlice ? stat : (paged.data ?? stat)) : stat;
  const paging = isAntconc ? (isDefaultSlice ? stat.paging : paged.data?.paging) : stat.paging;

  // Platform results return all stored rows (up to top) with `hidden: boolean`; filter client-side while preserving rank.
  let tableStat = pageStat;
  let tableRanks: number[] | undefined;
  if (!isAntconc && !showHidden && stat.rows.some((r) => r.hidden)) {
    const kept = stat.rows.map((row, idx) => ({ row, rank: idx + 1 })).filter((e) => !e.row.hidden);
    tableStat = { ...stat, rows: kept.map((e) => e.row) };
    tableRanks = kept.map((e) => e.rank);
  }

  const corpus = corpora.data?.items.find((c) => c.id === stat.scope.corpus_id);
  const measure =
    stat.method === "collocations"
      ? String(((p as { measures?: string[] }).measures ?? ["logdice"])[0])
      : stat.method === "translations"
        ? String(p.measure ?? "dice")
        : undefined;
  const runExport = (format: "csv" | "xlsx") => exporter.start({ url: `/stats/${stat.id}/export`, body: { format }, label: format.toUpperCase() });

  const t = stat.totals;
  const n = (v: number) => <span className="num">{fmt(v)}</span>;
  const snapTarget = ((p.snapshot as { target?: { antconc_version?: string } } | undefined)?.target) ?? undefined;
  const oldIndex = isAntconc
    ? !!corpus?.antconc_index?.version && !!snapTarget?.antconc_version && corpus.antconc_index.version !== snapTarget.antconc_version
    : !!corpus && corpus.index_version != null && stat.index_version != null && String(corpus.index_version) !== String(stat.index_version);

  const parts: React.ReactNode[] = [];
  if (isAntconc && stat.method === "frequency") {
    parts.push(resultScopeName(stat));
    parts.push(<>{n(t.tokens ?? 0)} 词次</>);
    parts.push(<>{n(t.types ?? 0)} 词种</>);
    parts.push(
      <>
        TTR <span className="num">{fmtPct(t.ttr)}</span>
      </>,
    );
    if (t.docs != null) parts.push(<>{n(t.docs)} 篇</>);
    parts.push("不区分大小写");
    if (!oldIndex && corpus?.meta?.indexed_at) {
      parts.push(<span title={`索引更新于 ${fmtTime(corpus.meta.indexed_at)}`}>索引更新 {shortAge(corpus.meta.indexed_at)}</span>);
    }
    parts.push(<span title={`计算于 ${fmtTime(stat.created_at)}`}>{shortAge(stat.created_at, true)}</span>);
  } else if (isAntconc && stat.method === "keywords") {
    const refInfo = (p.reference as { name?: string; wordlist?: string } | undefined) ?? {};
    const th = String(t.threshold ?? p.threshold ?? "p05_bonf");
    parts.push(
      <>
        目标 {resultScopeName(stat)} {n(t.target_docs ?? 0)} 篇 {n(t.target_tokens ?? 0)} 词次
      </>,
    );
    parts.push(
      <>
        参照 {refInfo.name ?? "参照"} {n(t.ref_docs ?? 0)} 篇 {n(t.ref_tokens ?? 0)} 词次
        {refInfo.wordlist ? "（沿用 AntConc 计数，含标点）" : ""}
      </>,
    );
    parts.push(likelihoodLabel(t.likelihood ?? p.likelihood));
    if (th === "all") {
      parts.push(<>全部显示（{n(t.m ?? 0)} 个候选）</>);
    } else if (th.endsWith("_bonf")) {
      parts.push(
        <>
          {thresholdShortLabel(th)}（{n(t.m ?? 0)} 个候选
          {t.critical != null ? (
            <>
              ，LL ≥ <span className="num">{fmtFixed(t.critical, 3)}</span>
            </>
          ) : null}
          ）
        </>,
      );
    } else {
      parts.push(
        <>
          {thresholdShortLabel(th)}
          {t.critical != null ? (
            <>
              （LL ≥ <span className="num">{fmtFixed(t.critical, 3)}</span>）
            </>
          ) : null}
        </>,
      );
    }
    parts.push(effectLabel(t.effect ?? p.effect));
    parts.push(<span title={`计算于 ${fmtTime(stat.created_at)}`}>{shortAge(stat.created_at, true)}</span>);
  } else if (isAntconc && stat.method === "ngrams") {
    if ((t.tokens ?? 0) === 0) {
      parts.push(resultScopeName(stat));
      parts.push(<>0 词次</>);
      parts.push(<>0 词种</>);
      parts.push(<>TTR —</>);
    } else {
      const ng = Number(p.n ?? 2);
      parts.push(resultScopeName(stat));
      parts.push(
        <>
          <span className="num">{ng}</span>-gram {n(t.ngram_tokens ?? 0)} 个
        </>,
      );
      parts.push(<>种数 {n(t.types ?? 0)}</>);
      parts.push("文档内跨句、跨标点");
      parts.push("不区分大小写");
    }
    parts.push(<span title={`计算于 ${fmtTime(stat.created_at)}`}>{shortAge(stat.created_at, true)}</span>);
  } else if (isAntconc && stat.method === "collocations") {
    const wl = Number(t.window_left ?? p.window_left ?? 5);
    const wr = Number(t.window_right ?? p.window_right ?? 5);
    const th = String(t.threshold ?? p.threshold ?? "p05_bonf");
    parts.push(resultScopeName(stat));
    parts.push(
      <>
        节点「{String(p.node ?? "")}」{n(t.node_hits ?? 0)} 次
      </>,
    );
    parts.push(
      <>
        窗口 左 {n(wl)} — 右 {n(wr)}
      </>,
    );
    parts.push("文档内跨句");
    parts.push(likelihoodLabel(t.likelihood ?? p.likelihood));
    if (th === "all") {
      parts.push(<>全部显示（{n(t.m ?? 0)} 个搭配词）</>);
    } else if (th.endsWith("_bonf")) {
      parts.push(
        <>
          {thresholdShortLabel(th)}（{n(t.m ?? 0)} 个搭配词
          {t.critical != null ? (
            <>
              ，LL ≥ <span className="num">{fmtFixed(t.critical, 3)}</span>
            </>
          ) : null}
          ）
        </>,
      );
    } else {
      parts.push(
        <>
          {thresholdShortLabel(th)}
          {t.critical != null ? (
            <>
              （LL ≥ <span className="num">{fmtFixed(t.critical, 3)}</span>）
            </>
          ) : null}
        </>,
      );
    }
    parts.push(effectLabel(t.effect ?? p.effect ?? "mi"));
    parts.push(<span title={`计算于 ${fmtTime(stat.created_at)}`}>{shortAge(stat.created_at, true)}</span>);
  } else if (isAntconc && stat.method === "breakdown") {
    const byVal = String(p.by ?? "word");
    const byDesc =
      byVal === "word"
        ? "按词形"
        : byVal === "left1"
          ? "左一词"
          : byVal === "right1"
            ? "右一词"
            : byVal.startsWith("meta:")
              ? `按 ${fieldText(byVal.slice(5))}`
              : byVal;
    parts.push(resultScopeName(stat));
    parts.push(
      <>
        「{String(p.query ?? "")}」{byDesc}
      </>,
    );
    parts.push(<>命中 {n(t.hits ?? 0)} 次</>);
    parts.push(
      <>
        计入 {n(t.counted ?? t.hits ?? 0)} 次{byVal === "left1" || byVal === "right1" ? "（文档首尾无邻词的不计）" : ""}
      </>,
    );
    parts.push(<>{n(t.rows_total ?? stat.row_count)} 种</>);
    parts.push(<span title={`计算于 ${fmtTime(stat.created_at)}`}>{shortAge(stat.created_at, true)}</span>);
  } else {
    parts.push(resultScopeName(stat));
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
    if (stat.method === "keywords") {
      const hasItems = Array.isArray(p.items) && p.items.length > 0;
      if (hasItems) parts.push(`指定 ${(p.items as unknown[]).length} 词`);
      else if (p.direction && p.direction !== "positive") parts.push(DIRECTIONS.find((d) => d.value === p.direction)?.label ?? String(p.direction));
      if (p.likelihood === "ll4") parts.push("四项式 LL");
      if (!hasItems && typeof p.threshold === "string" && p.threshold !== "all") {
        parts.push(
          <>
            {thresholdShortLabel(p.threshold)}
            {t.critical != null ? (
              <>
                （LL ≥ <span className="num">{fmtFixed(t.critical, 2)}</span>）
              </>
            ) : null}
          </>,
        );
      }
    }
    if (stat.method === "translations") {
      if (t.target_language) parts.push(`译文 ${t.target_language}`);
      if (t.hit_sentences != null) parts.push(<>命中句 {n(t.hit_sentences)}</>);
      if (t.aligned_sentences != null) parts.push(<>有对齐 {n(t.aligned_sentences)}</>);
      if (t.unaligned) parts.push(<>无对齐 {n(t.unaligned)}</>);
    }
    if (stat.method === "ngrams" && typeof p.contains === "string" && p.contains) parts.push(`含“${p.contains}”`);
    if (p.case_sensitive === true) parts.push("区分大小写");
    if (p.exclude_punct === true) parts.push(<>已排除标点和数字{t.excluded_tokens != null && <> {n(t.excluded_tokens)} 词</>}</>);
    if (!oldIndex && corpus?.meta?.indexed_at) parts.push(<span title={`索引更新于 ${fmtTime(corpus.meta.indexed_at)}`}>索引 {shortAge(corpus.meta.indexed_at)}</span>);
    parts.push(<span title={`计算于 ${fmtTime(stat.created_at)}`}>{shortAge(stat.created_at, true)}</span>);
  }

  // Stoplist hidden summary & switch (both profiles, frontend-design.md 4.16.4)
  if (stoplist) {
    const hiddenCount = t.hidden ?? 0;
    parts.push(
      <span className="row" style={{ display: "inline-flex", gap: 8 }}>
        <span>
          停用词表「{stoplist.name}」{stoplistDeleted ? "（已删除）" : ""}隐藏 {n(hiddenCount)} 项，总词数不变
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

  if (!isAntconc && hasProfileTag && onRecompute) {
    const offReason = recomputeOffReason(stat) ?? recomputeBlockedReason ?? null;
    parts.push(
      offReason ? (
        <Tip title={offReason}>
          <span className="tip-host">
            <button className="btn xs" type="button" disabled>
              按 AntConc 口径重算
            </button>
          </span>
        </Tip>
      ) : (
        <DemoGuard action="statsCompute">
          <button className="btn xs" type="button" onClick={() => onRecompute(stat)}>
            按 AntConc 口径重算
          </button>
        </DemoGuard>
      ),
    );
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

  const expectedSliceTotal =
    paging?.total ??
    (showHidden
      ? t.truncated
        ? Math.min(200_000, t.rows_total ?? stat.row_count)
        : (t.rows_total ?? stat.row_count)
      : (stat.paging?.total ?? t.rows_visible ?? stat.row_count));
  const slicePageSize = paging?.page_size ?? stat.paging?.page_size ?? ANTCONC_PAGE_SIZE;
  const antconcShownTotal = showHidden
    ? (paging?.total ?? (t.truncated ? Math.min(200_000, t.rows_total ?? stat.row_count) : (t.rows_total ?? stat.row_count)))
    : (t.rows_visible ?? stat.row_count);
  const isNegativeKw = isAntconc && stat.method === "keywords" && !!(t.negative || p.show_negative === true);

  // head: one row (method, profile tag, rows count, 方法说明, 导出 ▾), then the meta line and, for a result of
  // another range, its own line with 切换到此范围
  const head = (
    <>
      <div className="card-head res-head">
        <h2>{stat.method === "ngrams" ? `${(p as { n?: number }).n ?? ""}-gram` : methodLabels[stat.method]}</h2>
        {hasProfileTag && (
          <span className={`tag ${isAntconc ? "t-info" : "t-gray"}`}>
            {isAntconc ? "AntConc 口径" : "平台口径"}
          </span>
        )}
        {isNegativeKw && <span className="tag t-line">负关键词</span>}
        <span className="res-count">
          <span className="num">
            {isAntconc ? (
              fmt(antconcShownTotal)
            ) : (
              <>
                {fmt(tableStat.rows.length)}
                {stat.row_count > tableStat.rows.length ? ` / ${fmt(stat.row_count)}` : ""}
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
          <span className="tag t-warn">{otherRange.current ? `与当前范围「${otherRange.current}」不同` : "未选当前范围"}</span>
          <button className="btn xs ghost" type="button" onClick={otherRange.onSwitch}>
            切换到此范围
          </button>
        </div>
      )}
      {notes.length > 0 && (
        <div className="res-note" role="note">
          <Icon name="info" size={14} />
          <span>{notes.join("；")}</span>
        </div>
      )}
    </>
  );

  // Empty table state (stoplist hid all rows, empty words in scope, strict threshold, or general empty)
  const threshold = String(t.threshold ?? p.threshold ?? "");
  const allHiddenByStop = !!stoplist && (t.rows_total ?? 0) > 0 && (t.rows_visible ?? 0) === 0 && !showHidden;
  const emptyWordsScope = isAntconc && (stat.method === "frequency" || stat.method === "ngrams") && (t.tokens ?? 0) === 0;
  const thresholdEmpty = stat.method === "keywords" && (t.rows_total ?? stat.row_count) === 0 && !!threshold && threshold !== "all";
  const collNoNodeHits = isAntconc && stat.method === "collocations" && (t.node_hits ?? 0) === 0;
  const breakdownNoHits = isAntconc && stat.method === "breakdown" && (t.hits ?? 0) === 0;
  const breakdownEdgeOnly =
    isAntconc &&
    stat.method === "breakdown" &&
    (t.hits ?? 0) > 0 &&
    (t.rows_total ?? stat.row_count) === 0 &&
    (p.by === "left1" || p.by === "right1") &&
    // the engine applies the thresholds before counting, so only thresholds of 1 leave the document edges as the reason
    Number(p.min_freq ?? 1) <= 1 &&
    Number(p.min_range ?? 1) <= 1;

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
    } else if (emptyWordsScope) {
      emptyNode = <Empty icon="barchart" text="范围内没有可计数的词（AntConc 口径只计字母组成的词）" />;
    } else if (collNoNodeHits) {
      emptyNode = <Empty icon="barchart" text={`范围内没有「${String(p.node ?? "")}」`} />;
    } else if (isAntconc && stat.method === "collocations") {
      const wl = Number(t.window_left ?? p.window_left ?? 5);
      const wr = Number(t.window_right ?? p.window_right ?? 5);
      emptyNode = <Empty icon="barchart" text={`在当前门槛与窗口（左 ${wl} — 右 ${wr}）下没有搭配词`} />;
    } else if (breakdownNoHits) {
      emptyNode = <Empty icon="barchart" text={`范围内没有「${String(p.query ?? "")}」`} />;
    } else if (breakdownEdgeOnly) {
      emptyNode = <Empty icon="barchart" text={`${fmt(t.hits!)} 次命中都在文档首尾，没有${p.by === "left1" ? "左一词" : "右一词"}`} />;
    } else if (isAntconc && stat.method === "breakdown") {
      emptyNode = <Empty icon="barchart" text="当前门槛下没有结果" />;
    } else if (thresholdEmpty) {
      const critText = t.critical != null ? `（LL ≥ ${fmtFixed(t.critical, isAntconc ? 3 : 2)}）` : "";
      emptyNode = (
        <Empty icon="barchart" text={`在 ${thresholdShortLabel(threshold)}${critText}下没有关键词`}>
          {threshold !== "p05" && onRelaxThreshold && (
            <DemoGuard action="statsCompute">
              <button className="btn s" type="button" onClick={() => onRelaxThreshold(stat)}>
                改为 p &lt; 0.05（不校正）
              </button>
            </DemoGuard>
          )}
        </Empty>
      );
    } else if (isAntconc) {
      emptyNode = <Empty icon="barchart" text={`当前条件下无结果（AntConc 口径 · 共 ${fmt(t.tokens ?? t.target_tokens ?? 0)} 词次）`} />;
    } else {
      emptyNode = <Empty icon="barchart" text={`当前参数下无结果${(p as { min_freq?: number }).min_freq ? `（最低频次 ${(p as { min_freq?: number }).min_freq}）` : ""}`} />;
    }
  }

  const highlightCol =
    isAntconc && (stat.method === "keywords" || stat.method === "collocations")
      ? "likelihood"
      : measure && measureKey(measure);

  const pagerNode =
    isAntconc && expectedSliceTotal > slicePageSize ? (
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
      ) : (
        <>
          <div className="stat-scroll">
            <StatTable
              stat={tableStat}
              projectId={projectId}
              highlight={highlightCol}
              selectedKey={pickedKey}
              cellBar={stat.method === "ngrams" ? "freq" : undefined}
              ranks={tableRanks}
            />
          </div>
          {pagerNode}
        </>
      )}
    </div>
  );
  // keywords and AntConc collocations chart the table page on screen; the 前 10 charts stay on the first page
  const pageChart = stat.method === "keywords" || (isAntconc && stat.method === "collocations");
  const chartStat = pageChart ? tableStat : isAntconc && page > 1 ? stat : tableStat;
  const noPositiveNetwork =
    isAntconc &&
    stat.method === "collocations" &&
    view === "network" &&
    chartStat.rows.length > 0 &&
    !chartStat.rows.some((r) => (num(r.values.effect) ?? 0) > 0);
  const hideChartCard =
    stat.method === "ngrams"
      ? "n-gram 结果没有图表"
      : stat.method === "word_sketch" || stat.method === "sketch_diff"
        ? "按栏显示，没有图表"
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

  const antconcEffectTitle = effectLabel(t.effect ?? p.effect ?? (stat.method === "collocations" ? "mi" : "dice"));
  const collChartMeasureLabel = isAntconc ? antconcEffectTitle : (MEASURE_LABELS[measure ?? "logdice"] ?? measure);
  const chartTitle =
    stat.method === "frequency"
      ? `前 10 · ${stat.columns.some((c) => c.key === "per_million") ? "每百万词" : "频次"}`
      : stat.method === "collocations"
        ? `搭配强度 · ${collChartMeasureLabel}${view === "bar" ? " · 共现" : ""}`
        : stat.method === "keywords"
          ? isAntconc
            ? `${antconcEffectTitle} × LL`
            : "Log Ratio × LL"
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
          {stat.method === "collocations" && view === "network" && !noPositiveNetwork && collChartMeasureLabel && (
            <span className="small muted">距离 · 线宽 · 圆点大小 = {collChartMeasureLabel}</span>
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
        <StatChart ref={chartRef} stat={chartStat} measure={isAntconc && stat.method === "collocations" ? String(t.effect ?? p.effect ?? "mi") : measure} view={view} onPick={setPickedKey} />
      )}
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
              <span className="li-title ellipsis">{summary(s) || paramLine(s)}</span>
              <span className="saved-meta small muted tnum">
                <span className="ellipsis">
                  {s.scope.name} · {statProfile(s) === "antconc" ? "AntConc 口径 · " : ""}{fmt(s.row_count)} 项
                </span>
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
function summary(s: StatResult): string {
  const p = s.params as Record<string, unknown>;
  const isAntconc = statProfile(s) === "antconc";
  const stoplistName = (p.stoplist as StoplistSnapshot | null | undefined)?.name;
  if (isAntconc) {
    if (s.method === "keywords") {
      return joinParts(
        p.likelihood != null && likelihoodLabel(p.likelihood),
        p.threshold != null && thresholdShortLabel(p.threshold),
        p.effect != null && effectLabel(p.effect),
        p.show_negative === true && "负关键词",
        stoplistName && `停用词表「${stoplistName}」`,
      );
    }
    if (s.method === "ngrams") {
      return joinParts(
        p.n != null && p.n !== "" && `${p.n}-gram`,
        Boolean(p.contains) && `含 ${p.contains}`,
        stoplistName && `停用词表「${stoplistName}」`,
      );
    }
    if (s.method === "collocations") {
      return joinParts(
        String(p.node ?? ""),
        `左 ${p.window_left ?? 5} — 右 ${p.window_right ?? 5}`,
        p.likelihood != null && likelihoodLabel(p.likelihood),
        p.threshold != null && thresholdShortLabel(p.threshold),
        p.effect != null && effectLabel(p.effect),
        stoplistName && `停用词表「${stoplistName}」`,
      );
    }
    if (s.method === "breakdown") {
      const byVal = String(p.by ?? "word");
      const byText =
        byVal === "word"
          ? "按词形"
          : byVal === "left1"
            ? "左一词"
            : byVal === "right1"
              ? "右一词"
              : `按${breakdownByLabel(byVal)}`;
      return joinParts(String(p.query ?? ""), Boolean(p.by) && byText);
    }
    return joinParts(stoplistName && `停用词表「${stoplistName}」`);
  }
  const q = (v: unknown) => plainQuery(String(v ?? ""));
  const unit = optText(FREQ_UNIT_OPTIONS, p.unit);
  const pos = p.pos ? posText(p.pos) : "";
  if (s.method === "collocations") return joinParts(q(p.node), p.window != null && p.window !== "" && `±${p.window}`, stoplistName && `停用词表「${stoplistName}」`);
  if (s.method === "distribution") return joinParts(p.query ? q(p.query) : "全部", p.field != null && p.field !== "" && `按${distByText(p.field)}`);
  if (s.method === "ngrams") return joinParts(p.n != null && p.n !== "" && `${p.n}-gram`, unit, Boolean(p.contains) && `含 ${p.contains}`, stoplistName && `停用词表「${stoplistName}」`);
  if (s.method === "keywords") {
    const hasItems = Array.isArray(p.items) && p.items.length > 0;
    return joinParts(
      optText(KEYWORD_MEASURES, p.measure),
      unit,
      p.likelihood === "ll4" && "四项式 LL",
      !hasItems && typeof p.threshold === "string" && p.threshold !== "all" && thresholdShortLabel(p.threshold),
      hasItems && `指定 ${(p.items as unknown[]).length} 词`,
      stoplistName && `停用词表「${stoplistName}」`,
    );
  }
  if (s.method === "breakdown") return joinParts(q(p.query), Boolean(p.by) && `按${breakdownByLabel(String(p.by))}`);
  if (s.method === "translations") return joinParts(q(p.query), unit, optText(TRANSLATION_MEASURES, p.measure));
  if (s.method === "text_metrics") return p.group_by ? `按 ${fieldText(p.group_by)}` : p.sttr_window != null && p.sttr_window !== "" ? `STTR 窗口 ${p.sttr_window} 词` : "";
  if (s.method === "vocab_profile") return p.by ? `按${VOCAB_BY[String(p.by)] ?? ` ${fieldText(p.by)}`}` : "";
  if (s.method === "compare")
    return joinParts(Array.isArray(p.items) ? (p.items as Body[]).map((i) => String(i.label ?? "").trim()).filter(Boolean).join(" / ") : "", Boolean(p.by) && `按 ${fieldText(p.by)}`);
  if (s.method === "word_sketch") return joinParts(String(p.lemma ?? ""), pos);
  if (s.method === "sketch_diff") return joinParts(p.lemma_a || p.lemma_b ? `${p.lemma_a ?? ""} 对 ${p.lemma_b ?? ""}` : "", pos);
  return joinParts(unit, pos, stoplistName && `停用词表「${stoplistName}」`);
}

/** The folded parameter card's line: range, the method's own parameters, cut-offs and options. */
export function paramLine(s: StatResult): string {
  const p = s.params as Body;
  const isAntconc = statProfile(s) === "antconc";
  const refName = s.method === "keywords" ? (p.reference as { name?: string } | undefined)?.name : undefined;
  return joinParts(
    refName ? `${s.scope.name} 对 ${refName}` : s.scope.name,
    summary(s),
    !isAntconc && s.method === "frequency" && typeof p.parts === "string" && p.parts && `部分 ${partsLabel(p.parts)}`,
    // only the cut-offs the method's form offers (the server stores defaults for the others)
    CUTOFF_METHODS.includes(s.method) && typeof p.min_freq === "number" && `最低频次 ${p.min_freq}`,
    isAntconc && typeof p.min_range === "number" && `最低文档数 ${p.min_range}`,
    !isAntconc && CUTOFF_METHODS.includes(s.method) && typeof p.top === "number" && (s.method === "word_sketch" || s.method === "sketch_diff" ? `每栏 ${p.top}` : `显示前 ${p.top}`),
    !isAntconc && p.exclude_punct === true && "排除标点和数字",
    !isAntconc && p.case_sensitive === true && "区分大小写",
  );
}

/** Why the chart export buttons are off; null when a chart is shown. */
function chartOffReason(stat: StatResult | undefined): string | null {
  if (!stat) return "先计算出结果";
  if (stat.method === "ngrams") return "n-gram 结果没有图表";
  if (stat.method === "word_sketch" || stat.method === "sketch_diff") return "按栏显示，没有图表";
  if (!stat.rows.some((r) => !r.hidden) && (stat.totals?.rows_visible ?? 0) === 0) return "没有结果，无图表";
  return null;
}

/** Build a relaxed-threshold keyword request (`threshold: "p05"`) from a stored keyword result. */
function relaxThresholdBody(stat: StatResult, projectId: string, existingStoplistIds?: Set<string>): Body {
  const p = stat.params as Body;
  const profile = statProfile(stat);
  const stopId = (p.stoplist as StoplistSnapshot | null | undefined)?.id;
  const keepStop = stopId && (!existingStoplistIds || existingStoplistIds.has(stopId)) ? { stoplist_id: stopId } : {};
  const target = toScope(p.target) ?? toScope(stat.scope);
  const reference = toKeywordRef(p.reference);
  if (profile === "antconc") {
    return {
      project_id: projectId,
      profile: "antconc",
      target,
      reference,
      likelihood: p.likelihood ?? "ll4",
      threshold: "p05",
      effect: p.effect ?? "dice",
      show_negative: !!p.show_negative,
      min_freq: p.min_freq ?? 1,
      min_range: p.min_range ?? 1,
      ...keepStop,
    };
  }
  return {
    project_id: projectId,
    profile: "platform",
    target,
    reference,
    unit: p.unit ?? "word",
    likelihood: p.likelihood ?? "ll2",
    threshold: "p05",
    measure: p.measure ?? "ll",
    direction: p.direction ?? "positive",
    min_freq: p.min_freq ?? 3,
    top: p.top ?? 200,
    exclude_punct: p.exclude_punct ?? true,
    case_sensitive: p.case_sensitive === true,
    ...keepStop,
  };
}

export default function Stats() {
  const projectId = useProjectId();
  const qc = useQueryClient();
  useStatsPageQuiet(projectId);
  const project = useProject();
  const me = useMe();
  const shell = useShell();
  const { message } = App.useApp();
  const allLayers = useLayers(projectId);
  const alignLayers = (allLayers.data ?? []).filter((l) => l.kind === "alignment" && l.status === "ready");
  const stoplists = useStoplists(projectId);
  const defaultProfile: StatProfile = project.data?.stat_profile ?? "antconc";
  const [pageState, setPageState] = useProjectStatsState(projectId);
  const tab = pageState.tab;
  const setTab = (m: StatMethod) => setPageState((p) => (p.tab === m ? p : { ...p, tab: m }));

  const createDraft = (m: StatMethod): MethodDraft => {
    const initProf: StatProfile = PROFILE_METHODS.includes(m) ? defaultProfile : "platform";
    return {
      profile: initProf,
      profileFixed: false,
      values: cloneFormValues(isP10(m) ? p10Defaults(m) : profileDefaults(m, initProf)),
      touched: new Set<string>(),
      editedOnVisit: false,
      savedStoplist: null,
      savedVocabList: null,
      rev: 0,
    };
  };

  const writeResultIntoDraft = (d: MethodDraft, s: StatResult, nextScope: SearchScope | null | undefined, overrides?: Body) => {
    if (isP10(s.method)) {
      const full: Body = { ...p10Defaults(s.method), ...p10Values(s), ...overrides };
      if (s.method !== "compare" && nextScope) full.scope = nextScope;
      d.profile = "platform";
      d.profileFixed = true;
      d.values = cloneFormValues(full);
      d.touched.clear();
      d.savedVocabList = (s.params as { vocab_list?: MethodDraft["savedVocabList"] } | undefined)?.vocab_list ?? null;
      d.savedStoplist = null;
      d.editedOnVisit = true;
      d.rev += 1;
      return;
    }
    const hasProf = PROFILE_METHODS.includes(s.method);
    const prof: StatProfile = hasProf ? statProfile(s) : "platform";
    const defs = profileDefaults(s.method, prof);
    const vals = formValues(s);
    const full: Body = { ...defs, ...vals, ...overrides };
    const sk = s.method === "keywords" ? "target" : "scope";
    if (nextScope) full[sk] = nextScope;
    d.profile = prof;
    d.profileFixed = true;
    d.values = cloneFormValues(full);
    d.touched.clear();
    const sharedKeys = [
      "min_freq",
      "min_range",
      "stoplist_id",
      "reference",
      "n",
      "contains",
      "node",
      "window",
      "window_left",
      "window_right",
      "query",
      "by",
      "by_field",
      ...(s.method === "keywords" ? (["likelihood", "threshold"] as const) : []),
    ] as const;
    for (const k of sharedKeys) {
      if (full[k] !== undefined && full[k] !== (defs as Body)[k]) d.touched.add(k);
    }
    d.savedStoplist = ((s.params as { stoplist?: StoplistSnapshot } | undefined)?.stoplist) ?? null;
    d.savedVocabList = null;
    d.editedOnVisit = true;
    d.rev += 1;
  };

  const view = useMethodView(projectId, tab, createDraft);
  const [activeProfile, setActiveProfile] = useState<StatProfile>(() =>
    PROFILE_METHODS.includes(tab) ? view.draft.profile : defaultProfile,
  );

  // The parameter card computes on the project range; an opened result's own range (and filter) is only shown.
  const projectScope: SearchScope | null = shell.scope;

  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const allCorpora = corpora.data?.items ?? [];
  const allSubs = subs.data?.items ?? [];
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
  const [savedOpen, setSavedOpen] = useState(false);
  const [tidyOpen, setTidyOpen] = useState(false);
  const [viewChartOff, setViewChartOff] = useState<string | null>(null);
  const chartRef = useRef<EChartHandle>(null);
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const statParam = params.get("stat");
  // Every navigation carrying `?stat=` (identified by `location.key`, including re-clicking the same link) is a fresh open.
  const linkToken = statParam ? `${location.key}:${statParam}` : null;
  const [dismissedLinkToken, setDismissedLinkToken] = useState<string | null>(null);
  const linkPending = linkToken && dismissedLinkToken !== linkToken ? statParam : null;
  const linked = useStatResult(linkPending);

  const applyResultToDraft = (s: StatResult, nextScope: SearchScope | null | undefined, overrides?: Body) => {
    const next = updateMethodView(qc, projectId, s.method, createDraft, (prev) => {
      writeResultIntoDraft(prev.draft, s, nextScope, overrides);
      return { ...prev };
    });
    if (s.method === "keywords") setReference((next.draft.values.reference as KeywordReference | undefined) ?? null);
    if (s.method === tab) setActiveProfile(next.draft.profile);
  };

  /** Rule 3 — Explicit open (drawer, link, or demo first-visit landing): sets `shownStatId`, overwrites snapshot, and clears `pending`.
   * Opening only shows the result: the project range stays and the card stays on it; a result of another range says
   * so and offers 切换到此范围 (switchToResultScope). */
  const openResult = (s: StatResult, handledToken?: string | null) => {
    const nextView = updateMethodView(qc, projectId, s.method, createDraft, (prev) => {
      writeResultIntoDraft(prev.draft, s, shell.scope);
      return { shownStatId: s.id, unfolded: false, draft: prev.draft, pending: null };
    });
    if (s.method === "keywords") setReference((nextView.draft.values.reference as KeywordReference | undefined) ?? null);
    setActiveProfile(nextView.draft.profile);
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
  const statBase = stat && stat.method !== "compare" ? baseScope(resultSearchScope(stat)) : undefined;
  const otherRange = !!statBase && !sameBaseScope(statBase, shell.scope);
  const currentRangeName = describeScope(shell.scope, allCorpora, allSubs).name;
  const landingError = landing ? demoList.error : null;
  const rawError = linkPending ? linked.error : (live.error ?? shown.error ?? landingError);

  const refCorpus =
    tab === "keywords" && reference && !isWordlistRef(reference)
      ? describeScope(reference, allCorpora, allSubs).corpus
      : null;
  const activeCorpora = (tab === "keywords" ? [scopeCorpus, refCorpus] : [scopeCorpus]).filter((c): c is Corpus => !!c);

  // Active failed/pending AntConc recompute on the preserved platform result currently displayed
  const recomputeCtx =
    !linkPending &&
    !running &&
    live.kind === "recompute" &&
    !!live.error &&
    !!live.sourceStatId &&
    stat?.id === live.sourceStatId
      ? (live.context ?? null)
      : null;
  const recomputeCorpora: Corpus[] = recomputeCtx
    ? [
        describeScope(recomputeCtx.scope, allCorpora, allSubs).corpus,
        recomputeCtx.reference && !isWordlistRef(recomputeCtx.reference)
          ? describeScope(recomputeCtx.reference, allCorpora, allSubs).corpus
          : null,
      ].filter((c): c is Corpus => !!c)
    : [];
  const formShownCorpusIds =
    PROFILE_METHODS.includes(tab) && activeProfile === "antconc"
      ? new Set(activeCorpora.map((c) => c.id))
      : new Set<string>();
  const recomputeNoticeCorpora = recomputeCorpora.filter((c) => !formShownCorpusIds.has(c.id));
  const recomputeBlockedReason = recomputeCtx ? antconcIndexBlockReason("antconc", recomputeCorpora) : null;

  const rawCode = errorCode(rawError);
  const isIndexErr = rawCode === "ANTCONC_INDEX_PENDING" || rawCode === "ANTCONC_INDEX_FAILED";
  const suppressIndexError = (() => {
    if (!isIndexErr) return false;
    if (live.kind === "recompute" && recomputeCtx) {
      if (recomputeCorpora.some((c) => c.antconc_index?.state === "building" || c.antconc_index?.state === "failed")) return true;
      if (
        recomputeCorpora.length > 0 &&
        recomputeCorpora.every((c) => c.antconc_index?.state === "ready") &&
        (rawCode === "ANTCONC_INDEX_PENDING" || corpora.dataUpdatedAt >= (live.errorAt ?? 0))
      ) {
        return true;
      }
      return false;
    }
    if (!PROFILE_METHODS.includes(tab) || activeProfile !== "antconc") return true;
    if (live.context) {
      const prevTargetCorpus = describeScope(live.context.scope, allCorpora, allSubs).corpus?.id ?? null;
      const prevRefCorpus =
        live.context.reference && !isWordlistRef(live.context.reference)
          ? (describeScope(live.context.reference, allCorpora, allSubs).corpus?.id ?? null)
          : null;
      const sameCorpora =
        prevTargetCorpus === (scopeCorpus?.id ?? null) && (tab !== "keywords" || prevRefCorpus === (refCorpus?.id ?? null));
      if (!sameCorpora) return true;
    }
    if (activeCorpora.some((c) => c.antconc_index?.state === "building" || c.antconc_index?.state === "failed")) return true;
    if (
      activeCorpora.length > 0 &&
      activeCorpora.every((c) => c.antconc_index?.state === "ready") &&
      (rawCode === "ANTCONC_INDEX_PENDING" || corpora.dataUpdatedAt >= (live.errorAt ?? 0))
    ) {
      return true;
    }
    return false;
  })();
  const error = suppressIndexError ? null : rawError;
  const loading = linkPending ? linked.isPending : (!!view.shownStatId && shown.isPending) || landing;
  const linkGone = !!linkPending && linked.error instanceof ApiError && linked.error.status === 404;

  const buildContext = (targetMethod: StatMethod, body: Body, sourceStat?: StatResult): StatSubmitContext => {
    const src = sourceStat ? (sourceStat.params as Body) : body;
    const prof: StatProfile =
      body.profile === "antconc" || body.profile === "platform"
        ? (body.profile as StatProfile)
        : PROFILE_METHODS.includes(targetMethod)
          ? activeProfile
          : "platform";
    const sc =
      (toScope(targetMethod === "keywords" ? src.target : src.scope) as SearchScope | undefined) ??
      (sourceStat ? (toScope(sourceStat.scope) as SearchScope | undefined) : undefined) ??
      projectScope;
    const ref = targetMethod === "keywords" ? (toKeywordRef(src.reference) ?? reference) : null;
    return { profile: prof, scope: sc, reference: ref };
  };

  const run = (
    body: Body,
    opts: { url?: string; method?: StatMethod; kind?: StatSubmitKind; sourceStat?: StatResult; sourceStatId?: string | null } = {},
  ) => {
    const targetMethod = opts.method ?? tab;
    const ctx = buildContext(targetMethod, body, opts.sourceStat);
    if (linkToken) setDismissedLinkToken(linkToken);
    live.submit(body, {
      url: opts.url,
      method: targetMethod,
      kind: opts.kind ?? "compute",
      sourceStatId: opts.sourceStatId ?? null,
      context: ctx,
    });
  };

  const handleRecompute = (s: StatResult) => {
    run(
      { profile: "antconc" },
      { url: `/stats/${s.id}/recompute`, method: s.method, kind: "recompute", sourceStat: s, sourceStatId: s.id },
    );
  };

  const handleRelaxThreshold = (s: StatResult) => {
    const existingIds = stoplists.data ? new Set(stoplists.data.map((x) => x.id)) : undefined;
    const body = relaxThresholdBody(s, projectId, existingIds);
    const stopId = ((s.params as Body).stoplist as StoplistSnapshot | null | undefined)?.id;
    const overrides: Body = { threshold: "p05" };
    if (stopId && existingIds && !existingIds.has(stopId)) overrides.stoplist_id = undefined;
    applyResultToDraft(s, projectScope, overrides);
    run(body, { method: s.method, kind: "relax", sourceStat: s });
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

  const fold =
    stat && !running
      ? {
          collapsed: !view.unfolded,
          summary: paramLine(stat),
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

  const off = running ? "计算中" : !stat ? "先计算出结果" : (viewChartOff ?? chartOffReason(stat));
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

  const emptyPrompt = PROFILE_METHODS.includes(tab)
    ? `选择参数后点击计算（当前为${activeProfile === "antconc" ? " AntConc 口径" : "平台口径"}）`
    : "设置参数后点“计算”";

  return (
    <>
      <StatsPageJobWatchers projectId={projectId} createDraft={createDraft} />
      <PageHeader
        title="统计"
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
              draft={view.draft}
              scope={projectScope}
              onScope={shell.setScope}
              running={running}
              onRun={(b) => run(b)}
              fold={fold}
            />
          ) : (
            <MethodForm
              method={tab}
              projectId={projectId}
              draft={view.draft}
              defaultProfile={defaultProfile}
              onProfileChange={setActiveProfile}
              scope={projectScope}
              onScope={shell.setScope}
              reference={reference}
              onReference={setReference}
              referenceNote={
                !reference && refNoteFor && sameNormalizedScope(refNoteFor, projectScope)
                  ? "原结果的目标是该语料的筛选部分，参数卡不带筛选，请另选参照"
                  : undefined
              }
              running={running}
              onRun={(b) => run(b)}
              fold={fold}
            />
          )}
          {recomputeCtx && recomputeNoticeCorpora.length > 0 && (
            <AntconcIndexNotice
              profile="antconc"
              corpora={recomputeNoticeCorpora}
              projectId={projectId}
              project={project.data}
              me={me.data}
              isDemo={isDemo}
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
          {!running && stat && (
            <ResultView
              key={stat.id}
              stat={stat}
              projectId={projectId}
              chartRef={chartRef}
              recomputeBlockedReason={recomputeBlockedReason}
              onChartStateChange={setViewChartOff}
              onRerun={() => run(storedRequest(stat, projectId), { method: stat.method, sourceStat: stat })}
              onRecompute={handleRecompute}
              onRelaxThreshold={handleRelaxThreshold}
              otherRange={otherRange ? { current: shell.scope ? currentRangeName : null, onSwitch: () => switchToResultScope(stat) } : null}
            />
          )}
          {!running && !stat && !error && (loading ? <Skeleton rows={6} /> : <Empty icon="sigma" text={emptyPrompt} />)}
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
