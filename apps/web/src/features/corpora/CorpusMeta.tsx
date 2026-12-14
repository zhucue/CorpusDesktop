import type { Corpus, CorpusMeta as FullMeta, Filter, ScopePosition, SearchScope } from "../../api";
import { langCode } from "./zhSegment";

/** The source and license fields (the index profile in `meta` is shown elsewhere). */
type CorpusMeta = Pick<FullMeta, "license" | "attribution" | "source_url" | "version">;

export const metaLabels: [keyof CorpusMeta, string][] = [
  ["license", "许可"],
  ["attribution", "署名"],
  ["source_url", "来源链接"],
  ["version", "版本"],
];

/** Filled source and license fields, in display order. */
export function metaEntries(
  meta: CorpusMeta | undefined,
): [keyof CorpusMeta, string, string][] {
  return metaLabels.flatMap(([k, label]) => {
    const v = meta?.[k]?.trim();
    return v ? [[k, label, v] as [keyof CorpusMeta, string, string]] : [];
  });
}

const isHttp = (v: string) => /^https?:\/\//i.test(v);

export function MetaValue({
  field,
  value,
}: {
  field: keyof CorpusMeta;
  value: string;
}) {
  if (field === "source_url" && isHttp(value))
    return (
      <a
        href={value}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
      >
        {value}
      </a>
    );
  return <>{value}</>;
}

/** Source and license block for the corpus drawer; nothing when the corpus has none. */
export function CorpusMetaList({ meta }: { meta: CorpusMeta | undefined }) {
  const rows = metaEntries(meta);
  if (!rows.length) return null;
  return (
    <dl className="kv corp-meta" aria-label="来源与许可">
      {rows.map(([k, label, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <dt>{label}</dt>
          <dd className={k === "version" ? "mono" : undefined}>
            <MetaValue field={k} value={v} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Form values → `meta` body (only filled fields); undefined when all are empty. */
export function metaFromForm(
  v: Partial<Record<keyof CorpusMeta, string>>,
): CorpusMeta | undefined {
  const out: CorpusMeta = {};
  for (const [k] of metaLabels) {
    const s = v[k]?.trim();
    if (s) out[k] = s;
  }
  return Object.keys(out).length ? out : undefined;
}

/** POS tag sets as researchers know them. */
export const tagsetLabels: Record<string, string> = { jieba: "北大词性", upos: "UD 通用词性", mixed: "UD 通用词性、北大词性" };
export const scriptLabels: Record<string, string> = { simplified: "简体", traditional: "繁体", mixed: "简繁混合" };

/** Languages with automatic annotation (engine.nlp.SUPPORTED). */
export const languageOptions = [
  { value: "zh", label: "中文" },
  { value: "en", label: "英语" },
  { value: "ja", label: "日语" },
  { value: "fr", label: "法语" },
  { value: "de", label: "德语" },
  { value: "es", label: "西班牙语" },
  { value: "ru", label: "俄语" },
];

/** Languages texts may be in without automatic annotation. */
const OTHER_LANGUAGES: Record<string, string> = { ko: "韩语", kor: "韩语", it: "意大利语", ita: "意大利语", pt: "葡萄牙语", por: "葡萄牙语", ar: "阿拉伯语", ara: "阿拉伯语" };

/** 英语 for en and eng; an unknown code as it is. */
export function languageText(code: string): string {
  const primary = langCode(code);
  return languageOptions.find((l) => l.value === primary)?.label ?? OTHER_LANGUAGES[primary] ?? code;
}

/** "中文、英语" for corpora whose documents are in several languages (parallel), else the corpus language. */
export function corpusLanguages(c: Corpus): string {
  const langs = [...new Set([c.language, ...(c.meta?.languages ?? [])])].filter((l) => l && l !== "auto");
  // a corpus of one language keeps its own, whatever was detected
  const shown = (c.meta?.languages?.length ?? 0) > 1 ? langs : langs.slice(0, 1);
  return shown.map(languageText).join("、") || "待识别";
}

/** What follows the total of a range: "词（不含标点和数字）". Of a whole corpus in several languages it names them, as its
 * total covers them all; which of them a subcorpus, one document or a filter leaves is not known. */
export function rangeWords(c: Corpus | undefined, scope: SearchScope | undefined): string {
  const s = { ...scope } as { corpus_id?: string; subcorpus_id?: string; filter?: Filter; document_id?: string; position?: ScopePosition };
  const whole = s.corpus_id && !s.subcorpus_id && !s.document_id && !s.position && !Object.keys(s.filter ?? {}).length;
  const rank = (name: string) => languageOptions.findIndex((l) => l.label === name) + 1 || languageOptions.length + 1;
  const names = whole ? [...new Set(c?.meta?.languages?.map(languageText))].sort((a, b) => rank(a) - rank(b)) : [];
  const short = names.length === 2 && names.every((x) => /[语文]$/.test(x));
  const languages = names.length < 2 ? "" : short ? `，含${names[0][0]}${names[1][0]}两种语言` : `，含${names.join("、")}`;
  return `词（不含标点和数字${languages}）`;
}

/** "中文 · 繁体 · UD 通用词性": languages, Chinese script and POS tag set as detected at indexing. */
export function corpusProfile(c: Corpus): string[] {
  const out = [corpusLanguages(c)];
  if (c.meta?.script) out.push(scriptLabels[c.meta.script] ?? c.meta.script);
  if (c.meta?.tagset) out.push(tagsetLabels[c.meta.tagset] ?? c.meta.tagset);
  return out;
}
