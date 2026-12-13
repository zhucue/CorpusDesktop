import { createContext, useContext, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { Icon, type IconName } from "../Icon";

/**
 * Keys inside an opened menu or sidebar panel: ↑ ↓ go from row to row, Esc and ← close it and go back to its button.
 * Nothing reaches the page behind (its Esc closes the inspector).
 */
export function panelKeys(e: React.KeyboardEvent<HTMLElement>, back: () => void) {
  const inText = e.target instanceof HTMLInputElement;
  if (e.key === "Escape" || (e.key === "ArrowLeft" && !inText)) {
    e.preventDefault();
    e.stopPropagation();
    back();
    return;
  }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const rows = rowsOf(e.currentTarget);
  if (!rows.length) return;
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = e.key === "ArrowDown" ? (at + 1) % rows.length : (at <= 0 ? rows.length : at) - 1;
  rows[next].focus();
}

const rowsOf = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled])")];

/** Puts the focus in a panel that was just opened: on its first row from the keyboard, else on the panel, where ↓ starts. */
export function focusPanel(panel: HTMLElement | null, byKeyboard: boolean) {
  (byKeyboard && panel ? (rowsOf(panel)[0] ?? panel) : panel)?.focus({ preventScroll: true });
}

const CloseMenu = createContext<() => void>(() => {});

/**
 * A menu beside its button: the project and account menus, and the flyouts of the icon rail. `side`: under the button,
 * above it, or to its right. Rendered while it is open; a click outside closes it.
 */
export function Menu({
  anchor,
  side,
  width = 288,
  label,
  byKeyboard = false,
  onClose,
  children,
}: {
  anchor: React.RefObject<HTMLElement | null>;
  side: "below" | "above" | "right";
  width?: number;
  label: string;
  byKeyboard?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current;
      const at = anchor.current?.getBoundingClientRect();
      if (!el || !at) return;
      const edge = 8;
      const top = side === "below" ? at.bottom + 4 : side === "above" ? at.top - 4 - el.offsetHeight : at.top - 4;
      // at the right end of the window the menu ends where its button does
      const fits = at.left + el.offsetWidth <= window.innerWidth - edge;
      el.style.left = `${side === "right" ? at.right + 8 : fits ? at.left : Math.max(edge, at.right - el.offsetWidth)}px`;
      el.style.top = `${Math.max(edge, Math.min(top, window.innerHeight - el.offsetHeight - edge))}px`;
    };
    place();
    // rows that arrive or unfold change its height
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    if (ref.current) ro?.observe(ref.current);
    window.addEventListener("resize", place);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, side]);

  useEffect(() => {
    focusPanel(ref.current, byKeyboard);
    const outside = (e: MouseEvent) => {
      const t = e.target;
      if (!(t instanceof Node) || ref.current?.contains(t) || anchor.current?.contains(t)) return;
      close.current();
    };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [anchor, byKeyboard]);

  const back = () => {
    onClose();
    anchor.current?.focus();
  };
  return createPortal(
    <div
      ref={ref}
      className="menu"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={{ width }}
      onKeyDown={(e) => {
        if (e.key === "Tab") {
          e.preventDefault();
          back();
        } else panelKeys(e, back);
      }}
    >
      <CloseMenu.Provider value={onClose}>{children}</CloseMenu.Provider>
    </div>,
    document.body,
  );
}

/** One row. A link or an action; the menu closes after either, unless `keep`. */
export function MenuItem({
  icon,
  lead,
  label,
  extra,
  to,
  state,
  checked,
  on,
  keep,
  title,
  onPick,
}: {
  icon?: IconName;
  /** In place of the icon (a project's monogram). */
  lead?: React.ReactNode;
  label: React.ReactNode;
  extra?: React.ReactNode;
  to?: string;
  /** Goes with the link into the history entry. */
  state?: unknown;
  /** A row that is chosen or switched on. */
  checked?: boolean;
  /** The page on screen. */
  on?: boolean;
  keep?: boolean;
  title?: string;
  onPick?: () => void;
}) {
  const close = useContext(CloseMenu);
  const body = (
    <>
      {lead ?? (icon && <Icon name={icon} />)}
      <span className="t">{label}</span>
      {extra != null && <span className="m">{extra}</span>}
    </>
  );
  const pick = () => {
    onPick?.();
    if (!keep) close();
  };
  const a11y = checked === undefined ? { role: "menuitem" as const } : { role: "menuitemcheckbox" as const, "aria-checked": checked };
  return to ? (
    <Link className={`mi ${on ? "on" : ""}`} to={to} state={state} title={title} aria-current={on ? "page" : undefined} onClick={pick} {...a11y}>
      {body}
    </Link>
  ) : (
    <button className="mi" type="button" title={title} onClick={pick} {...a11y}>
      {body}
    </button>
  );
}

export const MenuLine = () => <div className="menu-line" role="separator" />;
