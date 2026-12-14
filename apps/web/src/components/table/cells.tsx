import { Input, Select } from "antd";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { ClipText } from "../common";
import { ValueInput } from "../common/ValueInput";
import { Icon } from "../Icon";
import { editOf, textOf, type Editing, type EditStore } from "./store";
import { columnLabel, type Edit, type EditColumn } from "./types";

export interface TableContext<T> {
  store: EditStore<T>;
  columns: EditColumn<T>[];
  /** The editable cell Tab reaches from outside the table. */
  entry: { id: string; key: string } | null;
  editable: boolean;
  guarded: boolean;
}
export const Context = createContext<TableContext<never> | null>(null);

/** The Enter, Tab or Esc that ends an input method's composition belongs to it, not to the table. Safari sends that
 * keydown after compositionend, with keyCode 229 only. */
export const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

/** The whole cell in view when it opens, also clear of the columns fixed at both ends (scroll-padding). */
function bringIn(el: HTMLElement | null) {
  // gives back nothing: scrollIntoView returns a promise in newer browsers, and an effect must not
  el?.closest("td")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

/** Keeps an absolutely placed box inside the scrolling table: flush right with its cell where it would run over.
 * `under`: below its row. */
function useFit(on: boolean, under = false) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    if (under) el.style.top = `${el.closest("td")!.clientHeight}px`;
    bringIn(el);
    el.style.left = "0";
    el.style.right = "auto";
    const edge = el.closest(".ant-table-body, .ant-table-content")?.getBoundingClientRect().right;
    if (edge && el.getBoundingClientRect().right > edge) {
      el.style.left = "auto";
      el.style.right = "0";
    }
  }, [on, under]);
  return ref;
}

/** Why a cell was not saved: one line below it, over the empty space under the neighbouring cells. */
function Reason({ children }: { children: ReactNode }) {
  const fit = useFit(true);
  return (
    <div className="et-reason" role="alert">
      <div ref={fit}>{children}</div>
    </div>
  );
}

/** Draws again when its row, its own editing state or the columns change, not with every change of the table. */
export function Cell({ id, name }: { id: string; name: string }) {
  const { store } = useContext(Context)!;
  const row = useSyncExternalStore(store.subscribe, () => store.rowAt(id));
  return row === undefined ? null : <RowCell id={id} row={row} name={name} />;
}

function RowCell<T>({ id, row, name: key }: { id: string; row: T; name: string }) {
  const { store, columns, entry, editable, guarded } = useContext(Context) as unknown as TableContext<T>;
  const { rowName, guard } = store.config;
  const column = columns.find((c) => c.key === key)!;
  const editing = useSyncExternalStore(store.subscribe, () => store.editingAt(id, key));
  const mark = useSyncExternalStore(store.subscribe, () => store.markAt(id, key));
  const own = editable ? editOf(column, row) : null;
  // a column that shows the value of another opens that one's editor
  const target = column.opens ?? key;
  const edit = own ?? (editable && column.opens ? editOf(columns.find((c) => c.key === target)!, row) : null);
  const box = useRef<HTMLDivElement>(null);

  // the editor closed with Enter or Esc: the focus stays at this cell
  useLayoutEffect(() => {
    const to = store.refocus;
    if (!editing && to && to !== "root" && to.id === id && to.key === key) {
      store.refocus = null;
      box.current?.focus({ preventScroll: true });
    }
  }, [editing, store, id, key]);

  if (editing) return <Editor key={`${id} ${key}`} row={row} column={column} editing={editing} />;

  // a button stands for the next value: after a failed change it is there to be pressed again
  const value = mark && (own || mark.state === "saving") ? mark.value : (column.value(row) ?? null);
  const text = textOf(column, value);
  const content = column.render ? column.render(row, value) : text;
  const byCell = !!edit && edit.trigger !== "pencil";
  const open = () => {
    if (!guarded) store.open(id, target);
  };
  const pencil = edit?.trigger === "pencil" && (
    <button
      type="button"
      className="btn ghost icon xs et-hover et-pencil"
      aria-label={`修改${columnLabel(column)}「${rowName(row)}」`}
      tabIndex={-1}
      onClick={(e) => {
        e.stopPropagation();
        open();
      }}
    >
      <Icon name="edit" size={14} />
    </button>
  );
  const cell = (
    <div
      ref={box}
      className={`et-cell${byCell ? " can" : ""}${column.wrap ? " wrap" : ""}${mark ? ` ${mark.state}` : ""}`}
      tabIndex={own ? (entry?.id === id && entry.key === key ? 0 : -1) : undefined}
      role={byCell ? "button" : undefined}
      aria-label={byCell ? `${rowName(row)}，${columnLabel(column)}：${text || "空"}` : undefined}
      onMouseDown={
        byCell
          ? (e) => {
              // saving the open cell first could move this one from under the pointer before the click
              if (e.button !== 0 || !store.editing || guarded) return;
              e.preventDefault();
              open();
            }
          : undefined
      }
      onClick={byCell ? open : undefined}
      onClickCapture={
        // a click on a title that was not saved goes on editing it instead of opening the document
        own && !byCell && mark?.state === "failed"
          ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              open();
            }
          : undefined
      }
      onFocus={(e) => e.target === e.currentTarget && store.setFocus(id, key, true)}
      onBlur={() => store.setFocus(id, key, false)}
      onKeyDown={
        own || mark?.state === "failed"
          ? (e) => {
              if ((own && e.target !== e.currentTarget) || composing(e)) return;
              if (own && e.key === "Enter") open();
              else if (e.key === "Escape" && mark?.state === "failed") store.restore(id, key);
              else return;
              e.preventDefault();
              e.stopPropagation();
            }
          : undefined
      }
    >
      {column.wrap ? content : <ClipText>{content}</ClipText>}
      {pencil && (guard ? guard(pencil) : pencil)}
      {mark?.state === "saving" && <span className="spin et-spin" role="status" aria-label="正在保存" />}
    </div>
  );
  return (
    <>
      {byCell && guard ? guard(cell) : cell}
      {mark?.state === "failed" && <Reason>{mark.reason}</Reason>}
    </>
  );
}

/** The open cell. One place for what all editors share: keys, a click elsewhere, pasted lines. */
function Editor<T>({ row, column, editing }: { row: T; column: EditColumn<T>; editing: Editing<T> }) {
  const { store } = useContext(Context) as unknown as TableContext<T>;
  // an own editor may show more of its row, which can change while it is open
  const edit = (editing.edit.type === "custom" && editOf(column, row)) || editing.edit;
  const [draft, setLocal] = useState(editing.draft);
  const setDraft = (value: unknown) => {
    // the store reads the draft when another cell is opened; typing itself redraws this editor only
    if (store.editing) store.editing.draft = value;
    setLocal(value);
  };
  const choice = edit.type === "select" || (edit.type === "text" && !!edit.options?.length);
  // A press or the focus is in this editor or in a popup of it: React events bubble through portals.
  const pressed = useRef(false);
  const focused = useRef(false);
  const byKey = useRef(false);
  const { id, key } = editing;
  /** A press or blur that belongs to this editor may arrive when another cell is open already. */
  const leave = useCallback(() => {
    if (store.editingAt(id, key)) store.commit("none");
  }, [store, id, key]);

  useEffect(() => {
    const away = () => {
      if (!pressed.current) leave();
      // the blur this press causes comes right after it
      setTimeout(() => (pressed.current = false));
    };
    // not yet for the press that opened this cell: it is still on its way up to the document
    const t = setTimeout(() => document.addEventListener("mousedown", away));
    return () => {
      clearTimeout(t);
      document.removeEventListener("mousedown", away);
    };
  }, [leave]);

  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => bringIn(box.current), []);

  const act = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      if (edit.type === "textarea" && e.shiftKey) return;
      store.commit(edit.enter === "stay" ? "stay" : "down");
    } else if (e.key === "Tab") store.commit(edit.enter === "stay" ? "stay" : e.shiftKey ? "left" : "right");
    else return;
    e.preventDefault();
  };

  return (
    <div
      ref={box}
      className={`et-edit ${edit.type}${editing.reason ? " failed" : ""}`}
      onMouseDown={() => (pressed.current = true)}
      onFocus={() => (focused.current = true)}
      onKeyDownCapture={(e) => {
        byKey.current = e.key === "Enter" || e.key === "Tab";
        if (composing(e)) e.stopPropagation();
        else if (e.key === "Escape") {
          // before the list of choices closes on it; the page's own Esc must not run either
          e.preventDefault();
          e.stopPropagation();
          store.cancel();
        }
      }}
      onKeyDown={(e) => {
        // bubbling: Enter and Tab first take the highlighted choice
        act(e);
        byKey.current = false;
        // Ctrl+K leaves the cell like a click elsewhere, and goes on to the page: it opens the command palette
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") leave();
        else e.stopPropagation();
      }}
      onBlur={(e) => {
        const from = e.target;
        focused.current = false;
        if (pressed.current) return;
        setTimeout(() => {
          // still here: the focus moved within the editor, or the whole window lost it
          if (focused.current || document.activeElement === from) return;
          leave();
        });
      }}
      onPaste={(e) => {
        const { onPasteLines } = store.config;
        if (edit.type === "textarea" || edit.type === "custom" || !onPasteLines) return;
        const text = e.clipboardData.getData("text/plain").replace(/(\r\n|\r|\n)+$/, "");
        if (!/[\r\n]/.test(text)) return;
        e.preventDefault();
        store.cancel();
        onPasteLines({ row, key: column.key }, text);
      }}
    >
      <Field edit={edit} label={columnLabel(column)} draft={draft} setDraft={setDraft} store={store} choice={choice} byKey={byKey} />
      {editing.reason && <Reason>{editing.reason}</Reason>}
    </div>
  );
}

function Field<T>({
  edit,
  label,
  draft,
  setDraft,
  store,
  choice,
  byKey,
}: {
  edit: Edit;
  label: string;
  draft: unknown;
  setDraft: (v: unknown) => void;
  store: EditStore<T>;
  choice: boolean;
  /** Enter or Tab is being handled. */
  byKey: RefObject<boolean>;
}) {
  const [typed, setTyped] = useState(false);
  const fit = useFit(edit.type === "textarea", edit.type === "textarea" && edit.under);
  const text = (draft ?? "") as string;
  if (edit.type === "custom") return <>{edit.editor({ draft, setDraft, save: () => store.commit("none"), cancel: () => store.cancel() })}</>;
  if (edit.type === "textarea")
    return (
      <div className="et-area" ref={fit} style={{ minWidth: edit.minWidth }}>
        <Input.TextArea
          aria-label={label}
          autoFocus
          variant="borderless"
          autoSize={{ minRows: 3, maxRows: 10 }}
          maxLength={edit.maxLength}
          value={text}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
          // it gets its height, and more of it, after it has opened: under the last row that is out of view
          onResize={edit.under ? () => fit.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" }) : undefined}
        />
      </div>
    );
  if (choice) {
    // a click on a choice saves; Enter and Tab pick it and then save as in every cell
    const shared = {
      "aria-label": label,
      autoFocus: true,
      defaultOpen: true,
      variant: "borderless" as const,
      className: "et-choice",
      popupMatchSelectWidth: false,
    };
    const pick = (value: unknown) => {
      setDraft(value);
      if (!byKey.current) store.commit("none");
    };
    if (edit.type === "select")
      return (
        <Select
          {...shared}
          showSearch
          optionFilterProp="label"
          // in an empty cell Tab goes on without taking the first choice; what is typed is taken by Enter and Tab
          defaultActiveFirstOption={typed}
          onSearch={(q) => setTyped(!!q)}
          value={draft ?? undefined}
          options={edit.options.map((o) => ({ value: o.value, label: o.label ?? String(o.value) }))}
          onSelect={pick}
        />
      );
    return <ValueInput {...shared} value={text} values={edit.type === "text" ? edit.options! : []} onFocus={(e) => (e.target as HTMLInputElement).select?.()} onChange={setDraft} onPick={pick} />;
  }
  return (
    <input
      className="et-input"
      aria-label={label}
      autoFocus
      inputMode={edit.type === "number" ? "decimal" : undefined}
      maxLength={edit.type === "text" ? edit.maxLength : undefined}
      autoComplete="off"
      value={text}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setDraft(e.target.value)}
    />
  );
}
