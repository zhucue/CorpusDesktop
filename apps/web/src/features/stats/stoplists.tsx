import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, Input, Modal, Popconfirm, Select } from "antd";
import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  api,
  errorFromResponse,
  errorText,
  unavailableText,
  type StoplistDetail,
  type StoplistSnapshot,
  type StoplistSummary,
} from "../../api";
import { Empty, ErrorAlert, RelTime, Skeleton } from "../../components/common";
import { Icon } from "../../components/Icon";
import { listOf } from "../../lib/data";
import { filenameFrom } from "../../lib/download";
import { fmt } from "../../lib/format";

const MAX_STOPLIST_FILE = 1024 * 1024;
const NONE_VALUE = "__none__";

/** Split on whitespace, ASCII comma or full-width comma; lowercase, deduplicate in order, drop empty items (contracts/p13.md §5.2). */
export function parseStoplistWords(text: string): string[] {
  const seen = new Set<string>();
  for (const raw of text.split(/[\s,，]+/)) {
    const w = raw.toLowerCase();
    if (w) seen.add(w);
  }
  return Array.from(seen);
}

/** GET /projects/{id}/stoplists (viewer and up, demo included). */
export function useStoplists(projectId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ["stoplists", projectId],
    queryFn: async () => listOf(await api.get<{ items: StoplistSummary[] } | StoplistSummary[]>(`/projects/${projectId}/stoplists`)),
    enabled: !!projectId && enabled,
  });
}

/** Download a stop list as UTF-8 .txt (GET /stoplists/{id}/download). */
export async function downloadStoplist(s: Pick<StoplistSummary, "id" | "name">): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/stoplists/${s.id}/download`, { method: "GET", credentials: "include" });
  } catch {
    throw new ApiError(0, "UNAVAILABLE", unavailableText("GET"));
  }
  if (!res.ok) throw await errorFromResponse(res, "GET");
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filenameFrom(res.headers.get("Content-Disposition")) || `${s.name}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Read a .txt / .csv file in the browser, checking extension, 1 MB cap, UTF-8 encoding and non-empty words (frontend-design.md 4.16.4). */
async function readStoplistFile(file: File): Promise<string> {
  if (!/\.(txt|csv)$/i.test(file.name)) throw new Error("停用词表文件须为 .txt 或 .csv");
  if (file.size > MAX_STOPLIST_FILE) throw new Error("文件超过 1 MB");
  const buf = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw new Error("文件不是 UTF-8 文本");
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (parseStoplistWords(text).length === 0) throw new Error("文件为空或没有有效词条");
  return text;
}

/** 新建 / 编辑停用词表对话框（宽 640，frontend-design.md 4.16.4）。 */
export function StoplistEditDialog({
  open,
  target,
  projectId,
  onClose,
  onSaved,
}: {
  open: boolean;
  target: "new" | StoplistSummary | null;
  projectId: string;
  onClose: () => void;
  onSaved?: (s: StoplistDetail) => void;
}) {
  const qc = useQueryClient();
  const isEdit = !!target && target !== "new";
  const editId = isEdit ? target.id : null;
  const detail = useQuery({
    queryKey: ["stoplist", editId],
    queryFn: () => api.get<StoplistDetail>(`/stoplists/${editId}`),
    enabled: open && !!editId,
  });

  const [name, setName] = useState("");
  const [words, setWords] = useState("");
  const [localError, setLocalError] = useState<Error | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setLocalError(null);
    if (target === "new") {
      setName("");
      setWords("");
    } else if (target) {
      setName(target.name);
      setWords("");
    }
  }, [open, target]);

  useEffect(() => {
    if (open && isEdit && detail.data && detail.data.id === editId) {
      setName(detail.data.name);
      setWords(detail.data.words.join("\n"));
    }
  }, [open, isEdit, editId, detail.data]);

  const parsed = parseStoplistWords(words);

  const save = useMutation({
    mutationFn: async () => {
      const trimmed = name.trim();
      if (!trimmed) throw new Error("请输入停用词表名称");
      if (parsed.length === 0) throw new Error("文件为空或没有有效词条");
      if (isEdit && editId) return api.patch<StoplistDetail>(`/stoplists/${editId}`, { name: trimmed, words });
      return api.post<StoplistDetail>(`/projects/${projectId}/stoplists`, { name: trimmed, words });
    },
    onSuccess: (saved) => {
      const { words: _words, ...summary } = saved;
      qc.setQueryData<StoplistSummary[]>(["stoplists", projectId], (prev) => {
        if (!prev) return [summary];
        const next = prev.some((x) => x.id === summary.id)
          ? prev.map((x) => (x.id === summary.id ? summary : x))
          : [...prev, summary];
        return next.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")) || a.id.localeCompare(b.id));
      });
      qc.setQueryData(["stoplist", saved.id], saved);
      void qc.invalidateQueries({ queryKey: ["stoplists", projectId] });
      onSaved?.(saved);
      onClose();
    },
  });

  async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setLocalError(null);
    save.reset();
    try {
      const text = await readStoplistFile(file);
      setWords(text);
      if (!name.trim()) setName(file.name.replace(/\.(txt|csv)$/i, "").trim().slice(0, 60));
    } catch (err) {
      setLocalError(err instanceof Error ? err : new Error(String(err)));
    }
  }

  const loadingDetail = isEdit && detail.isPending;

  return (
    <Modal
      title={isEdit ? "编辑停用词表" : "新建停用词表"}
      open={open}
      onCancel={onClose}
      centered
      rootClassName="modal-scroll"
      width={640}
      destroyOnHidden
      footer={
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button className="btn" type="button" onClick={onClose}>
            取消
          </button>
          <button
            className="btn p"
            type="button"
            disabled={loadingDetail || !!detail.error || save.isPending}
            onClick={() => {
              setLocalError(null);
              save.mutate();
            }}
          >
            {save.isPending && <span className="spin" />}
            保存
          </button>
        </div>
      }
    >
      {loadingDetail ? (
        <Skeleton rows={4} />
      ) : detail.error ? (
        <ErrorAlert error={detail.error}>
          <button className="btn xs" type="button" disabled={detail.isFetching} onClick={() => void detail.refetch()}>
            重试
          </button>
        </ErrorAlert>
      ) : (
        <div className="col gap-12">
          <div className="field">
            <label htmlFor="stoplist-name">名称</label>
            <Input
              id="stoplist-name"
              value={name}
              maxLength={60}
              placeholder="如：环保署 57 词"
              onChange={(e) => {
                setName(e.target.value);
                setLocalError(null);
              }}
            />
          </div>
          <div className="field">
            <div className="row between">
              <label htmlFor="stoplist-words" className="label">
                词表
              </label>
              <div>
                <input
                  ref={fileRef}
                  id="stoplist-file-input"
                  type="file"
                  className="sr-only"
                  accept=".txt,.csv,text/plain,text/csv"
                  aria-label="从文件导入（.txt / .csv）"
                  onChange={(e) => void onPickFile(e)}
                />
                <label htmlFor="stoplist-file-input" className="btn xs">
                  <Icon name="upload" size={12} />
                  从文件导入（.txt / .csv）
                </label>
              </div>
            </div>
            <Input.TextArea
              id="stoplist-words"
              rows={8}
              value={words}
              placeholder="每行一个词，或用逗号、空格分隔"
              onChange={(e) => {
                setWords(e.target.value);
                setLocalError(null);
              }}
            />
            <span className="small muted tnum">
              共 <span className="num">{fmt(parsed.length)}</span> 个词（不分大小写，已去重）
            </span>
          </div>
          <ErrorAlert error={localError ?? save.error} />
        </div>
      )}
    </Modal>
  );
}

/** 管理停用词表对话框（宽 640，frontend-design.md 4.16.4）。 */
export function StoplistManageDialog({
  open,
  onClose,
  projectId,
  editable,
  onCreated,
  onDeleted,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  editable: boolean;
  onCreated?: (s: StoplistDetail) => void;
  onDeleted?: (id: string) => void;
}) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const list = useStoplists(projectId, open);
  const [editing, setEditing] = useState<"new" | StoplistSummary | null>(null);
  const [deleteError, setDeleteError] = useState<unknown>(null);

  const del = useMutation({
    mutationFn: (id: string) => api.del(`/stoplists/${id}`),
    onSuccess: (_, id) => {
      setDeleteError(null);
      qc.setQueryData<StoplistSummary[]>(["stoplists", projectId], (prev) => prev?.filter((x) => x.id !== id));
      qc.removeQueries({ queryKey: ["stoplist", id] });
      void qc.invalidateQueries({ queryKey: ["stoplists", projectId] });
      onDeleted?.(id);
    },
    onError: (e) => setDeleteError(e),
  });

  async function onDownload(s: StoplistSummary) {
    try {
      await downloadStoplist(s);
    } catch (e) {
      message.error(errorText(e));
    }
  }

  const items = list.data ?? [];

  return (
    <>
      <Modal
        title="管理停用词表"
        open={open}
        onCancel={onClose}
        centered
        rootClassName="modal-scroll"
        width={640}
        destroyOnHidden
        footer={
          <div className="row between">
            {editable && items.length > 0 ? (
              <button className="btn" type="button" onClick={() => setEditing("new")}>
                <Icon name="plus" size={14} />
                新建停用词表
              </button>
            ) : (
              <span />
            )}
            <button className="btn" type="button" onClick={onClose}>
              关闭
            </button>
          </div>
        }
      >
        <div className="col gap-12">
          <ErrorAlert error={list.error}>
            <button className="btn xs" type="button" disabled={list.isFetching} onClick={() => void list.refetch()}>
              重试
            </button>
          </ErrorAlert>
          <ErrorAlert error={deleteError} />
          {list.isPending && !list.error && <Skeleton rows={3} />}
          {list.data && items.length === 0 && (
            <Empty icon="filter" text="暂无停用词表">
              {editable && (
                <button className="btn p" type="button" onClick={() => setEditing("new")}>
                  <Icon name="plus" size={14} />
                  新建
                </button>
              )}
            </Empty>
          )}
          {items.length > 0 && (
            <div className="stat-scroll">
              <table className="tbl mid">
                <thead>
                  <tr>
                    <th>名称</th>
                    <th className="r">词数</th>
                    <th>更新人 · 时间</th>
                    <th className="r">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((s) => (
                    <tr key={s.id}>
                      <td style={{ fontWeight: 500 }}>{s.name}</td>
                      <td className="r num">{fmt(s.count)}</td>
                      <td className="small muted nowrap">
                        {s.updated_by?.display_name ? <>{s.updated_by.display_name} · </> : null}
                        <RelTime at={s.updated_at} />
                      </td>
                      <td className="r nowrap">
                        <span className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                          {editable && (
                            <button className="btn xs" type="button" onClick={() => setEditing(s)}>
                              编辑
                            </button>
                          )}
                          <button className="btn xs" type="button" onClick={() => void onDownload(s)}>
                            下载 .txt
                          </button>
                          {editable && (
                            <Popconfirm
                              title={`删除停用词表「${s.name}」？已保存的结果不受影响。`}
                              okText="删除"
                              okButtonProps={{ danger: true, loading: del.isPending }}
                              cancelText="取消"
                              onConfirm={() => del.mutate(s.id)}
                            >
                              <button className="btn xs ghost danger" type="button" disabled={del.isPending}>
                                删除
                              </button>
                            </Popconfirm>
                          )}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Modal>
      <StoplistEditDialog
        open={!!editing}
        target={editing}
        projectId={projectId}
        onClose={() => setEditing(null)}
        onSaved={(saved) => {
          if (editing === "new") onCreated?.(saved);
        }}
      />
    </>
  );
}

/** 参数卡“停用词表”下拉（frontend-design.md 4.16.4）。 */
export function StoplistSelect({
  projectId,
  editable,
  value,
  onChange,
  saved,
  title,
}: {
  projectId: string;
  editable: boolean;
  title?: string;
  value?: string;
  onChange?: (id: string | undefined) => void;
  /** Snapshot on an opened result, so a deleted list still displays its saved name instead of an ID. */
  saved?: StoplistSnapshot | null;
}) {
  const list = useStoplists(projectId);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState(false);

  const items = list.data ?? [];
  const options = [
    { value: NONE_VALUE, label: "不使用" },
    ...items.map((s) => ({ value: s.id, label: `${s.name} · ${fmt(s.count)} 词` })),
  ];
  const hasFooter = editable || items.length > 0;

  return (
    <>
      <Select
        title={title}
        style={{ width: 176 }}
        popupMatchSelectWidth={false}
        open={dropdownOpen}
        onOpenChange={setDropdownOpen}
        value={value || NONE_VALUE}
        loading={list.isPending}
        options={options}
        aria-label="停用词表"
        labelRender={({ label, value: v }) => {
          if (v === NONE_VALUE || !v) return "不使用";
          if (label) return label;
          if (saved && saved.id === v) return list.data ? `${saved.name}（已删除）` : saved.name;
          return list.data ? "已删除的停用词表" : "";
        }}
        onChange={(v: string) => onChange?.(v === NONE_VALUE ? undefined : v)}
        popupRender={(menu) => (
          <div>
            {list.error && (
              <div style={{ padding: 6 }}>
                <ErrorAlert error={list.error}>
                  <button
                    className="btn xs"
                    type="button"
                    disabled={list.isFetching}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void list.refetch()}
                  >
                    重试
                  </button>
                </ErrorAlert>
              </div>
            )}
            {menu}
            {hasFooter && (
              <div className="stoplist-pop-foot">
                {editable && (
                  <button
                    type="button"
                    className="stoplist-pop-btn"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setDropdownOpen(false);
                      setCreating(true);
                    }}
                  >
                    <Icon name="plus" size={14} />
                    新建停用词表
                  </button>
                )}
                {items.length > 0 && (
                  <button
                    type="button"
                    className="stoplist-pop-btn"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setDropdownOpen(false);
                      setManaging(true);
                    }}
                  >
                    <Icon name="sliders" size={14} />
                    管理停用词表
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      />
      <StoplistEditDialog
        open={creating}
        target="new"
        projectId={projectId}
        onClose={() => setCreating(false)}
        onSaved={(created) => onChange?.(created.id)}
      />
      <StoplistManageDialog
        open={managing}
        onClose={() => setManaging(false)}
        projectId={projectId}
        editable={editable}
        onCreated={(created) => onChange?.(created.id)}
        onDeleted={(id) => {
          if (id === value) onChange?.(undefined);
        }}
      />
    </>
  );
}
