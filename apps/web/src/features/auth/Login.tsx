import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ApiError, api, errorCodeHint, errorText, type User } from "../../api";
import { Icon } from "../../components/Icon";
import { useDemoInfo } from "../demo/demo";
import { safeNext } from "./next";
import "./login.css";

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

  const err = login.error;
  const badCredentials = err instanceof ApiError && err.status === 401;
  return (
    <div className="login-page dotgrid">
      <span className="glow a" aria-hidden />
      <span className="glow b" aria-hidden />
      <main className={`card login ${shake ? "shake" : ""}`} onAnimationEnd={(e) => e.animationName === "shake" && setShake(0)}>
        <span className="brand-mark" style={{ ["--i" as string]: 0 }}>
          <Icon name="hash" size={20} />
        </span>
        <h1 style={{ ["--i" as string]: 1 }}>登录语料研究平台</h1>
        <form className="col gap-16" style={{ ["--i" as string]: 2, marginTop: 24 }} onSubmit={submit} noValidate>
          <div className="field">
            <label htmlFor="email">邮箱</label>
            <input
              ref={emailRef}
              className="input"
              id="email"
              type="email"
              autoComplete="username"
              autoFocus
              value={email}
              aria-invalid={missing && !email.trim()}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="pw">密码</label>
            <div className="pw-wrap">
              <input
                ref={pwRef}
                className="input"
                id="pw"
                type={show ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                aria-invalid={missing && !password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button className="btn ghost icon" type="button" aria-label={show ? "隐藏密码" : "显示密码"} onClick={() => setShow((s) => !s)}>
                <Icon name="eye" size={14} />
              </button>
            </div>
          </div>
          {missing && (!email.trim() || !password) && (
            <div className="alert err" role="alert">
              <Icon name="alert" size={14} />
              <span>请输入邮箱和密码</span>
            </div>
          )}
          {err && (
            <div className="alert err" role="alert">
              <Icon name="alert" size={14} />
              <span>
                {badCredentials ? "邮箱或密码错误" : errorText(err)}
                {!badCredentials && errorCodeHint(err) && <span className="err-code">{errorCodeHint(err)}</span>}
              </span>
            </div>
          )}
          <button className="btn p" type="submit" disabled={login.isPending}>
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
          <div className="login-demo" style={{ ["--i" as string]: 3 }}>
            <div className="or-sep">或</div>
            <Link className="btn demo-entry" to="/demo">
              浏览示例项目
              <Icon name="right" size={14} />
            </Link>
          </div>
        )}
      </main>
    </div>
  );
}
