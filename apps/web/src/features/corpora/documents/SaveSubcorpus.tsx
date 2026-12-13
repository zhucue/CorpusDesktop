import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Input, Modal, type InputRef } from "antd";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { api, type Filter, type Subcorpus } from "../../../api";
import { ErrorAlert } from "../../../components/common";
import { routes } from "../../../components/shell/routes";
import { useShell } from "../../../components/shell/shell";
import { filterText } from "../../../lib/conditions";

const NAME_MAX = 100;

/** 存为子库 (contracts/p19.md §2.3): the conditions above the table become a range to search and count in. */
export default function SaveSubcorpus({ projectId, corpusId, filter, size, onClose }: { projectId: string; corpusId: string; filter: Filter; size: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const { pickScope } = useShell();
  const text = filterText(filter);
  const [name, setName] = useState(() => Array.from(text).slice(0, NAME_MAX).join(""));
  const save = useMutation({
    mutationFn: () => api.post<Subcorpus>(`/projects/${projectId}/subcorpora`, { name: name.trim(), corpus_id: corpusId, filter }),
    onSuccess: async (sub) => {
      // the range menu must know it before it is chosen
      await qc.invalidateQueries({ queryKey: ["subcorpora", projectId] });
      onClose();
      const key = `subcorpus-${sub.id}`;
      void message.success({
        key,
        duration: 8,
        content: (
          <span>
            已存为子库，
            <Link
              to={routes.search(projectId)}
              onClick={() => {
                message.destroy(key);
                pickScope({ subcorpus_id: sub.id });
              }}
            >
              去检索
            </Link>
          </span>
        ),
      });
    },
  });
  const field = useRef<InputRef>(null);
  const submit = () => {
    if (name.trim() && !save.isPending) save.mutate();
  };
  return (
    <Modal title="存为子库" open width={480} okText="保存" cancelText="取消" okButtonProps={{ disabled: !name.trim(), loading: save.isPending }} onOk={submit} onCancel={onClose} afterOpenChange={(o) => o && field.current?.focus({ cursor: "all" })} centered>
      <div className="col gap-16">
        <div className="field">
          <label htmlFor="sub-name">名称</label>
          <Input ref={field} id="sub-name" value={name} maxLength={NAME_MAX} autoComplete="off" onChange={(e) => setName(e.target.value)} onPressEnter={submit} />
        </div>
        <dl className="kv">
          <dt>条件</dt>
          <dd>{text}</dd>
          <dt>规模</dt>
          <dd className="tnum">{size}</dd>
        </dl>
        <ErrorAlert error={save.error} />
      </div>
    </Modal>
  );
}
