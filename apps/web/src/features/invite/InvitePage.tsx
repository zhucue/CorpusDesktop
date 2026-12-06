import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ApiError, api, errorCode, type InviteInfo, type User } from "../../api";
import { ErrorAlert } from "../../components/common";
import { Icon } from "../../components/Icon";
import { COPIED, COPY_FAILED, copyText } from "../../lib/clipboard";
import { useMe } from "../../lib/data";
import { fmt, normalizeEmail } from "../../lib/format";
import "../auth/login.css";
import { useDemoInfo } from "../demo/demo";
import { CLOSED_BY_CODE, NAME_MAX, PASSWORD_MAX, PASSWORD_MIN, inviteClosedText, registerProblem, type InviteClosed } from "./inviteText";
import "./invite.css";

/** At this width and up the new account goes straight to the onboarding; below it, the 账号已开通 card. */
const DESKTOP = 900;

/**
 * Route /invite/:token (contracts/p12.md §2.3): GET /invites/{token}, then email, name and password to
 * POST /invites/{token}/register. Closed links say why before any form; phones get the address to use on a computer.
 */
export default function InvitePage() {
  const { token = "" } = useParams();
  const path = `/invites/${encodeURIComponent(token)}`;
  const qc = useQueryClient();
  const me = useMe();
  const demo = useDemoInfo();
  const info = useQuery({ queryKey: ["invite", token], queryFn: () => api.get<InviteInfo>(path), retry: false });
  const [closedBy, setClosedBy] = useState<InviteClosed | null>(null);
  const [doneFor, setDoneFor] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<unknown>(null);

  // A member's session (not the demo visitor's) is offered 进入工作台 or 退出并开通新账号.
  const member = me.data && !me.data.is_demo ? me.data : null;
  // only a 401 means signed out; any other failure of /auth/me is shown with 重试 (contracts/p12.md §7.1)
  const meFailed = !!me.error && !(me.error instanceof ApiError && me.error.status === 401);
  const notFound = info.error instanceof ApiError && info.error.status === 404;
  const closed: InviteClosed | null = closedBy ?? (notFound ? "invalid" : info.data && info.data.status !== "valid" ? info.data.status : null);

  // a failed sign-out keeps the page as it is and says why; registering waits for a signed-out session
  async function signOut() {
    setLeaving(true);
    setLeaveError(null);
    try {
      await api.post("/auth/logout");
    } catch (e) {
      setLeaveError(e);
      setLeaving(false);
      return;
    }
    await qc.resetQueries({ queryKey: ["me"] });
    setLeaving(false);
  }

  let body: React.ReactNode;
  if (doneFor) body = <Done email={doneFor} />;
  else if (info.isPending || me.isPending) body = <Checking />;
  else if (meFailed)
    body = (
      <>
        <Head />
        <ErrorAlert error={me.error}>
          <button className="btn xs" type="button" disabled={me.isFetching} onClick={() => void me.refetch()}>
            重试
          </button>
        </ErrorAlert>
      </>
    );
  else if (closed) body = <Closed kind={closed} info={info.data} demoOpen={!!demo.data?.open} />;
  else if (info.error)
    body = (
      <>
        <Head />
        <ErrorAlert error={info.error}>
          <button className="btn xs" type="button" disabled={info.isFetching} onClick={() => void info.refetch()}>
            重试
          </button>
        </ErrorAlert>
      </>
    );
  else if (info.data)
    body = (
      <>
        <Head />
        <div className="invite-from">
          <Icon name="link" size={14} />
          <span>
            来自「{info.data.note}」邀请 · 剩余 <span className="num">{fmt(info.data.remaining)}</span> 个名额
          </span>
        </div>
        {!member && <RegisterForm path={path} demoSession={!!me.data?.is_demo} onClosed={setClosedBy} onDone={setDoneFor} />}
      </>
    );

  return (
    <div className="login-page invite-page dotgrid">
      <span className="glow a" aria-hidden />
      <span className="glow b" aria-hidden />
      {member && !doneFor && (
        <div className="invite-who">
          <span className="grow">
            当前已登录 <span className="mono">{member.email}</span>
          </span>
          <Link className="btn s" to="/">
            进入工作台
          </Link>
          <button className="btn s ghost" type="button" disabled={leaving} onClick={() => void signOut()}>
            退出并开通新账号
          </button>
          {leaveError != null && <ErrorAlert error={leaveError} style={{ width: "100%" }} />}
        </div>
      )}
      <main className="card login invite">{body}</main>
    </div>
  );
}

function Head() {
  return (
    <>
      <span className="brand-mark">
        <Icon name="hash" size={20} />
      </span>
      <h1>开通平台账号</h1>
    </>
  );
}

function Checking() {
  return (
    <div className="col" style={{ gap: 14 }} aria-busy="true" aria-label="正在校验邀请链接">
      <span className="brand-mark">
        <Icon name="hash" size={20} />
      </span>
      <span className="skel h20" style={{ width: "50%" }} />
      <span className="skel h20" />
      <span className="skel h20" style={{ width: "80%" }} />
      <span className="skel h20" style={{ width: "65%" }} />
    </div>
  );
}

function Closed({ kind, info, demoOpen }: { kind: InviteClosed; info: InviteInfo | undefined; demoOpen: boolean }) {
  const t = inviteClosedText(kind, info);
  return (
    <div className="invite-closed" role="alert">
      <span className="empty-ic" aria-hidden>
        <Icon name="link" size={20} />
      </span>
      <h1>{t.title}</h1>
      <p>{t.body}</p>
      <Link className="btn p" to="/login">
        去登录
      </Link>
      {demoOpen && (
        <Link className="btn demo-entry" to="/demo">
          浏览示例项目
        </Link>
      )}
    </div>
  );
}

function PasswordInput({
  id,
  value,
  onChange,
  placeholder,
  invalid,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  invalid: boolean;
  disabled: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="pw-wrap">
      <input
        className="input"
        id={id}
        type={show ? "text" : "password"}
        autoComplete="new-password"
        maxLength={PASSWORD_MAX}
        placeholder={placeholder}
        value={value}
        aria-invalid={invalid}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
      <button className="btn ghost icon" type="button" aria-label={show ? "隐藏密码" : "显示密码"} onClick={() => setShow((s) => !s)}>
        <Icon name="eye" size={14} />
      </button>
    </div>
  );
}

function RegisterForm({
  path,
  demoSession,
  onClosed,
  onDone,
}: {
  path: string;
  demoSession: boolean;
  onClosed: (k: InviteClosed) => void;
  onDone: (email: string) => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  // the demo session ends once; when that fails the error shows and nothing is registered
  const demoEnded = useRef(false);
  const register = useMutation({
    mutationFn: async () => {
      if (demoSession && !demoEnded.current) {
        await api.post("/auth/logout");
        demoEnded.current = true;
      }
      return api.post<User>(`${path}/register`, { email: normalizeEmail(email), display_name: name.trim(), password });
    },
    onSuccess: (user) => {
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "invite" });
      qc.setQueryData(["me"], user);
      if (window.innerWidth >= DESKTOP) navigate("/onboarding", { replace: true });
      else onDone(user.email);
    },
    onError: (e) => {
      // the link closed while the form was open: 410 says why, 404 INVITE_INVALID that it is gone
      if (e instanceof ApiError && e.status === 410) onClosed(CLOSED_BY_CODE[e.code] ?? "invalid");
      else if (e instanceof ApiError && e.status === 404) onClosed("invalid");
    },
  });
  const busy = register.isPending;
  const pwState = !password ? "idle" : password.length >= PASSWORD_MIN && password.length <= PASSWORD_MAX ? "ok" : "short";

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const p = registerProblem(email, name, password, again);
    setProblem(p);
    if (p) return;
    register.reset();
    register.mutate();
  }

  const taken = errorCode(register.error) === "EMAIL_TAKEN";
  return (
    <form className="col gap-16" onSubmit={submit} noValidate>
      <fieldset className="invite-fields" disabled={busy}>
        <div className="field">
          <label htmlFor="iv-email">邮箱</label>
          <input
            className="input"
            id="iv-email"
            type="email"
            autoComplete="username"
            maxLength={254}
            value={email}
            aria-invalid={!!problem && problem.includes("邮箱")}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="iv-name">姓名</label>
          <input
            className="input"
            id="iv-name"
            autoComplete="name"
            maxLength={NAME_MAX}
            placeholder="用于项目成员与标注署名"
            value={name}
            aria-invalid={problem === "请输入姓名"}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="iv-pw">密码</label>
          <PasswordInput id="iv-pw" value={password} onChange={setPassword} placeholder="输入密码" invalid={!!problem && problem.startsWith("密码")} disabled={busy} />
          <span className="pw-hint" data-state={pwState}>
            至少 {PASSWORD_MIN} 位字符
          </span>
        </div>
        <div className="field">
          <label htmlFor="iv-again">确认密码</label>
          <PasswordInput id="iv-again" value={again} onChange={setAgain} placeholder="再次输入密码" invalid={!!problem && problem.startsWith("两次")} disabled={busy} />
        </div>
      </fieldset>
      {problem ? (
        <div className="alert err" role="alert">
          <Icon name="alert" size={14} />
          <span>{problem}</span>
        </div>
      ) : (
        register.error &&
        !(register.error instanceof ApiError && (register.error.status === 410 || register.error.status === 404)) && (
          <ErrorAlert error={register.error}>
            {taken && (
              <Link className="btn xs" to="/login">
                去登录
              </Link>
            )}
          </ErrorAlert>
        )
      )}
      <button className="btn p" type="submit" disabled={busy}>
        {busy ? (
          <>
            <span className="spin" />
            开通中
          </>
        ) : (
          "开通并进入"
        )}
      </button>
      <div className="invite-foot">
        已有账号？<Link to="/login">直接登录</Link>
      </div>
    </form>
  );
}

/** Narrow screens: the account is open; the work happens on a computer, so the address is offered for copying. */
function Done({ email }: { email: string }) {
  const { message } = App.useApp();
  const origin = window.location.origin;
  return (
    <div className="col" style={{ gap: 14 }}>
      <span className="brand-mark">
        <Icon name="check" size={20} />
      </span>
      <h1>账号已开通</h1>
      <p className="invite-text">
        已为 <span className="mono">{email}</span> 开通账号。检索、统计与标注适合在电脑浏览器使用，请在电脑打开以下地址登录：
      </p>
      <div className="invite-url">
        <input className="input mono" readOnly value={origin} aria-label="平台网址" onFocus={(e) => e.target.select()} />
        <button
          className="btn"
          type="button"
          onClick={async () => {
            if (await copyText(origin)) message.success(COPIED);
            else message.error(COPY_FAILED);
          }}
        >
          <Icon name="copy" size={14} />
          复制网址
        </button>
      </div>
      <Link className="invite-foot" to="/onboarding" replace>
        继续在当前设备进入
      </Link>
    </div>
  );
}
