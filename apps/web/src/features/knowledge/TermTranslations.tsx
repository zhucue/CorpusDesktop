import { Input, Popover, Select, type InputRef } from "antd";
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { TermTranslation } from "../../api";
import { Icon } from "../../components/Icon";
import type { EditorProps } from "../../components/table";
import { languageOptions } from "../corpora/CorpusMeta";

const MAX = 20;

/** What was clicked in 译名 or 译名语言: the cursor starts there. */
export interface Place {
  line: number;
  field: "text" | "language";
}
export const FIRST: Place = { line: 0, field: "text" };

/** The translations of a term in one small window, each with its language (contracts/p19.md §2.5). `language`: the term's
 * own; a new term gets it a moment after the window opened. */
export function TranslationsEditor({ draft, setDraft, language, start }: Pick<EditorProps, "draft" | "setDraft"> & { language: string; start: RefObject<Place> }) {
  const [given] = useState(() => (draft ?? []) as TermTranslation[]);
  const other = language === "zh" ? "en" : "zh";
  // a line whose language was not chosen has the other one of the two
  const [kept, setLines] = useState(() => (given.length ? given : [{ language: "", text: "" }]));
  const lines = kept.map((t) => ({ ...t, language: t.language || other }));
  const change = (next: TermTranslation[]) => {
    setLines(next);
    setDraft(next.map((t) => ({ language: t.language, text: t.text.trim() })).filter((t) => t.text));
  };
  return (
    <Popover open trigger={[]} placement="bottomLeft" arrow={false} content={<Lines lines={lines} start={start} onChange={change} onAdd={() => change([...lines, { language: lines.at(-1)?.language ?? other, text: "" }])} />}>
      <div className="et-cell ellipsis term-open">{given.map((t) => t.text).join("；")}</div>
    </Popover>
  );
}

function Lines({ lines, start, onChange, onAdd }: { lines: TermTranslation[]; start: RefObject<Place>; onChange: (lines: TermTranslation[]) => void; onAdd: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<InputRef>(null);
  const listOpen = useRef(false);
  const inList = useRef(false);

  // the window is put into the document after its content is drawn
  useEffect(() => {
    const t = setTimeout(() => {
      const { line, field } = start.current;
      start.current = FIRST;
      const rows = box.current!.querySelectorAll(".term-tr");
      const input = rows[Math.min(line, rows.length - 1)].querySelector<HTMLInputElement>(field === "text" ? "input.ant-input" : ".ant-select input")!;
      input.focus({ preventScroll: true });
      if (field === "text") input.select();
    });
    return () => clearTimeout(t);
  }, [start]);
  const count = useRef(lines.length);
  useEffect(() => {
    if (lines.length > count.current) last.current?.focus();
    count.current = lines.length;
  }, [lines.length]);

  const put = (i: number, part: Partial<TermTranslation>) => onChange(lines.map((t, k) => (k === i ? { ...t, ...part } : t)));
  /** Enter takes a language from the open list or presses a button, Tab goes through the window; then they are the
   * table's: save and go on. */
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (inList.current || (e.target as HTMLElement).tagName === "BUTTON")) e.stopPropagation();
    if (e.key !== "Tab") return;
    const stops = [...box.current!.querySelectorAll<HTMLElement>("input, button:not([tabindex='-1'])")];
    if (document.activeElement !== (e.shiftKey ? stops[0] : stops.at(-1))) e.stopPropagation();
  };

  return (
    <div className="term-trs" ref={box} role="group" aria-label="译名" onKeyDownCapture={() => (inList.current = listOpen.current)} onKeyDown={onKeyDown}>
      {lines.map((t, i) => (
        <div className="term-tr" key={i}>
          <Input ref={i === lines.length - 1 ? last : undefined} size="small" aria-label={`译名 ${i + 1}`} placeholder="译名" autoComplete="off" maxLength={500} value={t.text} onChange={(e) => put(i, { text: e.target.value })} />
          <Select size="small" aria-label={`译名 ${i + 1} 的语言`} value={t.language} options={languageOptions} onChange={(language) => put(i, { language })} onOpenChange={(open) => (listOpen.current = open)} />
          <button type="button" tabIndex={-1} className="btn ghost icon xs" aria-label={`删除译名 ${i + 1}`} onClick={() => onChange(lines.filter((_, k) => k !== i))}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
      {lines.length < MAX && (
        <button type="button" className="btn xs" onClick={onAdd}>
          <Icon name="plus" size={14} />
          添加译名
        </button>
      )}
    </div>
  );
}
