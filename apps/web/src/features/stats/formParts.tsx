import { Form } from "antd";
import { useEffect } from "react";
import type { Scope, StatProfile, StoplistSnapshot } from "../../api";
import { Tip } from "../../components/common";
import { Icon } from "../../components/Icon";
import { DemoGuard } from "../demo/demo";
import { fieldLabel as metaFieldLabel } from "../search/fields";

export type Body = Record<string, unknown>;

export interface MethodDraft {
  profile: StatProfile;
  /** True once the user toggled profile or an explicit result was loaded into this method. */
  profileFixed: boolean;
  /** Complete snapshot of this method's form values (all fields, nested arrays/objects cloned). */
  values: Body;
  /** Shared fields modified by the user (or non-default on an opened result), for profile-switch retention (4.16.1). */
  touched: Set<string>;
  /** True once the user edited this method's form or explicitly opened a result on this page visit. */
  editedOnVisit: boolean;
  /** Saved list metadata from an explicitly opened result, so deleted lists still display their saved names. */
  savedStoplist?: StoplistSnapshot | null;
  savedVocabList?: { id?: string; name?: string; language?: string; builtin?: boolean } | null;
  /** Incremented whenever an explicit external action overwrites this snapshot (e.g. opening a result, relaxing threshold). */
  rev: number;
}

export function cloneFormValues<T>(val: T): T {
  if (Array.isArray(val)) return val.map((x) => cloneFormValues(x)) as unknown as T;
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) out[k] = cloneFormValues(v);
    return out as T;
  }
  return val;
}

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

/** Stored scopes carry nulls and a display name; the form wants a request scope (empty filters stripped). */
export function toScope(v: unknown): Scope | undefined {
  const s = (v ?? {}) as { corpus_id?: string | null; subcorpus_id?: string | null; filter?: Record<string, unknown> | null };
  if (s.subcorpus_id) return { subcorpus_id: s.subcorpus_id };
  if (s.corpus_id && s.filter && Object.keys(s.filter).length > 0) return { corpus_id: s.corpus_id, filter: s.filter } as unknown as Scope;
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
  blockedReason,
  form,
  fold,
  submitRef,
  onValuesChange,
}: {
  children: React.ReactNode;
  /** bottom bar controls (profile switch, checkbox options); leave out when the method has none */
  checks?: React.ReactNode;
  onSubmit: () => void;
  running: boolean;
  /** The range or parameters block calculation (译法 on a non-parallel corpus, missing reference, AntConc index building). */
  blocked?: boolean;
  blockedReason?: string | null;
  form: ReturnType<typeof Form.useForm>[0];
  fold?: ParamsFold;
  /** set to submit the form from outside (重算 of a result on an older index) */
  submitRef?: React.MutableRefObject<(() => void) | null>;
  onValuesChange?: (changed: Body, all: Body) => void;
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
  const runBtn = (
    <DemoGuard action="statsCompute">
      <button className="btn p params-run" type="submit" disabled={running || blocked}>
        {running ? <span className="spin" /> : <Icon name="play" size={14} />}
        计算
      </button>
    </DemoGuard>
  );
  const run = blocked && blockedReason ? (
    <Tip title={blockedReason}>
      <span className="tip-host">{runBtn}</span>
    </Tip>
  ) : (
    runBtn
  );
  return (
    <Form<unknown>
      form={form}
      className={`card params ${collapsed ? "collapsed" : ""}`}
      layout="vertical"
      onFinish={onSubmit}
      onValuesChange={onValuesChange as (changed: unknown, all: unknown) => void}
      requiredMark={false}
    >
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
