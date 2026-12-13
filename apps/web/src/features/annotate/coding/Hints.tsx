import { Tooltip } from "antd";
import { useEffect, useRef, useState, type RefObject } from "react";
import { fmt } from "../../../lib/format";

/** The bars of one label under the pointer, from top to bottom: those on one line stand in one another's way. */
export function barsAt(bar: HTMLElement, y: number): HTMLElement[] {
  const line = bar.closest("[data-line]");
  const same = line ? [...line.querySelectorAll<HTMLElement>("[data-bar]")].filter((b) => b.dataset.label === bar.dataset.label) : [];
  return same.filter((b) => {
    const { top, bottom } = b.getBoundingClientRect();
    return y >= top && y <= bottom;
  });
}

/**
 * The hints of the ticks, the bars and their heads, and of the buttons of the cards. A long text has thousands of them:
 * they share one tooltip, which goes to the one under the pointer.
 */
export function Hints({ of, labelName }: { of: RefObject<HTMLElement | null>; labelName: (value: string) => string }) {
  const [hint, setHint] = useState<{ text: string; x: number; y: number } | null>(null);
  const name = useRef(labelName);
  name.current = labelName;
  useEffect(() => {
    const el = of.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let on: string | null = null;
    const off = () => {
      clearTimeout(timer);
      if (on !== null) setHint(null);
      on = null;
    };
    const move = (e: MouseEvent) => {
      const target = (e.target as Element).closest<HTMLElement>("[data-hint], [data-bar]");
      if (!target || e.buttons) return off();
      const at = target.getBoundingClientRect();
      let text = target.dataset.hint ?? "";
      let y = at.top;
      if (target.dataset.bar) {
        const n = barsAt(target, e.clientY).length;
        text = `${name.current(target.dataset.label!)}${n > 1 ? ` ${fmt(n)} 处` : ""}`;
        y = Math.max(at.top, e.clientY - 12);
      }
      const key = `${text}:${at.left}:${target.dataset.bar ?? at.top}`;
      if (key === on) return;
      off();
      on = key;
      timer = setTimeout(() => setHint({ text, x: at.left + at.width / 2, y }), 300);
    };
    el.addEventListener("mousemove", move, { passive: true });
    el.addEventListener("mouseleave", off);
    el.addEventListener("mousedown", off);
    el.addEventListener("scroll", off, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      el.removeEventListener("mousemove", move);
      el.removeEventListener("mouseleave", off);
      el.removeEventListener("mousedown", off);
      el.removeEventListener("scroll", off, { capture: true });
    };
  }, [of]);
  if (!hint) return null;
  return (
    <Tooltip key={`${hint.x}:${hint.y}:${hint.text}`} open title={hint.text}>
      <span style={{ position: "fixed", left: hint.x, top: hint.y, width: 1, height: 1, pointerEvents: "none" }} />
    </Tooltip>
  );
}

