import { useLocation } from "react-router";
import type { IconName } from "../Icon";
import { useLayers } from "../../features/annotate/data";
import { layerDone } from "../../features/annotate/model";
import { useKbDocuments, useTerms } from "../../features/knowledge/data";
import { helperRoutes, useBatches } from "../../features/helper/api";
import { useIsDemo } from "../../features/demo/demo";
import { SAVED_SHOWN, useSaved } from "../../features/results/data";
import { useCorpora, useProjectId } from "../../lib/data";
import { fmt } from "../../lib/format";
import { useExcerpts } from "../global/excerpts";
import { kbIcon, layerIcon, pageIcon, savedIcon } from "../iconSets";
import { routes, savedHref, type KnowledgeTab } from "./routes";
import { useShell } from "./shell";
import { workspaceHref } from "./workspace";

export interface SubItem {
  key: string;
  label: string;
  icon?: IconName;
  /** Beside the name, at the right. */
  meta?: string;
  title?: string;
  to: string;
  on: boolean;
}

export interface Section {
  key: "overview" | "corpora" | "work" | "annotate" | "knowledge" | "excerpts";
  label: string;
  icon: IconName;
  to: string;
  count?: number;
  /** The page on screen belongs to it. */
  on: boolean;
  items?: SubItem[];
}

/** Layers the sidebar names; with more it has 全部. */
export const LAYERS_SHOWN = 8;

const KNOWLEDGE: [KnowledgeTab, string, IconName][] = [
  ["lit", "文献", kbIcon.literature],
  ["terms", "术语", kbIcon.term],
  ["guides", "规范", kbIcon.guideline],
  ["notes", "笔记", kbIcon.note],
];

/** The sections of the sidebar with what they unfold (contracts/p16.md 3.1, p17.md 2.1); a number not read yet is left out. */
export function useSections(): Section[] {
  const projectId = useProjectId();
  const { openSaved } = useShell();
  const { pathname, search } = useLocation();
  const page = pathname.split("/")[3];
  const params = new URLSearchParams(search);
  const corpora = useCorpora(projectId);
  const saved = useSaved(projectId);
  const layers = useLayers(projectId);
  const docs = useKbDocuments(projectId);
  const terms = useTerms(projectId, { page: 1, page_size: 1 });
  const excerpts = useExcerpts();
  // 桌面助手 shows once its user has a batch here; demo visitors have none (contracts/p13-3.md 6.3)
  const batches = useBatches(projectId, !useIsDemo());

  const inWork = page === "word" || page === "search" || page === "stats";
  const shown = inWork ? (params.get("stat") ?? params.get("saved") ?? openSaved) : null;
  const savedTotal = saved.data?.total ?? 0;
  const work: SubItem[] = [
    ...(saved.data?.items ?? []).map((s) => ({
      key: s.id,
      label: s.name,
      icon: savedIcon[s.kind],
      title: `${s.name} · ${s.saved_by_name}`,
      to: savedHref(projectId, s),
      on: s.id === shown,
    })),
    ...(savedTotal > SAVED_SHOWN ? [{ key: "all", label: `全部 ${fmt(savedTotal)}`, icon: "listtree" as const, to: routes.results(projectId, "saved"), on: page === "results" && params.get("tab") === "saved" }] : []),
    { key: "recent", label: "最近结果", icon: pageIcon.results, to: routes.results(projectId), on: page === "results" && params.get("tab") !== "saved" },
    ...(Array.isArray(batches.data) && batches.data.length > 0 ? [{ key: "helper", label: "桌面助手", icon: "monitor" as const, to: helperRoutes.list(projectId), on: page === "helper" }] : []),
  ];

  const all = [...(layers.data ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  const layerItems: SubItem[] = all.slice(0, LAYERS_SHOWN).map((l) => {
    const { done, total } = layerDone(l);
    return {
      key: l.id,
      label: l.name,
      icon: layerIcon[l.kind],
      meta: total ? `${fmt(done)} / ${fmt(total)}` : undefined,
      title: `${l.name} · ${l.corpus_name}`,
      to: routes.layer(projectId, l.id),
      on: page === "annotate" && params.get("layer") === l.id,
    };
  });
  if (all.length > LAYERS_SHOWN) layerItems.push({ key: "all", label: `全部 ${fmt(all.length)}`, icon: "listtree", to: routes.annotate(projectId), on: page === "annotate" && !params.get("layer") });

  const kinds = docs.data;
  const counts: Record<KnowledgeTab, number | undefined> = {
    lit: kinds?.filter((d) => d.kind === "literature" || d.kind === "url").length,
    terms: terms.data?.total,
    guides: kinds?.filter((d) => d.kind === "guideline").length,
    notes: kinds?.filter((d) => d.kind === "note").length,
  };
  const tab = params.get("tab") ?? (params.get("doc") ? null : "lit");

  return [
    { key: "overview", label: "概览", icon: pageIcon.overview, to: routes.overview(projectId), on: page === "overview" },
    { key: "corpora", label: "语料", icon: pageIcon.corpora, to: routes.corpora(projectId), count: corpora.data?.items.filter((c) => c.project_id !== null).length, on: page === "corpora" },
    { key: "work", label: "检索与统计", icon: pageIcon.work, to: workspaceHref(projectId), on: inWork || page === "results" || page === "check" || page === "helper", items: work },
    { key: "annotate", label: "标注", icon: pageIcon.annotate, to: routes.annotate(projectId), count: layers.data?.length, on: page === "annotate", items: layerItems },
    {
      key: "knowledge",
      label: "资料",
      icon: pageIcon.knowledge,
      to: routes.knowledge(projectId),
      on: page === "knowledge",
      items: KNOWLEDGE.map(([key, label, icon]) => ({
        key,
        label,
        icon,
        meta: counts[key] === undefined ? undefined : fmt(counts[key]),
        to: routes.knowledge(projectId, key),
        on: page === "knowledge" && tab === key,
      })),
    },
    { key: "excerpts", label: "摘录", icon: pageIcon.excerpts, to: routes.excerpts(projectId), count: excerpts?.total || undefined, on: page === "excerpts" },
  ];
}
