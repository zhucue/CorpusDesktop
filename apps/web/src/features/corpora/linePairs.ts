/** Line-aligned import (contracts/p15-import.md): which files make a pair, and the lines of a local file. */
import { decodeSampleBytes, readSliceBytes, TXT_SAMPLE_BYTES } from "./zhSegment";

export type SideKey = "source" | "target";
export const SIDES: SideKey[] = ["source", "target"];
export const SIDE_NAMES: Record<SideKey, string> = { source: "原文", target: "译文" };

/** One side of a pair. Without a language or column the check finds it. */
export interface PairSide {
  uid: string | null;
  language?: string;
  column?: number;
}

/** Two TXT files, or one two-column file standing on both sides. */
export interface LinePair {
  id: number;
  source: PairSide;
  target: PairSide;
  header?: boolean;
  sheet?: string;
  skipBlank?: boolean;
  /** 查看对照 opened or closed by hand; otherwise it opens when the line counts differ. */
  open?: boolean;
}

/** text: one column; table: two columns in one file; other: not for line-aligned import. */
export type FileKind = "text" | "table" | "other";
export interface PairFile {
  uid: string;
  name: string;
  kind: FileKind;
}

let nextId = 1;
export const newPair = (source: string | null, target: string | null): LinePair => ({ id: nextId++, source: { uid: source }, target: { uid: target } });

const LANGUAGE =
  "en|eng|english|zh|cn|chs|cht|zho|chi|cmn|chinese|ja|jp|jpn|japanese|fr|fra|fre|french|de|deu|ger|german|es|spa|spanish|ru|rus|russian|" +
  "中文|汉语|简体|繁体|英文|英语|日文|日语|法文|法语|德文|德语|西班牙文|西班牙语|俄文|俄语";
const SOURCE = "source|src|原文|源文";
const TARGET = "target|tgt|translation|译文|翻译";
const SEP = "[\\s_.\\-()（）\\[\\]【】]";
const MARK = new RegExp(`(?:^|${SEP}+)(?:(?:${LANGUAGE})(?:[-_](?:us|gb|uk|cn|tw|hk|hans|hant))?|${SOURCE}|${TARGET})(?=$|${SEP})`, "g");
const ENDS = new RegExp(`^${SEP}+|${SEP}+$`, "g");
const has = (marks: string) => new RegExp(`(?:^|${SEP})(?:${marks})(?=$|${SEP})`);
const IS_SOURCE = has(SOURCE);
const IS_TARGET = has(TARGET);

const stem = (name: string) => name.replace(/\.[^.]*$/, "").toLowerCase();
/** The file name without its extension, language and direction marks: ch1_en.txt, ch1 (中文).txt → ch1. */
export const pairKey = (name: string) => stem(name).replace(MARK, "").replace(ENDS, "");

/** Source first: by the direction mark, otherwise in the order the files were chosen. */
function ordered<T extends { name: string }>([a, b]: T[]): [T, T] {
  const [x, y] = [stem(a.name), stem(b.name)];
  return IS_TARGET.test(x) || IS_SOURCE.test(y) ? [b, a] : [a, b];
}

function byName<T extends { name: string }>(files: T[]): [T, T][] {
  const groups = new Map<string, T[]>();
  for (const f of files) groups.set(pairKey(f.name), [...(groups.get(pairKey(f.name)) ?? []), f]);
  return [...groups.values()].filter((g) => g.length === 2).map(ordered);
}

/** Every chosen file is a TXT and has its counterpart by name: the dialog turns to line-aligned import by itself. */
export const allPairedByName = (files: { name: string }[]) =>
  files.length > 0 && files.every((f) => /\.txt$/i.test(f.name)) && byName(files).length * 2 === files.length;

/** Keeps the pairs whose files are still there and adds pairs for the files in none of them. */
export function matchPairs(prev: LinePair[], files: PairFile[]): LinePair[] {
  const uids = new Set(files.map((f) => f.uid));
  const kept = prev.filter((p) => SIDES.every((k) => p[k].uid === null || uids.has(p[k].uid)));
  const free = files.filter((f) => !kept.some((p) => p.source.uid === f.uid || p.target.uid === f.uid));
  const text = free.filter((f) => f.kind === "text");
  // two one-column files are a pair whatever their names
  const matched = files.length === 2 && text.length === 2 ? [ordered(text)] : byName(text);
  const added = [...matched, ...free.filter((f) => f.kind === "table").map((f) => [f, f])];
  const at = (f: PairFile) => files.indexOf(f);
  added.sort((a, b) => Math.min(...a.map(at)) - Math.min(...b.map(at)));
  return [...kept, ...added.map(([s, t]) => newPair(s.uid, t.uid))];
}

/** Puts a file on one side of a pair (`id` null: of a new pair). A file taken from another side leaves the old one there. */
export function chooseFile(pairs: LinePair[], id: number | null, key: SideKey, uid: string): LinePair[] {
  const fresh = id === null ? newPair(null, null) : null;
  const all = fresh ? [...pairs, fresh] : pairs;
  const target = fresh?.id ?? id;
  const old = all.find((p) => p.id === target)?.[key].uid ?? null;
  const side = (p: LinePair, k: SideKey): PairSide => (p.id === target && k === key ? { uid } : p[k].uid === uid ? { uid: old } : p[k]);
  return all.map((p) => ({ ...p, source: side(p, "source"), target: side(p, "target") })).filter((p) => p.source.uid || p.target.uid);
}

/** A TXT whose lines mostly have exactly one tab is a two-column file. */
export function isTwoColumn(text: string): boolean {
  const lines = text.split(/\r\n|\r|\n/).filter((l) => l.trim());
  return lines.filter((l) => l.split("\t").length === 2).length * 2 > lines.length;
}

export async function fileKind(file: File): Promise<FileKind> {
  if (/\.(tsv|csv|xlsx)$/i.test(file.name)) return "table";
  if (!/\.txt$/i.test(file.name)) return "other";
  const cut = file.size > TXT_SAMPLE_BYTES;
  return isTwoColumn(decodeSampleBytes(await readSliceBytes(cut ? file.slice(0, TXT_SAMPLE_BYTES) : file), cut)) ? "table" : "text";
}

/** The file's lines as the server counts them (engine/parsers/lines.py): trimmed, without blank lines at the end. */
export async function readLines(file: File, encoding: string): Promise<string[]> {
  const text = new TextDecoder(encoding.replace("utf-16-", "utf-16")).decode(await readSliceBytes(file));
  const lines = text.split(/\r\n|\r|\n/).map((l) => l.trim());
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines;
}
