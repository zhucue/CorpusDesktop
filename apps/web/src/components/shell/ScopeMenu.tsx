import { Dropdown, Input, type InputRef, type MenuProps } from "antd";
import { useRef, useState } from "react";
import { corpusState } from "../../lib/corpusReady";
import { filterText } from "../../lib/conditions";
import { useCorpora, useSubcorpora } from "../../lib/data";
import { sizeText } from "../../lib/format";
import { Icon } from "../Icon";
import { useShell } from "./shell";

type Items = NonNullable<MenuProps["items"]>;
type Part = "语料" | "子库";

const ANY_SUB = "__any__";

/** Menus longer than this get a name filter on top. */
const FILTER_AT = 8;

/** The entries of 语料 and of 子库 (those of the corpus in scope), what is chosen, and choosing one. */
function useScopeItems() {
  const { projectId, scopeInfo, pickScope } = useShell();
  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const corpusId = scopeInfo.corpus?.id;
  return {
    语料: {
      items: (corpora.data?.items ?? []).map((c) => ({
        key: c.id,
        label: c.project_id === null ? `${c.name}（内置）` : c.name,
        icon: <Icon name="db" size={14} />,
        extra: corpusState(c),
        onClick: () => pickScope({ corpus_id: c.id }),
      })) as Items,
      selected: corpusId ?? "",
    },
    子库: {
      items: (corpusId
        ? [
            { key: ANY_SUB, label: "不限子库", onClick: () => pickScope({ corpus_id: corpusId }) },
            ...(subs.data?.items ?? [])
              .filter((s) => s.corpus_id === corpusId)
              .map((s) => ({ key: s.id, label: s.name, title: [filterText(s.filter) || "全部文档", sizeText(s.stats)].join("\n"), icon: <Icon name="filter" size={14} />, onClick: () => pickScope({ subcorpus_id: s.id }) })),
          ]
        : []) as Items,
      selected: scopeInfo.subcorpus?.id ?? ANY_SUB,
    },
  };
}

const matching = (items: Items, needle: string): Items => (needle ? items.filter((i) => i && "label" in i && String(i.label).toLowerCase().includes(needle)) : items);

/** The menu under a scope button: one part, or both under their headings. */
function ScopeDropdown({ parts, children }: { parts: Part[]; children: React.ReactElement }) {
  const all = useScopeItems();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const filter = useRef<InputRef>(null);
  const long = parts.some((p) => all[p].items.length > FILTER_AT);
  const needle = q.trim().toLowerCase();
  const lists = parts.map((p) => [p, matching(all[p].items, needle)] as const).filter(([, items]) => items.length > 0);
  const show = (o: boolean) => {
    setOpen(o);
    if (!o) setQ("");
    else if (long) setTimeout(() => filter.current?.focus(), 0);
  };
  const what = parts.join("、");
  return (
    <Dropdown
      trigger={["click"]}
      open={open}
      onOpenChange={show}
      menu={{
        items: parts.length === 1 ? (lists[0]?.[1] ?? []) : lists.map(([p, children]) => ({ key: p, type: "group" as const, label: p, children })),
        selectable: true,
        selectedKeys: parts.map((p) => all[p].selected),
        onClick: () => show(false),
        style: { maxHeight: 360, overflowY: "auto" },
      }}
      popupRender={
        long
          ? (node) => (
              <div className="crumb-pop">
                <Input ref={filter} size="small" allowClear placeholder={`筛选${what}`} aria-label={`筛选${what}`} value={q} onChange={(e) => setQ(e.target.value)} />
                {lists.length ? node : <div className="crumb-none">无匹配</div>}
              </div>
            )
          : undefined
      }
    >
      {children}
    </Dropdown>
  );
}

/** › 语料 ▾ › 子库 ▾ after the page title; each part opens the menu that switches it. */
export function ScopeCrumbs() {
  const { scopeInfo } = useShell();
  const parts: { part: Part; label: string; empty: boolean }[] = [
    { part: "语料", label: scopeInfo.corpus?.name ?? "选择语料", empty: !scopeInfo.corpus },
    ...(scopeInfo.corpus ? [{ part: "子库" as const, label: scopeInfo.subcorpus?.name ?? "不限子库", empty: !scopeInfo.subcorpus }] : []),
  ];
  return (
    <nav className="crumbs" aria-label="范围">
      {parts.map(({ part, label, empty }) => (
        <span key={part} className={`crumb-seg ${part === "语料" ? "c-corpus" : "c-sub"}`}>
          <Icon name="right" className="sep" size={14} />
          <ScopeDropdown parts={[part]}>
            <button type="button" className={`crumb ${empty ? "placeholder" : ""}`} aria-haspopup="menu" aria-label={`切换${part}：${label}`} title={label}>
              <span className="crumb-lbl">{label}</span>
              <Icon name="down" size={12} className="crumb-chev" />
            </button>
          </ScopeDropdown>
        </span>
      ))}
    </nav>
  );
}

/** The scope as one button (概览): its menu lists the corpora and the subcorpora of the one in scope. */
export function ScopeButton() {
  const { scopeInfo } = useShell();
  const { corpus, subcorpus } = scopeInfo;
  const sub = subcorpus?.name ?? "不限子库";
  return (
    <ScopeDropdown parts={corpus ? ["语料", "子库"] : ["语料"]}>
      <button className="scope-btn" type="button" aria-haspopup="menu" aria-label={corpus ? `切换范围：${corpus.name}，${sub}` : "选择语料"} title={corpus ? `${corpus.name} · ${sub}` : undefined}>
        <Icon name="db" size={14} />
        <span className="t">{corpus ? corpus.name : "选择语料"}</span>
        {corpus && <span className={subcorpus ? "t" : "faint"}>· {sub}</span>}
        <Icon name="down" size={14} />
      </button>
    </ScopeDropdown>
  );
}
