import { useState } from "react";
import type { AnnotStatus } from "../../api";
import { posCat } from "../../lib/pos";
import "./annot.css";

export interface DiffToken {
  form: string;
  model: string;
  human: string;
  status: AnnotStatus;
}

export type DiffKind = "changed" | "confirmed" | "rejected" | "pending";

export function diffKind(t: DiffToken): DiffKind {
  if (t.status === "rejected") return "rejected";
  if (t.status === "suggested") return "pending";
  if (t.status === "modified" && t.human !== t.model) return "changed";
  return "confirmed";
}

export function diffCounts(tokens: DiffToken[]): Record<DiffKind, number> {
  const c: Record<DiffKind, number> = { changed: 0, confirmed: 0, rejected: 0, pending: 0 };
  for (const t of tokens) c[diffKind(t)]++;
  return c;
}

type Piece = { i: number } | { gap: [number, number] };

/**
 * Tokens shown and runs folded: a run of tokens outside `focus` keeps one token of context next to each focus token,
 * the rest of it (two tokens or more) folds into one gap. Runs listed in `open` (by first index) stay unfolded.
 */
export function diffPieces(tokens: DiffToken[], focus: Set<DiffKind>, open: Set<number> = new Set()): Piece[] {
  const out: Piece[] = [];
  const n = tokens.length;
  let i = 0;
  while (i < n) {
    if (focus.has(diffKind(tokens[i]))) {
      out.push({ i: i++ });
      continue;
    }
    let j = i;
    while (j < n && !focus.has(diffKind(tokens[j]))) j++;
    const a = i > 0 ? i + 1 : i; // context after a focus token
    const b = j < n ? j - 1 : j; // context before the next one
    if (b - a >= 2 && !open.has(a)) {
      if (a > i) out.push({ i });
      out.push({ gap: [a, b] });
      if (b < j) out.push({ i: b });
    } else for (let k = i; k < j; k++) out.push({ i: k });
    i = j;
  }
  return out;
}

/**
 * Inline comparison, one token after another across the full width: a changed token shows the pre-annotated value
 * struck through above the human one; a rejected token its struck value; others their value. With `collapse`, runs
 * of tokens outside `focus` (default: changed and rejected) fold into a pill "… n 词一致 …" that opens on click.
 * `showKey` puts the 预标 / 人工 key above (off when the page shows it once for many sentences).
 */
export function DiffRows({
  tokens,
  modelSource,
  colorPos,
  collapse,
  focus,
  showKey = true,
  unit = "词",
}: {
  tokens: DiffToken[];
  modelSource?: string;
  colorPos?: boolean;
  collapse?: boolean;
  focus?: DiffKind[];
  showKey?: boolean;
  unit?: string;
}) {
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const focusSet = new Set<DiffKind>(focus ?? ["changed", "rejected"]);
  const pieces: Piece[] = collapse ? diffPieces(tokens, focusSet, open) : tokens.map((_, i) => ({ i }));
  return (
    <div className="diff-rows">
      {showKey && <DiffKey modelSource={modelSource} />}
      <div className="diff-flow">
        {pieces.map((p) =>
          "gap" in p ? (
            <button key={`g${p.gap[0]}`} className="dgap" type="button" onClick={() => setOpen((o) => new Set(o).add(p.gap[0]))}>
              … {p.gap[1] - p.gap[0]} {unit}一致 …
            </button>
          ) : (
            <DiffTok key={p.i} t={tokens[p.i]} colorPos={colorPos} />
          ),
        )}
      </div>
    </div>
  );
}

/** The 预标 / 人工 key: struck = pre-annotation, highlighted = human result. */
export function DiffKey({ modelSource }: { modelSource?: string }) {
  return (
    <div className="diff-key">
      <span>
        <s className="dk-model">预标</s>
        {modelSource && <span className="mono">{modelSource}</span>}
      </span>
      <span>
        <span className="dk-human">人工</span>
      </span>
    </div>
  );
}

function DiffTok({ t, colorPos }: { t: DiffToken; colorPos?: boolean }) {
  const k = diffKind(t);
  const cls = k === "changed" ? "chg" : k === "rejected" ? "rej" : k === "pending" ? "pend" : "";
  return (
    <span className={`dtok ${cls}`} data-kind={k}>
      <b>{t.form}</b>
      {k === "changed" || k === "rejected" ? (
        <>
          <s className="dt-model" data-row="model">
            {t.model || "—"}
          </s>
          <span className="pos-tagchip" data-row="human" data-c={colorPos && k === "changed" ? posCat(t.human) : 8}>
            {k === "rejected" ? "拒绝" : t.human || "—"}
          </span>
        </>
      ) : (
        <span className="pos-tagchip" data-c={colorPos ? posCat(t.human || t.model) : 8}>
          {k === "pending" ? t.model || "—" : t.human || t.model || "—"}
        </span>
      )}
    </span>
  );
}
