import { Form } from "antd";
import { useEffect } from "react";
import type { Scope } from "../../api";
import { Icon } from "../../components/Icon";
import { DemoGuard } from "../demo/demo";
import { fieldLabel as metaFieldLabel } from "../search/fields";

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

/** Metadata fields in their Chinese names (年份, 水平, 发布日期), as on the search page. */
export const fieldLabel = (f: string) => metaFieldLabel(f);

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
 * After a result the card folds to one line: the parameters of the result and 调整参数. The form stays mounted, so
 * its values stay as they are.
 */
export interface ParamsFold {
  collapsed: boolean;
  /** the result's parameters in one line */
  summary: string;
  onExpand: () => void;
  onCollapse?: () => void;
}

/**
 * Parameter card: the fields in a grid (a range, query or multi-select field takes two columns, `.wide` marks other
 * long ones). With check options (排除标点和数字, 区分大小写 …) a bottom row holds them and 计算; without, 计算 ends
 * the last row of fields.
 */
export function ParamsCard({
  children,
  checks,
  onSubmit,
  running,
  blocked,
  form,
  fold,
  submitRef,
}: {
  children: React.ReactNode;
  /** checkbox options for the bottom row; leave out when the method has none */
  checks?: React.ReactNode;
  onSubmit: () => void;
  running: boolean;
  /** The range does not suit the method (译法 on a non-parallel corpus). */
  blocked?: boolean;
  form: ReturnType<typeof Form.useForm>[0];
  fold?: ParamsFold;
  /** set to submit the form from outside (重算 of a result on an older index) */
  submitRef?: React.MutableRefObject<(() => void) | null>;
}) {
  useEffect(() => {
    if (!submitRef) return;
    submitRef.current = () => form.submit();
    return () => {
      submitRef.current = null;
    };
  }, [submitRef, form]);
  const collapsed = !!fold?.collapsed;
  const collapse = fold?.onCollapse && !collapsed && (
    <button className="btn" type="button" onClick={fold.onCollapse}>
      <Icon name="up" size={14} />
      收起
    </button>
  );
  const run = (
    <DemoGuard action="statsCompute">
      <button className="btn p params-run" type="submit" disabled={running || blocked}>
        {running ? <span className="spin" /> : <Icon name="play" size={14} />}
        计算
      </button>
    </DemoGuard>
  );
  return (
    <Form form={form} className={`card params ${collapsed ? "collapsed" : ""}`} layout="vertical" onFinish={onSubmit} requiredMark={false}>
      {collapsed && (
        <div className="params-sum">
          <span className="params-sum-t" title={fold!.summary}>
            {fold!.summary}
          </span>
          <button className="btn s" type="button" onClick={fold!.onExpand}>
            <Icon name="sliders" size={14} />
            调整参数
          </button>
        </div>
      )}
      <div className="params-fields">
        {children}
        {!checks && (
          <div className={`params-run-cell ${collapse ? "with-fold" : ""}`}>
            {collapse}
            {run}
          </div>
        )}
      </div>
      {checks && (
        <div className="params-foot">
          {checks}
          <div className="grow" />
          {collapse}
          {run}
        </div>
      )}
    </Form>
  );
}
