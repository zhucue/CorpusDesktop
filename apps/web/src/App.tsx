import { Alert, Spin } from "antd";
import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { ApiError, errorText } from "./api";
import { ErrorBoundary } from "./components/common/ErrorBoundary";
import AppShell from "./components/shell/AppShell";
import ChangePassword from "./features/auth/ChangePassword";
import Login from "./features/auth/Login";
import Projects from "./features/projects/Projects";
import ProjectGate from "./features/settings/ProjectGate";
import { useMe } from "./lib/data";

const Overview = lazy(() => import("./features/overview/Overview"));
const Corpora = lazy(() => import("./features/corpora/Corpora"));
const Search = lazy(() => import("./features/search/Search"));
const Stats = lazy(() => import("./features/stats/Stats"));
const Annotate = lazy(() => import("./features/annotate/Annotate"));
const Knowledge = lazy(() => import("./features/knowledge/Knowledge"));
const Assistant = lazy(() => import("./features/assistant/AssistantPage"));
const Jobs = lazy(() => import("./features/jobs/Jobs"));
const Settings = lazy(() => import("./features/settings/Settings"));
const Onboarding = lazy(() => import("./features/onboarding/Onboarding"));
const Help = lazy(() => import("./features/help/Help"));
const HelpStandalone = lazy(() => import("./features/help/Help").then((m) => ({ default: m.HelpStandalone })));
const DemoEntry = lazy(() => import("./features/demo/DemoEntry"));
const InvitePage = lazy(() => import("./features/invite/InvitePage"));

export { useMe };

/** password: the change-password page itself, reachable while must_change_password is set. */
function RequireAuth({ children, password }: { children: React.ReactNode; password?: boolean }) {
  const me = useMe();
  const loc = useLocation();
  if (me.isPending) return <Spin style={{ display: "block", marginTop: 120 }} />;
  if (me.error instanceof ApiError && me.error.status === 401)
    return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (!password && me.data?.must_change_password)
    return <Navigate to={`/password?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (me.error)
    return (
      <Alert
        type="error"
        showIcon
        message={errorText(me.error)}
        style={{ margin: 24 }}
        action={
          <button className="btn s" type="button" disabled={me.isFetching} onClick={() => me.refetch()}>
            重试
          </button>
        }
      />
    );
  return <>{children}</>;
}

const Fallback = <Spin style={{ display: "block", marginTop: 120 }} />;

/**
 * Pages the demo visitor does not get (contracts/p12.md §1.2, §7.1): onboarding, settings, password. By default
 * /demo, which takes them to the demo project's search page (or says the demo closed).
 */
function NoDemo({ children, to = "/demo" }: { children: React.ReactNode; to?: string }) {
  const me = useMe();
  if (me.data?.is_demo) return <Navigate to={to} replace />;
  return <>{children}</>;
}

export default function App() {
  const { pathname } = useLocation();
  // Login, project list and onboarding reset per path; pages in the shell have their own boundary around the Outlet.
  return (
    <ErrorBoundary key={pathname.startsWith("/p/") ? "shell" : pathname}>
      <AppRoutes />
    </ErrorBoundary>
  );
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        path="/demo"
        element={
          <Suspense fallback={Fallback}>
            <DemoEntry />
          </Suspense>
        }
      />
      <Route
        path="/invite/:token"
        element={
          <Suspense fallback={Fallback}>
            <InvitePage />
          </Suspense>
        }
      />
      <Route
        path="/password"
        element={
          <RequireAuth password>
            <NoDemo>
              <ChangePassword />
            </NoDemo>
          </RequireAuth>
        }
      />
      <Route
        path="/"
        element={
          <RequireAuth>
            <Projects />
          </RequireAuth>
        }
      />
      <Route
        path="/onboarding"
        element={
          <RequireAuth>
            <NoDemo>
              <Suspense fallback={Fallback}>
                <Onboarding />
              </Suspense>
            </NoDemo>
          </RequireAuth>
        }
      />
      <Route
        path="/help"
        element={
          <RequireAuth>
            <Suspense fallback={Fallback}>
              <HelpStandalone />
            </Suspense>
          </RequireAuth>
        }
      />
      <Route
        path="/p/:projectId"
        element={
          <RequireAuth>
            <ProjectGate>
              <AppShell />
            </ProjectGate>
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="overview" replace />} />
        <Route path="overview" element={<Overview />} />
        <Route path="corpora" element={<Corpora />} />
        <Route path="corpora/:corpusId" element={<Corpora />} />
        <Route path="search" element={<Search />} />
        <Route path="stats" element={<Stats />} />
        <Route path="annotate" element={<Annotate />} />
        <Route path="knowledge" element={<Knowledge />} />
        <Route path="assistant" element={<Assistant />} />
        <Route path="assistant/:sessionId" element={<Assistant />} />
        <Route path="jobs" element={<Jobs />} />
        <Route
          path="settings"
          element={
            <NoDemo to="../search">
              <Settings />
            </NoDemo>
          }
        />
        <Route path="help" element={<Help />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
