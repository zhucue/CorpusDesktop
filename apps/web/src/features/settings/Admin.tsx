import { Navigate, useParams } from "react-router";
import { ADMIN_SECTIONS, adminSection, routes, type AdminSection } from "../../components/shell/routes";
import { useMe } from "../../lib/data";
import Documents, { type Frame } from "../corpora/documents/Documents";
import { Reading } from "../corpora/reading/ReadingPage";
import AdminCorpora from "./AdminCorpora";
import { AdminAudit, AdminFeedback, AdminJobs, AdminProjects, AdminSystemPanel, AdminUsage } from "./AdminPanels";
import Standalone from "./Standalone";
import Users from "./Users";

const SECTIONS: Record<AdminSection, [label: string, panel: React.ReactNode]> = {
  users: ["用户", <Users />],
  projects: ["课题", <AdminProjects />],
  jobs: ["任务", <AdminJobs />],
  usage: ["用量", <AdminUsage />],
  audit: ["审计", <AdminAudit />],
  feedback: ["反馈", <AdminFeedback />],
  system: ["系统", <AdminSystemPanel />],
  corpora: ["内置语料", <AdminCorpora />],
};
const NAV = ADMIN_SECTIONS.map((s) => ({ to: routes.admin(s), label: SECTIONS[s][0] }));

const TITLE = "管理后台";

const corpusFrame: Frame = ({ title, actions, children }) => (
  <Standalone title={TITLE} heading={title} actions={actions} sections={NAV} current={routes.admin("corpora")} fill>
    {children}
  </Standalone>
);

const BUILTIN = { to: routes.admin("corpora"), label: "内置语料" };

/** /admin/{section}, /admin/corpora/{corpusId} and its documents, for platform admins; anyone else goes to their project. */
export default function Admin() {
  const me = useMe();
  const { section, corpusId, documentId } = useParams();
  const current = adminSection(section);
  if (me.data && !me.data.is_admin) return <Navigate to={routes.home} replace />;
  if (corpusId && documentId) return <Reading key={documentId} corpusId={corpusId} documentId={documentId} back={BUILTIN} frame={corpusFrame} />;
  if (corpusId) return <Documents key={corpusId} corpusId={corpusId} canWrite back={BUILTIN} frame={corpusFrame} />;
  if (section !== current) return <Navigate to={routes.admin(current)} replace />;
  return (
    <Standalone title={TITLE} sections={NAV} current={routes.admin(current)}>
      {SECTIONS[current][1]}
    </Standalone>
  );
}
