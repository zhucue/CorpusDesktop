import { Form } from "antd";
import type { Scope } from "../../api";
import { Icon } from "../../components/Icon";
import { DemoGuard } from "../demo/demo";

export type Body = Record<string, unknown>;

export const POS_OPTIONS = [
  ["NOUN", "名词"],
  ["VERB", "动词"],
  ["ADJ", "形容词"],
  ["ADV", "副词"],
  ["PRON", "代词"],
  ["ADP", "介词"],
  ["NUM", "数词"],
  ["PROPN", "专名"],
].map(([v, l]) => ({ value: v, label: `${l} ${v}` }));

export const fieldLabel = (f: string) => (f === "year" ? "年份 year" : f);

export function scopeRule(msg = "请选择范围") {
  return [{ required: true, message: msg }];
}

/** Stored scopes carry nulls and a display name; the form wants a request scope. */
export function toScope(v: unknown): Scope | undefined {
  const s = (v ?? {}) as { corpus_id?: string | null; subcorpus_id?: string | null; filter?: Record<string, unknown> | null };
  if (s.subcorpus_id) return { subcorpus_id: s.subcorpus_id };
  if (s.corpus_id && s.filter) return { corpus_id: s.corpus_id, filter: s.filter } as unknown as Scope;
  if (s.corpus_id) return { corpus_id: s.corpus_id };
  return undefined;
}

/**
 * Parameter card: the fields in a grid (a range, query or multi-select field takes two columns, `.wide` marks other
 * long ones), then one bottom row with the check options on the left and 计算 on the right.
 */
export function ParamsCard({
  children,
  checks,
  onSubmit,
  running,
  blocked,
  form,
}: {
  children: React.ReactNode;
  /** checkbox options (排除标点和数字, 区分大小写 …) for the bottom row */
  checks?: React.ReactNode;
  onSubmit: () => void;
  running: boolean;
  /** The range does not suit the method (译法 on a non-parallel corpus). */
  blocked?: boolean;
  form: ReturnType<typeof Form.useForm>[0];
}) {
  return (
    <Form form={form} className="card params" layout="vertical" onFinish={onSubmit} requiredMark={false}>
      <div className="params-fields">{children}</div>
      <div className="params-foot">
        {checks}
        <div className="grow" />
        <DemoGuard action="statsCompute">
          <button className="btn p params-run" type="submit" disabled={running || blocked}>
            {running ? <span className="spin" /> : <Icon name="play" size={14} />}
            计算
          </button>
        </DemoGuard>
      </div>
    </Form>
  );
}
