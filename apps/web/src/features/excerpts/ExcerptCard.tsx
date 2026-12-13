import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Checkbox, Image } from "antd";
import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api, errorText, type Excerpt, type Hit } from "../../api";
import { OUTDATED_TEXT, Tip } from "../../components/common";
import { dropExcerpt, EXCERPT_KINDS, putExcerpt, removal } from "../../components/global/excerpts";
import { Icon } from "../../components/Icon";
import { routes } from "../../components/shell/routes";
import { fmt, fmtMonthMinute, fmtTime } from "../../lib/format";
import { DemoGuard, useIsDemo } from "../demo/demo";
import { knowledgeHref } from "../knowledge/data";
import { searchTo } from "../search/links";
import { EditText } from "./EditText";
import { ThreeLines } from "./ThreeLines";

const ROWS = 5;

/** What an item is called where one is asked for. */
const nameOf = (x: Excerpt) => x.title ?? (x.kind === "example" ? x.content.sentence : x.text).slice(0, 40);

type Origin = { label: string; to: string; state?: unknown } | { label: string; hit: Hit };

/** Where an item leads back to (contracts/p17.md 2.5); null when there is nothing to go to. */
export function originOf(x: Excerpt): Origin | null {
  const { ref, project_id } = x;
  if (x.state === "deleted") return null;
  if (ref.stat_id) return { label: "回到结果", to: routes.stat(project_id, ref.stat_id), state: { method: ref.method, params: ref.params } };
  if (ref.search && "definition" in ref.search) return { label: "回到检索", ...searchTo(project_id, ref.search.definition, ref.search) };
  if (ref.kb_document_id) return { label: "回到原处", to: knowledgeHref(project_id, { doc: ref.kb_document_id, chunk: ref.chunk_id == null ? undefined : String(ref.chunk_id) }) };
  if (x.kind === "example") {
    const { sentence, match, aligned, document_title, sentence_index } = x.content;
    const at = sentence_index ?? ref.sentence_index;
    if (!ref.document_id || at == null || ref.start_cp == null || ref.end_cp == null) return null;
    const chars = Array.from(sentence);
    const part = (a: number, b?: number) => chars.slice(a, b).join("");
    return {
      label: "上下文",
      hit: {
        hit_id: ref.hit_id ?? x.id,
        document_id: ref.document_id,
        document_title,
        sentence_index: at,
        start_cp: ref.start_cp,
        end_cp: ref.end_cp,
        left: part(0, match[0]),
        match: part(match[0], match[1]),
        right: part(match[1]),
        metadata: {},
        aligned,
      },
    };
  }
  const at = { s: ref.sentence_index };
  if (ref.layer_id) return { label: "回到原处", to: routes.layer(project_id, ref.layer_id, ref.document_id, at) };
  return ref.document_id ? { label: "回到原处", to: routes.findDocument(project_id, ref.document_id, at) } : null;
}

/** Where an item is from; the document of an example leads to its sentence there, unless it is deleted. */
function Source({ item: x }: { item: Excerpt }) {
  const { document_id, start_cp = 0, end_cp = 0 } = x.ref;
  if (x.kind !== "example" || x.state === "deleted" || !document_id || !x.source.startsWith(x.content.document_title)) return <span>{x.source}</span>;
  const name = x.content.document_title;
  const s = x.content.sentence_index ?? x.ref.sentence_index;
  return (
    <span>
      <Link className="src-doc" to={routes.findDocument(x.project_id, document_id, s == null ? { at: [start_cp, end_cp] } : { s })}>
        {name}
      </Link>
      {x.source.slice(name.length)}
    </span>
  );
}

/** A text of at most four lines until it is unfolded. */
function Passage({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);
  return (
    <>
      <p ref={ref} className={`ex-text ${open ? "" : "clamp"}`}>
        {text}
      </p>
      {cut && <More open={open} onClick={() => setOpen(!open)} closed="展开" />}
    </>
  );
}

const More = ({ open, onClick, closed }: { open: boolean; onClick: () => void; closed: string }) => (
  <button className="ex-more" type="button" aria-expanded={open} onClick={onClick}>
    {open ? "收起" : closed}
    <Icon name={open ? "up" : "down"} size={12} />
  </button>
);

function Example({ content: c }: { content: Extract<Excerpt, { kind: "example" }>["content"] }) {
  const chars = Array.from(c.sentence);
  const [a, b] = c.match;
  // the whole sentence of 语义检索 has nothing in it to set off
  const Match = a === 0 && b >= chars.length ? "span" : "b";
  return (
    <div className="ex-sent">
      <p>
        {chars.slice(0, a).join("")}
        <Match>{chars.slice(a, b).join("")}</Match>
        {chars.slice(b).join("")}
      </p>
      {c.aligned.map((t, i) => (
        <p key={i}>{t.text}</p>
      ))}
    </div>
  );
}

function State({ x }: { x: Excerpt }) {
  const view = x.state && { current: ["ok", "数据未变"], changed: ["warn", "数据已变化"], deleted: ["off", "来源已删除"] }[x.state];
  if (view)
    return (
      <span className={`ex-state ${view[0]}`}>
        <span className="dot" />
        {view[1]}
      </span>
    );
  return x.outdated ? (
    <Tip title={OUTDATED_TEXT}>
      <span className="tag t-gray">旧版本</span>
    </Tip>
  ) : null;
}

/** One item of 摘录. */
export function ExcerptCard({
  item: x,
  checked,
  onCheck,
  onGone,
  onContext,
}: {
  item: Excerpt;
  checked: boolean;
  onCheck: (on: boolean) => void;
  onGone: () => void;
  /** Opens the context inspector at the hit of an example without a search. */
  onContext: (hit: Hit) => void;
}) {
  const qc = useQueryClient();
  const { message, modal } = App.useApp();
  const demo = useIsDemo();
  const [all, setAll] = useState(false);
  const [detail, setDetail] = useState(false);
  const edit = useMutation({
    mutationFn: (body: { title?: string; note?: string | null }) => api.patch<Excerpt>(`/excerpts/${x.id}`, body),
    onSuccess: (next) => putExcerpt(qc, next),
    onError: (e) => void message.error(errorText(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/excerpts/${x.id}`),
    onSuccess: () => {
      onGone();
      dropExcerpt(qc, x.project_id, x.id);
      message.success("已删除");
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const save = (body: { title?: string; note?: string | null }) =>
    edit.mutateAsync(body).then(
      () => true,
      () => false,
    );

  // a demo visitor sees the controls; the guard answers
  const editable = demo || x.actions.includes("edit");
  const others = !x.actions.includes("edit");
  const what = EXCERPT_KINDS[x.kind];
  const askDelete = () => {
    if (!others && !x.note && (x.kind === "example" || x.kind === "text")) return remove.mutate();
    modal.confirm({ ...removal(x), onOk: () => remove.mutateAsync().catch(() => {}) });
  };

  const title = (className: string) => <EditText value={x.title ?? ""} label={x.kind === "table" ? "改表题" : "改图题"} max={200} required editable={editable} className={className} save={(v) => save({ title: v })} />;
  const rest = x.kind === "table" ? x.content.rows.length - ROWS : 0;
  const origin = originOf(x);
  return (
    <article className={`card ex-card ${checked ? "on" : ""}`} aria-label={`${what}：${nameOf(x)}`}>
      <Checkbox className="ex-check" checked={checked} onChange={(e) => onCheck(e.target.checked)} aria-label={`选择「${nameOf(x)}」`} />
      <div className="ex-main">
        {x.kind === "example" && <Example content={x.content} />}
        {x.kind === "text" && <Passage text={x.text} />}
        {x.kind === "table" && (
          <figure className="ex-fig">
            <figcaption>{title("ex-title")}</figcaption>
            <ThreeLines content={x.content} source={x.ref} rows={all ? undefined : ROWS} />
            {rest > 0 && <More open={all} onClick={() => setAll(!all)} closed={`展开其余 ${fmt(rest)} 行`} />}
          </figure>
        )}
        {x.kind === "figure" && (
          <figure className="ex-fig">
            <Image src={`/api/excerpts/${x.id}/image`} alt={x.title ?? "图"} preview={{ mask: null, toolbarRender: () => null }} rootClassName="ex-img" />
            <figcaption>{title("ex-title fig")}</figcaption>
          </figure>
        )}
        <div className="ex-from">
          <Source item={x} />
          {x.detail.length > 0 && (
            <button className="ex-more" type="button" aria-expanded={detail} onClick={() => setDetail(!detail)}>
              详情
              <Icon name={detail ? "up" : "down"} size={12} />
            </button>
          )}
          <State x={x} />
        </div>
        {detail && (
          <ul className="ex-detail">
            {x.detail.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}
        <div className="ex-foot">
          <span className="ex-by" title={fmtTime(x.created_at)}>
            {x.created_by_name} · {fmtMonthMinute(x.created_at)}
          </span>
          <EditText value={x.note ?? ""} label="改备注" empty="写备注" max={5000} editable={editable} className="ex-note" save={(v) => save({ note: v || null })} />
          <span className="ex-acts">
            {origin &&
              ("to" in origin ? (
                <Link className="btn xs" to={origin.to} state={origin.state}>
                  {origin.label}
                </Link>
              ) : (
                <button className="btn xs" type="button" onClick={() => onContext(origin.hit)}>
                  {origin.label}
                </button>
              ))}
            {(demo || x.actions.includes("delete")) && (
              <DemoGuard action="excerpt">
                <Tip title="删除">
                  <button className="btn ghost icon xs danger" type="button" aria-label={`删除「${nameOf(x)}」`} disabled={remove.isPending} onClick={askDelete}>
                    <Icon name="trash" size={14} />
                  </button>
                </Tip>
              </DemoGuard>
            )}
          </span>
        </div>
      </div>
    </article>
  );
}
