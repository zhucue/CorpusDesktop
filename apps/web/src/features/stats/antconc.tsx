import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Select } from "antd";
import {
  api,
  errorText,
  type CollocationEffect,
  type Corpus,
  type Job,
  type KeywordEffect,
  type KeywordLikelihood,
  type KeywordReference,
  type Project,
  type ReferenceWordlist,
  type SearchScope,
  type StatMethod,
  type StatProfile,
  type StatResult,
  type StatThreshold,
  type Subcorpus,
  type User,
  type WordlistRef,
} from "../../api";
import { Tip } from "../../components/common";
import { Icon } from "../../components/Icon";
import { canEdit, describeScope, sameNormalizedScope, scopeFromKey, scopeKey, useCorpora, useJobCreated, useSubcorpora } from "../../lib/data";
import { fmt } from "../../lib/format";
import { toScope } from "./formParts";
import { languageName } from "./VocabLists";

/** Methods whose parameter card shows the AntConc / 平台口径 segmented switch (frontend-design.md 4.16.1). */
export const PROFILE_METHODS: StatMethod[] = ["frequency", "keywords", "ngrams", "collocations", "breakdown"];

/** Methods that carry a profile concept and show the profile tag on saved results (frontend-design.md 4.16.1). */
export const PROFILE_TAG_METHODS: StatMethod[] = ["frequency", "keywords", "ngrams", "collocations", "breakdown"];

export const PROFILE_OPTIONS: { value: StatProfile; label: string }[] = [
  { value: "antconc", label: "AntConc 口径" },
  { value: "platform", label: "平台口径" },
];

export const PROFILE_COMPARE_TIP = (
  <div className="col" style={{ gap: 4 }}>
    <div>词与总词数：AntConc 口径只计字母串（不含数字与标点）；平台口径计全部词元（含标点与数字）。</div>
    <div>是否跨句：AntConc 口径在文档内跨句计算；平台口径 n-gram 与搭配限定在句内。</div>
    <div>关键词似然公式：AntConc 口径默认四项式 LL；平台口径默认二项式 LL。</div>
  </div>
);

export const LIKELIHOOD_OPTIONS: { value: KeywordLikelihood; label: string }[] = [
  { value: "ll4", label: "四项式 LL" },
  { value: "ll2", label: "二项式 LL" },
];

export const EFFECT_OPTIONS: { value: KeywordEffect; label: string }[] = [
  { value: "dice", label: "Dice" },
  { value: "log_ratio", label: "Log Ratio" },
];

export const COLLOCATION_EFFECT_OPTIONS: { value: CollocationEffect; label: string }[] = [
  { value: "mi", label: "MI" },
  { value: "t", label: "T" },
  { value: "dice", label: "Dice" },
  { value: "logdice", label: "LogDice" },
];

export const THRESHOLD_OPTIONS: { value: StatThreshold; label: string; short: string }[] = [
  { value: "p05_bonf", label: "p < 0.05 + Bonferroni", short: "p < 0.05 + Bonferroni" },
  { value: "p01_bonf", label: "p < 0.01 + Bonferroni", short: "p < 0.01 + Bonferroni" },
  { value: "p001_bonf", label: "p < 0.001 + Bonferroni", short: "p < 0.001 + Bonferroni" },
  { value: "p0001_bonf", label: "p < 0.0001 + Bonferroni", short: "p < 0.0001 + Bonferroni" },
  { value: "p05", label: "p < 0.05（LL ≥ 3.84）", short: "p < 0.05" },
  { value: "p01", label: "p < 0.01（LL ≥ 6.63）", short: "p < 0.01" },
  { value: "p001", label: "p < 0.001（LL ≥ 10.83）", short: "p < 0.001" },
  { value: "p0001", label: "p < 0.0001（LL ≥ 15.14）", short: "p < 0.0001" },
  { value: "all", label: "全部显示", short: "全部显示" },
];

export const likelihoodLabel = (v: unknown) => (v === "ll2" ? "二项式 LL" : "四项式 LL");
export const effectLabel = (v: unknown) => {
  if (v === "log_ratio") return "Log Ratio";
  if (v === "mi") return "MI";
  if (v === "t") return "T";
  if (v === "logdice") return "LogDice";
  return "Dice";
};
export const thresholdShortLabel = (v: unknown) => THRESHOLD_OPTIONS.find((o) => o.value === v)?.short ?? String(v ?? "");

const ANTCONC_UNSUPPORTED_CHARS = new Set([..."/{}[]$+\\()#@~^"]);
const ANTCONC_STOP_CHARS = new Set([..."|\"", ...ANTCONC_UNSUPPORTED_CHARS]);

export type AntconcQueryCheck =
  | { ok: true }
  | { ok: false; code: "ANTCONC_QUERY_UNSUPPORTED" | "QUERY_INVALID"; message: string; position: number };

/** Client-side check matching engine/query/antconc.py `parse` (contracts/p13.md §4.7). */
export function checkAntconcQuery(raw: string): AntconcQueryCheck {
  const text = raw ?? "";
  const tokens: ("or" | "atom")[] = [];
  const positions: number[] = [];
  let i = 0;
  const n = text.length;
  let chunkStart = true;
  while (i < n) {
    const c = text[i];
    if (/\s/.test(c)) {
      i += 1;
      chunkStart = true;
      continue;
    }
    if (ANTCONC_UNSUPPORTED_CHARS.has(c) || (c === "-" && chunkStart)) {
      return { ok: false, code: "ANTCONC_QUERY_UNSUPPORTED", message: "AntConc 口径不支持词性等条件", position: i };
    }
    const start = i;
    chunkStart = false;
    if (c === "|") {
      tokens.push("or");
      positions.push(i);
      i += 1;
      continue;
    }
    if (c === '"') {
      const j = text.indexOf('"', i + 1);
      if (j < 0) return { ok: false, code: "QUERY_INVALID", message: "引号未闭合", position: i };
      if (j === i + 1) return { ok: false, code: "QUERY_INVALID", message: "引号内为空", position: i };
      const inner = text.slice(i + 1, j);
      const slash = inner.indexOf("\\");
      if (slash >= 0) {
        return { ok: false, code: "ANTCONC_QUERY_UNSUPPORTED", message: "AntConc 口径不支持词性等条件", position: i + 1 + slash };
      }
      i = j + 1;
      if (i < n && ANTCONC_UNSUPPORTED_CHARS.has(text[i])) {
        return { ok: false, code: "ANTCONC_QUERY_UNSUPPORTED", message: "AntConc 口径不支持词性等条件", position: i };
      }
      tokens.push("atom");
      positions.push(start);
      continue;
    }
    let j = i;
    while (j < n && !/\s/.test(text[j]) && !ANTCONC_STOP_CHARS.has(text[j])) j += 1;
    if (j < n && ANTCONC_UNSUPPORTED_CHARS.has(text[j])) {
      return { ok: false, code: "ANTCONC_QUERY_UNSUPPORTED", message: "AntConc 口径不支持词性等条件", position: j };
    }
    i = j;
    tokens.push("atom");
    positions.push(start);
  }
  if (tokens.length === 0) return { ok: false, code: "QUERY_INVALID", message: "查询为空", position: 0 };
  let slots = 0;
  let pendingOr = false;
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k] === "or") {
      if (pendingOr || slots === 0) return { ok: false, code: "QUERY_INVALID", message: "| 两侧须为词", position: positions[k] };
      pendingOr = true;
    } else if (pendingOr) {
      pendingOr = false;
    } else {
      slots += 1;
    }
  }
  if (pendingOr) return { ok: false, code: "QUERY_INVALID", message: "| 两侧须为词", position: positions[positions.length - 1] };
  return { ok: true };
}

export function isWordlistRef(v: unknown): v is WordlistRef {
  return !!v && typeof v === "object" && "wordlist" in v && (v as { wordlist?: unknown }).wordlist === "be06";
}

export function toKeywordRef(v: unknown): KeywordReference | undefined {
  if (isWordlistRef(v)) return { wordlist: "be06" };
  return toScope(v);
}

export function keywordRefKey(v: KeywordReference | null | undefined): string | undefined {
  if (!v) return undefined;
  return isWordlistRef(v) ? `wordlist:${v.wordlist}` : scopeKey(v);
}

export function keywordRefFromKey(k: string): KeywordReference {
  if (k.startsWith("wordlist:")) return { wordlist: "be06" };
  return scopeFromKey(k);
}

export function sameKeywordRef(a: KeywordReference | null | undefined, b: KeywordReference | null | undefined): boolean {
  if (!a || !b) return false;
  if (isWordlistRef(a) || isWordlistRef(b)) return isWordlistRef(a) && isWordlistRef(b) && a.wordlist === b.wordlist;
  return sameNormalizedScope(a, b);
}

/** GET /stats/reference-wordlists (contracts/p13.md §6.3). */
export function useReferenceWordlists(enabled = true) {
  return useQuery({
    queryKey: ["reference-wordlists"],
    queryFn: async () => {
      const data = await api.get<ReferenceWordlist[]>("/stats/reference-wordlists");
      return Array.isArray(data) ? data : [];
    },
    enabled,
    staleTime: 60_000,
  });
}

/** 关键词“参照”分组下拉：内置参照词表（BE06）、本项目语料与子库、内置语料（frontend-design.md 4.16.5）。 */
export function KeywordRefSelect({
  projectId,
  profile,
  value,
  onChange,
  exclude,
  width = 220,
}: {
  projectId: string;
  profile: StatProfile;
  value?: KeywordReference | null;
  onChange?: (ref: KeywordReference) => void;
  exclude?: SearchScope | null;
  width?: number;
}) {
  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const wordlists = useReferenceWordlists();

  const wlOptions = (wordlists.data ?? []).map((w) => {
    const ready = w.status === "ready";
    const text = ready
      ? `${w.id === "be06" ? "BE06 英国英语" : w.name} · ${fmt(w.files)} 篇 · ${fmt(w.tokens)} 词`
      : `${w.name}（尚未导入）`;
    const platformBlocked = ready && profile !== "antconc";
    return {
      value: `wordlist:${w.id}`,
      searchText: text,
      disabled: !ready || platformBlocked,
      label: platformBlocked ? (
        <Tip title="BE06 只用于 AntConc 口径">
          <span title="BE06 只用于 AntConc 口径">{text}</span>
        </Tip>
      ) : (
        text
      ),
    };
  });

  const allCorpora = corpora.data?.items ?? [];
  const projectGroup = [
    ...allCorpora
      .filter((c) => c.project_id !== null && !sameNormalizedScope({ corpus_id: c.id }, exclude))
      .map((c) => ({
        value: `corpus:${c.id}`,
        searchText: c.name,
        label: c.name,
        disabled: c.status !== "ready" && c.status !== "stale",
      })),
    ...(subs.data?.items ?? [])
      .filter((s) => !sameNormalizedScope({ subcorpus_id: s.id }, exclude))
      .map((s) => ({
        value: `subcorpus:${s.id}`,
        searchText: `子库「${s.name}」`,
        label: `子库「${s.name}」`,
        disabled: false,
      })),
  ];

  const builtinGroup = allCorpora
    .filter((c) => c.project_id === null && !sameNormalizedScope({ corpus_id: c.id }, exclude))
    .map((c) => ({
      value: `corpus:${c.id}`,
      searchText: `${c.name}（内置）`,
      label: c.name,
      disabled: c.status !== "ready" && c.status !== "stale",
    }));

  const groups = [
    ...(wlOptions.length ? [{ label: "内置参照词表", options: wlOptions }] : []),
    ...(projectGroup.length ? [{ label: "本项目语料与子库", options: projectGroup }] : []),
    ...(builtinGroup.length ? [{ label: "内置语料", options: builtinGroup }] : []),
  ];

  return (
    <Select
      className="scope-select"
      style={{ width }}
      popupMatchSelectWidth={false}
      value={value ? keywordRefKey(value) : undefined}
      placeholder="选择参照"
      onChange={(k: string) => onChange?.(keywordRefFromKey(k))}
      loading={corpora.isPending || subs.isPending || wordlists.isPending}
      showSearch
      optionFilterProp="searchText"
      options={groups}
    />
  );
}

function normLang(code: string): string {
  const lower = code.trim().toLowerCase();
  if (lower.startsWith("zh") || lower === "cmn" || lower === "zho") return "zh";
  return lower.split(/[-_]/)[0] || lower;
}

function corpusLangs(c: Corpus | null | undefined): string[] {
  if (!c) return [];
  const raw = c.meta?.languages?.length ? c.meta.languages : c.language ? c.language.split("-") : [];
  const seen = new Set<string>();
  for (const x of raw) {
    const k = normLang(x);
    if (k && k !== "hans" && k !== "hant" && k !== "auto") seen.add(k);
  }
  return Array.from(seen);
}

/** 目标与参照语言不同时的警告（frontend-design.md 4.16.5）。 */
export function KeywordLanguageWarning({
  target,
  reference,
  corpora,
  subcorpora,
  wordlists,
}: {
  target?: SearchScope | null;
  reference?: KeywordReference | null;
  corpora: Corpus[];
  subcorpora: Subcorpus[];
  wordlists: ReferenceWordlist[];
}) {
  if (!target || !reference) return null;
  const targetCorpus = describeScope(target, corpora, subcorpora).corpus;
  const tLangs = corpusLangs(targetCorpus);
  if (tLangs.length === 0) return null;

  let rLangs: string[] = [];
  let refText = "";
  if (isWordlistRef(reference)) {
    const wl = wordlists.find((w) => w.id === reference.wordlist);
    const code = normLang(wl?.language ?? "en");
    rLangs = [code];
    refText = `${wl?.name ?? "BE06"} ${languageName(code)}`;
  } else {
    const info = describeScope(reference, corpora, subcorpora);
    rLangs = corpusLangs(info.corpus);
    if (rLangs.length > 0) refText = `${info.name} ${languageName(rLangs[0])}`;
  }
  if (rLangs.length === 0 || tLangs.some((l) => rLangs.includes(l))) return null;

  return (
    <Alert
      type="warning"
      showIcon
      message={`目标语料（${languageName(tLangs[0])}）与参照库（${refText}）语言不同，关键词结果可能无效。`}
    />
  );
}

/** Why AntConc "计算" must stay disabled for the current target / reference corpora; null when ready (or missing: first click triggers build). */
export function antconcIndexBlockReason(profile: StatProfile, corpora: (Corpus | null | undefined)[]): string | null {
  if (profile !== "antconc") return null;
  for (const c of corpora) {
    const st = c?.antconc_index?.state;
    if (st === "failed") return "AntConc 口径索引生成失败";
    if (st === "building") return "正在生成 AntConc 口径索引";
  }
  return null;
}

/** 参数卡下的 AntConc 口径索引生成中 / 失败提示与重建入口（frontend-design.md 4.16.1）。 */
export function AntconcIndexNotice({
  profile,
  corpora,
  projectId,
  project,
  me,
  isDemo,
  actionLabel = "计算",
}: {
  profile: StatProfile;
  corpora: (Corpus | null | undefined)[];
  projectId: string;
  project?: Project;
  me?: User;
  isDemo: boolean;
  actionLabel?: string;
}) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const jobCreated = useJobCreated();

  const reindex = useMutation({
    mutationFn: (corpusId: string) => api.post<Job>(`/corpora/${corpusId}/reindex`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["corpora", projectId] });
      jobCreated(projectId);
    },
    onError: (e) => message.error(errorText(e)),
  });

  if (profile !== "antconc") return null;
  const uniq: Corpus[] = [];
  for (const c of corpora) {
    if (c && !uniq.some((u) => u.id === c.id)) uniq.push(c);
  }

  const notices = uniq.flatMap((c) => {
    const ac = c.antconc_index;
    if (!ac) return [];
    if (ac.state === "building") {
      const p = ac.progress;
      const prog = p?.total ? `（${fmt(p.done ?? 0)} / ${fmt(p.total)}${p.unit ? ` ${p.unit}` : ""}）` : "";
      return [
        <div key={`${c.id}-building`} className="alert info" role="status">
          <Icon name="info" size={14} />
          <span className="grow">
            「{c.name}」正在生成 AntConc 口径索引{prog}，完成后可{actionLabel}
          </span>
        </div>,
      ];
    }
    if (ac.state === "failed") {
      const builtin = c.project_id === null;
      const canRebuild = !isDemo && (builtin ? !!me?.is_admin : canEdit(project));
      return [
        <div key={`${c.id}-failed`} className="alert err" role="alert">
          <Icon name="alert" size={14} />
          <span className="grow">
            「{c.name}」的 AntConc 口径索引生成失败：{ac.error || "原因未知"}
          </span>
          {canRebuild ? (
            <button className="btn xs" type="button" disabled={reindex.isPending} onClick={() => reindex.mutate(c.id)}>
              {reindex.isPending && <span className="spin" />}
              重建索引
            </button>
          ) : (
            <span className="nowrap">{builtin ? "请联系管理员" : "请联系项目编辑者重建索引"}</span>
          )}
        </div>,
      ];
    }
    return [];
  });

  return notices.length > 0 ? <>{notices}</> : null;
}

const UNIT_NAMES: Record<string, string> = {
  lemma: "词元",
  pos: "词性",
  deprel: "依存关系",
  span_label: "片段标签",
  relation_label: "关系标签",
};

/** Client-side check for "按 AntConc 口径重算" (contracts/p13.md §七, services/api/stats.py _convert); null = convertible. */
export function recomputeOffReason(stat: StatResult): string | null {
  if (!PROFILE_TAG_METHODS.includes(stat.method)) {
    return "该方法没有 AntConc 口径";
  }
  const p = stat.params as Record<string, unknown>;
  const unit = typeof p.unit === "string" && p.unit ? p.unit : "word";
  if (unit !== "word") return `该结果按${UNIT_NAMES[unit] ?? unit}统计，AntConc 口径只按词形统计`;
  if (p.case_sensitive === true) return "该结果区分大小写，AntConc 口径按小写合并";
  if (p.pos || (Array.isArray(p.pos_pattern) && p.pos_pattern.some(Boolean))) return "该结果用了词性条件";
  if (p.layers && typeof p.layers === "object" && Object.values(p.layers as Record<string, unknown>).some(Boolean)) {
    return "AntConc 口径不用标注层";
  }
  if (stat.method === "keywords") {
    if (Array.isArray(p.items) && p.items.length > 0) return "该结果为指定词对比，AntConc 口径不提供指定词对比";
    if (p.direction === "both") return "AntConc 口径一次只列正或负关键词";
  } else if (stat.method === "collocations") {
    const node = typeof p.node === "string" ? p.node : "";
    if (!checkAntconcQuery(node).ok) return "节点含 AntConc 口径不支持的词性或同句等条件";
    const win = typeof p.window === "number" ? p.window : 5;
    if (win > 10) return "窗口超过 10 词";
  } else if (stat.method === "breakdown") {
    const by = typeof p.by === "string" && p.by ? p.by : "word";
    if (by === "lemma" || by === "pos" || !(by === "word" || by === "left1" || by === "right1" || by.startsWith("meta:"))) {
      return `该结果按${UNIT_NAMES[by] ?? by}分解，AntConc 口径只按词形、左一词、右一词或元数据分解`;
    }
    const q = typeof p.query === "string" ? p.query : "";
    if (!checkAntconcQuery(q).ok) return "查询式含 AntConc 口径不支持的词性或条件";
  }
  return null;
}
