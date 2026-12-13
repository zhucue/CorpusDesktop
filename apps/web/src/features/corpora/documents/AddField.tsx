import { Input, Popover, type InputRef } from "antd";
import { useRef, useState } from "react";
import { Icon } from "../../../components/Icon";

/** ＋ after the fields: a name makes an empty column, kept once its first value is filled in. */
export default function AddField({ problem: check, onAdd }: { problem: (name: string) => string | null; onAdd: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const field = useRef<InputRef>(null);
  const show = (o: boolean) => {
    setOpen(o);
    setName("");
    setProblem(null);
  };
  const submit = () => {
    const why = check(name.trim());
    setProblem(why);
    if (why) return;
    show(false);
    onAdd(name.trim());
  };
  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      open={open}
      onOpenChange={show}
      afterOpenChange={(o) => o && field.current?.focus()}
      destroyOnHidden
      content={
        <div className="add-field" role="dialog" aria-label="添加字段">
          <Input ref={field} size="small" aria-label="字段名" placeholder="字段名" maxLength={100} value={name} status={problem ? "error" : undefined} onChange={(e) => setName(e.target.value)} onPressEnter={submit} />
          {problem && (
            <span className="field-err" role="alert">
              {problem}
            </span>
          )}
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="btn xs p" onClick={submit}>
              添加
            </button>
          </div>
        </div>
      }
    >
      <button type="button" className="btn ghost icon xs" aria-label="添加字段" title="添加字段">
        <Icon name="plus" size={14} />
      </button>
    </Popover>
  );
}
