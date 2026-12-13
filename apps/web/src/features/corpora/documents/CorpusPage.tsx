import { useParams } from "react-router";
import { PageHeader } from "../../../components/shell/AppShell";
import { routes } from "../../../components/shell/routes";
import { canEdit, useProject, useProjectId } from "../../../lib/data";
import Documents, { type Frame } from "./Documents";

const frame: Frame = ({ title, actions, children }) => (
  <>
    <PageHeader title={title} actions={actions} />
    <div className="content fill">{children}</div>
  </>
);

/** /p/{id}/corpora/{corpusId} */
export default function CorpusPage() {
  const projectId = useProjectId();
  const { corpusId = "" } = useParams();
  const project = useProject();
  return <Documents key={corpusId} corpusId={corpusId} projectId={projectId} canWrite={canEdit(project.data)} back={{ to: routes.corpora(projectId), label: "语料" }} frame={frame} />;
}
