import type { ReactElement, ReactNode, Ref } from "react";
import type { TableCondition, TableFilter } from "../../api";

/* The interface of EditTable (contracts/p19.md §2.1): documents, sample coding and terms are the same table with
 * different columns. The page holds the rows and talks to the server; the table does the editing, keyboard, unsaved
 * cells, selection, filters and paging. */

export interface Option {
  value: string | number;
  /** Defaults to the value. */
  label?: string;
}

interface EditBase {
  /** How editing starts: a click on the cell, or, when a click there does something else (the document title opens the
   * text), a pencil on hover. */
  trigger?: "cell" | "pencil";
  /** Where Enter goes after saving: the next row (default), or, as Tab then does too, back to the table, for a table
   * with its own row keys. */
  enter?: "next" | "stay";
  /** The reason a value cannot be saved, shown below the cell without a request; null when it can. */
  check?: (value: unknown) => string | null;
}

/** Saved values: text, textarea → string, null when emptied; number → number or null; select → the option's value;
 * custom → what its editor put in the draft. Enter, Tab, Esc and a click elsewhere work alike in all of them. */
export type Edit =
  /** One line. `options`: values in use, offered below the input; others can be typed. */
  | (EditBase & { type: "text"; options?: string[]; maxLength?: number })
  | (EditBase & { type: "number" })
  /** Several lines, over the cell; Shift+Enter breaks the line. `minWidth` for a column narrower than the text needs;
   * `under`: opens below the row, whose other cells stay in view. */
  | (EditBase & { type: "textarea"; maxLength?: number; minWidth?: number; under?: boolean })
  | (EditBase & { type: "select"; options: Option[] })
  /** An own editor in place of the cell, also one that opens a popover. */
  | (EditBase & { type: "custom"; editor: (props: EditorProps) => ReactNode });

export interface EditorProps {
  /** The value to edit; after a failed save the one that was not saved. */
  draft: unknown;
  setDraft: (value: unknown) => void;
  /** Save and close, as a click elsewhere does. Enter and Tab need no handling, the table takes them. */
  save: () => void;
  cancel: () => void;
}

export interface ColumnFilter {
  /** text: 包含; number: 从…到…; values: several of `options` (up to 20). Each also offers 空 unless `empty` is false. */
  type: "text" | "number" | "values";
  /** Key in the filter; defaults to the column key. */
  field?: string;
  options?: Option[];
  empty?: boolean;
  /** The page has its own control for it (segments above the table): no funnel, no chip. */
  hidden?: boolean;
  /** What the condition looks at when it is not the cell's value; an array meets it with any item. */
  value?: (row: never) => unknown;
}

export interface EditColumn<T> {
  key: string;
  title: ReactNode;
  /** The column's name in labels and chips when the title is not plain text. */
  label?: string;
  width: number;
  /** Takes the width the other columns leave over; `width` is then the least. */
  grow?: boolean;
  /** Stays in place while the table scrolls sideways: the first columns at the left, or the last ones at the right. */
  fixed?: boolean | "right";
  /** right for numbers: monospaced digits, flush right. */
  align?: "right";
  /** The content may take several lines; otherwise one line, cut off with …, in full on hover. */
  wrap?: boolean;
  /** The cell's value, as `base` sends it back. Columns without data (a delete button) return null. */
  value: (row: T) => unknown;
  /** The value as plain text: the cell without `render`, 别人刚把它改为“…”. Default: String(value), "" for null. */
  text?: (value: unknown) => string;
  /** Reading view. `value` is the cell's, or the one being saved or not saved: show that, not the row's. */
  render?: (row: T, value: unknown) => ReactNode;
  /** Editing; null for a read-only cell. */
  edit?: Edit | ((row: T) => Edit | null);
  /** A click opens the editor of this other column: two columns that show one value (译名, 译名语言). */
  opens?: string;
  /** The column's name in `sort`, e.g. "meta:年份"; without it the column does not sort. */
  sort?: string;
  filter?: ColumnFilter;
}

/** What the page asks the server for; useTableView keeps it in the address. */
export interface TableView {
  /** Text search above the table: 标题包含, 术语或译名包含. */
  q: string;
  filter: TableFilter;
  /** "title", "-meta:年份"; null for the server's own order. */
  sort: string | null;
  page: number;
  pageSize: number;
}

export interface CellChange<T> {
  row: T;
  /** Column key. */
  key: string;
  value: unknown;
  /** The value the page showed before: `base` of the request. */
  base: unknown;
}

export interface Selection {
  /** Every row that meets the conditions, also on other pages: send the filter instead of ids. */
  all: boolean;
  ids: string[];
  count: number;
  clear: () => void;
}

export interface EditTableHandle {
  /** Opens a cell for editing, e.g. the note of the current row on Tab. */
  edit: (rowId: string, columnKey: string) => void;
  /** Saves a value a button of the cell stands for (确认), in turn with the other changes of its row. */
  save: (rowId: string, columnKey: string, value: unknown) => void;
  /** The focus to the table itself, for a page with its own row keys. */
  focus: () => void;
  /** Runs now, or once no cell is open or unsaved. For reading the rows again when the user did not ask for it: an
   * import or an extraction finished. */
  whenIdle: (run: () => void) => void;
  /** This row was deleted: no longer chosen, and nothing in it is unsaved. */
  removed: (rowId: string) => void;
}

export interface EditTableProps<T> {
  ref?: Ref<EditTableHandle>;
  /** Accessible name. */
  label: string;
  /** 篇, 条. */
  unit: string;
  columns: EditColumn<T>[];
  /** This page's rows; undefined until the first answer. */
  rows: T[] | undefined;
  /** Rows on all pages. */
  total: number;
  rowId: (row: T) => string;
  /** The row's name in labels and messages. */
  rowName: (row: T) => string;
  loading?: boolean;
  /** Reading failed: the reason and 重试 stand in place of the table. */
  error?: unknown;
  /** Reads the same page again. */
  onReload: () => void;

  /** Filter, sort and page; left out, the table shows `rows` as they are. */
  view?: TableView;
  onView?: (change: Partial<TableView>) => void;
  /** Whether a row still meets `view.q`. */
  meetsSearch?: (row: T, q: string) => boolean;

  /** Without it no checkboxes and no editing; filter and sort still work. */
  editable: boolean;
  /** Sends one cell and resolves with the row the server answers. Changes in one row go out one after the other.
   * On ApiError the cell keeps the typed value with the reason below; EDIT_CONFLICT brings the latest row. When the row
   * or the table is no longer on the screen, a notice keeps both. */
  onSave?: (change: CellChange<T>) => Promise<T>;
  /** The latest version of a row, after saving and after a conflict: put it into the rows. */
  onRow?: (row: T) => void;
  /** Where Enter goes from this cell when it is not the next row: another column of the same row, or what the page does
   * once the cell is closed. */
  enterTo?: (row: T, key: string) => string | (() => void) | undefined;
  /** Whether Enter and Tab go on from one row into the next one; without it they do. */
  goesOn?: (from: T, to: T) => boolean;
  /** Several lines pasted into a one-line cell: nothing is written there, the page opens its dialog. */
  onPasteLines?: (cell: { row: T; key: string }, text: string) => void;
  /** Wraps what opens a cell (the cell itself, or its pencil) and stops it, e.g. in DemoGuard. */
  guard?: (cell: ReactElement) => ReactElement;

  /** Buttons after 已选 n 篇; with it the rows have checkboxes. */
  batch?: (selection: Selection) => ReactNode;
  /** false for a row the server does not have yet. */
  selectable?: (row: T) => boolean;

  /** Left of the conditions: the text search, tabs. */
  toolbar?: ReactNode;
  /** Right end: the total, buttons. */
  actions?: ReactNode;
  /** In place of the rows when there are none at all. */
  empty: ReactNode;
  /** With `view`, when none meets the conditions: 没有符合条件的文档. */
  noMatch?: string;

  /** The row the page works on: light blue and scrolled into view. */
  currentRow?: string | null;
  onRowClick?: (row: T) => void;
}

export const columnLabel = (c: { title: ReactNode; label?: string }): string => c.label ?? (typeof c.title === "string" ? c.title : "");
export const filterField = (c: { key: string; filter?: ColumnFilter }): string => c.filter?.field ?? c.key;
export type { TableCondition, TableFilter };
