import { Input, Popover, type InputRef } from "antd";
import { memo, useEffect, useRef, useState } from "react";
import { errorText, type AnnotStatus, type ExcerptInput } from "../../../api";
import { InsertButton } from "../../../components/global/excerpts";
import { Icon } from "../../../components/Icon";
import { isSuggested } from "../spanModel";
import type { Edit } from "./edits";
import { LabelList } from "./LabelBar";
import { FIX, lineNames, type CardItem, type CardRelation, type Labels } from "./model";

/** What is open in the selected card: one of its inputs, or the labels for its span or a relation (`rel:` and its id). */
export type Editor = "fix" | "note" | "attrs" | "label" | `rel:${string}` | null;

export interface CardActions {
  select: (item: CardItem, relation?: string, editor?: Editor) => void;
  edit: (editor: Editor) => void;
  accept: (item: CardItem, relation?: string) => void;
  reject: (item: CardItem, relation?: string) => void;
  relabel: (item: CardItem, label: string, relation?: string) => void;
  attrs: (item: CardItem, attrs: Record<string, string>) => void;
  note: (item: CardItem, note: string) => void;
  link: (item: CardItem) => void;
  remove: (item: CardItem, relation?: string) => void;
  /** The span at the other end of a relation. */
  follow: (item: CardItem, other: string) => void;
  retry: (keys: number[]) => void;
  discard: (keys: number[]) => void;
}

export interface CardProps {
  item: CardItem;
  selected: boolean;
  /** The selected relation, and what is open: of the selected card only. */
  relation: string | null;
  editor: Editor;
  labels: Labels;
  relationLabels: Labels;
  /** Relations are coded: their rows always show. */
  relational: boolean;
  /** Cards of several documents name theirs. */
  titled: boolean;
  annotator: string | null;
  /** May be changed: the span, the relations; whether a relation can start here. */
  canSpan: boolean;
  canRelation: boolean;
  canLink: boolean;
  /** Changes of it that could not be saved. */
  failed: Edit[];
  /** The whole sentence, to insert. */
  insert: ExcerptInput | null;
  act: CardActions;
}

const STATUS: Record<AnnotStatus, { name: string; cls: string }> = {
  suggested: { name: "模型建议", cls: "sg" },
  confirmed: { name: "已确认", cls: "ok" },
  modified: { name: "已修改", cls: "mod" },
  rejected: { name: "已拒绝", cls: "no" },
};

const MOST_ATTRS = 20;
const MOST_NAME = 64;
const MOST_VALUE = 200;
const MOST_NOTE = 5000;
/** A longer span (characters) is cut after a few lines in its card: all of it is marked in the text. */
const LONG = 120;

/** Made by hand: it can be deleted, not rejected. */
export const isOwnWork = (x: { model_label?: string | null }) => x.model_label == null;
/** The model's and accepted: it can still be rejected. */
const isAccepted = (x: { model_label?: string | null; status: AnnotStatus }) => !isOwnWork(x) && (x.status === "confirmed" || x.status === "modified");

const Status = ({ status }: { status: AnnotStatus }) => <span className={`cd-st ${STATUS[status].cls}`}>{STATUS[status].name}</span>;

/** ✓ ✗ of a suggestion; ✓ takes back what was rejected. */
function Answer({ status, what, onAccept, onReject }: { status: AnnotStatus; what: string; onAccept: () => void; onReject: () => void }) {
  if (status !== "suggested" && status !== "rejected") return null;
  const run = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };
  return (
    <span className="cd-acts">
      <button type="button" className="cd-mini y" data-hint="采纳（Enter）" aria-label={`采纳 ${what}`} onClick={run(onAccept)}>
        <Icon name="check" size={14} />
      </button>
      {status === "suggested" && (
        <button type="button" className="cd-mini" data-hint="拒绝（Del）" aria-label={`拒绝 ${what}`} onClick={run(onReject)}>
          <Icon name="x" size={14} />
        </button>
      )}
    </span>
  );
}

/** A label that opens the list to change it. The popover is there only while it is open: there are many cards. */
function LabelButton({ labels, value, open, locked, onOpen, onPick }: { labels: Labels; value: string; open: boolean; locked: boolean; onOpen: (open: boolean) => void; onPick: (value: string) => void }) {
  if (locked)
    return (
      <span className="cd-label" data-c={labels.color(value)}>
        {labels.name(value)}
      </span>
    );
  const button = (
    <button type="button" className="cd-label" data-c={labels.color(value)} aria-label={`标签 ${labels.name(value)}，更换`} aria-expanded={open} onClick={(e) => (e.stopPropagation(), onOpen(!open))}>
      {labels.name(value)}
    </button>
  );
  if (!open) return button;
  return (
    <Popover
      open
      onOpenChange={onOpen}
      trigger="click"
      placement="bottomLeft"
      arrow={false}
      destroyOnHidden
      classNames={{ root: "cd-pop" }}
      content={<LabelList labels={labels.list} current={value} onPick={onPick} onClose={() => onOpen(false)} />}
    >
      {button}
    </Popover>
  );
}

/** One line of input in a card: Enter saves, Esc leaves it as it was, leaving the field saves; Tab goes on to `onNext`. */
function Line({ value, label, max, multi, onSave, onClose, onNext }: { value: string; label: string; max: number; multi?: boolean; onSave: (v: string) => void; onClose: () => void; onNext?: () => void }) {
  const [text, setText] = useState(value);
  const left = useRef(false);
  const leave = (save: boolean) => {
    if (left.current) return;
    left.current = true;
    if (save && text.trim() !== value) onSave(text.trim());
    onClose();
  };
  const props = {
    value: text,
    maxLength: max,
    autoFocus: true,
    "aria-label": label,
    placeholder: label,
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
    onBlur: () => leave(true),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setText(e.target.value),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        leave(false);
      } else if (e.key === "Enter" && !(multi && e.shiftKey)) {
        e.preventDefault();
        leave(true);
      } else if (e.key === "Tab" && !e.shiftKey && onNext) {
        e.preventDefault();
        leave(true);
        onNext();
      }
    },
  };
  return multi ? <Input.TextArea {...props} className="cd-note-in" autoSize={{ minRows: 2, maxRows: 12 }} /> : <Input {...props} size="small" className="cd-fix-in" />;
}

/** The attributes of a span beside its correction. Those without a name are dropped. */
function AttrsEditor({ value, max = MOST_ATTRS, onSave }: { value: Record<string, string>; max?: number; onSave: (attrs: Record<string, string>) => void }) {
  const [rows, setRows] = useState<[string, string][]>(() => (Object.keys(value).length ? Object.entries(value) : [["", ""]]));
  const first = useRef<InputRef>(null);
  useEffect(() => first.current?.focus({ preventScroll: true }), []);
  const set = (i: number, k: 0 | 1, v: string) => setRows((r) => r.map((x, j) => (j === i ? ((k === 0 ? [v, x[1]] : [x[0], v]) as [string, string]) : x)));
  return (
    <div className="col gap-8 attrs-ed" style={{ width: 260 }}>
      {rows.map(([k, v], i) => (
        <div className="row" key={i} style={{ gap: 6 }}>
          <Input size="small" value={k} ref={i ? undefined : first} maxLength={MOST_NAME} placeholder="属性" aria-label="属性名" onChange={(e) => set(i, 0, e.target.value)} />
          <Input size="small" value={v} maxLength={MOST_VALUE} placeholder="值" aria-label="属性值" onChange={(e) => set(i, 1, e.target.value)} />
          <button className="btn xs ghost icon" type="button" aria-label="删除属性" onClick={() => setRows((r) => r.filter((_, j) => j !== i))}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
      <div className="row between">
        <button className="btn xs ghost" type="button" disabled={rows.length >= max} onClick={() => setRows((r) => [...r, ["", ""]])}>
          <Icon name="plus" size={14} />
          添加
        </button>
        <button className="btn xs p" type="button" onClick={() => onSave(Object.fromEntries(rows.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v.trim()])))}>
          保存
        </button>
      </div>
    </div>
  );
}

function Attributes({ item, canSpan, open, act }: Pick<CardProps, "item" | "canSpan" | "act"> & { open: boolean }) {
  const { [FIX]: fix, ...others } = item.span.attrs ?? {};
  const list = Object.entries(others);
  const text = list.map(([k, v]) => (
    <span key={k}>
      {k}：{v}
    </span>
  ));
  if (!canSpan) return list.length ? <div className="cd-attrs">{text}</div> : null;
  return (
    <Popover
      open={open}
      onOpenChange={(o) => act.edit(o ? "attrs" : null)}
      trigger="click"
      placement="bottomLeft"
      arrow={false}
      destroyOnHidden
      content={
        <AttrsEditor
          value={others}
          max={MOST_ATTRS - (fix === undefined ? 0 : 1)}
          onSave={(attrs) => {
            act.edit(null);
            act.attrs(item, fix === undefined ? attrs : { ...attrs, [FIX]: attrs[FIX] ?? fix });
          }}
        />
      }
    >
      <button type="button" className="cd-attrs" aria-label={list.length ? "编辑属性" : undefined}>
        {list.length ? text : <span className="cd-add">加属性</span>}
      </button>
    </Popover>
  );
}

function RelationRow({ item, entry: { relation: r, other }, selected, open, relationLabels, canRelation, act }: { item: CardItem; entry: CardRelation; selected: boolean; open: boolean } & Pick<CardProps, "relationLabels" | "canRelation" | "act">) {
  const name = relationLabels.name(r.label);
  return (
    <div className={`cd-rel${selected ? " on" : ""}${r.status === "rejected" ? " no" : ""}`} data-relation={r.id}>
      <span aria-label={r.from_span_id === item.span.id ? "到" : "来自"}>{r.from_span_id === item.span.id ? "→" : "←"}</span>
      <LabelButton
        labels={relationLabels}
        value={r.label}
        open={open}
        locked={!canRelation}
        onOpen={(o) => act.select(item, r.id, o ? `rel:${r.id}` : null)}
        onPick={(label) => act.relabel(item, label, r.id)}
      />
      <button type="button" className="cd-other ellipsis" title={other.text} onClick={(e) => (e.stopPropagation(), act.follow(item, other.id))}>
        {other.text}（句 {other.sentence_index + 1}）
      </button>
      {canRelation && <Answer status={r.status} what={`${name} ${other.text}`} onAccept={() => act.accept(item, r.id)} onReject={() => act.reject(item, r.id)} />}
      {canRelation && isOwnWork(r) && r.status !== "rejected" && (
        <button type="button" className="cd-mini bare" data-hint="删除关系" aria-label={`删除关系 ${name} ${other.text}`} onClick={(e) => (e.stopPropagation(), act.remove(item, r.id))}>
          <Icon name="trash" size={14} />
        </button>
      )}
      {canRelation && isAccepted(r) && (
        <button type="button" className="cd-mini bare" data-hint="拒绝（Del）" aria-label={`拒绝关系 ${name} ${other.text}`} onClick={(e) => (e.stopPropagation(), act.reject(item, r.id))}>
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}

/** A span (contracts/p20.md §2.6): what it is labelled, its correction and status; the selected one with everything else. */
function SpanCard(props: CardProps) {
  const { item, selected, relation, editor, labels, relationLabels, relational, titled, annotator, canSpan, canRelation, canLink, failed, insert, act } = props;
  const { span, relations } = item;
  const name = labels.name(span.label);
  const fix = span.attrs?.[FIX];
  const keys = failed.map((e) => e.key);
  const saveFix = (text: string) => {
    const { [FIX]: _, ...others } = span.attrs ?? {};
    act.attrs(item, text ? { ...others, [FIX]: text } : others);
  };
  return (
    <div
      className={`cd-card${selected ? " on" : ""}${failed.length ? " err" : ""}`}
      data-card={span.id}
      data-c={labels.color(span.label)}
      role="listitem"
      aria-current={selected || undefined}
      aria-label={`${name} ${span.text}`}
      onClick={(e) => {
        // not a click in what opened from it or on one of its controls, nor the end of selecting its text
        const at = e.target as Element;
        if (e.currentTarget.contains(at) && !at.closest("button, input, textarea") && (!selected || document.getSelection()?.isCollapsed !== false)) act.select(item);
      }}
    >
      <i className={`cd-side${isSuggested(span) ? " sg" : ""}`} />
      <div className="cd-l1">
        <LabelButton labels={labels} value={span.label} open={selected && editor === "label"} locked={!canSpan} onOpen={(o) => act.select(item, undefined, o ? "label" : null)} onPick={(label) => act.relabel(item, label)} />
        <span className="cd-loc ellipsis">
          {titled && `${item.document.title} · `}
          {lineNames(span.sentence_index, Math.max(item.endIndex, span.sentence_index))}
        </span>
        {annotator && (
          <span className="cd-who ellipsis" title={annotator}>
            {annotator}
          </span>
        )}
        {!selected && span.note && (
          <span className="cd-has" role="img" aria-label="有备注">
            <Icon name="note" size={14} />
          </span>
        )}
      </div>
      <div className="cd-l2">
        <span className={`tx${span.status === "rejected" ? " struck" : ""}${span.text.length > LONG ? " long" : ""}`}>{span.text}</span>
        {selected && editor === "fix" ? (
          <>
            <span className="ar">→</span>
            <Line value={fix ?? ""} label="改正" max={MOST_VALUE} onSave={saveFix} onClose={() => act.edit(null)} onNext={() => act.edit("note")} />
          </>
        ) : fix ? (
          <>
            <span className="ar">→</span>
            {selected && canSpan ? (
              <button type="button" className="fx" aria-label={`改正 ${fix}，编辑`} onClick={() => act.edit("fix")}>
                {fix}
              </button>
            ) : (
              <span className="fx">{fix}</span>
            )}
          </>
        ) : (
          selected &&
          canSpan &&
          labels.fixes && (
            <button type="button" className="cd-add" onClick={() => act.edit("fix")}>
              写改正
            </button>
          )
        )}
      </div>
      <div className="cd-rt">
        <Status status={span.status} />
        {canSpan && <Answer status={span.status} what={span.text} onAccept={() => act.accept(item)} onReject={() => act.reject(item)} />}
      </div>
      {failed.length > 0 && (
        <div className="cd-failed" role="alert">
          <span className="grow">{errorText(failed[0].error)}</span>
          <button type="button" className="btn xs" onClick={(e) => (e.stopPropagation(), act.retry(keys))}>
            重试
          </button>
          <button type="button" className="btn xs ghost" onClick={(e) => (e.stopPropagation(), act.discard(keys))}>
            放弃
          </button>
        </div>
      )}
      {selected && (
        <div className="cd-more">
          {span.model_label && span.model_label !== span.label && <div className="cd-model">模型建议：{labels.name(span.model_label)}</div>}
          <Attributes item={item} canSpan={canSpan} open={editor === "attrs"} act={act} />
          {editor === "note" ? (
            <Line value={span.note ?? ""} label="备注" max={MOST_NOTE} multi onSave={(text) => act.note(item, text)} onClose={() => act.edit(null)} />
          ) : span.note ? (
            canSpan ? (
              <button type="button" className="cd-note" aria-label="编辑备注" onClick={() => act.edit("note")}>
                <Icon name="note" size={14} />
                <span>{span.note}</span>
              </button>
            ) : (
              <div className="cd-note">
                <Icon name="note" size={14} />
                <span>{span.note}</span>
              </div>
            )
          ) : (
            canSpan && (
              <button type="button" className="cd-add" onClick={() => act.edit("note")}>
                写备注
              </button>
            )
          )}
        </div>
      )}
      {(selected || relational) && relations.length > 0 && (
        <div className="cd-rels">
          {relations.map((entry) => (
            <RelationRow key={entry.relation.id} item={item} entry={entry} selected={selected && entry.relation.id === relation} open={selected && editor === `rel:${entry.relation.id}`} relationLabels={relationLabels} canRelation={canRelation} act={act} />
          ))}
        </div>
      )}
      {selected && (
        <div className="cd-foot">
          {canLink && (
            <button type="button" className="btn xs" onClick={() => act.link(item)}>
              <Icon name="link" size={14} />
              连到…
            </button>
          )}
          {insert && <InsertButton input={insert} label className="cd-ins" />}
          {canSpan && isOwnWork(span) && (
            <button type="button" className="btn xs ghost danger" onClick={() => act.remove(item)}>
              <Icon name="trash" size={14} />
              删除
            </button>
          )}
          {canSpan && isAccepted(span) && (
            <button type="button" className="btn xs ghost danger" data-hint="Del" onClick={() => act.reject(item)}>
              <Icon name="x" size={14} />
              拒绝
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const sameList = <T,>(a: T[], b: T[], eq: (x: T, y: T) => boolean) => a.length === b.length && a.every((x, i) => eq(x, b[i]));
const sameItem = (a: CardItem, b: CardItem) =>
  a === b ||
  (a.span === b.span &&
    a.endIndex === b.endIndex &&
    a.document.id === b.document.id &&
    a.document.title === b.document.title &&
    sameList(a.relations, b.relations, (x, y) => x.relation === y.relation && x.other.text === y.other.text && x.other.sentence_index === y.other.sentence_index));

/** Drawn again only when something of its own changes: a change makes the list anew. */
export const Card = memo(SpanCard, (a, b) => {
  for (const k of Object.keys(b) as (keyof CardProps)[]) {
    if (a[k] === b[k]) continue;
    if (k === "item" && sameItem(a.item, b.item)) continue;
    if (k === "failed" && sameList(a.failed, b.failed, (x, y) => x === y)) continue;
    return false;
  }
  return true;
});
