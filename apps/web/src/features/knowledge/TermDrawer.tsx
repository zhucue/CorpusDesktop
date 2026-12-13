import { useMutation } from "@tanstack/react-query";
import { App, Checkbox, Drawer } from "antd";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { api, ApiError, errorText, type Excerpt, type Term, type TermExample } from "../../api";
import { ErrorAlert, Skeleton } from "../../components/common";
import { useAllExcerpts } from "../../components/global/excerpts";
import { Icon } from "../../components/Icon";
import { useCorpora, useSubcorpora } from "../../lib/data";
import { fmt } from "../../lib/format";
import { languageText } from "../corpora/CorpusMeta";
import { DemoGuard } from "../demo/demo";
import { searchHref } from "../search/links";
import { placeOf, setExampleTerm } from "./data";

const MAX_EXAMPLES = 50;
const FULL = `每个术语最多 ${MAX_EXAMPLES} 条例句`;
const SOURCES: Record<Term["source"], string> = { manual: "手工", corpus: "语料", literature: "文献", model: "模型" };

type ExampleItem = Extract<Excerpt, { kind: "example" }>;
const exampleOf = ({ ref, content, source }: ExampleItem): TermExample => ({
  hit_id: ref.hit_id,
  document_id: ref.document_id,
  start_cp: ref.start_cp,
  end_cp: ref.end_cp,
  text: content.sentence,
  source,
});

/** 从摘录选: the examples of the project's 摘录, several at a time. */
function PickExamples({ term, onChange, onClose }: { term: Term; onChange: (t: Term) => void; onClose: () => void }) {
  const { message } = App.useApp();
  const excerpts = useAllExcerpts(term.project_id, true);
  const items = (excerpts.data ?? []).filter((x): x is ExampleItem => x.kind === "example");
  const [picked, setPicked] = useState<string[]>([]);
  const there = new Set(term.examples.map(placeOf));
  const full = picked.length >= MAX_EXAMPLES - term.examples.length;
  const add = useMutation({
    mutationFn: async (chosen: ExampleItem[]) => {
      // one after the other: those before one that is refused are in
      for (const x of chosen) {
        onChange(await api.post<Term>(`/kb/terms/${term.id}/examples`, exampleOf(x)));
        setPicked((ids) => ids.filter((id) => id !== x.id));
      }
    },
    onSuccess: (_, chosen) => {
      message.success(`已加入 ${fmt(chosen.length)} 条例句`);
      onClose();
    },
    onError: (e) => void message.error(errorText(e)),
  });
  return (
    <div className="term-pick" role="group" aria-label="摘录里的例句">
      {excerpts.error ? (
        <ErrorAlert error={excerpts.error} />
      ) : !excerpts.data ? (
        <Skeleton rows={3} />
      ) : !items.length ? (
        <p className="sm">摘录里还没有例句</p>
      ) : (
        <div className="term-pick-list">
          {items.map((x) => {
            const added = there.has(placeOf(exampleOf(x)));
            const on = added || picked.includes(x.id);
            return (
              <Checkbox key={x.id} checked={on} disabled={added || add.isPending || (!on && full)} onChange={() => setPicked(on ? picked.filter((id) => id !== x.id) : [...picked, x.id])}>
                {x.content.sentence}
                <span className="term-from">{x.source}</span>
              </Checkbox>
            );
          })}
        </div>
      )}
      <div className="row">
        {full && !add.isPending && <span className="sm">{FULL}</span>}
        <div className="grow" />
        <button type="button" className="btn s" onClick={onClose}>
          取消
        </button>
        {items.length > 0 && (
          <button type="button" className="btn s p" disabled={!picked.length || add.isPending} onClick={() => add.mutate(items.filter((x) => picked.includes(x.id)))}>
            {picked.length ? `加入 ${fmt(picked.length)} 条` : "加入"}
          </button>
        )}
      </div>
    </div>
  );
}

/** The corpus or sub-corpus the examples of an extracted term are from: their source starts with its name, 报刊《社论》. */
function useSource(term: Term | null) {
  const corpora = useCorpora(term?.project_id ?? "").data?.items ?? [];
  const subs = useSubcorpora(term?.project_id ?? "").data?.items ?? [];
  const from = (name: string) => term?.examples.some((x) => x.source?.startsWith(`${name}《`));
  const sub = subs.find((s) => from(s.name));
  const corpus = corpora.find((c) => from(c.name));
  return sub ? { subcorpus_id: sub.id } : corpus && { corpus_id: corpus.id };
}

/** A term with its examples (contracts/p19.md §2.5): the term itself is edited in the table. */
export function TermDrawer({
  term,
  open = !!term,
  error,
  editable,
  onClose,
  onChange,
}: {
  term: Term | null;
  open?: boolean;
  /** Why the term could not be read. */
  error?: unknown;
  editable: boolean;
  onClose: () => void;
  onChange: (t: Term) => void;
}) {
  const { message } = App.useApp();
  const [pickFor, setPickFor] = useState<string | null>(null);
  const source = useSource(term);
  // a button that goes away takes the focus out of the drawer, and Esc would no longer close it
  const card = useRef<HTMLElement>(null);
  const stay = () => card.current?.focus({ preventScroll: true });
  const remove = useMutation({
    mutationFn: ({ t, at }: { t: Term; at: number }) => api.patch<Term>(`/kb/terms/${t.id}`, { examples: t.examples.filter((_, i) => i !== at), base: { examples: t.examples } }),
    onSuccess: onChange,
    onError: (e) => {
      message.error(errorText(e));
      const current = e instanceof ApiError && e.code === "EDIT_CONFLICT" ? (e.details?.current as Term | undefined) : undefined;
      if (current) onChange(current);
    },
  });
  if (!term)
    return (
      <Drawer open={open} onClose={onClose} width={560} destroyOnHidden>
        {error ? <ErrorAlert error={error} /> : <Skeleton rows={5} />}
      </Drawer>
    );

  const full = term.examples.length >= MAX_EXAMPLES;
  const picking = pickFor === term.id && editable && !full;
  return (
    <Drawer open={open} onClose={onClose} width={560} destroyOnHidden title={term.term}>
      <article className="col gap-20 term-card" data-testid="term-card" ref={card} tabIndex={-1}>
        <dl className="term-facts">
          <dt>译名</dt>
          <dd>
            {term.translations.length
              ? term.translations.map((t, i) => (
                  <div key={i}>
                    {t.text} <span className="muted">{languageText(t.language)}</span>
                  </div>
                ))
              : "—"}
          </dd>
          <dt>定义</dt>
          <dd className="term-def">{term.definition || "—"}</dd>
          <dt>来源</dt>
          <dd>{SOURCES[term.source] ?? term.source}</dd>
        </dl>
        <section className="col gap-12" aria-label="例句">
          <div className="row">
            <h3 className="grow">
              例句 <span className="num muted">{fmt(term.examples.length)}</span>
            </h3>
            {editable && full && <span className="sm">{FULL}</span>}
            {editable && !full && (
              <>
                <DemoGuard action="terms">
                  <button type="button" className="btn s" aria-expanded={picking} onClick={() => setPickFor(picking ? null : term.id)}>
                    从摘录选
                  </button>
                </DemoGuard>
                <DemoGuard action="terms">
                  <Link className="btn s" to={searchHref(term.project_id, { query: term.term, ...(source && { scope: source }) })} onClick={() => setExampleTerm({ projectId: term.project_id, id: term.id, term: term.term })}>
                    去检索里选
                  </Link>
                </DemoGuard>
              </>
            )}
          </div>
          {picking && (
            <PickExamples
              term={term}
              onChange={onChange}
              onClose={() => {
                setPickFor(null);
                stay();
              }}
            />
          )}
          {term.examples.map((x, i) => (
            <div className="ex term-ex" key={`${placeOf(x)} ${i}`}>
              <div className="grow">
                {x.text}
                {x.source && <span className="term-from">{x.source}</span>}
              </div>
              {editable && (
                <DemoGuard action="terms">
                  <button type="button" className="btn ghost icon xs" aria-label={`移除例句 ${i + 1}`} title="移除例句" disabled={remove.isPending} onClick={() => {
                      stay();
                      remove.mutate({ t: term, at: i });
                    }}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </DemoGuard>
              )}
            </div>
          ))}
        </section>
      </article>
    </Drawer>
  );
}
