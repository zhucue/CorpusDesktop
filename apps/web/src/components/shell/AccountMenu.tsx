import { useQueryClient } from "@tanstack/react-query";
import { Tooltip } from "antd";
import { useCallback, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { api, roleLabels, type Role } from "../../api";
import { useMe } from "../../lib/data";
import { useTheme } from "../../theme/theme";
import { Avatar } from "../common";
import { Icon } from "../Icon";
import { FeedbackDialog } from "./Feedback";
import { Menu, MenuItem, MenuLine } from "./Menu";
import { backTo, routes } from "./routes";
import { clearWorkspace } from "./workspace";

/** 退出: nothing of the session stays in this tab, its searches and statistics included. */
export function useLogout(): () => Promise<void> {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useCallback(async () => {
    try {
      await api.post("/auth/logout");
    } finally {
      clearWorkspace();
      qc.clear();
      navigate(routes.login, { replace: true });
    }
  }, [qc, navigate]);
}

/** 深色模式 as a row with a switch; the menu stays open. */
function ThemeItem() {
  const { mode, toggle } = useTheme();
  const on = mode === "dark";
  return <MenuItem icon={on ? "moon" : "sun"} label="深色模式" checked={on} keep onPick={toggle} extra={<span className="switch" aria-hidden aria-checked={on} />} />;
}

/**
 * The avatar row at the foot of the sidebar and its menu. `role`: the role in the project on screen, absent on the
 * pages outside one. `rail`: the avatar alone. `onKeys`: opens 快捷键, inside a project only.
 */
export function AccountButton({ role, rail = false, side = "above", onKeys }: { role?: Role; rail?: boolean; side?: "above" | "below"; onKeys?: () => void }) {
  const me = useMe();
  const { projectId } = useParams();
  const loc = useLocation();
  const back = { back: backTo(loc) ?? loc.pathname + loc.search };
  const logout = useLogout();
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<null | "mouse" | "keys">(null);
  const [feedback, setFeedback] = useState(false);
  const who = me.data?.display_name || me.data?.email || "";
  const tip = role ? `${who} · ${roleLabels[role]}` : who;
  return (
    <>
      <Tooltip title={rail && !open ? tip : null} placement="right" mouseEnterDelay={0.3}>
        <button
          ref={ref}
          className="me"
          type="button"
          aria-haspopup="menu"
          aria-expanded={!!open}
          aria-label={tip}
          onClick={(e) => setOpen(open ? null : e.detail === 0 ? "keys" : "mouse")}
          onKeyDown={(e) => {
            if (e.key !== "ArrowRight") return;
            e.preventDefault();
            setOpen("keys");
          }}
        >
          <Avatar name={who || "?"} />
          {!rail && (
            <span className="who">
              <b>{who}</b>
              {role && <span>{roleLabels[role]}</span>}
            </span>
          )}
          {!rail && <Icon name="more" size={14} />}
        </button>
      </Tooltip>
      {open && (
        <Menu anchor={ref} side={rail ? "right" : side} label="账号" byKeyboard={open === "keys"} onClose={() => setOpen(null)}>
          <MenuItem icon="key" label="账号" to={routes.account} state={back} />
          <MenuItem icon="shield" label="数据与隐私" to={routes.privacy} state={back} />
          <ThemeItem />
          {onKeys && <MenuItem icon="keyboard" label="快捷键" extra={<kbd>?</kbd>} onPick={onKeys} />}
          <MenuItem icon="bookopen" label="帮助" to={projectId ? routes.help(projectId) : "/help"} />
          <MenuItem icon="feedback" label="反馈问题" onPick={() => setFeedback(true)} />
          {me.data?.is_admin && (
            <>
              <MenuLine />
              <MenuItem icon="server" label="管理后台" to={routes.admin()} state={back} />
              <MenuLine />
            </>
          )}
          <MenuItem icon="logout" label="退出" onPick={() => void logout()} />
        </Menu>
      )}
      <FeedbackDialog open={feedback} onClose={() => setFeedback(false)} />
    </>
  );
}

/** Demo visitors (contracts/p16.md 4.9): no account, so help, shortcuts and the colours sit behind ⋯ beside 登录. */
export function DemoMenu({ rail, onKeys }: { rail: boolean; onKeys: () => void }) {
  const { projectId } = useParams();
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<null | "mouse" | "keys">(null);
  return (
    <>
      <button ref={ref} className="btn ghost icon s" type="button" aria-label="更多" aria-haspopup="menu" aria-expanded={!!open} onClick={(e) => setOpen(open ? null : e.detail === 0 ? "keys" : "mouse")}>
        <Icon name="more" size={14} />
      </button>
      {open && (
        <Menu anchor={ref} side={rail ? "right" : "above"} label="更多" byKeyboard={open === "keys"} onClose={() => setOpen(null)}>
          <MenuItem icon="bookopen" label="帮助" to={projectId ? routes.help(projectId) : "/help"} />
          <MenuItem icon="keyboard" label="快捷键" extra={<kbd>?</kbd>} onPick={onKeys} />
          <ThemeItem />
        </Menu>
      )}
    </>
  );
}
