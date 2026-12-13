import { useQuery } from "@tanstack/react-query";
import { Select, Table } from "antd";
import { useEffect, useState } from "react";
import { api, ApiError, type TableMapping, type TablePreview } from "../../api";
import { ErrorAlert } from "../../components/common";

/** Matches PREVIEW_BYTES in services/api/corpora.py: only the head of a large CSV/TSV/JSONL is sent; an XLSX is sent whole. */
const PREVIEW_BYTES = 256 * 1024;

export const isTable = (f: File) => /\.(csv|tsv|xlsx|jsonl)$/i.test(f.name);
const isXlsx = (f: File) => /\.xlsx$/i.test(f.name);

/** Field mapping of an upload batch: CSV/TSV/XLSX columns or JSONL fields; `sheet` for XLSX (null = first sheet). */
export type ImportMapping = TableMapping & { sheet?: string | null };
type ImportPreview = Omit<TablePreview, "defaults"> & { defaults: ImportMapping; sheets?: string[] };

const fileKey = (f: File | undefined) => (f ? `${f.name}:${f.size}:${f.lastModified}` : "");

/** Query options of a table's column preview (XLSX: of the given sheet), shared by the mapping and the Chinese segmentation sample. */
export function tablePreviewQuery(file: File | undefined, sheet: string | null) {
  return {
    queryKey: ["table-preview", fileKey(file), sheet],
    enabled: !!file,
    retry: false,
    staleTime: Infinity,
    queryFn: () => {
      const f = file!;
      const body = new FormData();
      body.append("file", !isXlsx(f) && f.size > PREVIEW_BYTES ? f.slice(0, PREVIEW_BYTES) : f, f.name);
      if (sheet) body.append("sheet", sheet);
      return api.post<ImportPreview>("/imports/preview", body);
    },
  };
}

/**
 * Field mapping for the CSV/TSV/XLSX/JSONL files of one upload batch: preview of the first such file (XLSX: of
 * the chosen sheet) and the mapping state (reset to the detected defaults when the file or sheet changes).
 * `ready` is false while the preview loads, no text column is chosen, or 指定列 has no column yet. Batches without
 * tables return mapping null.
 */
type MetaMode = "auto" | "pick" | "none";

export function useTableMapping(files: File[]) {
  const tables = files.filter(isTable);
  const first = tables[0];
  const [sheet, setSheet] = useState<string | null>(null);
  const key = fileKey(first);
  useEffect(() => setSheet(null), [key]);
  const preview = useQuery(tablePreviewQuery(first, sheet));
  const [mapping, setMapping] = useState<ImportMapping | null>(null);
  // metadata: automatic (null: every other column of each file, pandas row index left out), 指定列 (the columns
  // picked, none at first) or 不导入元数据 ([])
  const [metaMode, setMetaMode] = useState<MetaMode>("auto");
  const defaults = preview.data?.defaults;
  useEffect(() => {
    setMapping(defaults ?? null);
    setMetaMode(defaults?.metadata == null ? "auto" : defaults.metadata.length ? "pick" : "none");
  }, [defaults]);
  return {
    tables,
    preview,
    mapping: first ? mapping : null,
    setMapping,
    metaMode,
    setMetaMode,
    sheet,
    setSheet,
    ready: !first || (!!mapping && mapping.text.length > 0 && (metaMode !== "pick" || !!mapping.metadata?.length)),
  };
}

export function TableMappingFields({ state }: { state: ReturnType<typeof useTableMapping> }) {
  const { tables, preview, mapping, setMapping, metaMode, setMetaMode, sheet, setSheet } = state;
  if (tables.length === 0) return null;
  const sheetField = (sheets: string[], value: string | undefined) => (
    <>
      <label>工作表</label>
      <Select size="small" placeholder="选择工作表" value={value} options={sheets.map((s) => ({ value: s, label: s }))} onChange={(s: string) => setSheet(s)} aria-label="工作表" />
    </>
  );
  if (preview.error) {
    const sheets = preview.error instanceof ApiError ? preview.error.details?.sheets : undefined;
    return (
      <>
        <ErrorAlert error={preview.error} style={{ marginBottom: 12 }} />
        {sheets && <div className="table-map-grid" style={{ marginBottom: 16 }}>{sheetField(sheets, sheet ?? undefined)}</div>}
      </>
    );
  }
  if (!preview.data || !mapping) return <div className="small muted" style={{ marginBottom: 12 }}>读取 {tables[0].name} 的列…</div>;
  const { columns, rows, sheets } = preview.data;
  const options = columns.map((c) => ({ value: c, label: c }));
  const used = new Set([...mapping.text, mapping.title, mapping.language]);
  const rest = columns.filter((c) => !used.has(c));
  // one selection for display, upload check and import: a column taken as text, title or language leaves the
  // metadata columns picked
  const set = (patch: Partial<ImportMapping>) => {
    const next = { ...mapping, ...patch };
    const taken = new Set([...next.text, next.title, next.language]);
    setMapping(next.metadata ? { ...next, metadata: next.metadata.filter((c) => !taken.has(c)) } : next);
  };
  return (
    <div className="table-map">
      <div className="table-map-head">
        <b>列映射</b>
        <span className="small muted">
          {tables[0].name}
          {tables.length > 1 && ` 等 ${tables.length} 个文件，共用此映射`}
        </span>
      </div>
      <div className="table-map-grid">
        {sheets && sheetField(sheets, mapping.sheet ?? sheets[0])}
        <label>正文列</label>
        <Select
          mode="multiple"
          maxCount={2}
          size="small"
          value={mapping.text}
          options={options}
          status={mapping.text.length ? undefined : "error"}
          placeholder="选择 1–2 列，按表格列序以空行连接"
          onChange={(text: string[]) => set({ text: columns.filter((c) => text.includes(c)) })}
        />
        <label>标题列</label>
        <Select size="small" allowClear value={mapping.title} options={options} placeholder="行号" onChange={(title) => set({ title: title ?? null })} />
        <label>语言列</label>
        <Select size="small" allowClear value={mapping.language} options={options} placeholder="使用上方语言" onChange={(language) => set({ language: language ?? null })} />
        <label>元数据列</label>
        <div className="col" style={{ gap: 6, minWidth: 0 }}>
          <Select
            size="small"
            value={metaMode}
            aria-label="元数据导入方式"
            options={[
              { value: "auto", label: "自动导入其余列（按每个文件）" },
              { value: "pick", label: "指定列", disabled: rest.length === 0 },
              { value: "none", label: "不导入元数据" },
            ]}
            onChange={(m: MetaMode) => {
              setMetaMode(m);
              set({ metadata: m === "auto" ? null : [] });
            }}
          />
          {metaMode === "pick" && (
            <Select
              mode="multiple"
              size="small"
              value={mapping.metadata ?? []}
              options={rest.map((c) => ({ value: c, label: c }))}
              maxTagCount="responsive"
              status={mapping.metadata?.length ? undefined : "error"}
              placeholder="选择列，或改选导入方式"
              aria-label="元数据列"
              onChange={(metadata: string[]) => set({ metadata })}
            />
          )}
        </div>
      </div>
      <Table<{ key: number; cells: string[] }>
        size="small"
        className="table-map-preview"
        pagination={false}
        scroll={{ x: "max-content" }}
        dataSource={rows.map((cells, key) => ({ key, cells }))}
        locale={{ emptyText: "没有数据行" }}
        columns={columns.map((c, i) => ({
          title: c,
          key: c,
          className: mapping.text.includes(c) ? "map-text" : undefined,
          render: (_: unknown, r: { cells: string[] }) => <span className="cell-clip">{r.cells[i]}</span>,
        }))}
      />
    </div>
  );
}
