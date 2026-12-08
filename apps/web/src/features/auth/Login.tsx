import { useMutation, useQueryClient } from "@tanstack/react-query";
import { EyeOff } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ApiError, api, errorCode, errorCodeHint, errorText, type User } from "../../api";
import { BrandMark } from "../../components/common/BrandMark";
import { ThemeCorner } from "../../components/global/ThemeCorner";
import { Icon } from "../../components/Icon";
import { useDemoInfo } from "../demo/demo";
import { LoginShowcase } from "./LoginShowcase";
import { safeNext } from "./next";
import "./login.css";

/** Login error line: 401 is always 邮箱或密码错误; a network or gateway failure gets the login wording, not the "未保存" one. */
function loginError(err: unknown): { text: string; code: string | null } {
  if (err instanceof ApiError && err.status === 401) return { text: "邮箱或密码错误", code: null };
  if (errorCode(err) === "UNAVAILABLE") return { text: "服务暂时不可用，请稍后重试", code: null };
  return { text: errorText(err), code: errorCodeHint(err) };
}

export default function Login() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [shake, setShake] = useState(0);
  const pwRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const [missing, setMissing] = useState(false);
  const demo = useDemoInfo();
  const login = useMutation({
    mutationFn: () => api.post<User>("/auth/login", { email: email.trim(), password }),
    onSuccess: (user) => {
      qc.clear();
      qc.setQueryData(["me"], user);
      const next = safeNext(params.get("next"));
      if (user.must_change_password) navigate(`/password?next=${encodeURIComponent(next)}`, { replace: true });
      else navigate(next, { replace: true });
    },
    onError: () => setShake((n) => n + 1),
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) {
      login.reset();
      setMissing(true);
      setShake((n) => n + 1);
      (email.trim() ? pwRef : emailRef).current?.focus();
      return;
    }
    setMissing(false);
    login.mutate();
  }

  const failure = login.error ? loginError(login.error) : null;
  const empty = missing && (!email.trim() || !password);
  return (
    <div className="signin fluid-page">
      <LoginShowcase />
      <ThemeCorner />
      <main className="signin-side">
        <div className={`signin-box ${shake ? "shake" : ""}`} onAnimationEnd={(e) => e.animationName === "shake" && setShake(0)}>
          <div className="signin-brand">
            <BrandMark />
            语料研究平台
          </div>
          <h1>登录</h1>
          <form onSubmit={submit} noValidate>
            <div className="field">
              <label htmlFor="email">邮箱</label>
              <input
                ref={emailRef}
                className="input"
                id="email"
                type="email"
                placeholder="输入邮箱"
                autoComplete="username"
                spellCheck={false}
                autoFocus
                value={email}
                aria-invalid={missing && !email.trim()}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="pw">密码</label>
              <div className="signin-pw">
                <input
                  ref={pwRef}
                  className="input"
                  id="pw"
                  type={show ? "text" : "password"}
                  placeholder="输入密码"
                  autoComplete="current-password"
                  value={password}
                  aria-invalid={missing && !password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button className="signin-eye" type="button" aria-label={show ? "隐藏密码" : "显示密码"} aria-pressed={show} onClick={() => setShow((s) => !s)}>
                  {show ? <EyeOff className="ic ic-18" size={18} strokeWidth={2} aria-hidden /> : <Icon name="eye" size={18} />}
                </button>
              </div>
            </div>
            <div className={`signin-alert ${empty || failure ? "show" : ""}`}>
              <div>
                {empty && (
                  <div className="alert err" role="alert">
                    <Icon name="alert" size={14} />
                    <span>请输入邮箱和密码</span>
                  </div>
                )}
                {!empty && failure && (
                  <div className="alert err" role="alert">
                    <Icon name="alert" size={14} />
                    <span>
                      {failure.text}
                      {failure.code && <span className="err-code">{failure.code}</span>}
                    </span>
                  </div>
                )}
              </div>
            </div>
            <button className="btn p signin-submit" type="submit" disabled={login.isPending}>
              {login.isPending ? (
                <>
                  <span className="spin" />
                  登录中
                </>
              ) : (
                "登录"
              )}
            </button>
          </form>
          {demo.data?.open && (
            <div className="signin-demo">
              <div className="signin-or">或</div>
              <Link className="btn signin-second" to="/demo">
                浏览示例项目
                <Icon name="right" size={14} />
              </Link>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
