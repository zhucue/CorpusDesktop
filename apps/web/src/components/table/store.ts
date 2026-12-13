import type { ReactElement } from "react";
import { ApiError, errorText } from "../../api";
import { columnLabel, type CellChange, type Edit, type EditColumn } from "./types";

/** An open editor. `draft` is the editor's own form: text for text and number cells. */
export interface Editing {
  id: string;
  key: string;
  edit: Edit;
  draft: unknown;
  /** Value the cell showed when it opened, without an unsaved draft. */
  shown: unknown;
  /** An earlier change of this cell was still on its way: `base` is what that one leaves. */
  chained: boolean;
  reason?: string;
}

/** A cell whose change is on its way, or was not saved. */
export interface Mark {
  state: "saving" | "failed";
  draft: unknown;
  value: unknown;
  reason?: string;
}

/** down: next row; stay: close, back to the table; none: close, focus is elsewhere. */
export type Move = "down" | "left" | "right" | "stay" | "none";

export interface StoreConfig<T> {
  rows: T[];
  columns: EditColumn<T>[];
  rowId: (row: T) => string;
  rowName: (row: T) => string;
  editable: boolean;
  onSave?: (change: CellChange<T>) => Promise<T>;
  onRow?: (row: T) => void;
  onPasteLines?: (cell: { row: T; key: string }, text: string) => void;
  guard?: (cell: ReactElement) => ReactElement;
  onRowClick?: (row: T) => void;
  /** A change failed in a row that is no longer on the page. */
  onLost: (text: string) => void;
}

const NUMBER = /^-?(\d+(\.\d*)?|\.\d+)$/;
const isText = (edit: Edit) => edit.type === "text" || edit.type === "number" || edit.type === "textarea";
const cellId = (id: string, key: string) => `${id}\n${key}`;

export const plainText = (v: unknown): string => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
export const textOf = <T>(c: EditColumn<T>, v: unknown): string => (c.text ?? plainText)(v);
export const editOf = <T>(c: EditColumn<T>, row: T): Edit | null => (typeof c.edit === "function" ? c.edit(row) : c.edit) ?? null;

/** Why a change was not saved, as the line below its cell says it. */
export const notSaved = (error: unknown): string => (error instanceof ApiError && error.code === "UNAVAILABLE" ? "没有保存，请重试" : errorText(error));

const clip = (text: string) => (Array.from(text).length > 40 ? `${Array.from(text).slice(0, 40).join("")}…` : text);

const same = (edit: Edit, a: unknown, b: unknown) => (isText(edit) ? plainText(a).trim() === plainText(b).trim() : JSON.stringify(a ?? null) === JSON.stringify(b ?? null));

/** The draft as the value to save, or why it cannot be one. */
function readDraft<T>(c: EditColumn<T>, edit: Edit, draft: unknown): { value: unknown; reason: string | null } {
  let value = draft;
  if (isText(edit)) {
    const text = plainText(draft).trim();
    if (edit.type === "number" && text && !NUMBER.test(text)) return { value: text, reason: `「${columnLabel(c)}」这一列都是数字，请填数字或留空` };
    value = !text ? null : edit.type === "number" ? Number(text) : text;
  }
  return { value, reason: edit.check?.(value) ?? null };
}

/** Editing state of one table, kept outside React state so that typing and moving redraw two cells, not the table. */
export class EditStore<T> {
  config!: StoreConfig<T>;
  editing: Editing | null = null;
  /** The cell that takes the focus after its editor closed; root: the table itself. */
  refocus: { id: string; key: string } | "root" | null = null;
  /** The closed cell that has the focus, e.g. after Enter in the last row. */
  focused: string | null = null;
  private marks = new Map<string, Mark>();
  private rowQueue = new Map<string, Promise<void>>();
  private left = new Map<string, unknown>();
  private listeners = new Set<() => void>();
  private index: { rows: T[]; byId: Map<string, T> } | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private changed() {
    for (const l of [...this.listeners]) l();
  }

  editingAt = (id: string, key: string) => (this.editing?.id === id && this.editing.key === key ? this.editing : null);
  markAt = (id: string, key: string) => this.marks.get(cellId(id, key)) ?? null;
  setFocus = (id: string, key: string, on: boolean) => {
    const cell = cellId(id, key);
    if (on) this.focused = cell;
    else if (this.focused === cell) this.focused = null;
  };

  /** The row as it is now: each cell reads its own, so that a changed row draws its cells and not the table. */
  rowAt = (id: string): T | undefined => {
    const { rows, rowId } = this.config;
    if (this.index?.rows !== rows) this.index = { rows, byId: new Map(rows.map((r) => [rowId(r), r])) };
    return this.index.byId.get(id);
  };

  private find(id: string, key: string) {
    const { columns } = this.config;
    const row = this.rowAt(id);
    const column = columns.find((c) => c.key === key);
    return row !== undefined && column ? { row, column, edit: editOf(column, row) } : null;
  }

  /** Opens a cell, saving the one that is open; a cell that was not saved opens with what was typed. */
  open(id: string, key: string) {
    if (this.editingAt(id, key)) return;
    if (this.editing) this.commit("none");
    const cell = this.config.editable ? this.find(id, key) : null;
    if (!cell?.edit) return;
    const mark = this.markAt(id, key);
    const saving = mark?.state === "saving";
    const shown = saving ? mark.value : (cell.column.value(cell.row) ?? null);
    const draft = mark?.state === "failed" ? mark.draft : isText(cell.edit) ? plainText(shown) : shown;
    this.editing = { id, key, edit: cell.edit, draft, shown, chained: saving, reason: mark?.reason };
    this.refocus = null;
    this.changed();
  }

  /** A change made by a button in the cell, without an editor. */
  set(id: string, key: string, value: unknown) {
    if (this.editing) this.commit("none");
    const cell = this.config.editable ? this.find(id, key) : null;
    if (!cell) return;
    const mark = this.markAt(id, key);
    const chained = mark?.state === "saving";
    const shown = chained ? mark.value : (cell.column.value(cell.row) ?? null);
    this.send(cell.row, cell.column, { id, key, edit: { type: "custom", editor: () => null }, draft: value, shown, chained }, value);
    this.changed();
  }

  /** Closes the editor and drops the draft, also one that was not saved before. */
  cancel() {
    const e = this.editing;
    if (!e) return;
    if (this.markAt(e.id, e.key)?.state === "failed") this.marks.delete(cellId(e.id, e.key));
    this.editing = null;
    this.refocus = e.edit.enter === "stay" ? "root" : { id: e.id, key: e.key };
    this.changed();
  }

  /** A failed cell back to the row's value, without opening it. */
  restore(id: string, key: string) {
    if (this.markAt(id, key)?.state !== "failed") return;
    this.marks.delete(cellId(id, key));
    this.changed();
  }

  /** The page has other rows, or others of their values; the open row may have left it (filter, sort, another page). */
  rowsChanged() {
    const e = this.editing;
    if (e && !this.find(e.id, e.key)) this.editing = null;
    this.changed();
  }

  commit(move: Move) {
    const e = this.editing;
    const cell = e && this.find(e.id, e.key);
    if (!e || !cell) return;
    const { value, reason } = readDraft(cell.column, e.edit, e.draft);
    const id = cellId(e.id, e.key);
    if (same(e.edit, value, e.shown)) {
      if (this.marks.get(id)?.state === "failed") this.marks.delete(id);
    } else if (reason) {
      if (move !== "none") {
        // stay in the cell: the reason belongs to what is being typed
        this.editing = { ...e, reason };
        this.changed();
        return;
      }
      this.marks.set(id, { state: "failed", draft: e.draft, value, reason });
    } else {
      this.send(cell.row, cell.column, e, value);
    }
    const next = move === "none" || move === "stay" ? null : this.neighbour(e.id, e.key, move);
    this.editing = null;
    if (next) this.open(next.id, next.key);
    else {
      this.refocus = move === "none" ? null : move === "stay" ? "root" : { id: e.id, key: e.key };
      this.changed();
    }
  }

  /** Changes of one row go out one after the other: the answers hold the whole row and must not overtake each other. */
  private send(row: T, column: EditColumn<T>, e: Editing, value: unknown) {
    const id = cellId(e.id, e.key);
    const mark: Mark = { state: "saving", draft: e.draft, value };
    this.marks.set(id, mark);
    const run = async () => {
      const base = e.chained ? this.left.get(id) : e.shown;
      let reason: string | null = null;
      try {
        const saved = await this.config.onSave!({ row: this.find(e.id, e.key)?.row ?? row, key: e.key, value, base });
        this.left.set(id, column.value(saved) ?? null);
        this.put(e.id, saved);
      } catch (error) {
        this.left.set(id, base);
        const current = error instanceof ApiError && error.code === "EDIT_CONFLICT" ? (error.details?.current as T | undefined) : undefined;
        if (current) {
          this.put(e.id, current);
          const theirs = column.value(current) ?? null;
          // both made the same change: nothing left to save
          if (same(e.edit, theirs, value)) this.left.set(id, theirs);
          else reason = textOf(column, theirs) ? `别人刚把它改为“${clip(textOf(column, theirs))}”` : "别人刚把它清空了";
        } else reason = notSaved(error);
      }
      // a later change of the same cell took over
      if (this.marks.get(id) !== mark) return;
      if (reason === null) this.marks.delete(id);
      else this.fail(row, e, mark, reason);
      this.changed();
    };
    const queued = (this.rowQueue.get(e.id) ?? Promise.resolve()).then(run);
    this.rowQueue.set(e.id, queued);
  }

  /** The latest row, for the page and at once for a cell that opens before the page has drawn it. */
  private put(id: string, row: T) {
    const { rows, rowId, onRow } = this.config;
    this.config.rows = rows.map((r) => (rowId(r) === id ? row : r));
    onRow?.(row);
  }

  private fail(row: T, e: Editing, mark: Mark, reason: string) {
    const { rowName, onLost } = this.config;
    if (!this.rowAt(e.id)) {
      this.marks.delete(cellId(e.id, e.key));
      onLost(`「${rowName(row)}」没有保存：${reason}`);
      return;
    }
    this.marks.set(cellId(e.id, e.key), { ...mark, state: "failed", reason });
    // the user is still at this cell: Enter saves again, Esc takes the row's value
    if (!this.editing && this.focused === cellId(e.id, e.key)) this.open(e.id, e.key);
  }

  private neighbour(id: string, key: string, move: "down" | "left" | "right"): { id: string; key: string } | null {
    const { rows, columns, rowId } = this.config;
    const r = rows.findIndex((row) => rowId(row) === id);
    const at = (row: T, c: EditColumn<T>) => (editOf(c, row) ? { id: rowId(row), key: c.key } : null);
    if (move === "down") {
      const column = columns.find((c) => c.key === key)!;
      for (const row of rows.slice(r + 1)) if (editOf(column, row)) return at(row, column);
      return null;
    }
    // left and right go on in the row above and below
    const step = move === "right" ? 1 : -1;
    let c = columns.findIndex((col) => col.key === key) + step;
    for (let i = r; i >= 0 && i < rows.length; i += step) {
      for (; c >= 0 && c < columns.length; c += step) {
        const hit = at(rows[i], columns[c]);
        if (hit) return hit;
      }
      c = step === 1 ? 0 : columns.length - 1;
    }
    return null;
  }
}
