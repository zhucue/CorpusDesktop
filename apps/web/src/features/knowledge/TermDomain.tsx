import { useMutation, useQuery } from "@tanstack/react-query";
import { AutoComplete, Checkbox, Modal } from "antd";
import { useRef, useState } from "react";
import { api, type TableFilter, type Term, type TermPage } from "../../api";
import { ErrorAlert } from "../../components/common";
import { composing, type TableView } from "../../components/table";
import { fmt } from "../../lib/format";

/** The domains, among those that meet `filter`, of which the change replaces nothing: none, and the new one itself. */
function keeps(filter: TableFilter, domain: string | null): (string | null)[] {
  const values = domain === null ? [null] : [null, domain];
  const now = filter.domain;
  if (now === undefined) return values;
  return Array.isArray(now) ? values.filter((v) => (now as unknown[]).includes(v)) : [];
}

/** 改领域 (contracts/p19.md §2.5): one domain for the chosen terms, or for all that meet the conditions. */
export default function TermDomain({
  projectId,
  domains,
  count,
  chosen,
  view,
  onApply,
  onDone,
  onClose,
}: {
  projectId: string;
  /** In use. */
  domains: string[];
  count: number;
  /** The chosen terms; null for all that meet the conditions. */
  chosen: Term[] | null;
  view: TableView;
  onApply: (domain: string | null) => Promise<{ updated: number }>;
  onDone: (updated: number) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [clear, setClear] = useState(false);
  const domain = clear ? null : text.trim();
  const ready = clear || !!domain;
  const kept = keeps(view.filter, domain);
  const others = useQuery({
    queryKey: ["kb-terms", projectId, "domain", view.q, view.filter, kept],
    queryFn: async () => (await api.get<TermPage>(`/projects/${projectId}/kb/terms`, { q: view.q || undefined, filter: JSON.stringify({ ...view.filter, domain: kept }), page: 1, page_size: 1 })).total,
    enabled: !chosen && ready && kept.length > 0,
  });
  const replaced = !ready ? 0 : chosen ? chosen.filter((t) => t.domain && t.domain !== domain).length : kept.length ? count - (others.data ?? count) : count;
  const apply = useMutation({ mutationFn: () => onApply(domain), onSuccess: (r) => onDone(r.updated) });
  const field = useRef<React.ComponentRef<typeof AutoComplete>>(null);
  // Enter takes a domain from the list first, and applies the change when there is none to take
  const took = useRef(false);
  const submit = () => {
    if (ready && !apply.isPending) apply.mutate();
  };
  return (
    <Modal
      title="改领域"
      open
      width={420}
      centered
      okText={`应用到 ${fmt(count)} 条`}
      cancelText="取消"
      okButtonProps={{ disabled: !ready, loading: apply.isPending }}
      onOk={submit}
      onCancel={onClose}
      afterOpenChange={(open) => open && field.current?.focus()}
    >
      <div className="col gap-16">
        <div className="row" onKeyDownCapture={() => (took.current = false)}>
          <AutoComplete
            ref={field}
            className="grow"
            aria-label="领域"
            placeholder="领域"
            defaultActiveFirstOption={false}
            disabled={clear}
            maxLength={200}
            value={text}
            options={domains.filter((d) => d !== text && d.toLowerCase().includes(text.trim().toLowerCase())).map((value) => ({ value }))}
            onChange={(v: string) => setText(v ?? "")}
            onSelect={() => (took.current = true)}
            onKeyDown={(e) => e.key === "Enter" && !composing(e) && !took.current && submit()}
          />
          <Checkbox checked={clear} onChange={(e) => setClear(e.target.checked)}>
            清空
          </Checkbox>
        </div>
        <p className="sm tnum" role="status">
          {fmt(count)} 条{replaced > 0 && `，其中 ${fmt(replaced)} 条已有领域，会被${clear ? "清空" : "覆盖"}`}
        </p>
        <ErrorAlert error={apply.error} />
      </div>
    </Modal>
  );
}
