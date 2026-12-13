import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { api, MAX_PAGE_SIZE, type Doc, type DocumentPage, type MetadataField } from "../../../api";
import { viewQuery, type TableView } from "../../../components/table";
import { useProjectId } from "../../../lib/data";
import { fieldLabel, rowIndexField } from "../../search/fields";

export const documentsPath = (corpusId: string) => `/corpora/${corpusId}/documents`;

/** The view of the table as an address holds it (useTableView): its documents open with it, and lead back to it. */
export const tableParams = (params: URLSearchParams): Record<string, string | undefined> => Object.fromEntries(["q", "filter", "sort", "page", "size"].map((k) => [k, params.get(k) ?? undefined]));

/** A metadata value as text; the items of a list one after the other. */
export const cellText = (v: unknown): string => (Array.isArray(v) ? v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join("、") : v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** A field as the dialogs need it: `number` takes numbers only, `options` are the values in use when there are few. */
export interface FieldInfo {
  field: string;
  label: string;
  number: boolean;
  /** No document has a value yet (or any more): the server cannot filter or sort by it. */
  empty: boolean;
  options?: string[];
}

/** Values in use are offered, and filtered by choosing, up to this many (contracts/p19.md §2.1). */
const FEW = 20;

/** The columns: every field of the corpus and those added here, in the order they came up, so that none moves or goes
 * away under the pointer when it gets its first value or loses its last. */
export function useFields(data: MetadataField[] | undefined): [FieldInfo[], add: (name: string) => void] {
  const [names, setNames] = useState<string[]>([]);
  const add = useCallback((name: string) => setNames((now) => (now.includes(name) ? now : [...now, name])), []);
  const fresh = (data ?? []).map((f) => f.field).filter((f) => !rowIndexField(f) && !names.includes(f));
  // set while drawing: React starts over with the new names
  if (fresh.length) setNames([...names, ...fresh]);
  const fields = useMemo(
    () =>
      names.map((field): FieldInfo => {
        const f = data?.find((d) => d.field === field);
        const number = f?.type === "number";
        return { field, label: fieldLabel(field), number, empty: !f, options: !number && f?.values && f.values.length <= FEW ? f.values.map(String) : undefined };
      }),
    [names, data],
  );
  return [fields, add];
}

/** `count` documents from place `from` on, in the order of the view: what stands on the pages after this one. */
export async function readDocuments(corpusId: string, view: TableView, from = 0, count = Infinity): Promise<Doc[]> {
  const first = Math.floor(from / MAX_PAGE_SIZE) + 1;
  const read = (page: number) => api.get<DocumentPage>(documentsPath(corpusId), viewQuery({ ...view, page, pageSize: MAX_PAGE_SIZE }));
  const head = await read(first);
  const last = Math.ceil(Math.min(head.total, from + count) / MAX_PAGE_SIZE);
  const rest = await Promise.all(Array.from({ length: Math.max(0, last - first) }, (_, i) => read(first + 1 + i)));
  const skip = from - (first - 1) * MAX_PAGE_SIZE;
  return [head, ...rest].flatMap((p) => p.items).slice(skip, skip + count);
}

/** After metadata changed: the state of the index, the fields with their values and the sub-corpus sizes are read
 * again; `rows`: the table as well. Cells edited in place leave the table as it is. */
export function useChanged(corpusId: string) {
  const qc = useQueryClient();
  const projectId = useProjectId();
  return useCallback(
    (rows: boolean) => {
      const keys = [["corpus", corpusId], ["corpora", projectId], ["metadata-fields", corpusId], ["subcorpora", projectId], ...(rows ? [["documents", corpusId]] : [])];
      for (const queryKey of keys) void qc.invalidateQueries({ queryKey });
    },
    [qc, corpusId, projectId],
  );
}
