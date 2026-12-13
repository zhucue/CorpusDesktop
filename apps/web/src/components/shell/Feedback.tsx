import { useMutation } from "@tanstack/react-query";
import { App, Input, Modal } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { useRef, useState } from "react";
import { useLocation, useParams } from "react-router";
import { api } from "../../api";
import { ErrorAlert } from "../common";

export const MAX_FEEDBACK = 2000;

/** POST /feedback: text with the current route; the API adds APP_VERSION. No project content (contracts/p9.md §六). */
export function FeedbackDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { message } = App.useApp();
  const loc = useLocation();
  const { projectId } = useParams();
  const [text, setText] = useState("");
  const field = useRef<TextAreaRef>(null);
  const send = useMutation({
    mutationFn: () =>
      api.post("/feedback", {
        text: text.trim(),
        page: (loc.pathname + loc.search).slice(0, 500),
        ...(projectId ? { project_id: projectId } : {}),
      }),
    onSuccess: () => {
      setText("");
      message.success("已收到");
      onClose();
    },
  });
  const len = Array.from(text.trim()).length;
  return (
    <Modal
      title="反馈问题"
      open={open}
      onCancel={() => {
        send.reset();
        onClose();
      }}
      okText="提交"
      cancelText="取消"
      okButtonProps={{ disabled: len === 0 || len > MAX_FEEDBACK, loading: send.isPending }}
      onOk={() => send.mutate()}
      destroyOnHidden
      afterOpenChange={(shown) => shown && field.current?.focus()}
      width={480}
    >
      <div className="col" style={{ gap: 10 }}>
        <Input.TextArea
          ref={field}
          aria-label="反馈内容"
          value={text}
          rows={6}
          maxLength={MAX_FEEDBACK}
          showCount
          onChange={(e) => setText(e.target.value)}
        />
        <ErrorAlert error={send.error} />
      </div>
    </Modal>
  );
}
