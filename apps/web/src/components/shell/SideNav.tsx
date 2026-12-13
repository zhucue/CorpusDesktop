import { Tooltip } from "antd";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { DemoGuard, useEndDemo, useIsDemo } from "../../features/demo/demo";
import { useProject, useProjectId } from "../../lib/data";
import { readJson, writeJson } from "../../lib/storage";
import { Monogram } from "../common";
import { useExcerpts } from "../global/excerpts";
import { Icon } from "../Icon";
import { AccountButton, DemoMenu } from "./AccountMenu";
import { Menu, MenuItem, MenuLine } from "./Menu";
import { ProjectSwitch } from "./ProjectMenu";
import { useSections, type Section, type SubItem } from "./sections";
import { useShell } from "./shell";
import { workspaceHref } from "./workspace";

/** A name beside the icon rail; nothing while the sidebar shows its labels. */
export function RailTip({ title, show = true, children }: { title: React.ReactNode; show?: boolean; children: React.ReactElement }) {
  return (
    <Tooltip title={show ? title : null} placement="right" mouseEnterDelay={0.3}>
      {children}
    </Tooltip>
  );
}

function SubRow({ item }: { item: SubItem }) {
  return (
    <Link className={`si ${item.on ? "on" : ""}`} to={item.to} title={item.title} aria-current={item.on ? "page" : undefined}>
      {item.icon && <Icon name={item.icon} size={14} />}
      <span className="t">{item.label}</span>
      {item.meta && <span className="m">{item.meta}</span>}
    </Link>
  );
}

/** What is inserted flies to the row 摘录, and its count jumps. */
function useLanding(section: Section) {
  const ex = useExcerpts();
  const here = section.key === "excerpts";
  return { ref: here ? ex?.rowRef : undefined, bump: here ? ex?.bump : undefined };
}

/** One section: its row, the arrow that unfolds it, and what it holds. */
function SectionRow({ section, open, onToggle }: { section: Section; open: boolean; onToggle: () => void }) {
  const projectId = useProjectId();
  const navigate = useNavigate();
  const { label, icon, count, items } = section;
  const { ref, bump } = useLanding(section);
  const unfolds = !!items?.length;
  // the row gives the selection to the item on screen while that item shows
  const inItem = open && !!items?.some((i) => i.on);
  return (
    <>
      <div className={`ni ${section.on ? (inItem ? "cur" : "on") : ""}`}>
        <Link
          ref={ref}
          to={section.to}
          aria-current={section.on && !inItem ? "page" : undefined}
          onClick={(e) => {
            // the tool used last may have changed since the sidebar was drawn
            if (section.key !== "work" || e.ctrlKey || e.metaKey || e.shiftKey) return;
            e.preventDefault();
            navigate(workspaceHref(projectId));
          }}
        >
          <Icon name={icon} />
          <span className="lb">{label}</span>
          {count !== undefined && (
            <span key={bump} className={`cnt ${bump ? "bump" : ""}`}>
              {count}
            </span>
          )}
        </Link>
        {unfolds && (
          <button className="tw" type="button" aria-expanded={open} aria-label={`${open ? "收起" : "展开"}${label}`} onClick={onToggle}>
            <Icon name={open ? "down" : "right"} size={12} />
          </button>
        )}
      </div>
      {open && unfolds && (
        <div className="side-sub" role="group" aria-label={label}>
          {items.map((i) => (
            <SubRow key={i.key} item={i} />
          ))}
        </div>
      )}
    </>
  );
}

/** A section on the icon rail: a page by itself opens, the others open their items beside the rail. */
function RailSection({ section }: { section: Section }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<null | "mouse" | "keys">(null);
  const { label, icon, count, items, on, to } = section;
  const landing = useLanding(section);
  if (!items)
    return (
      <RailTip title={label}>
        <Link ref={landing.ref} className={`ni ${on ? "on" : ""}`} to={to} aria-label={label} aria-current={on ? "page" : undefined}>
          <Icon name={icon} />
        </Link>
      </RailTip>
    );
  return (
    <>
      <RailTip title={label} show={!open}>
        <button
          ref={ref}
          className={`ni ${on ? "on" : ""}`}
          type="button"
          aria-label={label}
          aria-current={on ? "page" : undefined}
          aria-haspopup="menu"
          aria-expanded={!!open}
          onClick={(e) => setOpen(open ? null : e.detail === 0 ? "keys" : "mouse")}
          onKeyDown={(e) => {
            if (e.key !== "ArrowRight") return;
            e.preventDefault();
            setOpen("keys");
          }}
        >
          <Icon name={icon} />
        </button>
      </RailTip>
      {open && (
        <Menu anchor={ref} side="right" width={240} label={label} byKeyboard={open === "keys"} onClose={() => setOpen(null)}>
          <MenuItem icon={icon} label={<b>{label}</b>} extra={count} to={to} />
          {items.length > 0 && <MenuLine />}
          {items.map((i) => (
            <MenuItem key={i.key} icon={i.icon} label={i.label} extra={i.meta} title={i.title} to={i.to} on={i.on} />
          ))}
        </Menu>
      )}
    </>
  );
}

/** Which sections are unfolded, kept per project in this browser; at first 检索与统计. */
function useUnfolded(projectId: string) {
  const key = `side-open:${projectId}`;
  const [state, setState] = useState(() => ({ key, open: readJson<string[]>(key, ["work"]) }));
  const open = state.key === key ? state.open : readJson<string[]>(key, ["work"]);
  const toggle = (section: string) => {
    const next = open.includes(section) ? open.filter((k) => k !== section) : [...open, section];
    setState({ key, open: next });
    writeJson(key, next);
  };
  return [open, toggle] as const;
}

function DemoFoot({ rail }: { rail: boolean }) {
  const endDemo = useEndDemo();
  const { openKeys } = useShell();
  return (
    <div className="me-demo">
      {!rail && <span className="grow">未登录</span>}
      <RailTip title="登录" show={rail}>
        <button className={`btn s ${rail ? "icon" : ""}`} type="button" aria-label="登录" onClick={() => void endDemo()}>
          {rail ? <Icon name="login" /> : "登录"}
        </button>
      </RailTip>
      <DemoMenu rail={rail} onKeys={openKeys} />
    </div>
  );
}

/**
 * The left column (contracts/p16.md 3.1): project, 搜索或跳转, the sections, then 任务 (`tools`) and the account.
 * `rail`: folded to its icons.
 */
export default function SideNav({ rail, onToggle, tools }: { rail: boolean; onToggle: () => void; tools: React.ReactNode }) {
  const projectId = useProjectId();
  const project = useProject();
  const demo = useIsDemo();
  const { openPalette, openKeys } = useShell();
  const sections = useSections();
  const [unfolded, toggle] = useUnfolded(projectId);
  const name = project.data?.name ?? "";
  const fold = (
    <RailTip title={rail ? "展开侧栏（[）" : "收起侧栏（[）"}>
      <button className="side-fold" type="button" aria-label={rail ? "展开侧栏" : "收起侧栏"} aria-expanded={!rail} onClick={onToggle}>
        <Icon name="panel" />
      </button>
    </RailTip>
  );
  return (
    <aside className="side" aria-label="导航">
      <div className="side-head">
        {demo ? (
          <DemoGuard action="switchProject">
            <button className="proj" type="button" aria-label={`切换课题：${name}`} title={name}>
              <Monogram name={name || "课"} />
              {!rail && <span className="nm">{name}</span>}
              {!rail && <Icon name="down" size={14} />}
            </button>
          </DemoGuard>
        ) : (
          <ProjectSwitch current={project.data} rail={rail} />
        )}
        {fold}
      </div>
      <RailTip title="搜索或跳转（Ctrl K）" show={rail}>
        <button className="jump" type="button" aria-label="搜索或跳转" onClick={() => openPalette("")}>
          <Icon name="search" size={rail ? 16 : 14} />
          {!rail && <span>搜索或跳转</span>}
          {!rail && <kbd>Ctrl K</kbd>}
        </button>
      </RailTip>
      <div className="nav-wrap">
        <nav className="nav" aria-label="分区">
          {sections.map((s) => (rail ? <RailSection key={s.key} section={s} /> : <SectionRow key={s.key} section={s} open={unfolded.includes(s.key)} onToggle={() => toggle(s.key)} />))}
        </nav>
      </div>
      <div className="side-foot">
        {tools}
        {demo ? <DemoFoot rail={rail} /> : <AccountButton role={project.data?.role} rail={rail} onKeys={openKeys} />}
      </div>
    </aside>
  );
}
