import { useQueryClient } from "@tanstack/react-query";
import { Input, Popover } from "antd";
import { useEffect, useRef, useState } from "react";
import { api, errorText, type Corpus, type Layer, type ParseResult, type Scope, type SearchDefinition, type SearchScope, type StatSearch } from "../../api";
import { QueryChip } from "../../components/common";
import { Icon } from "../../components/Icon";
import { describeScope, useCorpora, useMe, useSavedQueries, useSubcorpora } from "../../lib/data";
import { fmt } from "../../lib/format";
import { defaultLayer, useLayers } from "../annotate/data";
import { baseOf, type Condition, conditionsOf, useConditionText, useDocumentTitles, withoutCondition } from "../search/definition";
import { loadHistory } from "../search/history";
import { kindsRead, sameSearch } from "../search/links";

/** A search as a card holds it. Its range is the card's: it has none of its own until there is one to count on. */
export type SearchDraft = Omit<SearchDefinition, "scope"> & { scope?: SearchScope };

interface Ranges {
  corpusOf: (s: SearchScope) => Corpus | null;
  nameOf: (s: SearchScope) => string;
  loaded: boolean;
}

/** The corpora behind the ranges of the project. */
export function useRanges(projectId: string): Ranges {
  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const all = corpora.data?.items ?? [];
  const named = subs.data?.items ?? [];
  return {
    corpusOf: (s) => describeScope(s, all, named).corpus,
    nameOf: (s) => describeScope(baseOf(s), all, named).name,
    loaded: !corpora.isPending && !subs.isPending,
  };
}

/**
 * A search on the range of its card. What belongs to another corpus is left out (annotation layers, the temporary
 * filter, one document, a part of the documents), so are a filter where the range is a subcorpus and a translation
 * condition where the corpus is not parallel. `dropped`: their names; `moved`: the corpus is another one.
 */
export function onRange(d: SearchDraft, range: Scope, { corpusOf, loaded }: Ranges): { definition: SearchDefinition; dropped: string[]; moved: boolean } {
  const { scope, layers, aligned, ...rest } = d;
  const to = corpusOf(range);
  const moved = !!scope && loaded && corpusOf(scope)?.id !== to?.id;
  const filter = scope && "filter" in scope ? scope.filter : undefined;
  const keepFilter = !moved && "corpus_id" in range;
  const keepAligned = !to || to.parallel;
  const definition: SearchDefinition = {
    ...rest,
    scope: {
      ...baseOf(range),
      ...(filter && keepFilter ? { filter } : {}),
      ...(scope?.document_id && !moved ? { document_id: scope.document_id } : {}),
      ...(scope?.position && !moved ? { position: scope.position } : {}),
    },
    ...(aligned && keepAligned ? { aligned } : {}),
    ...(layers && !moved ? { layers } : {}),
  };
  const dropped = [
    layers && moved && "标注层",
    filter && !keepFilter && "临时筛选",
    moved && scope.document_id && "单篇文档",
    moved && scope.position && "文档位置",
    aligned && !keepAligned && "译文",
  ].filter((x) => typeof x === "string");
  return { definition, dropped, moved };
}

/** The search of a card as its request takes it. Labels are counted on the latest layer where the search names none, as
 * on the search page. */
export function requestSearch(d: SearchDraft, range: Scope, ranges: Ranges, layers: Layer[]): StatSearch {
  const { definition } = onRange({ ...d, query: d.query.trim() }, range, ranges);
  const span = definition.layers?.span ? null : defaultLayer(layers, ranges.corpusOf(range)?.id, "span");
  if (span && kindsRead(definition.query).includes("span")) definition.layers = { ...definition.layers, span: span.id };
  return { definition };
}

/** 最近检索 ▾ in the query box: the latest searches and the saved queries, each with its conditions and range. */
function Recent({ projectId, corpusId, onPick }: { projectId: string; /** only searches of this corpus */ corpusId?: string; onPick: (d: SearchDefinition) => void }) {
  const me = useMe().data;
  const saved = useSavedQueries(projectId);
  const { corpusOf, nameOf } = useRanges(projectId);
  const own = (d: SearchDefinition) => !corpusId || corpusOf(d.scope)?.id === corpusId;
  const groups = [
    { title: "最近检索", items: loadHistory(me, projectId).filter((h) => own(h.definition)).slice(0, 10).map((h) => ({ definition: h.definition, hits: h.hits, name: undefined })) },
    { title: "保存的检索", items: (saved.data?.items ?? []).filter((s) => own(s.definition)).map((s) => ({ definition: s.definition, hits: null, name: s.name })) },
  ].filter((g) => g.items.length > 0);
  const text = useConditionText(projectId, groups.flatMap((g) => g.items.map((i) => i.definition)));
  if (saved.isPending && !groups.length) return <div className="recent-none">加载中…</div>;
  return (
    <div className="recent">
      {groups.map((g) => (
        <section key={g.title} aria-label={g.title}>
          <div className="recent-h">{g.title}</div>
          {g.items.map((i, k) => (
            <button key={k} type="button" className="recent-item" onClick={() => onPick(i.definition)}>
              {i.name && <span className="name">{i.name}</span>}
              <QueryChip q={i.definition.query} />
              <span className="num">{i.hits != null ? `${fmt(i.hits)} 次` : ""}</span>
              <span className="meta">{[text(i.definition), nameOf(i.definition.scope)].filter(Boolean).join(" · ")}</span>
            </button>
          ))}
        </section>
      ))}
      {saved.error ? <div className="recent-none">{errorText(saved.error)}</div> : !groups.length && <div className="recent-none">还没有检索</div>}
    </div>
  );
}

/** The query of a search a statistic counts, with 最近检索 ▾ at its end. Form.Item hands it value and onChange. */
export function SearchInput({
  projectId,
  value,
  onChange,
  range,
  onRange: setRange,
  ...input
}: {
  projectId: string;
  value?: SearchDraft;
  onChange?: (v: SearchDraft) => void;
  /** The range of the card. */
  range: Scope | null | undefined;
  /** Takes the range of a search picked from 最近检索. Left out, only those of the card's corpus are listed, and the range
   * stays. */
  onRange?: (s: Scope) => void;
  id?: string;
  placeholder?: string;
  title?: string;
  "aria-label"?: string;
  onPaste?: React.ClipboardEventHandler<HTMLInputElement>;
}) {
  const { corpusOf } = useRanges(projectId);
  const [open, setOpen] = useState(false);
  const pick = (d: SearchDefinition) => {
    setOpen(false);
    setRange?.(baseOf(d.scope));
    onChange?.(setRange ? d : { ...d, scope: { ...(range ?? baseOf(d.scope)), ...(d.scope.position ? { position: d.scope.position } : {}) } });
  };
  return (
    <Input
      {...input}
      className="mono"
      value={value?.query ?? ""}
      onChange={(e) => onChange?.({ ...value, query: e.target.value })}
      autoComplete="off"
      spellCheck={false}
      suffix={
        <Popover
          open={open}
          onOpenChange={setOpen}
          trigger="click"
          placement="bottomRight"
          arrow={false}
          destroyOnHidden
          content={<Recent projectId={projectId} corpusId={setRange || !range ? undefined : corpusOf(range)?.id} onPick={pick} />}
        >
          <button type="button" className="field-btn" aria-label="最近检索" title="最近检索" aria-expanded={open}>
            <Icon name="history" size={14} />
          </button>
        </Popover>
      }
    />
  );
}

/**
 * The conditions of a search on its card, each with × to take it off. They follow the range of the card: those that do
 * not fit it are dropped, and said so once.
 */
export function SearchTags({
  projectId,
  value,
  onChange,
  range,
  opened,
  caseTag,
  warn,
}: {
  projectId: string;
  value: SearchDraft | undefined;
  onChange: (v: SearchDraft) => void;
  range: Scope | null | undefined;
  /** The search came with an opened result, and the range has not been changed since. */
  opened?: boolean;
  /** The card has no 区分大小写 of its own. */
  caseTag?: boolean;
  /** The condition this statistic cannot count. */
  warn?: Condition["key"];
}) {
  const qc = useQueryClient();
  const ranges = useRanges(projectId);
  const [note, setNote] = useState<string | null>(null);
  // 不跨句、不跨标点 counts as a condition only where it differs from the default of the query
  const [crossSet, setCrossSet] = useState(false);
  const placed = useRef<SearchDraft | null>(null);
  const layers = useLayers(value?.layers ? projectId : undefined).data;
  const documents = useDocumentTitles(projectId, [value?.scope]);

  const rangeKey = JSON.stringify(range);
  useEffect(() => {
    if (!value || !ranges.loaded) return;
    if (placed.current && !sameSearch(placed.current, value)) setNote(null);
    const place = (d: SearchDraft) => {
      if (!range) return;
      const { definition, dropped, moved } = onRange(d, range, ranges);
      if (dropped.length) setNote(opened ? `原结果的${dropped.join("、")}条件没有带入` : `${moved ? "已换语料" : "已换范围"}，去掉了${dropped.join("、")}条件`);
      placed.current = definition;
      if (!sameSearch(definition, value)) onChange(definition);
    };
    const { no_cross, ...rest } = value;
    if (no_cross == null) {
      setCrossSet(false);
      place(value);
      return;
    }
    let live = true;
    const body = { query: value.query.trim(), match: value.match ?? "word", scope: value.scope, aligned: value.aligned };
    void qc
      .fetchQuery({ queryKey: ["parse", "default", body], queryFn: () => api.post<ParseResult>("/search/parse", body), staleTime: Infinity, meta: { background: true } })
      .then(
        (r) => r.no_cross_default,
        () => null,
      )
      .then((own) => {
        if (!live) return;
        setCrossSet(own !== no_cross);
        place(own === no_cross ? rest : value);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(value), rangeKey, ranges.loaded]);

  const tags = value
    ? conditionsOf({ ...value, scope: value.scope ?? ({} as SearchScope) }, { layers, documents, crossDefault: crossSet ? !value.no_cross : null }).filter((c) => caseTag || c.key !== "case")
    : [];
  if (!tags.length && !note) return null;
  return (
    <div className="cond-row">
      {tags.map((c) => (
        <span key={c.key} className={`filter-chip ${warn === c.key ? "warn" : ""}`}>
          {c.text}
          <button type="button" aria-label={`去掉 ${c.text}`} onClick={() => onChange(withoutCondition(value!, c.key))}>
            <Icon name="x" size={14} />
          </button>
        </span>
      ))}
      {note && (
        <span className="cond-note" role="status">
          {note}
        </span>
      )}
    </div>
  );
}
