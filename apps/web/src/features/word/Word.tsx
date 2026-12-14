import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import type { Scope, SearchOrder, StatResult, StatRow } from "../../api";
import { ClipText, Empty, Tip } from "../../components/common";
import { IndexNotice } from "../../components/common/IndexNotice";
import { Icon } from "../../components/Icon";
import { PageHeader } from "../../components/shell/AppShell";
import { hitPlace, routes } from "../../components/shell/routes";
import { useShell } from "../../components/shell/shell";
import { corpusBlock } from "../../lib/corpusReady";
import { describeScope, sameScope, useCorpora, useProject, useProjectId, useSubcorpora } from "../../lib/data";
import { fmt, fmtTime, shortAge } from "../../lib/format";
import { rangeWords } from "../corpora/CorpusMeta";
import { useIsDemo } from "../demo/demo";
import { orderOf } from "../search/chain";
import { baseOf } from "../search/definition";
import { readSearch, searchTo, useOpenSearch } from "../search/links";
import { keepView, keptView } from "../stats/kept";
import { distributionBy, emptyList, noCollocates, thresholdShortLabel } from "../stats/measures";
import { type Scrolled, usePageScroll } from "../stats/ScrollBox";
import "../stats/stats.css";
import { ToolTabs } from "../stats/ToolTabs";
import { Card, Documents, Examples, Failed, Figures, LoginToCompute, OtherSearches, ToolBody, TopRows } from "./cards";
import { type ToolState, useWord, type WordTool, type WordView } from "./useWord";
import { isOneWord, ONE_WORD } from "./oneWord";
import "./word.css";

const NOWHERE: Scrolled = {};

/** 一词概览 (contracts/p21.md 2.1–2.4): one word on the range chosen, its frequency, distribution, collocates, n-grams and
 * examples on one page. The address names the word and the range; without them the page is as it was left. */
export default function Word() {
  const projectId = useProjectId();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { pathname, search: address } = useLocation();
  const [params] = useSearchParams();
  const { scope: range, setScope, scopeInfo, setAssistantContext } = useShell();
  const project = useProject();
  const isDemo = useIsDemo();
  const openSearch = useOpenSearch(projectId);

  const [view, setView] = useState(() => keptView<WordView>(qc, projectId, "word") ?? null);
  useEffect(() => {
    if (view) keepView(qc, projectId, "word", view);
  }, [qc, projectId, view]);
  usePageScroll(view?.scrolled ?? NOWHERE);
  const [text, setText] = useState(view?.word ?? "");

  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const listed = !!corpora.data && !!subs.data;
  const on = describeScope(view?.scope, corpora.data?.items ?? [], subs.data?.items ?? []);
  const retry = (tool: WordTool) => (changed ? restart() : setView((v) => v && { ...v, tries: { ...v.tries, [tool]: (v.tries[tool] ?? 0) + 1 } }));
  const { page, counts, none, error, examples, distribution, collocations, ngrams, cancelRest } = useWord(projectId, view, listed && !corpusBlock(on.corpus), retry);

  /** Computes a word anew; what another word or range has not finished is cancelled. */
  const start = (word: string, scope: Scope, order = view?.order ?? orderOf()) => {
    if (view && !(view.word === word && sameScope(view.scope, scope))) cancelRest();
    setView({ word, scope, run: Date.now(), tries: {}, order, scrolled: {} });
    setText(word);
  };
  const goTo = (word: string, scope: Scope, replace: boolean) => {
    const to = routes.word(projectId, word, scope);
    if (to !== pathname + address) navigate(to, { replace });
  };

  // a link, the quick search bar, or back to a word before: the address says what to compute
  const asked = params.toString();
  useEffect(() => {
    const { query, scope = range } = readSearch(params).definition;
    if (!query) {
      if (view) goTo(view.word, view.scope, true);
      return;
    }
    if (!isOneWord(query)) return setText(query);
    if (!scope) return; // chosen once the corpora are read
    const base = baseOf(scope);
    if (!(view?.word === query && sameScope(view.scope, base))) {
      start(query, base);
      // a link brings its range with it, as one to 检索 does
      if (!sameScope(range, base)) setScope(base);
    }
    goTo(query, base, true);
  }, [asked, !range]); // eslint-disable-line react-hooks/exhaustive-deps

  const typed = text.trim();
  const wrong = !!typed && !isOneWord(typed);
  const off = !range ? "请先选择语料" : !typed ? "请输入一个词" : wrong ? ONE_WORD : corpusBlock(scopeInfo.corpus)?.text;

  const name = [on.corpus?.name, on.subcorpus?.name].filter(Boolean).join(" · ");
  useEffect(() => {
    setAssistantContext(view && name ? { label: name, scope: view.scope, word: view.word } : null);
    return () => setAssistantContext(null);
  }, [view?.word, JSON.stringify(view?.scope), name]); // eslint-disable-line react-hooks/exhaustive-deps

  const about = `${view?.word} · 整词 · ${name}`;
  const totals = distribution.stat?.totals;
  // after that nothing of the page is asked for alone: it would be of another version than the rest
  const changed = !!page && !!on.corpus && String(page.index_version) !== String(on.corpus.index_version);
  const restart = (order?: SearchOrder) => view && start(view.word, view.scope, order);

  /** Without a search, or without a hit, no card has anything to show. */
  const nothing = error ? (
    <Failed error={error}>
      <button className="btn xs" type="button" onClick={() => restart()}>
        重试
      </button>
    </Failed>
  ) : none ? (
    <Empty icon="searchx" text={`当前范围中没有 ${view?.word}`} />
  ) : null;
  /** The parameters of a result; null while it is computed. */
  const paramsOf = (tool: ToolState, text: (p: StatResult["params"]) => string) =>
    tool.stat ? text(tool.stat.params) : nothing || isDemo || tool.error || tool.failed ? undefined : null;
  const toolLink = (stat: { id: string } | undefined, tool: string) => (stat && !nothing ? { to: routes.stat(projectId, stat.id), text: `在${tool}中打开` } : undefined);

  const cp = collocations.stat?.params;
  const collocate = ({ values: v }: StatRow) => `${about} · 左 ${cp?.window_left} 右 ${cp?.window_right} 含 ${v.collocate} · 共现 ${fmt(Number(v.freq))}，命中 ${fmt(collocations.stat?.totals.node_hits)}，总词数 ${fmt(collocations.stat?.totals.tokens)}`;
  const ngram = ({ values: v }: StatRow, key: string) =>
    `${v.ngram} · 整词 · ${name} · ${key === "freq" ? `频次 ${fmt(Number(v.freq))} / n-gram 总数 ${fmt(ngrams.stat?.totals.ngram_tokens)}` : `文档数 ${fmt(Number(v.range))} / 全部文档 ${fmt(ngrams.stat?.totals.docs)}`}`;

  return (
    <>
      <PageHeader title="检索与统计" scope busy={distribution.running || collocations.running || ngrams.running} />
      <ToolTabs projectId={projectId} tool="word" />
      <div className="content work wd">
        <section className="card" aria-label="一词概览">
          <form
            className="wd-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (off || !range) return;
              start(typed, range);
              goTo(typed, range, false);
            }}
          >
            <div className="wd-q">
              <input
                className="input"
                value={text}
                aria-label="词"
                aria-invalid={wrong}
                placeholder="输入一个词"
                autoComplete="off"
                spellCheck={false}
                data-slash
                autoFocus={!view && !asked}
                onChange={(e) => setText(e.target.value)}
              />
              {wrong && (
                <p className="field-err" role="alert">
                  {ONE_WORD}
                </p>
              )}
            </div>
            <Tip title={off}>
              <span className="tip-host">
                <button className="btn p" type="submit" disabled={!!off}>
                  <Icon name="play" size={14} />
                  计算
                </button>
              </span>
            </Tip>
          </form>
          {view && listed && (
            <div className="wd-basis">
              <ClipText>
                {["整词", "不区分大小写", name].filter(Boolean).join(" · ")}
                {on.corpus && (
                  <>
                    {" · "}
                    <b className="num">{fmt(totals?.tokens ?? (on.subcorpus ?? on.corpus).stats.tokens)}</b> {rangeWords(on.corpus, view.scope)}
                  </>
                )}
                {on.corpus?.meta?.indexed_at && !changed && (
                  <span title={`索引更新于 ${fmtTime(on.corpus.meta.indexed_at)}`}> · 索引更新 {shortAge(on.corpus.meta.indexed_at)}</span>
                )}
              </ClipText>
              {changed && (
                <>
                  <span className="basis-warn">语料已更新</span>
                  <button className="btn xs ghost" type="button" onClick={() => restart()}>
                    重算
                  </button>
                </>
              )}
              {!on.corpus ? (
                <span className="basis-warn">{"subcorpus_id" in view.scope ? "原子库已删除" : "原语料已删除"}</span>
              ) : (
                !sameScope(view.scope, range) && (
                  <>
                    <span className="basis-warn">{scopeInfo.corpus ? `与当前范围「${scopeInfo.name}」不同` : "未选当前范围"}</span>
                    <button className="btn xs ghost" type="button" onClick={() => setScope(view.scope)}>
                      按此范围继续
                    </button>
                  </>
                )
              )}
            </div>
          )}
        </section>
        <IndexNotice corpora={[scopeInfo.corpus, on.corpus]} projectId={projectId} project={project.data} />
        {view && listed && !corpusBlock(on.corpus) && (
          <div className="wd-cards">
            <Card
              name="freq"
              title="频次与分布"
              params={paramsOf(distribution, (p) => `${distributionBy(p.by)} · 按离散度排序`)}
              open={toolLink(distribution.stat, "分布")}
            >
              {nothing ?? (
                <>
                  <Figures definition={page?.definition} counts={counts} stat={distribution.stat} demo={isDemo} about={about} onHits={openSearch} />
                  {isDemo ? (
                    <LoginToCompute />
                  ) : (
                    <ToolBody tool={distribution} rows={5} onRetry={() => retry("distribution")}>
                      {(stat) => <Documents stat={stat} projectId={projectId} about={about} />}
                    </ToolBody>
                  )}
                </>
              )}
            </Card>
            <Card
              name="coll"
              title="搭配"
              params={paramsOf(collocations, (p) => `左 ${p.window_left} 右 ${p.window_right} · 按 LL 排序 · ${thresholdShortLabel(p.threshold).replace(" + Bonferroni", "（Bonferroni）")}`)}
              open={toolLink(collocations.stat, "搭配")}
            >
              {nothing ??
                (isDemo ? (
                  <LoginToCompute />
                ) : (
                  <ToolBody tool={collocations} rows={10} onRetry={() => retry("collocations")}>
                    {(stat) =>
                      stat.rows.length ? (
                        <TopRows stat={stat} projectId={projectId} keys={["collocate", "freq", "likelihood", "effect"]} tip={collocate} />
                      ) : (
                        <Empty icon="barchart" text={noCollocates(stat)} />
                      )
                    }
                  </ToolBody>
                ))}
            </Card>
            <Card name="ngram" title="n-gram" params={paramsOf(ngrams, (p) => `${p.n} 词 · 含 ${p.contains}`)} open={toolLink(ngrams.stat, " n-gram ")}>
              {nothing ??
                (isDemo ? (
                  <LoginToCompute />
                ) : (
                  <ToolBody tool={ngrams} rows={10} onRetry={() => retry("ngrams")}>
                    {(stat) =>
                      stat.rows.length ? <TopRows stat={stat} projectId={projectId} keys={["ngram", "freq", "range"]} tip={ngram} /> : <Empty icon="barchart" text={emptyList(stat)} />
                    }
                  </ToolBody>
                ))}
            </Card>
            <Card
              name="ex"
              title="例句"
              params={!nothing && examples.page ? `前 ${examples.page.items.length} 条` : undefined}
              open={page && { ...searchTo(projectId, page.definition, view.order), text: "在检索中打开" }}
            >
              {nothing ? (
                <>
                  {nothing}
                  {none && page && counts && <OtherSearches page={page} counts={counts} onOpen={openSearch} />}
                </>
              ) : (
                <Examples word={view.word} examples={examples} to={on.corpus ? (h) => routes.document(projectId, on.corpus!.id, h.document_id, hitPlace(h)) : undefined} parallel={!!on.corpus?.parallel} order={view.order} onOrder={(order) => (changed ? restart(order) : setView({ ...view, order }))} />
              )}
            </Card>
          </div>
        )}
      </div>
    </>
  );
}
