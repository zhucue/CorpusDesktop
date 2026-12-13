import type { ReactElement } from "react";
import { ApiError, errorText } from "../../api";
import { columnLabel, type CellChange, type Edit, type EditColumn } from "./types";

/** An open editor. `draft` is the editor's own form: text for text and number cells. */
export interface Editing<T = unknown> {
  id: string;
  key: string;
  /** As they were when it opened: the row may have left the page since. */
  row: T;
  column: EditColumn<T>;
  edit: Edit;
  draft: unknown;
  /** Value the cell showed when it opened, without an unsaved draft. */
  shown: unknown;
  /** An earlier change of this cell was still on its way: `base` is what that one leaves. */
  chained: boolean;
  reason?: string;
}

/** A cell whose change is on its way, or was not saved. */
export interface Mark<T = unknown> {
  state: "saving" | "failed";
  cell: Editing<T>;
  draft: unknown;
  value: unknown;
  reason?: string;
}

/** A change that was not saved, after its cell is gone. */
export interface Lost {
  /** The row's name and the column's. */
  row: string;
  column: string;
  /** What was typed; "" for a change made by a button. */
  text: string;
  /** null when there is no more to say than that it was not saved. */
  reason: string | null;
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
  enterTo?: (row: T, key: string) => string | (() => void) | undefined;
  goesOn?: (from: T, to: T) => boolean;
  onPasteLines?: (cell: { row: T; key: string }, text: string) => void;
  guard?: (cell: ReactElement) => ReactElement;
  onRowClick?: (row: T) => void;
  onLost: (change: Lost) => void;
}

const NUMBER = /^-?(\d+(\.\d*)?|\.\d+)$/;
const isText = (edit: Edit) => edit.type === "text" || edit.type === "number" || edit.type === "textarea";
const cellId = (id: string, key: string) => `${id}\n${key}`;

export const plainText = (v: unknown): string => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
export const textOf = <T>(c: EditColumn<T>, v: unknown): string => (c.text ?? plainText)(v);
export const editOf = <T>(c: EditColumn<T>, row: T): Edit | null => (typeof c.edit === "function" ? c.edit(row) : c.edit) ?? null;

const NOT_SAVED = "没有保存，请重试";
/** Why a change was not saved, as the line below its cell says it. */
export const notSaved = (error: unknown): string => (error instanceof ApiError && error.code === "UNAVAILABLE" ? NOT_SAVED : errorText(error));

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
  editing: Editing<T> | null = null;
  /** The cell that takes the focus after its editor closed; root: the table itself. */
  refocus: { id: string; key: string } | "root" | null = null;
  /** The closed cell that has the focus, e.g. after Enter in the last row. */
  focused: string | null = null;
  private marks = new Map<string, Mark<T>>();
  private rowQueue = new Map<string, Promise<void>>();
  private left = new Map<string, unknown>();
  private listeners = new Set<() => void>();
  private waiting: (() => void) | null = null;
  /** The table is no longer on the screen; answers may still come. */
  private gone = false;
  private index: { rows: T[]; byId: Map<string, T> } | null = null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private changed() {
    for (const l of [...this.listeners]) l();
    // later: the cell that just closed may be followed by the next one
    if (this.waiting) queueMicrotask(this.runWaiting);
  }

  /** Runs now, or once no cell is open or unsaved: what reads the rows again would take them from under the user. */
  whenIdle = (run: () => void) => {
    this.waiting = run;
    this.runWaiting();
  };
  private runWaiting = () => {
    const run = this.waiting;
    if (!run || this.editing || this.marks.size) return;
    this.waiting = null;
    run();
  };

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
    this.editing = { id, key, row: cell.row, column: cell.column, edit: cell.edit, draft, shown, chained: saving, reason: mark?.reason };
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
    this.send({ id, key, row: cell.row, column: cell.column, edit: { type: "custom", editor: () => null }, draft: value, shown, chained }, value);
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

  /** A row was deleted: nothing in it is left to save. */
  forget(id: string) {
    if (this.editing?.id === id) this.editing = null;
    for (const [cell, mark] of this.marks) if (mark.cell.id === id) this.marks.delete(cell);
    this.changed();
  }

  /** The page has other rows, or others of their values. A row that left it (filter, sort, another page) with an open
   * cell is saved as after a click elsewhere. */
  rowsChanged() {
    const e = this.editing;
    if (e && !this.find(e.id, e.key)) this.commit("none");
    this.loseUnsaved();
    this.changed();
  }

  enter() {
    this.gone = false;
  }

  /** The user goes to another page of the app. */
  leave() {
    this.commit("none");
    this.gone = true;
    this.waiting = null;
    this.loseUnsaved();
  }

  /** What could not be saved and has no cell to show it any more goes into a notice. */
  private loseUnsaved() {
    for (const [id, { state, cell, draft, value, reason = NOT_SAVED }] of this.marks) {
      if (state === "saving" || (!this.gone && this.find(cell.id, cell.key))) continue;
      this.marks.delete(id);
      const edit = editOf(cell.column, cell.row);
      this.config.onLost({
        row: clip(this.config.rowName(cell.row)),
        column: columnLabel(cell.column),
        text: !edit ? "" : isText(edit) ? plainText(draft) : textOf(cell.column, value),
        reason: reason === NOT_SAVED ? null : reason,
      });
    }
  }

  commit(move: Move) {
    const e = this.editing;
    if (!e) return;
    const cell = this.find(e.id, e.key) ?? e;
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
      this.marks.set(id, { state: "failed", cell: e, draft: e.draft, value, reason });
    } else {
      this.send({ ...e, row: cell.row, column: cell.column }, value);
    }
    const to = move === "down" ? this.config.enterTo?.(cell.row, e.key) : undefined;
    const next = typeof to === "string" ? { id: e.id, key: to } : to || move === "none" || move === "stay" ? null : this.neighbour(e.id, e.key, move);
    this.editing = null;
    if (next) this.open(next.id, next.key);
    else {
      this.refocus = move === "none" ? null : move === "stay" ? "root" : { id: e.id, key: e.key };
      this.changed();
    }
    if (typeof to === "function") to();
  }

  /** Changes of one row go out one after the other: the answers hold the whole row and must not overtake each other. */
  private send(e: Editing<T>, value: unknown) {
    const { row, column } = e;
    const id = cellId(e.id, e.key);
    const mark: Mark<T> = { state: "saving", cell: e, draft: e.draft, value };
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
      else this.fail(id, mark, reason);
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

  private fail(id: string, mark: Mark<T>, reason: string) {
    this.marks.set(id, { ...mark, state: "failed", reason });
    this.loseUnsaved();
    // the user is still at this cell: Enter saves again, Esc takes the row's value
    if (this.marks.has(id) && !this.editing && this.focused === id) this.open(mark.cell.id, mark.cell.key);
  }

  private neighbour(id: string, key: string, move: "down" | "left" | "right"): { id: string; key: string } | null {
    const { rows, columns, rowId, goesOn = () => true } = this.config;
    const r = rows.findIndex((row) => rowId(row) === id);
    const at = (row: T, c: EditColumn<T>) => (editOf(c, row) ? { id: rowId(row), key: c.key } : null);
    if (move === "down") {
      const column = columns.find((c) => c.key === key)!;
      const to = rows.slice(r + 1).find((row) => editOf(column, row));
      return to !== undefined && goesOn(rows[r], to) ? at(to, column) : null;
    }
    // left and right go on in the row above and below
    const step = move === "right" ? 1 : -1;
    let c = columns.findIndex((col) => col.key === key) + step;
    for (let i = r; i >= 0 && i < rows.length && (i === r || goesOn(rows[r], rows[i])); i += step) {
      for (; c >= 0 && c < columns.length; c += step) {
        const hit = at(rows[i], columns[c]);
        if (hit) return hit;
      }
      c = step === 1 ? 0 : columns.length - 1;
    }
    return null;
  }
}
