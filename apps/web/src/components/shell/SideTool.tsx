import { useEffect, useRef } from "react";
import { focusPanel, panelKeys } from "./Menu";
import { RailTip } from "./SideNav";

/**
 * 任务 and 证据篮 at the foot of the sidebar: a row with its count (on the icon rail the icon with a corner count and the
 * name in a tip) and the panel it opens beside the sidebar.
 */
export function SideTool({
  id,
  label,
  tip = label,
  icon,
  count,
  bump,
  rail,
  open,
  onToggle,
  buttonRef,
  buttonProps,
  children,
}: {
  id: string;
  label: string;
  /** What the row stands for in full, as the rail's tip and the accessible name. */
  tip?: string;
  icon: React.ReactNode;
  count: string | null;
  bump?: number;
  rail: boolean;
  open: boolean;
  onToggle: () => void;
  buttonRef?: React.RefObject<HTMLButtonElement | null>;
  buttonProps?: React.ButtonHTMLAttributes<HTMLButtonElement>;
  /** The panel's head, body and foot. */
  children: React.ReactNode;
}) {
  const own = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? own;
  const panel = useRef<HTMLDivElement>(null);
  const keys = useRef(false);
  useEffect(() => {
    if (open) focusPanel(panel.current, keys.current);
    keys.current = false;
  }, [open]);
  return (
    <div className="side-tool-host">
      <div
        ref={panel}
        className={`side-panel ${open ? "open" : ""}`}
        id={id}
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={(e) =>
          panelKeys(e, () => {
            onToggle();
            button.current?.focus();
          })
        }
      >
        {children}
      </div>
      <RailTip title={tip} show={rail && !open}>
        <button
          {...buttonProps}
          ref={button}
          className={`tray ${open ? "on" : ""}`}
          type="button"
          aria-expanded={open}
          aria-controls={id}
          aria-label={tip}
          onClick={(e) => {
            keys.current = e.detail === 0;
            onToggle();
          }}
          onKeyDown={(e) => {
            if (e.key !== "ArrowRight" || open) return;
            e.preventDefault();
            keys.current = true;
            onToggle();
          }}
        >
          {icon}
          {!rail && <span className="lb">{label}</span>}
          {count && (
            <span key={bump} className={`cnt ${bump ? "bump" : ""}`}>
              {count}
            </span>
          )}
        </button>
      </RailTip>
    </div>
  );
}
