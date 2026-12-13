import { Dropdown } from "antd";
import type { Layer } from "../../../api";
import { Tip } from "../../../components/common";
import { Icon } from "../../../components/Icon";
import { layerIcon } from "../../../components/iconSets";
import { segmentsOf } from "../../../components/reading";
import { fmt } from "../../../lib/format";
import { fitClass, useFit } from "../../../lib/useFit";

/** What gives way in turn: the corpus and number of sentences · the words before the layers · the words of the switches ·
 * the title. */
const STEPS = 4;

interface Props {
  title: string | null;
  corpus: string;
  sentences: number | null;
  layer: Layer;
  /** The span and relation layers of the project. */
  layers: Layer[];
  onLayer: (l: Layer) => void;
  /** Relation layers built on this one; the one shown over the text. */
  relationLayers: Layer[];
  relationLayer: Layer | null;
  onRelationLayer: (id: string | null) => void;
  /** Null: the layer never had suggestions, the document has no translation. */
  suggestions: boolean | null;
  onSuggestions: (on: boolean) => void;
  translation: boolean | null;
  onTranslation: (on: boolean) => void;
  segment: number;
  onSegment: (from: number) => void;
  /** Why the user cannot code. */
  readOnly: string | null;
  previous: { title: string; open: () => void } | null;
  next: { title: string; open: () => void } | null;
  /** The cards lie over the text: the button that opens them. */
  cards: { count: number | null; open: boolean; toggle: () => void } | null;
}

function Pick({ name, value, at, items, onPick }: { name: string; value: string; at: string; items: NonNullable<NonNullable<React.ComponentProps<typeof Dropdown>["menu"]>["items"]>; onPick: (key: string) => void }) {
  return (
    <Dropdown trigger={["click"]} placement="bottomRight" menu={{ items, selectable: true, selectedKeys: [at], onClick: ({ key }) => key !== at && onPick(key), style: { maxHeight: 360, overflowY: "auto" } }}>
      <button type="button" className="cd-chip" aria-label={`${name}：${value}`} title={`${name} ${value}`}>
        <span className="pre">{name}</span>
        <b className="ellipsis">{value}</b>
        <Icon name="down" size={14} />
      </button>
    </Dropdown>
  );
}

function Toggle({ name, icon, on, onChange }: { name: string; icon: "spark" | "languages"; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <Tip title={on ? `隐藏${name}` : `显示${name}`}>
      <button type="button" className="cd-toggle" role="switch" aria-checked={on} aria-label={name} onClick={() => onChange(!on)}>
        <i aria-hidden />
        <span className="word">{name}</span>
        <Icon name={icon} size={14} className="mark" />
      </button>
    </Tip>
  );
}

/** The head over the text (contracts/p20.md §2.5). */
export function ReaderHead(p: Props) {
  const [ref, step] = useFit<HTMLElement>(STEPS);
  const meta = [p.corpus, p.sentences !== null && `${fmt(p.sentences)} 句`].filter(Boolean).join(" · ");
  const corpora = new Map<string, Layer[]>();
  for (const l of p.layers) corpora.set(l.corpus_name, [...(corpora.get(l.corpus_name) ?? []), l]);
  const layerItems = [...corpora].map(([name, layers]) => ({
    type: "group" as const,
    key: name,
    label: name,
    children: layers.map((l) => ({ key: l.id, icon: <Icon name={layerIcon[l.kind]} size={14} />, label: l.name })),
  }));
  const segments = segmentsOf(p.sentences ?? 0);
  const step2 = (to: Props["previous"], icon: "left" | "right", name: string) => (
    <Tip title={to ? to.title : null}>
      <button type="button" className="cd-ib" aria-label={to ? `${name}：${to.title}` : name} disabled={!to} onClick={() => to?.open()}>
        <Icon name={icon} size={16} />
      </button>
    </Tip>
  );
  return (
    <header ref={ref} className={`cd-ph cd-reader-head${fitClass(step)}`}>
      <span className="cd-doc" title={p.title ? `${p.title} · ${meta}` : undefined}>
        <Icon name="filetext" size={14} />
        <b className="ellipsis">{p.title ?? ""}</b>
        <span className="cd-meta">{meta}</span>
      </span>
      <span className="grow" />
      {p.readOnly && (
        <Tip title={p.readOnly}>
          <span className="tag t-gray">只读</span>
        </Tip>
      )}
      {segments.length > 1 && (
        <Pick
          name="句"
          at={String(p.segment)}
          value={`${fmt(p.segment + 1)}–${fmt(segments.find((x) => x.from === p.segment)?.to ?? 0)}`}
          items={segments.map((x) => ({ key: String(x.from), label: `第 ${fmt(x.from + 1)}–${fmt(x.to)} 句` }))}
          onPick={(from) => p.onSegment(Number(from))}
        />
      )}
      <Pick name="编码层" value={p.layer.name} at={p.layer.id} items={layerItems} onPick={(id) => p.onLayer(p.layers.find((l) => l.id === id)!)} />
      {p.relationLayers.length > 0 && (
        <Pick
          name="关系层"
          value={p.relationLayer?.name ?? "不显示"}
          at={p.relationLayer?.id ?? ""}
          items={[...p.relationLayers.map((l) => ({ key: l.id, label: l.name })), { type: "divider" as const }, { key: "", label: "不显示" }]}
          onPick={(id) => p.onRelationLayer(id || null)}
        />
      )}
      {p.suggestions !== null && <Toggle name="模型建议" icon="spark" on={p.suggestions} onChange={p.onSuggestions} />}
      {p.translation !== null && <Toggle name="译文" icon="languages" on={p.translation} onChange={p.onTranslation} />}
      <nav aria-label="文档">
        {step2(p.previous, "left", "上一篇")}
        {step2(p.next, "right", "下一篇")}
      </nav>
      {p.cards && (
        <button type="button" className="cd-chip" aria-expanded={p.cards.open} onClick={p.cards.toggle}>
          片段{p.cards.count !== null && <b className="num">{fmt(p.cards.count)}</b>}
        </button>
      )}
    </header>
  );
}
