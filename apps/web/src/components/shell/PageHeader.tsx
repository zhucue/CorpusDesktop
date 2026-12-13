import { useIsFetching, useIsMutating } from "@tanstack/react-query";
import { Popover } from "antd";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useIsDemo } from "../../features/demo/demo";
import { useMembers } from "../../features/annotate/spanData";
import { personName } from "../../lib/format";
import { Avatar, Tip } from "../common";
import { Icon } from "../Icon";
import { BarStepContext } from "./barLabel";
import { routes } from "./routes";
import { ScopeCrumbs } from "./ScopeMenu";
import { usePageId, useShell } from "./shell";

/**
 * The topbar gives way by the width it has (sidebar, drawer and page actions all change it), one step after another,
 * styled as `fit-1` … `fit-4`: 1 成员 keeps its avatars only · 2 page actions keep their icons · 3 the scope names are
 * shortened · 4 the page actions go into ⋯. It goes on to the next step while it overflows, and back once the width
 * it needed is there again.
 */
const BAR_STEPS = 4;
const STEP_CLASS = Array.from({ length: BAR_STEPS + 1 }, (_, n) => Array.from({ length: n }, (_, i) => ` fit-${i + 1}`).join(""));

function useBarFit() {
  const ref = useRef<HTMLElement>(null);
  const [step, setStep] = useState(0);
  const need = useRef<number[]>([]);
  const fit = useRef(() => {});
  useLayoutEffect(() => {
    fit.current = () => {
      const el = ref.current;
      if (!el) return;
      if (el.scrollWidth > el.clientWidth + 1) {
        if (step < BAR_STEPS) {
          need.current[step] = el.scrollWidth;
          setStep(step + 1);
        }
      } else if (step > 0 && el.clientWidth >= (need.current[step - 1] ?? 0)) setStep(step - 1);
    };
    fit.current();
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => fit.current());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, step] as const;
}

/** Up to three avatars and 成员: opens the project's members. */
function Members({ projectId, short }: { projectId: string; short: boolean }) {
  const members = useMembers(projectId);
  const items = members.data?.items ?? [];
  return (
    <Tip title={short ? "成员" : null}>
      <Link className="members" to={routes.settings(projectId, "members")} aria-label="成员">
        {items.length > 0 && (
          <span className="avs">
            {items.slice(0, 3).map((m) => (
              <Avatar key={m.user_id} name={personName(m.display_name, m.email)} />
            ))}
          </span>
        )}
        {(!short || items.length === 0) && "成员"}
      </Link>
    </Tip>
  );
}

/**
 * The topbar of every page inside a project (contracts/p16.md 3.3): title, the scope on 检索与统计 (`scope`), the page's
 * own actions, 助手, 成员. `busy` runs the progress line under the bar, as any request of the page does.
 */
export function PageHeader({ title, scope, actions, busy }: { title: React.ReactNode; scope?: boolean; actions?: React.ReactNode; busy?: boolean }) {
  const fetching = useIsFetching({ predicate: (q) => !q.meta?.background && q.state.fetchStatus === "fetching" });
  const mutating = useIsMutating();
  const { projectId, assistantOpen, setAssistantOpen } = useShell();
  const page = usePageId();
  const demo = useIsDemo();
  const [barRef, step] = useBarFit();
  const tucked = step >= 4;
  return (
    <header ref={barRef} className={`topbar${STEP_CLASS[step]}${busy || fetching + mutating > 0 ? " busy" : ""}`}>
      <h1>{title}</h1>
      {scope && <ScopeCrumbs />}
      <div className="grow" />
      {actions && (
        <>
          {tucked ? (
            <Popover
              trigger="click"
              placement="bottomRight"
              arrow={false}
              content={
                <BarStepContext.Provider value={0}>
                  <div className="tb-more">{actions}</div>
                </BarStepContext.Provider>
              }
            >
              <button className="btn s icon" type="button" aria-label="页面操作" aria-haspopup="dialog">
                <Icon name="more" />
              </button>
            </Popover>
          ) : (
            <BarStepContext.Provider value={step}>
              <div className="tb-actions">{actions}</div>
            </BarStepContext.Provider>
          )}
          {(page !== "assistant" || !demo) && <span className="tb-div" aria-hidden />}
        </>
      )}
      {page !== "assistant" && (
        <button className={`btn s ${assistantOpen ? "on" : "ghost"}`} type="button" onClick={() => setAssistantOpen(!assistantOpen)} aria-pressed={assistantOpen}>
          <Icon name="spark" />
          助手
        </button>
      )}
      {!demo && <Members projectId={projectId} short={step >= 1} />}
      <div className="topbar-prog" aria-hidden />
    </header>
  );
}
