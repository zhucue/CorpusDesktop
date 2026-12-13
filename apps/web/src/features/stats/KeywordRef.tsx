import { useQuery } from "@tanstack/react-query";
import { Alert, Select } from "antd";
import { api, type Corpus, type KeywordReference, type ReferenceWordlist, type SearchScope, type Subcorpus, type WordlistRef } from "../../api";
import { goneLabel, OptionState } from "../../components/common/ScopeSelect";
import { corpusState } from "../../lib/corpusReady";
import { describeScope, sameNormalizedScope, scopeFromKey, scopeKey, useCorpora, useSubcorpora } from "../../lib/data";
import { fmt } from "../../lib/format";
import { toScope } from "./formParts";
import { languageText } from "../corpora/CorpusMeta";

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

/** 关键词“参照”分组下拉：内置参照词表（BE06）、本课题语料与子库、内置语料（frontend-design.md 4.16.5）。 */
export function KeywordRefSelect({
  projectId,
  value,
  onChange,
  exclude,
  width = 220,
}: {
  projectId: string;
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
    return { value: `wordlist:${w.id}`, searchText: text, disabled: !ready, label: text };
  });

  const allCorpora = corpora.data?.items ?? [];
  const projectGroup = [
    ...allCorpora
      .filter((c) => c.project_id !== null && !sameNormalizedScope({ corpus_id: c.id }, exclude))
      .map((c) => ({
        value: `corpus:${c.id}`,
        searchText: c.name,
        label: c.name,
        state: corpusState(c),
      })),
    ...(subs.data?.items ?? [])
      .filter((s) => !sameNormalizedScope({ subcorpus_id: s.id }, exclude))
      .map((s) => ({
        value: `subcorpus:${s.id}`,
        searchText: `子库「${s.name}」`,
        label: `子库「${s.name}」`,
      })),
  ];

  const builtinGroup = allCorpora
    .filter((c) => c.project_id === null && !sameNormalizedScope({ corpus_id: c.id }, exclude))
    .map((c) => ({
      value: `corpus:${c.id}`,
      searchText: `${c.name}（内置）`,
      label: c.name,
      state: corpusState(c),
    }));

  const groups = [
    ...(wlOptions.length ? [{ label: "内置参照词表", options: wlOptions }] : []),
    ...(projectGroup.length ? [{ label: "本课题语料与子库", options: projectGroup }] : []),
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
      labelRender={goneLabel(corpora.isSuccess && subs.isSuccess)}
      optionRender={(o) => {
        const state = (o.data as { state?: string | null }).state;
        return state ? <OptionState label={o.label} state={state} /> : o.label;
      }}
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
    refText = `${wl?.name ?? "BE06"} ${languageText(code)}`;
  } else {
    const info = describeScope(reference, corpora, subcorpora);
    rLangs = corpusLangs(info.corpus);
    if (rLangs.length > 0) refText = `${info.name} ${languageText(rLangs[0])}`;
  }
  if (rLangs.length === 0 || tLangs.some((l) => rLangs.includes(l))) return null;

  return (
    <Alert
      type="warning"
      showIcon
      message={`目标语料（${languageText(tLangs[0])}）与参照库（${refText}）语言不同，关键词结果可能无效。`}
    />
  );
}
