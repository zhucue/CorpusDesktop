import { routes } from "../../components/shell/routes";
import { LlmUsageCard, PasswordCard, PrivacyCard } from "./AccountPanels";
import HelperSettings from "../helper/HelperSettings";
import Standalone from "./Standalone";

const SECTIONS = [
  { to: routes.account, label: "账号" },
  { to: routes.privacy, label: "数据与隐私" },
  { to: routes.helper, label: "桌面助手" },
];

/** /account: 修改密码 and 本月模型用量; /account/privacy: 数据与隐私; /account/helper: 桌面助手 (contracts/p13-3.md 6.1). */
export default function Account({ privacy = false, helper = false }: { privacy?: boolean; helper?: boolean }) {
  const current = helper ? routes.helper : privacy ? routes.privacy : routes.account;
  return (
    <Standalone title="账号" sections={SECTIONS} current={current} heading={helper ? "桌面助手" : undefined}>
      {helper ? (
        <HelperSettings />
      ) : privacy ? (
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
