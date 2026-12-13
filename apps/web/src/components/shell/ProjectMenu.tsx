import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, errorText, roleLabels, type DeletedProject, type Page, type Project } from "../../api";
import { listOf, useProjects } from "../../lib/data";
import { Monogram } from "../common";
import { Icon } from "../Icon";
import { Menu, MenuItem, MenuLine } from "./Menu";
import { NewProjectDialog } from "./NewProjectDialog";
import { routes } from "./routes";

/** More projects than this get a name filter on top of the menu. */
const FILTER_AT = 8;

/** GET /me/deleted-projects: own projects that can still be restored. */
export function useDeletedProjects(enabled = true) {
  return useQuery({
    queryKey: ["deleted-projects"],
    queryFn: async () => listOf(await api.get<Page<DeletedProject> | DeletedProject[]>("/me/deleted-projects")),
    enabled,
    meta: { background: true },
  });
}

/** 剩 5 天: whole days left to restore a deleted project, at least one. */
export const daysLeft = (purgeAt: string, now = Date.now()) => Math.max(1, Math.ceil((Date.parse(purgeAt) - now) / 86_400_000));

/**
 * The project button and its menu: 课题, 新建课题, 课题设置, 最近删除 (frontend-design 22.2). `current` is absent in the
 * guide, where the menu has 新建课题 and 最近删除 only. `rail`: the button is the monogram alone.
 */
export function ProjectSwitch({ current, rail = false }: { current?: Project; rail?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<null | "mouse" | "keys">(null);
  const [creating, setCreating] = useState(false);
  const name = current?.name ?? "";
  return (
    <>
      <button
        ref={ref}
        className="proj"
        type="button"
        aria-haspopup="menu"
        aria-expanded={!!open}
        aria-label={name ? `切换课题：${name}` : "切换课题"}
        title={name || undefined}
        onClick={(e) => setOpen(open ? null : e.detail === 0 ? "keys" : "mouse")}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight") return;
          e.preventDefault();
          setOpen("keys");
        }}
      >
        {(current || rail) && <Monogram name={name || "课"} />}
        {!rail && <span className="nm">{current ? name : "课题"}</span>}
        {!rail && <Icon name="down" size={14} />}
      </button>
      {open && (
        <Menu anchor={ref} side={rail ? "right" : "below"} label="课题" byKeyboard={open === "keys"} onClose={() => setOpen(null)}>
          <ProjectMenu current={current} rail={rail} onNew={() => setCreating(true)} onClose={() => setOpen(null)} />
        </Menu>
      )}
      <NewProjectDialog open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

function ProjectMenu({ current, rail, onNew, onClose }: { current?: Project; rail: boolean; onNew: () => void; onClose: () => void }) {
  const projects = useProjects();
  const [q, setQ] = useState("");
  const all = current ? (projects.data?.items ?? []) : [];
  const needle = q.trim().toLowerCase();
  const shown = needle ? all.filter((p) => p.name.toLowerCase().includes(needle)) : all;
  return (
    <>
      {rail && current && <div className="menu-head">{current.name}</div>}
      {all.length > FILTER_AT && (
        <input className="menu-filter" placeholder="筛选课题" aria-label="筛选课题" value={q} autoComplete="off" onChange={(e) => setQ(e.target.value)} />
      )}
      {all.length > 0 && (
        <div className="menu-list">
          {shown.map((p) => (
            <MenuItem
              key={p.id}
              lead={<Monogram name={p.name} />}
              label={p.name}
              title={p.name}
              to={routes.overview(p.id)}
              checked={p.id === current?.id}
              extra={
                <>
                  {roleLabels[p.role]}
                  <span className="mi-check">{p.id === current?.id && <Icon name="check" size={14} />}</span>
                </>
              }
            />
          ))}
          {shown.length === 0 && <div className="menu-none">无匹配</div>}
        </div>
      )}
      {all.length > 0 && <MenuLine />}
      <MenuItem icon="plus" label="新建课题" onPick={onNew} />
      {current && <MenuItem icon="settings" label="课题设置" to={routes.settings(current.id)} />}
      <Deleted onRestored={onClose} />
    </>
  );
}

/** 最近删除: only when there are projects to restore; unfolds in the menu. */
function Deleted({ onRestored }: { onRestored: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const deleted = useDeletedProjects();
  const [open, setOpen] = useState(false);
  const restore = useMutation({
    mutationFn: (p: DeletedProject) => api.post<Project>(`/projects/${p.id}/restore`),
    onSuccess: (_, p) => {
      void qc.invalidateQueries({ queryKey: ["deleted-projects"] });
      void qc.invalidateQueries({ queryKey: ["projects"] });
      message.success(`已恢复「${p.name}」`);
      onRestored();
      navigate(routes.overview(p.id));
    },
  });
  const items = deleted.data ?? [];
  if (!items.length) return null;
  return (
    <>
      <button className="mi" type="button" role="menuitem" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="restore" />
        <span className="t">最近删除</span>
        <span className="m">
          {items.length}
          <Icon name={open ? "down" : "right"} size={12} />
        </span>
      </button>
      {open &&
        items.map((p) => (
          <div className="mi-del" key={p.id}>
            <span className="t" title={p.name}>
              {p.name}
            </span>
            <span className="m">剩 {daysLeft(p.purge_at)} 天</span>
            <button className="btn xs" type="button" disabled={restore.isPending} onClick={() => restore.mutate(p)}>
              恢复
            </button>
            {restore.error && restore.variables?.id === p.id && (
              <span className="field-err" role="alert">
                {errorText(restore.error)}
              </span>
            )}
          </div>
        ))}
    </>
  );
}
