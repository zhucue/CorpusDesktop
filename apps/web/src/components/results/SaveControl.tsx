import { useState } from "react";
import { DemoGuard } from "../../features/demo/demo";
import { NameDialog } from "../../features/results/NameDialog";
import { ClipText, Tip } from "../common";
import { Icon } from "../Icon";

/**
 * 保存 of the search or result on screen (contracts/p16.md 4.3): 保存; 已保存, with its name where nothing beside it says
 * it; 另存为 of one changed since it was opened, which makes a new one.
 */
export function SaveControl({
  saved,
  showName,
  from,
  name,
  allowed,
  off,
  save,
}: {
  /** the name it is saved under, null while it is not */
  saved: string | null;
  showName?: boolean;
  /** the name of the saved one it was changed from */
  from: string | null;
  /** the name proposed for one saved for the first time */
  name: string;
  allowed: boolean;
  off?: string | null;
  save: (name: string) => Promise<unknown>;
}) {
  const [naming, setNaming] = useState(false);
  if (saved != null && !naming)
    return (
      <span className="save-state">
        {showName && <ClipText>{saved}</ClipText>}
        <Icon name="check" size={14} />
        已保存
      </span>
    );
  if (!allowed) return null;
  const button = (
    <button className="btn xs" type="button" disabled={!!off} onClick={() => setNaming(true)}>
      <Icon name="save" size={14} />
      {from != null ? "另存为" : "保存"}
    </button>
  );
  return (
    <>
      <DemoGuard action="saveQuery">
        {off ? (
          <Tip title={off}>
            <span className="tip-host">{button}</span>
          </Tip>
        ) : (
          button
        )}
      </DemoGuard>
      {naming && <NameDialog title="保存" name={from ?? name} save={save} onClose={() => setNaming(false)} />}
    </>
  );
}
