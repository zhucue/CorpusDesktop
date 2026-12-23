import { Alert, Spin } from "antd";
import { lazy, Suspense } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { ApiError, errorText } from "./api";
import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { Unsaved } from "./components/global/Unsaved";
import AppShell from "./components/shell/AppShell";
import ChangePassword from "./features/auth/ChangePassword";
import Login from "./features/auth/Login";
import Projects from "./features/projects/Projects";
import ProjectGate from "./features/settings/ProjectGate";
import { useMe } from "./lib/data";

const Overview = lazy(() => import("./features/overview/Overview"));
const Corpora = lazy(() => import("./features/corpora/Corpora"));
const CorpusPage = lazy(() => import("./features/corpora/documents/CorpusPage"));
const FindDocument = lazy(() => import("./features/corpora/reading/FindDocument"));
const ReadingPage = lazy(() => import("./features/corpora/reading/ReadingPage"));
const Word = lazy(() => import("./features/word/Word"));
const Search = lazy(() => import("./features/search/Search"));
const Stats = lazy(() => import("./features/stats/Stats"));
const CheckPage = lazy(() => import("./features/replicate/CheckPage"));
const BatchPage = lazy(() => import("./features/helper/BatchPage"));
const Annotate = lazy(() => import("./features/annotate/Annotate"));
const Knowledge = lazy(() => import("./features/knowledge/Knowledge"));
const Excerpts = lazy(() => import("./features/excerpts/Excerpts"));
const Assistant = lazy(() => import("./features/assistant/AssistantPage"));
const Jobs = lazy(() => import("./features/jobs/Jobs"));
const Results = lazy(() => import("./features/results/Results"));
const Settings = lazy(() => import("./features/settings/Settings"));
const Account = lazy(() => import("./features/settings/Account"));
const Admin = lazy(() => import("./features/settings/Admin"));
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
 * Pages the demo visitor does not get (contracts/p12.md §1.2, §7.1): onboarding, settings, account, password. By
 * default /demo, which takes them to the demo project's 概览 (or says the demo closed).
 */
function NoDemo({ children, to = "/demo" }: { children: React.ReactNode; to?: string }) {
  const me = useMe();
  if (me.data?.is_demo) return <Navigate to={to} replace />;
  return <>{children}</>;
}

export default function App() {
  const { pathname } = useLocation();
  // Pages in the shell have their own boundary around the Outlet; the sections of 账号 and 管理后台 stay one page.
  return (
    <>
      <Unsaved />
      <ErrorBoundary key={pathname.split("/")[1]} resetKey={pathname}>
        <AppRoutes />
      </ErrorBoundary>
    </>
  );
}

/** A page outside the projects, for members only. */
function Member({ children }: { children: React.ReactNode }) {
  return (
    <RequireAuth>
      <NoDemo>
        <Suspense fallback={Fallback}>{children}</Suspense>
      </NoDemo>
    </RequireAuth>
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
          <Member>
            <Onboarding />
          </Member>
        }
      />
      <Route
        path="/account"
        element={
          <Member>
            <Account />
          </Member>
        }
      />
      <Route
        path="/account/privacy"
        element={
          <Member>
            <Account privacy />
          </Member>
        }
      />
      <Route
        path="/account/helper"
        element={
          <Member>
            <Account helper />
          </Member>
        }
      />
      <Route
        path="/admin/:section?"
        element={
          <Member>
            <Admin />
          </Member>
        }
      />
      {["/admin/corpora/:corpusId", "/admin/corpora/:corpusId/documents/:documentId"].map((path) => (
        <Route
          key={path}
          path={path}
          element={
            <Member>
              <Admin />
            </Member>
          }
        />
      ))}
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
        <Route path="corpora/:corpusId" element={<CorpusPage />} />
        <Route path="corpora/documents/:documentId" element={<FindDocument />} />
        <Route path="corpora/:corpusId/documents/:documentId" element={<ReadingPage />} />
        <Route path="word" element={<Word />} />
        <Route path="search" element={<Search />} />
        <Route path="stats" element={<Stats />} />
        <Route path="check" element={<CheckPage />} />
        <Route path="helper" element={<BatchPage />} />
        <Route path="helper/:batchId" element={<BatchPage />} />
        <Route path="results" element={<Results />} />
        <Route path="annotate" element={<Annotate />} />
        <Route path="knowledge" element={<Knowledge />} />
        <Route path="excerpts" element={<Excerpts />} />
        <Route path="assistant" element={<Assistant />} />
        <Route path="assistant/:sessionId" element={<Assistant />} />
        <Route path="jobs" element={<Jobs />} />
        <Route
          path="settings"
          element={
            <NoDemo to="../overview">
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
