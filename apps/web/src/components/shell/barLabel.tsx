import { cloneElement, createContext, useContext } from "react";
import { Tip } from "../common";

/*
 * Kept apart from AppShell.tsx and shell.tsx: page tests mock those two modules, and the pages import BarLabel.
 */

/** The topbar's compaction step (AppShell useBarFit) for the page actions inside it; 0 elsewhere. */
export const BarStepContext = createContext(0);

/** From this step the topbar hides page-action labels (`.topbar.fit-3 .tb-actions .btn .lbl`, contracts §3.2). */
const LABELS_HIDDEN = 3;

type Props = Record<string, unknown>;
type Handler = (...args: unknown[]) => void;

/**
 * A page-action button whose `<span className="lbl">` text the topbar hides from step 3: then the text shows on hover
 * and names the button (aria-label); while it shows, no tooltip. `tip` is a tooltip the button always has (it then
 * stands in for the label on hover). A native title folds into the tooltip while the label is hidden.
 *
 * Props a wrapping trigger gives (Dropdown, Popconfirm: click handler, class, ref) go on to the button; a DemoGuard
 * goes outside, as with any tooltip-wrapped control.
 */
export function BarLabel(props: { label: string; tip?: React.ReactNode; children: React.ReactElement } & Props): React.ReactElement {
  const { label, tip, children, ...injected } = props as { label: string; tip?: React.ReactNode; children: React.ReactElement } & Props;
  const hidden = useContext(BarStepContext) >= LABELS_HIDDEN;
  const own = children.props as Props;
  const merged: Props = { ...injected };
  for (const k of Object.keys(injected)) {
    const a = own[k];
    const b = injected[k];
    if (/^on[A-Z]/.test(k) && typeof a === "function" && typeof b === "function")
      merged[k] = (...args: unknown[]) => {
        (a as Handler)(...args);
        (b as Handler)(...args);
      };
  }
  if (typeof own.className === "string" && typeof injected.className === "string") merged.className = `${own.className} ${injected.className}`;
  const title = typeof own.title === "string" ? own.title : null;
  if (hidden) {
    merged["aria-label"] = own["aria-label"] ?? label;
    merged.title = undefined;
  }
  const hover = tip ?? (hidden ? (title ? `${label}（${title}）` : label) : null);
  // the span takes the hover for a disabled button too
  return (
    <Tip title={hover}>
      <span className="tip-host">{cloneElement(children as React.ReactElement<Props>, merged)}</span>
    </Tip>
  );
}
