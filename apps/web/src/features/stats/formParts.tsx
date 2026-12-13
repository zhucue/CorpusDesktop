import { Form } from "antd";
import { cloneElement, useEffect } from "react";
import { ApiError, errorCode, type Corpus, type Scope, type StoplistSnapshot } from "../../api";
import { Tip } from "../../components/common";
import { Icon } from "../../components/Icon";
import { corpusBlocks } from "../../lib/corpusReady";
import { DemoGuard } from "../demo/demo";
import { fieldLabel as metaFieldLabel } from "../search/fields";

export type Body = Record<string, unknown>;

export interface MethodDraft {
  /** Complete snapshot of this method's form values (all fields, nested arrays/objects cloned). */
  values: Body;
  /** True once the user edited this method's form or explicitly opened a result on this page visit. */
  editedOnVisit: boolean;
  /** Saved list metadata from an explicitly opened result, so deleted lists still display their saved names. */
  savedStoplist?: StoplistSnapshot | null;
  savedVocabList?: { id?: string; name?: string; language?: string; builtin?: boolean } | null;
  /** 填入参数 on a result whose corpus is gone: the range is the user's to choose. Holds the project range and picks
   *  at that time; a range chosen since, here or at the top, ends it. */
  askRange?: string | null;
  /** The project range when a result was opened into the card. */
  openedOn?: string | null;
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

export const queryRule = {
  validator: (_: unknown, v?: { query?: string }) => (v?.query?.trim() ? Promise.resolve() : Promise.reject(new Error("请输入查询式"))),
};

/** Stored scopes carry nulls and a display name; the form wants a request scope (empty filters stripped). */
export function toScope(v: unknown): Scope | undefined {
  const s = (v ?? {}) as { corpus_id?: string | null; subcorpus_id?: string | null; filter?: Record<string, unknown> | null };
  if (s.subcorpus_id) return { subcorpus_id: s.subcorpus_id };
  if (s.corpus_id && s.filter && Object.keys(s.filter).length > 0) return { corpus_id: s.corpus_id, filter: s.filter } as unknown as Scope;
  if (s.corpus_id) return { corpus_id: s.corpus_id };
  return undefined;
}

/** A query the server refused: the search of the request it is in (search, items.0.search, searches.0), why, and the
 * query it suggests instead. */
export interface QueryError {
  field: string;
  message: string;
  suggestion?: string | null;
}

export function queryErrorOf(err: unknown): QueryError | null {
  if (!(err instanceof ApiError)) return null;
  const field = /^(.+)\.definition\.query$/.exec(err.details?.field ?? "")?.[1];
  return field ? { field, message: err.message, suggestion: err.details?.suggestion } : null;
}

/** Form.Item props of a query field: the server's message under it, with 改为「…」, which only fills the field. */
export function queryHelp(error: QueryError | null | undefined, onFill: (query: string) => void) {
  if (!error) return {};
  const { message, suggestion } = error;
  return {
    validateStatus: "error" as const,
    help: (
      <span>
        {message}
        {suggestion && (
          <button type="button" className="wordlink help-fill" onClick={() => onFill(suggestion)}>
            改为「{suggestion}」
          </button>
        )}
      </span>
    ),
  };
}

/** The corpora of the form that cannot be counted on yet. Once the page says so, the server's refusal that led to it
 * (409 CORPUS_NOT_READY) is done with. */
export function useNotReady(corpora: (Corpus | null | undefined)[], error: unknown, onErrorSeen: () => void): string | null {
  const blocks = corpusBlocks(corpora);
  const stale = blocks.length > 0 && errorCode(error) === "CORPUS_NOT_READY";
  useEffect(() => {
    if (stale) onErrorSeen();
  }, [stale]); // eslint-disable-line react-hooks/exhaustive-deps
  return blocks.length ? blocks.map((b) => b.text).join("；") : null;
}

/** A form control that is off with the reason on hover. Form.Item hands value and onChange to this one's child. */
export function OffTip({ tip, children, ...field }: { tip?: string | false | null; children: React.ReactElement }) {
  if (!tip) return cloneElement(children, field);
  return (
    <Tip title={tip}>
      <span className="tip-host off-tip">{cloneElement(children as React.ReactElement<{ disabled?: boolean }>, { ...field, disabled: true })}</span>
    </Tip>
  );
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
 * long ones). With check options (区分大小写, 离散度 …) a bottom row holds them and 计算; without, 计算 ends the last
 * row of fields.
 */
export function ParamsCard({
  children,
  conditions,
  checks,
  onSubmit,
  running,
  blocked,
  blockedReason,
  form,
  fold,
  help,
  onValuesChange,
}: {
  children: React.ReactNode;
  /** the conditions of the search, under the fields */
  conditions?: React.ReactNode;
  /** bottom bar controls (checkbox options); leave out when the method has none */
  checks?: React.ReactNode;
  onSubmit: () => void;
  running: boolean;
  /** The range or parameters block calculation (译法 on a non-parallel corpus, missing reference, index not ready). */
  blocked?: boolean;
  blockedReason?: string | null;
  form: ReturnType<typeof Form.useForm>[0];
  fold?: ParamsFold;
  /** ? of the method */
  help: React.ReactNode;
  onValuesChange?: (changed: Body, all: Body) => void;
}) {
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
          {help}
        </div>
      )}
      <div className="params-fields">
        {children}
        {!checks && (
          <div className={`params-run-cell ${collapse ? "with-fold" : ""}`}>
            {help}
            {collapse}
            {run}
          </div>
        )}
      </div>
      {conditions}
      {checks && (
        <div className="params-foot">
          {checks}
          <div className="grow" />
          {help}
          {collapse}
          {run}
        </div>
      )}
    </Form>
  );
}
