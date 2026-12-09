import { Select } from "antd";
import type { Scope, SearchScope } from "../../api";
import { sameNormalizedScope, scopeFromKey, scopeKey, useCorpora, useSubcorpora } from "../../lib/data";

/** Corpus / subcorpus picker; only ready (or stale) corpora are selectable. */
export function ScopeSelect({
  projectId,
  value,
  onChange,
  width = 220,
  size,
  exclude,
}: {
  projectId: string;
  value: Scope | null | undefined;
  onChange: (s: Scope) => void;
  width?: number;
  size?: "small" | "middle";
  /** A scope not offered (e.g. the keyword target in the reference picker; filtered targets keep the full corpus). */
  exclude?: SearchScope | null;
}) {
  const corpora = useCorpora(projectId);
  const subs = useSubcorpora(projectId);
  const groups = [
    {
      label: "语料库",
      options: (corpora.data?.items ?? [])
        .filter((c) => !sameNormalizedScope({ corpus_id: c.id }, exclude))
        .map((c) => ({
          value: `corpus:${c.id}`,
          label: c.project_id === null ? `${c.name}（内置）` : c.name,
          disabled: c.status !== "ready" && c.status !== "stale",
        })),
    },
    {
      label: "子库",
      options: (subs.data?.items ?? [])
        .filter((s) => !sameNormalizedScope({ subcorpus_id: s.id }, exclude))
        .map((s) => ({ value: `subcorpus:${s.id}`, label: `子库「${s.name}」` })),
    },
  ].filter((g) => g.options.length > 0);
  return (
    <Select
      className="scope-select"
      size={size}
      style={{ width }}
      value={value ? scopeKey(value) : undefined}
      placeholder="选择范围"
      onChange={(k: string) => onChange(scopeFromKey(k))}
      loading={corpora.isPending || subs.isPending}
      showSearch
      optionFilterProp="label"
      options={groups}
    />
  );
}
