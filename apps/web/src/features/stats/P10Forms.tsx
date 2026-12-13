import { useQuery } from "@tanstack/react-query";
import { Form, Input, InputNumber, Select } from "antd";
import { useLayoutEffect, useEffect, useState } from "react";
import { api, type MetadataField, type Scope, type SearchScope, type StatMethod, type StatResult, type StatSearch } from "../../api";
import { IndexPendingNote } from "../../components/common";
import { IndexNotice } from "../../components/common/IndexNotice";
import { ScopeSelect } from "../../components/common/ScopeSelect";
import { Icon } from "../../components/Icon";
import { corpusUsable } from "../../lib/corpusReady";
import { canEdit, describeScope, useCorpora, useProject, useSubcorpora } from "../../lib/data";
import { useLayers } from "../annotate/data";
import { HelpButton } from "../help/HelpButton";
import { TEXT_METRICS } from "./columns";
import { type Body, cloneFormValues, fieldLabel, type MethodDraft, ParamsCard, type ParamsFold, POS_OPTIONS, queryErrorOf, queryHelp, queryRule, scopeRule, toScope, useNotReady } from "./formParts";
import { olderSearch } from "./conditions";
import { requestSearch, type SearchDraft, SearchInput, SearchTags, useRanges } from "./SearchField";
import { baseOf } from "../search/definition";
import { queryExample } from "../search/examples";
import { rowIndexField } from "../search/fields";
import { useVocabLists, VocabListsDialog, vocabListLabel } from "./VocabLists";

/** One item of 对比 on its card. */
interface CompareDraft {
  label?: string;
  scope?: Scope;
  search?: SearchDraft;
}

/** What the items are called: by their label, else by their query; one query on several ranges has its range with it. */
function itemNames(items: CompareDraft[], rangeName: (s: SearchScope) => string): string[] {
  const queries = items.map((it) => it?.search?.query?.trim() ?? "");
  return items.map((it, i) => {
    const q = queries[i];
    const several = queries.filter((x) => x === q).length > 1;
    return (it?.label?.trim() || (q && several && it.scope ? `${q} · ${rangeName(it.scope)}` : q)).slice(0, 100);
  });
}

/** Methods added in P10 (contracts/p10.md §一、§二、§四、§五); their forms and results live in P10Forms / P10Results. */
export const P10_METHODS: StatMethod[] = ["text_metrics", "vocab_profile", "compare", "word_sketch", "sketch_diff"];
export const isP10 = (m: StatMethod) => P10_METHODS.includes(m);

const ALL_METRICS = TEXT_METRICS.map((m) => m.key);
const SKETCH_TOP = [10, 25, 50].map((n) => ({ value: n, label: `每栏 ${n}` }));
const TESTS = [
  { value: "none", label: "无" },
  { value: "groups", label: "两组比较" },
  { value: "spearman", label: "秩相关 Spearman" },
];
const MAX_ITEMS = 10;

function useFields(corpusId: string | undefined) {
  return useQuery({
    queryKey: ["metadata-fields", corpusId],
    queryFn: () => api.get<MetadataField[]>(`/corpora/${corpusId}/metadata-fields`),
    enabled: !!corpusId,
  });
}

export function p10Defaults(method: StatMethod): Body {
  if (method === "text_metrics") return { scope: undefined, metrics: ALL_METRICS, group_by: undefined, sttr_window: 1000 };
  if (method === "vocab_profile") return { scope: undefined, list_id: undefined, by: "corpus" };
  if (method === "compare") return { items: undefined, by: undefined, test: "none" };
  if (method === "word_sketch") return { scope: undefined, lemma: undefined, pos: undefined, dep: undefined, min_freq: 2, top: 25 };
  if (method === "sketch_diff") return { scope: undefined, lemma_a: undefined, lemma_b: undefined, pos: undefined, dep: undefined, min_freq: 2, top: 25 };
  return {};
}

/** Form values that reproduce a stored P10 result's request. */
export function p10Values(stat: StatResult): Body {
  const p = stat.params as Body;
  const scope = toScope(p.scope) ?? toScope(stat.scope);
  const dep = (p.layers as { dep?: string } | undefined)?.dep;
  let v: Body = {};
  if (stat.method === "text_metrics")
    v = { scope, metrics: Array.isArray(p.metrics) ? p.metrics.filter((m) => ALL_METRICS.includes(m)) : undefined, group_by: p.group_by, sttr_window: p.sttr_window };
  if (stat.method === "vocab_profile") v = { scope, list_id: p.list_id, by: p.by };
  if (stat.method === "compare")
    v = {
      items: Array.isArray(p.items)
        ? (p.items as (Body & { search?: StatSearch })[]).map((it) => {
            const search = it.search?.definition ?? olderSearch(it);
            return { label: it.label === search.query ? undefined : it.label, scope: search.scope && baseOf(search.scope), search };
          })
        : undefined,
      by: p.by,
      test: TESTS.some((t) => t.value === p.test) ? p.test : undefined,
    };
  if (stat.method === "word_sketch") v = { scope, lemma: p.lemma, pos: p.pos, dep, min_freq: p.min_freq, top: p.top };
  if (stat.method === "sketch_diff") v = { scope, lemma_a: p.lemma_a, lemma_b: p.lemma_b, pos: p.pos, dep, min_freq: p.min_freq, top: p.top };
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== null));
}

/** Parameter form for the P10 methods; builds the POST /stats/{method} body (contracts/p10.md). */
export function P10MethodForm({
  method,
  projectId,
  draft,
  scope,
  onScope,
  running,
  onRun,
  error,
  onErrorSeen,
  fold,
}: {
  method: StatMethod;
  projectId: string;
  draft: MethodDraft;
  scope: SearchScope | null;
  onScope: (s: Scope) => void;
  running: boolean;
  onRun: (body: Body) => void;
  /** Why the last 计算 was refused: one about an item's query shows under it. */
  error: unknown;
  onErrorSeen: () => void;
  fold?: ParamsFold;
}) {
  const [form] = Form.useForm();
  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const project = useProject();
  const [vocabOpen, setVocabOpen] = useState(false);
  const isCompare = method === "compare";
  const formScope = Form.useWatch("scope", form) as SearchScope | undefined;
  const items = (Form.useWatch("items", form) as CompareDraft[] | undefined) ?? [];
  const searchRanges = useRanges(projectId);
  const names = itemNames(items, searchRanges.nameOf);
  // compare: the first item's corpus offers the fields
  const fieldScope = isCompare ? (items[0]?.scope ?? null) : (formScope ?? null);
  const corpus = describeScope(fieldScope, corpora.data?.items ?? [], subs.data?.items ?? []).corpus;
  const ranges = isCompare ? items.map((it) => describeScope(it?.scope ?? null, corpora.data?.items ?? [], subs.data?.items ?? []).corpus) : [corpus];
  const notReady = useNotReady(ranges, error, onErrorSeen);
  const queryError = queryErrorOf(error);
  const fields = useFields(method === "text_metrics" || method === "vocab_profile" || isCompare ? corpus?.id : undefined);
  const fieldOptions = (fields.data ?? []).filter((f) => !rowIndexField(f.field)).map((f) => ({ value: f.field, label: fieldLabel(f.field) }));
  const lists = useVocabLists(projectId);
  // A saved result can name a list the project no longer has. Its id never shows: the field shows the name the result
  // saved (else 已删除的词表), the menu offers only existing lists, and 计算 asks for one of them.
  const saved = draft.savedVocabList;
  const savedLabel = (id: unknown) =>
    saved && saved.id === id && saved.name ? vocabListLabel({ name: saved.name, language: saved.language ?? "", project_id: saved.builtin ? null : projectId }) : null;
  const listLabel = ({ label, value }: { label: React.ReactNode; value: unknown }) => label ?? savedLabel(value) ?? (lists.data ? "已删除的词表" : "");
  const listExists = {
    validator: (_: unknown, id?: string) =>
      // while the lists load there is nothing to check against; the server refuses a deleted list
      !id || !lists.data || lists.data.some((l) => l.id === id)
        ? Promise.resolve()
        : Promise.reject(new Error(saved && saved.id === id && saved.name ? `词表「${saved.name}」已删除，请另选词表` : "该词表已删除，请另选词表")),
  };
  const layers = useLayers(projectId);
  const sketch = method === "word_sketch" || method === "sketch_diff";
  const depLayers = (layers.data ?? []).filter((l) => l.kind === "dep" && l.status === "ready" && (!corpus || l.corpus_id === corpus.id));
  const chinese = !!corpus?.language?.startsWith("zh");
  const by = Form.useWatch("by", form) as string | undefined;
  const test = Form.useWatch("test", form) as string | undefined;
  const byNumeric = !!by && (fields.data ?? []).find((f) => f.field === by)?.type === "number";

  const syncFromForm = () => {
    draft.values = cloneFormValues(form.getFieldsValue(true) as Body);
  };

  useLayoutEffect(() => {
    const vals: Body = { ...p10Defaults(method), ...draft.values };
    // no project range: none on the card either (范围 is required); compare keeps its items' ranges
    if (!isCompare) vals.scope = scope ?? undefined;
    draft.values = cloneFormValues(vals);
    form.setFieldsValue(vals);
    const clearFields = Object.keys(vals).map((name) => ({ name, errors: [] as string[] }));
    if (clearFields.length) form.setFields(clearFields);
  }, [form, draft, draft.rev]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isCompare) {
      form.setFieldValue("scope", scope ?? undefined);
      syncFromForm();
    }
  }, [scope, isCompare, form, draft]); // eslint-disable-line react-hooks/exhaustive-deps

  // compare: start with two items on the shared range
  useEffect(() => {
    if (isCompare && !form.getFieldValue("items")) {
      const base = scope && ("subcorpus_id" in scope ? { subcorpus_id: scope.subcorpus_id } : "corpus_id" in scope ? { corpus_id: scope.corpus_id } : undefined);
      form.setFieldValue("items", [{ scope: base }, { scope: base }]);
      syncFromForm();
    }
  }, [isCompare]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!isCompare || !scope || draft.editedOnVisit) return;
    const cur = form.getFieldValue("items") as CompareDraft[] | undefined;
    if (cur?.length && cur.every((it) => !it?.scope)) {
      const base = "subcorpus_id" in scope ? { subcorpus_id: scope.subcorpus_id } : "corpus_id" in scope ? { corpus_id: scope.corpus_id } : undefined;
      form.setFieldValue("items", cur.map((it) => ({ ...it, scope: base })));
      syncFromForm();
    }
  }, [isCompare, scope]); // eslint-disable-line react-hooks/exhaustive-deps
  // vocab profile: default to a list in the corpus's language, else the first
  useEffect(() => {
    if (method !== "vocab_profile" || form.getFieldValue("list_id") || !lists.data?.length) return;
    const lang = corpus?.language?.slice(0, 2);
    const lid = (lists.data.find((l) => l.language === lang) ?? lists.data[0]).id;
    form.setFieldValue("list_id", lid);
    syncFromForm();
  }, [method, lists.data, corpus?.language]); // eslint-disable-line react-hooks/exhaustive-deps
  // The test must fit: 两组比较 needs exactly two items, Spearman a numeric field.
  useEffect(() => {
    if (!isCompare) return;
    const curItems = (form.getFieldValue("items") as unknown[] | undefined) ?? items;
    const curTest = (form.getFieldValue("test") as string | undefined) ?? test;
    const curBy = (form.getFieldValue("by") as string | undefined) ?? by;
    const badGroups = curTest === "groups" && curItems.length !== 2;
    const badSp = curTest === "spearman" && (!curBy || (!!fields.data && !byNumeric));
    if (badGroups || badSp) {
      form.setFieldValue("test", "none");
      syncFromForm();
    }
  }, [isCompare, test, items.length, by, byNumeric, fields.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = () => {
    const v = form.getFieldsValue(true) as Body;
    const effectiveRange = scope ?? v.scope;
    const body: Body = { project_id: projectId };
    const s = (x: unknown) => String(x ?? "").trim();
    if (method === "text_metrics") {
      const chosen = (v.metrics as string[] | undefined)?.length ? (v.metrics as string[]) : ALL_METRICS;
      // words and sentences are in every row (contracts/p10.md §一)
      Object.assign(body, { scope: effectiveRange, metrics: ["words", "sentences", ...chosen], group_by: v.group_by || undefined, sttr_window: v.sttr_window ?? 1000 });
    }
    if (method === "vocab_profile") Object.assign(body, { scope: effectiveRange, list_id: v.list_id, by: v.by ?? "corpus" });
    if (isCompare)
      Object.assign(body, {
        items: ((v.items as CompareDraft[]) ?? []).map((it, i, all) => ({ label: itemNames(all, searchRanges.nameOf)[i], search: requestSearch(it.search!, it.scope!, searchRanges, layers.data ?? []) })),
        by: v.by || null,
        test: v.test ?? "none",
      });
    if (sketch) {
      const lemmas = method === "word_sketch" ? { lemma: s(v.lemma) } : { lemma_a: s(v.lemma_a), lemma_b: s(v.lemma_b) };
      Object.assign(body, { scope: effectiveRange, ...lemmas, pos: v.pos || undefined, min_freq: v.min_freq ?? 2, top: v.top ?? 25 });
      if (v.dep) body.layers = { dep: v.dep };
    }
    onRun(body);
  };

  /** A value of an item set by the page, as the user's own edit. */
  const setItem = (i: number, field: "scope" | "search", value: unknown) => {
    form.setFieldValue(["items", i, field], value);
    draft.editedOnVisit = true;
    syncFromForm();
    if (queryError) onErrorSeen();
  };

  const required = (msg: string) => [{ required: true, whitespace: true, message: msg }];
  const baseValue = scope && ("subcorpus_id" in scope ? { subcorpus_id: scope.subcorpus_id } : "corpus_id" in scope ? { corpus_id: scope.corpus_id } : undefined);
  const scopeField = (
    <Form.Item name="scope" label="范围" rules={scopeRule()}>
      <ScopeSelect projectId={projectId} value={baseValue} onChange={onScope} />
    </Form.Item>
  );
  const groupField = (name: string, label: string) => (
    <Form.Item name={name} label={label}>
      <Select allowClear placeholder="不分组" style={{ width: 150 }} loading={fields.isFetching} options={fieldOptions} />
    </Form.Item>
  );

  return (
    <>
      <ParamsCard
        form={form}
        onSubmit={submit}
        running={running}
        blocked={!!notReady}
        blockedReason={notReady}
        fold={fold}
        help={<HelpButton projectId={projectId} topic={method} />}
        onValuesChange={(changed) => {
          if (Object.keys(changed).some((k) => k !== "scope")) draft.editedOnVisit = true;
          if (queryError) onErrorSeen();
          syncFromForm();
        }}
      >
        {!isCompare && scopeField}
        {method === "text_metrics" && (
          <>
            <Form.Item name="metrics" label="指标" initialValue={ALL_METRICS} rules={[{ required: true, message: "至少选一个指标" }]}>
              <Select mode="multiple" options={TEXT_METRICS.map((m) => ({ value: m.key, label: m.label }))} style={{ minWidth: 220, maxWidth: 420 }} maxTagCount="responsive" />
            </Form.Item>
            {groupField("group_by", "按元数据分组")}
            <Form.Item name="sttr_window" label="STTR 窗口（词）" initialValue={1000}>
              <InputNumber min={100} max={100000} step={100} className="mono" style={{ width: 112 }} />
            </Form.Item>
          </>
        )}
        {method === "vocab_profile" && (
          <>
            <Form.Item name="list_id" label="词表" className="wide" rules={[{ required: true, message: "请选择词表" }, listExists]}>
              <Select style={{ width: 220 }} loading={lists.isFetching} options={(lists.data ?? []).map((l) => ({ value: l.id, label: vocabListLabel(l) }))} labelRender={listLabel} />
            </Form.Item>
            <Form.Item label=" ">
              {/* full height: it sits in a row of 36 px form fields */}
              <button className="btn" type="button" onClick={() => setVocabOpen(true)}>
                <Icon name="layers" size={14} />
                管理词表
              </button>
            </Form.Item>
            <Form.Item name="by" label="按" initialValue="corpus">
              <Select
                style={{ width: 150 }}
                loading={fields.isFetching}
                options={[
                  { value: "corpus", label: "整体" },
                  { value: "document", label: "每篇" },
                  ...(fieldOptions.length ? [{ label: "元数据字段", options: fieldOptions }] : []),
                ]}
              />
            </Form.Item>
          </>
        )}
        {isCompare && (
          <>
            <Form.List name="items">
              {(rows, { add, remove }) => (
                <>
                <div className="cmp-items">
                  {rows.map((row, i) => (
                    <div className="cmp-item" key={row.key}>
                      <Form.Item name={[row.name, "label"]} label={i === 0 ? "标签" : undefined}>
                        <Input style={{ width: 110 }} maxLength={40} placeholder={names[i] || "同查询式"} aria-label={`第 ${i + 1} 项标签`} />
                      </Form.Item>
                      <Form.Item name={[row.name, "scope"]} label={i === 0 ? "范围" : undefined} rules={scopeRule()}>
                        <ScopeSelect projectId={projectId} value={items[i]?.scope} onChange={() => {}} width={200} />
                      </Form.Item>
                      <Form.Item
                        name={[row.name, "search"]}
                        label={i === 0 ? "查询式" : undefined}
                        rules={[queryRule]}
                        {...queryHelp(queryError?.field === `items.${i}.search` ? queryError : null, (query) => setItem(i, "search", { ...items[i]?.search, query }))}
                      >
                        <SearchInput
                          projectId={projectId}
                          range={items[i]?.scope}
                          onRange={(sc) => setItem(i, "scope", sc)}
                          placeholder={queryExample(corpus)}
                          aria-label={`第 ${i + 1} 项查询式`}
                        />
                      </Form.Item>
                      {/* two items at least: × shows from the third */}
                      {rows.length > 2 && (
                        <button
                          className="btn ghost icon"
                          type="button"
                          aria-label={`删除第 ${i + 1} 项`}
                          onClick={() => {
                            remove(row.name);
                            draft.editedOnVisit = true;
                            syncFromForm();
                          }}
                        >
                          <Icon name="x" size={14} />
                        </button>
                      )}
                      <SearchTags projectId={projectId} value={items[i]?.search} onChange={(v) => setItem(i, "search", v)} range={items[i]?.scope} caseTag />
                    </div>
                  ))}
                </div>
                {/* 添加一项 starts the row of 按字段 / 检验 / 计算 */}
                <div className="cmp-add">
                  <button
                    className="btn"
                    type="button"
                    disabled={rows.length >= MAX_ITEMS}
                    onClick={() => {
                      add({ scope: items[rows.length - 1]?.scope ?? baseValue });
                      draft.editedOnVisit = true;
                      syncFromForm();
                    }}
                  >
                    <Icon name="plus" size={14} />
                    添加一项
                  </button>
                </div>
                </>
              )}
            </Form.List>
            {groupField("by", "按字段")}
            <Form.Item name="test" label="检验" initialValue="none" className="wide">
              <Select
                style={{ width: 200 }}
                options={TESTS.map((t) => {
                  const off = t.value === "groups" && items.length !== 2 ? "恰好两项时可用" : t.value === "spearman" && !byNumeric ? "先在「按字段」选一个数值字段" : undefined;
                  return { ...t, disabled: !!off, title: off ?? "" };
                })}
              />
            </Form.Item>
          </>
        )}
        {method === "word_sketch" && (
          <Form.Item name="lemma" label="词元" rules={required("请输入词元")}>
            <Input className="mono" style={{ width: 150 }} placeholder="make" maxLength={200} />
          </Form.Item>
        )}
        {method === "sketch_diff" && (
          <>
            <Form.Item name="lemma_a" label="词元 A" rules={required("请输入词元 A")}>
              <Input className="mono" style={{ width: 130 }} placeholder="big" maxLength={200} />
            </Form.Item>
            <Form.Item
              name="lemma_b"
              label="词元 B"
              rules={[
                ...required("请输入词元 B"),
                { validator: (_, v) => (v && String(v).trim() === String(form.getFieldValue("lemma_a") ?? "").trim() ? Promise.reject(new Error("与词元 A 相同")) : Promise.resolve()) },
              ]}
            >
              <Input className="mono" style={{ width: 130 }} placeholder="large" maxLength={200} />
            </Form.Item>
          </>
        )}
        {sketch && (
          <>
            <Form.Item name="pos" label="词性">
              <Select allowClear placeholder="全部" options={POS_OPTIONS} style={{ width: 136 }} />
            </Form.Item>
            {chinese && (
              <Form.Item name="dep" label="依存层" className="wide">
                <Select allowClear style={{ width: 180 }} placeholder="最新依存预标层" options={depLayers.map((l) => ({ value: l.id, label: l.name }))} />
              </Form.Item>
            )}
            <Form.Item name="min_freq" label="最低频次" initialValue={2}>
              <InputNumber min={1} className="mono" style={{ width: 96 }} />
            </Form.Item>
            <Form.Item name="top" label="显示" initialValue={25}>
              <Select options={SKETCH_TOP} style={{ width: 104 }} />
            </Form.Item>
          </>
        )}
      </ParamsCard>
      <IndexNotice corpora={ranges} projectId={projectId} project={project.data} />
      <IndexPendingNote corpus={corpus && corpusUsable(corpus) ? corpus : null} />
      {method === "vocab_profile" && <VocabListsDialog open={vocabOpen} onClose={() => setVocabOpen(false)} projectId={projectId} editable={canEdit(project.data)} />}
    </>
  );
}
