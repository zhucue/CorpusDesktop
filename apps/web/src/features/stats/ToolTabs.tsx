import { Dropdown } from "antd";
import { useEffect, useRef } from "react";
import { Link, useNavigate } from "react-router";
import type { StatMethod } from "../../api";
import { Icon } from "../../components/Icon";
import { statIcon } from "../../components/iconSets";
import { routes } from "../../components/shell/routes";
import { useShell } from "../../components/shell/shell";
import { rememberTool, type WorkspaceTool } from "../../components/shell/workspace";
import { methodLabels } from "./methodLabels";
import "./workspace.css";

/** The statistics methods in the order of the keys 1–9. */
export const METHODS: StatMethod[] = [
  "frequency",
  "ngrams",
  "collocations",
  "keywords",
  "distribution",
  "breakdown",
  "translations",
  "text_metrics",
  "vocab_profile",
  "compare",
  "word_sketch",
  "sketch_diff",
];
/** The ones under 更多方法 ▾; the one picked there shows at the end of the row while it is open. */
const MORE: StatMethod[] = ["text_metrics", "vocab_profile", "compare", "word_sketch", "sketch_diff"];

/**
 * The tools of 检索与统计 under the topbar (contracts/p16.md 4.3): 一词概览, 检索, then the statistics; 候选译法 only on a parallel
 * range. `onMethod`: the statistics page switches itself; from the search page a tab is a link like any other.
 */
export function ToolTabs({ projectId, tool, onMethod }: { projectId: string; tool: WorkspaceTool; onMethod?: (m: StatMethod) => void }) {
  const navigate = useNavigate();
  const { scopeInfo } = useShell();
  const parallel = !!scopeInfo.corpus?.parallel;
  const shown = METHODS.filter((m) => m === tool || (!MORE.includes(m) && (m !== "translations" || parallel)));
  const go = (m: StatMethod) => (onMethod ? onMethod(m) : navigate(routes.stats(projectId, m)));

  useEffect(() => rememberTool(projectId, tool), [projectId, tool]);

  const byKey = useRef((_m: StatMethod) => {});
  byKey.current = (m) => {
    if (m !== "translations" || parallel) go(m);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, .ant-select")) return;
      if (e.ctrlKey || e.metaKey || e.altKey || !/^[1-9]$/.test(e.key)) return;
      byKey.current(METHODS[Number(e.key) - 1]);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="tools">
      <div className="tools-row" role="tablist" aria-label="工具">
        <Link role="tab" aria-selected={tool === "word"} to={routes.word(projectId)}>
          一词概览
        </Link>
        <span className="tools-gap" aria-hidden />
        <Link role="tab" aria-selected={tool === "search"} to={routes.search(projectId)}>
          检索
        </Link>
        {shown.map((m) => (
          <Link
            key={m}
            role="tab"
            aria-selected={tool === m}
            to={routes.stats(projectId, m)}
            onClick={(e) => {
              if (!onMethod || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
              e.preventDefault();
              onMethod(m);
            }}
          >
            {methodLabels[m]}
          </Link>
        ))}
      </div>
      <Dropdown
        trigger={["click"]}
        placement="bottomRight"
        menu={{
          items: MORE.map((m) => ({ key: m, icon: <Icon name={statIcon[m] ?? "barchart"} size={14} />, label: methodLabels[m] })),
          selectable: true,
          selectedKeys: [tool],
          onClick: ({ key }) => go(key as StatMethod),
        }}
      >
        <button className="tools-more" type="button" aria-haspopup="menu">
          更多方法
          <Icon name="down" size={12} />
        </button>
      </Dropdown>
    </div>
  );
}
