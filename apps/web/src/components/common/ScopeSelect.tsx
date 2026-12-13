import { Select } from "antd";
import { corpusState } from "../../lib/corpusReady";
import type { Scope, SearchScope } from "../../api";
import { sameNormalizedScope, scopeFromKey, scopeKey, useCorpora, useSubcorpora } from "../../lib/data";

/** A picker option with the corpus's state at the right. */
export function OptionState({ label, state }: { label: React.ReactNode; state: string }) {
  return (
    <span className="row" style={{ gap: 8 }}>
      <span className="grow ellipsis">{label}</span>
      <span className="small muted tnum">{state}</span>
    </span>
  );
}

/** A chosen range that is no longer in the list is named as gone, not by its id. */
export const goneLabel = (loaded: boolean) => ({ label, value }: { label?: React.ReactNode; value?: unknown }) =>
  label ?? (loaded ? `已删除的${String(value).startsWith("subcorpus:") ? "子库" : "语料"}` : "");

/** Corpus / subcorpus picker. A corpus without an index can be chosen too, with its state beside the name: the page
 * that uses the range says why it cannot run yet. */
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
          state: corpusState(c),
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
      labelRender={goneLabel(corpora.isSuccess && subs.isSuccess)}
      optionRender={(o) => {
        const state = (o.data as { state?: string | null }).state;
        return state ? <OptionState label={o.label} state={state} /> : o.label;
      }}
    />
  );
}
