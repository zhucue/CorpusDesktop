import type { InviteInfo, InviteStatus } from "../../api";
import { fmtMinute, fmtMonthMinute, normalizeEmail } from "../../lib/format";

/** Why a link no longer opens an account: its status, or "invalid" for an unknown token (404). */
export type InviteClosed = Exclude<InviteStatus, "valid"> | "invalid";

/** Title and line of the closed states (contracts/p12.md §2.3). */
export function inviteClosedText(kind: InviteClosed, info?: Pick<InviteInfo, "expires_at" | "max_uses"> | null): { title: string; body: string } {
  switch (kind) {
    case "expired":
      return { title: "邀请链接已过期", body: `该链接已于 ${info ? fmtMinute(info.expires_at) : ""} 过期，请联系管理员获取新链接。` };
    case "used_up":
      return { title: "邀请名额已用完", body: `该链接的 ${info?.max_uses ?? ""} 个名额已全部使用，请联系管理员获取新链接。` };
    case "revoked":
      return { title: "邀请链接已作废", body: "管理员已停用此链接，请联系管理员获取新链接。" };
    default:
      return { title: "邀请链接无效", body: "请确认链接完整，或联系管理员重新获取。" };
  }
}

/** 410 codes of POST /invites/{token}/register. */
export const CLOSED_BY_CODE: Record<string, InviteClosed> = {
  INVITE_EXPIRED: "expired",
  INVITE_USED_UP: "used_up",
  INVITE_REVOKED: "revoked",
};

/** 有效期 column: "n 天后过期（MM-DD HH:mm）", past the date "已于 MM-DD HH:mm 过期". */
export function inviteExpiryText(expiresAt: string, now = Date.now()): string {
  const left = Date.parse(expiresAt) - now;
  if (left <= 0) return `已于 ${fmtMonthMinute(expiresAt)} 过期`;
  return `${Math.ceil(left / 86_400_000)} 天后过期（${fmtMonthMinute(expiresAt)}）`;
}

export const INVITE_STATUS: Record<InviteStatus, { label: string; cls: string }> = {
  valid: { label: "有效", cls: "t-ok" },
  used_up: { label: "已用完", cls: "t-gray" },
  expired: { label: "已过期", cls: "t-gray" },
  revoked: { label: "已作废", cls: "t-revoked" },
};

/** The link handed out; the list never shows the token itself. */
export const inviteLink = (token: string) => `${window.location.origin}/invite/${token}`;

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 1024;
export const NAME_MAX = 60;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Checks before POST register, as on the account card (4.11): the first problem, or null. */
export function registerProblem(email: string, name: string, password: string, again: string): string | null {
  const e = normalizeEmail(email);
  if (!e) return "请输入邮箱";
  if (!EMAIL.test(e)) return "邮箱格式不正确";
  if (!name.trim()) return "请输入姓名";
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) return `密码长度须为 ${PASSWORD_MIN} 到 ${PASSWORD_MAX} 位`;
  if (password !== again) return "两次输入的密码不一致";
  return null;
}
