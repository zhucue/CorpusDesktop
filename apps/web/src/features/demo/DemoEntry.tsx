import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { Link, Navigate } from "react-router";
import { ApiError, api, errorCode, type DemoInfo, type User } from "../../api";
import { ErrorAlert } from "../../components/common";
import { Icon } from "../../components/Icon";
import { routes } from "../../components/shell/routes";
import { useMe } from "../../lib/data";
import "../auth/login.css";
import { useDemoInfo, useEndDemo } from "./demo";

/**
 * Route /demo (contracts/p12.md §1.2). Signed out: POST /demo/session, then the demo project's 概览.
 * A member's own session is kept (their last project); a closed demo shows a full-page empty state.
 */
export default function DemoEntry() {
  const qc = useQueryClient();
  const me = useMe();
  const info = useDemoInfo();
  const endDemo = useEndDemo();
  const start = useMutation({
    // the demo project may have changed since /demo was read (on the login page): read it again for where to go
    mutationFn: async () => {
      const user = await api.post<User>("/demo/session");
      return { user, demo: await api.get<DemoInfo>("/demo") };
    },
    onSuccess: ({ user, demo }) => {
      qc.setQueryData(["demo-info"], demo);
      qc.setQueryData(["me"], user);
    },
  });

  const signedOut = me.error instanceof ApiError && me.error.status === 401;
  const open = info.data?.open === true;
  // once per attempt (StrictMode runs effects twice; 重试 clears it)
  const started = useRef(false);
  const { mutate } = start;
  useEffect(() => {
    if (!signedOut || !open || started.current) return;
    started.current = true;
    mutate();
  }, [signedOut, open, mutate]);

  const startCode = errorCode(start.error);
  if (me.data && !me.data.is_demo) return <Navigate to="/" replace />;
  if (startCode === "ALREADY_SIGNED_IN") return <Navigate to="/" replace />;
  if (me.data?.is_demo && open && info.data?.project_id) return <Navigate to={routes.overview(info.data.project_id)} replace />;

  const closed = (info.data && !open) || startCode === "DEMO_CLOSED";
  const failure = (me.error && !signedOut ? me.error : null) ?? info.error ?? (startCode !== "DEMO_CLOSED" ? start.error : null);
  // 重试 sends the failed requests again; a session that failed to start is requested again right here
  const retry = () => {
    if (me.error && !signedOut) void me.refetch();
    if (info.error) void info.refetch();
    if (start.error) {
      start.reset();
      started.current = true;
      mutate();
    }
  };

  return (
    <div className="login-page demo-page dotgrid">
      {!closed && !failure && <div className="demo-prog" role="progressbar" aria-label="正在进入示例课题" />}
      {closed ? (
        <main className="card demo-card">
          <span className="empty-ic" aria-hidden>
            <Icon name="lock" size={20} />
          </span>
          <h1>示例课题暂未开放</h1>
          {me.data?.is_demo ? (
            <button className="btn p" type="button" onClick={() => void endDemo()}>
              去登录
            </button>
          ) : (
            <Link className="btn p" to="/login" replace>
              去登录
            </Link>
          )}
        </main>
      ) : failure ? (
        <main className="card demo-card">
          <ErrorAlert error={failure} />
          <div className="row">
            <button className="btn" type="button" disabled={me.isFetching || info.isFetching || start.isPending} onClick={retry}>
              重试
            </button>
          </div>
        </main>
      ) : null}
    </div>
  );
}
