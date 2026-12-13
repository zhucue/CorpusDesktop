import { routes } from "../../components/shell/routes";
import { LlmUsageCard, PasswordCard, PrivacyCard } from "./AccountPanels";
import Standalone from "./Standalone";

const SECTIONS = [
  { to: routes.account, label: "账号" },
  { to: routes.privacy, label: "数据与隐私" },
];

/** /account: 修改密码 and 本月模型用量; /account/privacy: 数据与隐私. */
export default function Account({ privacy = false }: { privacy?: boolean }) {
  return (
    <Standalone title="账号" sections={SECTIONS} current={privacy ? routes.privacy : routes.account}>
      {privacy ? (
        <div className="settings-narrow">
          <PrivacyCard />
        </div>
      ) : (
        <div className="settings-pair">
          <PasswordCard />
          <LlmUsageCard />
        </div>
      )}
    </Standalone>
  );
}
