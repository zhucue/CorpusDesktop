import { useMutation } from "@tanstack/react-query";
import { Input, Modal, type InputRef } from "antd";
import { useRef, useState } from "react";
import { ErrorAlert } from "../../components/common";

const MAX_NAME = 200;

/** 保存 or 改名 of a search or statistic (contracts/p16.md 4.3): its name, which others may have too. `save` writes it. */
export function NameDialog({ title, name: initial, save, onClose }: { title: string; name: string; save: (name: string) => Promise<unknown>; onClose: () => void }) {
  const [name, setName] = useState(() => Array.from(initial).slice(0, MAX_NAME).join(""));
  const field = useRef<InputRef>(null);
  const send = useMutation({ mutationFn: () => save(name.trim()), onSuccess: onClose });
  const ready = !!name.trim() && !send.isPending;
  return (
    <Modal
      open
      title={title}
      width={440}
      okText="保存"
      cancelText="取消"
      okButtonProps={{ disabled: !name.trim(), loading: send.isPending }}
      onOk={() => send.mutate()}
      onCancel={onClose}
      afterOpenChange={(shown) => shown && field.current?.focus({ cursor: "all" })}
    >
      <form
        className="col"
        style={{ gap: 12 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) send.mutate();
        }}
      >
        <div className="field">
          <label htmlFor="result-name">名称</label>
          <Input ref={field} id="result-name" value={name} maxLength={MAX_NAME} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </div>
        <ErrorAlert error={send.error} />
      </form>
    </Modal>
  );
}
