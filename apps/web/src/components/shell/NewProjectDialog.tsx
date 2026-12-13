import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Input, Modal, type InputRef } from "antd";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, errorText, type Project } from "../../api";
import { MAX_PROJECT_NAME } from "../../features/settings/project";
import { routes } from "./routes";

/** POST /projects; the new project joins the lists before its page opens. */
export function useCreateProject(onCreated: (p: Project) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.post<Project>("/projects", { name: name.trim() }),
    onSuccess: (p) => {
      qc.setQueryData(["project", p.id], p);
      void qc.invalidateQueries({ queryKey: ["projects"] });
      onCreated(p);
    },
  });
}

/** 名称, with its length and why it was refused: the dialog and the first step of the guide. */
export function ProjectNameField({ value, onChange, error, ref }: { value: string; onChange: (v: string) => void; error: unknown; ref?: React.Ref<InputRef> }) {
  return (
    <div className="field">
      <label htmlFor="new-project-name" className="row between">
        名称
        <span className="small muted tnum">
          {Array.from(value).length} / {MAX_PROJECT_NAME}
        </span>
      </label>
      <Input
        ref={ref}
        id="new-project-name"
        value={value}
        maxLength={MAX_PROJECT_NAME}
        status={error ? "error" : undefined}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
      />
      {!!error && (
        <span className="field-err" role="alert">
          {errorText(error)}
        </span>
      )}
    </div>
  );
}

/** 新建课题: goes to the new project's 概览. */
export function NewProjectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <Dialog onClose={onClose} /> : null;
}

function Dialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const field = useRef<InputRef>(null);
  const create = useCreateProject((p) => {
    onClose();
    navigate(routes.overview(p.id));
  });
  const ready = !!name.trim() && !create.isPending;
  return (
    <Modal
      open
      title="新建课题"
      width={440}
      okText="新建"
      cancelText="取消"
      okButtonProps={{ disabled: !name.trim(), loading: create.isPending }}
      onOk={() => create.mutate(name)}
      onCancel={onClose}
      // the dialog cannot take the focus while it is still hidden
      afterOpenChange={(shown) => shown && field.current?.focus()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) create.mutate(name);
        }}
      >
        <ProjectNameField
          ref={field}
          value={name}
          error={create.error}
          onChange={(v) => {
            setName(v);
            create.reset();
          }}
        />
      </form>
    </Modal>
  );
}
