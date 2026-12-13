import { useQueries } from "@tanstack/react-query";
import { Form, Segmented } from "antd";
import { useEffect, useMemo, useState } from "react";
import type { CorpusSegmentationSummary, TablePreview, ZhScriptChoice, ZhSegmentationMode } from "../../api";
import { fmt } from "../../lib/format";
import { tablePreviewQuery, type useTableMapping } from "./TableMapping";

export const TXT_SAMPLE_BYTES = 64 * 1024;
export const MAX_TXT_SAMPLES = 5;
export const SEGMENTED_RATIO_MIN = 0.3;
export const PREVIEW_MAX_TOKENS = 12;

/** 69 simplified / traditional character pairs matching engine.nlp._HANS / _HANT. */
const HANS_69 = "为与并后时说个们这国会来对过还发经学问门见让间长开关东车马鱼书图画点电话听写读语认记级华业体区实现动种应无进头产从将两当机气万处义乐历网员";
const HANT_69 = "為與並後時說個們這國會來對過還發經學問門見讓間長開關東車馬魚書圖畫點電話聽寫讀語認記級華業體區實現動種應無進頭產從將兩當機氣萬處義樂歷網員";
const HANS_SET = new Set(HANS_69);
const HANT_SET = new Set(HANT_69);
const SCRIPT_MIN_HITS = 5;

const WHITESPACE_EXT = /\.(txt|docx|pdf|csv|tsv|xlsx|jsonl)$/i;
const DOCX_PDF_EXT = /\.(docx|pdf)$/i;
const TXT_EXT = /\.txt$/i;
const WS_TOKEN_END = /(?:[。！？；!?;…]+|\.+)[”’」』）》〉】〕］｝"')\]}]*$/;
/** A token made only of final punctuation and closing quotes stays with the sentence before it (engine.nlp._WS_TRAIL). */
const WS_TRAIL = /^[。！？；!?;….”’」』）》〉】〕］｝"')\]}]+$/;
/** Han pairs adjacent or separated by whitespace, line breaks included (§3.3). */
const HAN_PAIR = /\p{Script=Han}(\s*)(?=\p{Script=Han})/gu;
/** A space or tab inside a line, full-width spaces included (services/worker/tasks._INLINE_SPACE). */
const INLINE_SPACE = /[^\S\r\n\uFEFF]/;

// engine.nlp._detect, up to its Chinese decision: letters only; kana above 5% → Japanese; Cyrillic above 50% → Russian;
// other scripts (not Han, kana, Cyrillic or Latin) above 30% → not supported; then Han above 10% → Chinese
const CHECK_CHARS = 50_000;
const LETTER = /\p{L}/u;
const HAN_LETTER = /[㐀-䶿一-鿿豈-﫿\u{20000}-\u{3134F}]/u;
const KANA = /[぀-ヿㇰ-ㇿｦ-ﾟ]/u;
const CYRILLIC = /[Ѐ-ԯ]/u;
const LATIN = /[A-Za-zÀ-ɏɐ-˿ᴀ-ᶿḀ-ỿＡ-Ｚａ-ｚ]/u;

export type DetectedScript = "simplified" | "traditional" | "mixed" | null;

export interface ParsedUploadLanguage {
  language: string;
  zhScript: ZhScriptChoice;
  explicitZh: boolean;
  explicitNonZh: boolean;
}

export function parseUploadLanguage(choice: string | undefined): ParsedUploadLanguage {
  if (!choice || choice === "auto") return { language: "auto", zhScript: "auto", explicitZh: false, explicitNonZh: false };
  if (choice === "zh") return { language: "zh", zhScript: "auto", explicitZh: true, explicitNonZh: false };
  if (choice === "zh-Hans") return { language: "zh", zhScript: "hans", explicitZh: true, explicitNonZh: false };
  if (choice === "zh-Hant") return { language: "zh", zhScript: "hant", explicitZh: true, explicitNonZh: false };
  return { language: choice, zhScript: "auto", explicitZh: false, explicitNonZh: true };
}

export function supportsWhitespaceFiles(files: { name: string }[]): boolean {
  if (files.length === 0) return false;
  return files.every((f) => {
    const lower = f.name.toLowerCase();
    if (lower.endsWith(".tsv.bz2") || lower.includes("links")) return false;
    return WHITESPACE_EXT.test(lower);
  });
}

export function isOnlyDocxOrPdf(files: { name: string }[]): boolean {
  return files.length > 0 && files.every((f) => DOCX_PDF_EXT.test(f.name));
}

function trimIncompleteUtf8(bytes: Uint8Array): Uint8Array {
  let end = bytes.length;
  if (end === 0) return bytes;
  let i = end - 1;
  while (i >= 0 && end - i <= 3 && (bytes[i] & 0xc0) === 0x80) i--;
  if (i < 0) return bytes;
  const b = bytes[i];
  const needed = (b & 0x80) === 0 ? 1 : (b & 0xe0) === 0xc0 ? 2 : (b & 0xf0) === 0xe0 ? 3 : (b & 0xf8) === 0xf0 ? 4 : 1;
  if (end - i < needed) end = i;
  return bytes.subarray(0, end);
}

function looksUtf16(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  if (sample.length < 4) return null;
  let even = 0;
  let odd = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) {
      if (i % 2 === 0) even++;
      else odd++;
    }
  }
  const half = Math.floor(sample.length / 2);
  if (odd > half * 0.3 && even < half * 0.05) return "utf-16le";
  if (even > half * 0.3 && odd < half * 0.05) return "utf-16be";
  return null;
}

export function decodeSampleBytes(bytes: Uint8Array, truncated = false): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const body = truncated ? trimIncompleteUtf8(bytes.subarray(3)) : bytes.subarray(3);
    return new TextDecoder("utf-8").decode(body);
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const body = bytes.subarray(2, bytes.length - ((bytes.length - 2) % 2));
    return new TextDecoder("utf-16le").decode(body);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const body = bytes.subarray(2, bytes.length - ((bytes.length - 2) % 2));
    return new TextDecoder("utf-16be").decode(body);
  }
  const utf16 = looksUtf16(bytes);
  if (utf16) {
    return new TextDecoder(utf16).decode(bytes.subarray(0, bytes.length - (bytes.length % 2)));
  }
  try {
    const body = truncated ? trimIncompleteUtf8(bytes) : bytes;
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
}

export async function readSliceBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

/** Whether the server would take the text as Chinese (engine.nlp._detect): Japanese with kanji is not Chinese. */
export function isChineseSample(text: string): boolean {
  let letters = 0;
  let han = 0;
  let kana = 0;
  let cyrillic = 0;
  let other = 0;
  for (const c of text.slice(0, CHECK_CHARS)) {
    if (!LETTER.test(c)) continue;
    letters++;
    if (HAN_LETTER.test(c)) han++;
    else if (KANA.test(c)) kana++;
    else if (CYRILLIC.test(c)) cyrillic++;
    else if (!LATIN.test(c)) other++;
  }
  if (letters === 0 || kana / letters > 0.05 || cyrillic / letters > 0.5 || other / letters > 0.3) return false;
  return han / letters > 0.1;
}

// engine.nlp._ALIASES
const LANG_ALIASES: Record<string, string> = { cmn: "zh", zho: "zh", chi: "zh", eng: "en", jpn: "ja", fra: "fr", fre: "fr", deu: "de", ger: "de", spa: "es", rus: "ru" };

/** Primary language code as the server reads a language value (engine.nlp.lang_code): zh-Hans, cmn → zh. */
export function langCode(language: string): string {
  const code = language.toLowerCase().replace(/_/g, "-").split("-")[0];
  return LANG_ALIASES[code] ?? code;
}

/** Whether any line has a space or tab between its characters: the server warns only for files without one (§3.6). */
export function hasInlineSpace(text: string): boolean {
  return text.split(/\r\n|\r|\n/).some((line) => INLINE_SPACE.test(line.trim()));
}

export function detectChineseScript(text: string): DetectedScript {
  let hans = 0;
  let hant = 0;
  for (const ch of text) {
    if (HANS_SET.has(ch)) hans++;
    else if (HANT_SET.has(ch)) hant++;
  }
  if (hans + hant < SCRIPT_MIN_HITS) return null;
  const share = hant / (hans + hant);
  if (share >= 0.85) return "traditional";
  if (share <= 0.15) return "simplified";
  return "mixed";
}

/** Han pairs of the texts (each counted on its own: table rows are separate documents) and those separated by whitespace. */
export function spacedHanRatio(...texts: string[]): { ratio: number; spaced: number; total: number } {
  let total = 0;
  let spaced = 0;
  for (const text of texts) {
    for (const m of text.matchAll(HAN_PAIR)) {
      total++;
      if (m[1].length > 0) spaced++;
    }
  }
  return { ratio: total > 0 ? spaced / total : 0, spaced, total };
}

export function isSegmentedSample(...texts: string[]): boolean {
  const { ratio, total } = spacedHanRatio(...texts);
  return total > 0 && ratio >= SEGMENTED_RATIO_MIN;
}

export function firstSentencePreviewTokens(text: string, limit = PREVIEW_MAX_TOKENS): { tokens: string[]; truncated: boolean } {
  const firstLine = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return { tokens: [], truncated: false };
  const toks = firstLine.split(/\s+/).filter(Boolean);
  // the first sentence ends after a token ending with sentence-final punctuation, plus tokens made only of such
  // punctuation or closing quotes (engine.nlp.zh_whitespace_sentences)
  let end = toks.length;
  const k = toks.findIndex((t) => WS_TOKEN_END.test(t));
  if (k >= 0) {
    end = k + 1;
    while (end < toks.length && WS_TRAIL.test(toks[end])) end++;
  }
  const sent = toks.slice(0, end);
  return { tokens: sent.slice(0, limit), truncated: sent.length > limit };
}

export function segmentationLabel(seg: CorpusSegmentationSummary): string {
  if (seg.mode === "whitespace") return "保留原分词（按空格）";
  if (seg.mode === "auto") return "自动分词";
  return `自动分词 ${fmt(seg.auto)} 篇 · 保留原分词 ${fmt(seg.whitespace)} 篇`;
}

export interface SampleInfo {
  name: string;
  /** For the preview and the simplified / traditional check: the TXT head, or a table's rows one per line. */
  text: string;
  /** Every document of the file is Chinese (a TXT is one document, each table row is one). */
  isChinese: boolean;
  isSegmented: boolean;
  hasSpace: boolean;
}

export function txtSample(name: string, text: string): SampleInfo {
  return { name, text, isChinese: isChineseSample(text), isSegmented: isSegmentedSample(text), hasSpace: hasInlineSpace(text) };
}

/** A table's sample: the text columns of each preview row, one document each (no word boundary between rows), its
 * language from the mapped language column or else detected row by row; null when the table lacks a text column. */
export function tableSample(
  name: string,
  pv: Pick<TablePreview, "columns" | "rows">,
  textColumns: string[],
  languageColumn: string | null = null,
): SampleInfo | null {
  const idxs = textColumns.map((c) => pv.columns.indexOf(c));
  if (!idxs.length || idxs.some((i) => i < 0)) return null;
  const langIdx = languageColumn ? pv.columns.indexOf(languageColumn) : -1;
  const docs: string[] = [];
  let allChinese = true;
  for (const row of pv.rows) {
    const doc = idxs
      .map((i) => (row[i] ?? "").trim())
      .filter(Boolean)
      .join("\n\n");
    if (!doc) continue;
    docs.push(doc);
    const given = langIdx >= 0 ? (row[langIdx] ?? "").trim() : "";
    if (!(given ? langCode(given) === "zh" : isChineseSample(doc))) allChinese = false;
  }
  return {
    name,
    text: docs.join("\n"),
    isChinese: docs.length > 0 && allChinese,
    isSegmented: isSegmentedSample(...docs),
    hasSpace: docs.some(hasInlineSpace),
  };
}

type TableResult = { name: string; state: "pending" | "unknown" } | { name: string; state: "sampled"; sample: SampleInfo };

/** `pairSamples`: line-aligned import, where `files` are the Chinese one-column files and these are the Chinese columns
 * of two-column files. */
export function useZhSegmentation(
  files: File[],
  languageChoice: string | undefined,
  table: ReturnType<typeof useTableMapping>,
  targetCorpusLanguage?: string,
  pairSamples?: SampleInfo[],
) {
  const langInfo = parseUploadLanguage(languageChoice);
  const supported = !!pairSamples?.length || supportsWhitespaceFiles(files);
  const onlyDocxPdf = isOnlyDocxOrPdf(files);
  const hasDocxPdf = files.some((f) => DOCX_PDF_EXT.test(f.name));

  const txtFiles = useMemo(() => files.filter((f) => TXT_EXT.test(f.name)).slice(0, MAX_TXT_SAMPLES), [files]);
  const txtKey = txtFiles.map((f) => `${f.name}:${f.size}:${f.lastModified}`).join("|");
  // null: the file could not be read, so it is not sampled
  const [txtSamples, setTxtSamples] = useState<{ key: string; items: (SampleInfo | null)[] }>({ key: "", items: [] });

  useEffect(() => {
    if (!txtFiles.length) {
      setTxtSamples({ key: "", items: [] });
      return;
    }
    let cancelled = false;
    void Promise.all(
      txtFiles.map(async (f) => {
        try {
          const truncated = f.size > TXT_SAMPLE_BYTES;
          const bytes = await readSliceBytes(truncated ? f.slice(0, TXT_SAMPLE_BYTES) : f);
          return txtSample(f.name, decodeSampleBytes(bytes, truncated));
        } catch {
          return null;
        }
      }),
    ).then((items) => {
      if (!cancelled) setTxtSamples({ key: txtKey, items });
    });
    return () => {
      cancelled = true;
    };
  }, [txtKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const txtPending = txtFiles.length > 0 && txtSamples.key !== txtKey;
  const currentTxtItems = useMemo(() => (txtSamples.key === txtKey ? txtSamples.items : []), [txtSamples, txtKey]);

  // every table is sampled with the batch's text columns: the first through the mapping's own preview, the others
  // through the same preview request (same sheet)
  const otherTables = useQueries({ queries: table.tables.slice(1).map((f) => tablePreviewQuery(f, table.sheet)) });
  const tableQueries = [table.preview, ...otherTables];
  const textColumns = table.mapping?.text ?? [];
  const languageColumn = table.mapping?.language ?? null;
  const tablesKey = [
    ...table.tables.map((f, i) => `${f.name}:${f.size}:${f.lastModified}:${tableQueries[i]?.status}:${tableQueries[i]?.dataUpdatedAt}`),
    textColumns.join(","),
    languageColumn ?? "",
  ].join("|");
  const tableResults = useMemo<TableResult[]>(
    () =>
      table.tables.map((f, i) => {
        const q = tableQueries[i];
        if (!q || q.status === "pending") return { name: f.name, state: "pending" };
        // a failed preview ends the wait: the table is not sampled
        const pv = q.data as Pick<TablePreview, "columns" | "rows"> | undefined;
        const sample = pv && textColumns.length ? tableSample(f.name, pv, textColumns, languageColumn) : null;
        return sample ? { name: f.name, state: "sampled", sample } : { name: f.name, state: "unknown" };
      }),
    [tablesKey], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const samples = useMemo(
    () => [
      ...currentTxtItems.filter((s): s is SampleInfo => s !== null),
      ...tableResults.flatMap((r) => (r.state === "sampled" ? [r.sample] : [])),
      ...(pairSamples ?? []),
    ],
    [currentTxtItems, tableResults, pairSamples],
  );
  const pending = txtPending || tableResults.some((r) => r.state === "pending");
  // DOCX / PDF are not sampled; nor is an unreadable TXT, or a table whose preview failed or that lacks a text column
  const unknownCount =
    files.filter((f) => DOCX_PDF_EXT.test(f.name)).length +
    currentTxtItems.filter((s) => s === null).length +
    tableResults.filter((r) => r.state === "unknown").length;

  const detectedChinese = samples.length > 0 && samples.every((s) => s.isChinese);
  const script = useMemo(() => detectChineseScript(samples.map((s) => s.text).join("\n")), [samples]);

  const segmentedCount = samples.filter((s) => s.isSegmented).length;
  const unsegmentedNames = useMemo(() => samples.filter((s) => !s.isSegmented).map((s) => s.name), [samples]);
  const partialSegmented = segmentedCount > 0 && unsegmentedNames.length > 0;
  // as the server's warning (§3.6): no file has a space or tab, and none has one word per line
  const noSpaceAll = samples.length > 0 && samples.every((s) => !s.hasSpace && !s.isSegmented);
  // kept automatically only when every sampled file is segmented and nothing in the batch is left unsampled
  const autoSelected = detectedChinese && !pending && unknownCount === 0 && samples.length > 0 && unsegmentedNames.length === 0;

  const showSection =
    supported &&
    !langInfo.explicitNonZh &&
    (langInfo.explicitZh ||
      detectedChinese ||
      (onlyDocxPdf && (!targetCorpusLanguage || targetCorpusLanguage === "zh" || targetCorpusLanguage === "auto")));

  // the user's choice holds for this batch of files; clearing the files (or closing the dialog) or picking others resets it
  // (a pair whose file is chosen again keeps it)
  const batchKey = pairSamples ? "pairs" : files.map((f) => `${f.name}:${f.size}:${f.lastModified}`).join("|");
  const [override, setOverride] = useState<{ batch: string; mode: ZhSegmentationMode } | null>(null);
  useEffect(() => setOverride(null), [batchKey]);
  const autoMode: ZhSegmentationMode = autoSelected ? "whitespace" : "auto";
  const manual = override?.batch === batchKey;
  const mode: ZhSegmentationMode = manual ? override.mode : autoMode;
  const setMode = (next: ZhSegmentationMode) => setOverride({ batch: batchKey, mode: next });
  // the submitted settings follow the detection until every sample is in (or has failed): uploading waits. Only a
  // given non-Chinese language, or Chinese given together with a hand-picked segmentation, does not depend on it.
  const detecting = pending && supported && !langInfo.explicitNonZh && !(langInfo.explicitZh && manual);

  const previewSample = samples.find((s) => s.text.trim().length > 0) ?? null;
  const preview = useMemo(() => {
    if (!previewSample) return null;
    const { tokens, truncated } = firstSentencePreviewTokens(previewSample.text);
    if (!tokens.length) return null;
    return { name: previewSample.name, tokens, truncated };
  }, [previewSample]);

  return {
    showSection,
    onlyDocxPdf,
    hasDocxPdf,
    mode,
    setMode,
    script,
    zhScriptChoice: langInfo.zhScript,
    autoSelected,
    detecting,
    partialSegmented,
    noSpaceAll,
    unsegmentedNames,
    preview,
    submitLanguage: langInfo.language,
    submitSegmentation: (showSection ? mode : "auto") as ZhSegmentationMode,
    submitZhScript: (showSection ? langInfo.zhScript : "auto") as ZhScriptChoice,
  };
}

const SCRIPT_PAREN: Record<Exclude<DetectedScript, null>, string> = {
  traditional: "（繁体）",
  simplified: "（简体）",
  mixed: "（简繁混合）",
};

export function ZhSegmentationFields({ state }: { state: ReturnType<typeof useZhSegmentation> }) {
  if (!state.showSection) return null;
  const unsegList =
    state.unsegmentedNames.slice(0, 3).join("、") +
    (state.unsegmentedNames.length > 3 ? ` 等 ${state.unsegmentedNames.length} 个` : "");
  return (
    <div className="zh-seg-group">
      <Form.Item label="中文分词" style={{ marginBottom: 8 }}>
        <Segmented<ZhSegmentationMode>
          aria-label="中文分词"
          value={state.mode}
          onChange={state.setMode}
          options={[
            { value: "auto", label: "自动分词" },
            { value: "whitespace", label: "保留原分词（按空格）" },
          ]}
        />
      </Form.Item>
      {state.hasDocxPdf && (
        <div className="zh-seg-note">DOCX 与 PDF 不自动识别空格分词，已分词的文件请手动选择‘保留原分词（按空格）’。</div>
      )}
      {state.autoSelected && state.mode === "whitespace" && (
        <div className="alert info zh-seg-alert" role="status">
          <span className="grow">检测到文本已用空格分词{state.script ? SCRIPT_PAREN[state.script] : ""}，已选择保留原分词。</span>
          <button className="btn xs" type="button" onClick={() => state.setMode("auto")}>
            改用自动分词
          </button>
        </div>
      )}
      {!state.onlyDocxPdf && state.partialSegmented && (
        <div className="alert warn zh-seg-alert" role="alert">
          <span className="grow">以下文件未检测到空格：{unsegList}</span>
          {state.mode === "whitespace" && (
            <button className="btn xs" type="button" onClick={() => state.setMode("auto")}>
              改用自动分词
            </button>
          )}
        </div>
      )}
      {!state.onlyDocxPdf && state.noSpaceAll && state.mode === "whitespace" && (
        <div className="alert warn zh-seg-alert" role="alert">
          <span className="grow">所选文件未检测到空格，保留原分词会把两个空格之间的整串汉字算作一个词。</span>
          <button className="btn xs" type="button" onClick={() => state.setMode("auto")}>
            改用自动分词
          </button>
        </div>
      )}
      {state.mode === "auto" && state.zhScriptChoice === "auto" && state.script === "traditional" && (
        <div className="zh-seg-note">检测到繁体中文，将使用繁体词典分词。</div>
      )}
      {state.mode === "whitespace" && state.preview && (
        <div className="zh-seg-preview" aria-label="切分预览">
          <div className="small sub">切分预览（{state.preview.name}）</div>
          <div className="tok-list">
            {state.preview.tokens.map((tok, i) => (
              <span className="tok-pill" key={i}>
                {tok}
              </span>
            ))}
            {state.preview.truncated && <span className="tok-more">…</span>}
          </div>
          <div className="small muted">按空格保留原有词界，不再重新切分；在原词界上按词典补词性，不生成依存。</div>
        </div>
      )}
    </div>
  );
}
