const MINUS = "−";

/** A negative takes the true minus sign (U+2212); a value that rounds to zero takes none. */
const signed = (n: number, abs: string) => (n < 0 && /[1-9]/.test(abs) ? `${MINUS}${abs}` : abs);

/**
 * Page text of a number: separators, `digits` decimals, true minus for negatives. Display only: exports, stored
 * text and values sent back to the API keep plain numbers.
 */
export const fmt = (n: number | null | undefined, digits = 0) =>
  n == null || Number.isNaN(Number(n))
    ? ""
    : signed(Number(n), Math.abs(Number(n)).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }));

/** A count that may not be there yet: "—" while the words are not counted. */
export const fmtCount = (n: number | null | undefined) => (n == null ? "—" : fmt(n));

/** 146 篇 · 84,310 词, the size of a set of documents; without the words until all of them are counted. */
export const sizeText = (s: { documents: number; tokens: number | null | undefined }) => `${fmt(s.documents)} 篇${s.tokens == null ? "" : ` · ${fmt(s.tokens)} 词`}`;

/** Exactly `digits` decimals with separators, so a column lines up; true minus, never −0. */
export function fmtFixed(n: number | null | undefined, digits: number): string {
  return fmt(n, digits);
}

/** Ratio (0–1) shown as a percentage with `digits` decimals (e.g. TTR 0.08126 → "8.13%"); null / NaN → "—". */
export function fmtPct(ratio: number | null | undefined, digits = 2): string {
  if (ratio == null || Number.isNaN(Number(ratio))) return "—";
  return `${fmtFixed(Number(ratio) * 100, digits)}%`;
}

/** Integers print with separators; other numbers keep up to `digits` decimals. True minus for negatives. */
export function fmtValue(v: unknown, digits = 2): string {
  if (v == null || v === "") return "";
  if (typeof v !== "number") return String(v);
  if (Number.isInteger(v)) return fmt(v);
  return signed(v, Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: Math.min(digits, 1) }));
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** 2026/11/07 (local date, zero-padded). */
export function fmtDate(s: string | number | Date | null | undefined): string {
  if (s == null || s === "") return "";
  const d = new Date(s);
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
}

/** 2026/11/07 15:30:32 (local time, zero-padded, 24 h). */
export const fmtTime = (s: string | null | undefined) => {
  if (!s) return "";
  const d = new Date(s);
  return `${fmtDate(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

/** 刚刚 / 5 分钟前 / 3 小时前 / 2 天前; from 30 days on, the date. */
export function fmtRelative(s: string | null | undefined, now = Date.now()): string {
  if (!s) return "";
  const t = Date.parse(s);
  const m = Math.floor((now - t) / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} 天前`;
  return fmtDate(t);
}

/** Dates in a line of facts, short (the exact time is on hover): within 30 days 3 天前, then the day, 10-28 or
 *  2025-10-28 in another year; with `clock` the time today, else the day. */
export function shortAge(s: string, clock = false): string {
  const d = new Date(s);
  if (clock && d.toDateString() === new Date().toDateString()) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (!clock && Date.now() - d.getTime() < 30 * 86_400_000) return fmtRelative(s);
  const md = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return d.getFullYear() === new Date().getFullYear() ? md : `${d.getFullYear()}-${md}`;
}

/** 16:41 today; 11-07 16:41 this year; 2025/11/07 for an earlier year. */
export function fmtShortTime(s: string | null | undefined): string {
  if (!s) return "";
  const d = new Date(s);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (d.getFullYear() !== now.getFullYear()) return fmtDate(d);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function fmtDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 59.95) return `${s.toFixed(1)} 秒`;
  // whole seconds first, then minutes and the rest: 119.8 s is 2 分 0 秒, never 1 分 60 秒
  const total = Math.round(s);
  return `${Math.floor(total / 60)} 分 ${total % 60} 秒`;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n < 1024 ** 4) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  return `${(n / 1024 ** 4).toFixed(1)} TB`;
}

/** 今天 / 本周 / 更早, for session lists. */
export function dayGroup(s: string): "今天" | "本周" | "更早" {
  const d = new Date(s);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "今天";
  const weekStart = new Date(now);
  weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  return d >= weekStart ? "本周" : "更早";
}

export function metadataText(m: Record<string, unknown>): string {
  return Object.entries(m)
    .map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join("；");
}

/** Index version: numbers as v14; hash versions show their first 8 characters (full value in the title). */
export function fmtVersion(v: number | string | null | undefined): string {
  if (v == null || v === "") return "—";
  if (typeof v === "number" || /^\d+$/.test(v)) return `v${v}`;
  return v.length > 8 ? v.slice(0, 8) : v;
}

/** Accounts are matched on the trimmed, lower-case address (the backend stores it that way). */
export const normalizeEmail = (v: string | undefined) => (v ?? "").trim().toLowerCase();

/** What a person is called on the page: the name, or the address of an account without one. */
export const personName = (name: string | null | undefined, email?: string | null) => name?.trim() || email || "";

/** 2026/12/13 18:00 (local time). */
export function fmtMinute(s: string): string {
  const d = new Date(s);
  return `${fmtDate(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 12-13 18:00 (local time; month and day only, as in lists). */
export function fmtMonthMinute(s: string): string {
  const d = new Date(s);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
