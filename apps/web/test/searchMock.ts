import type { SearchDefinition } from "../src/api";
import { kindsRead } from "../src/features/search/links";

/** What POST /search says of the search it ran, for a mocked answer: the whole definition, with the defaults filled
 * in and only the annotation layers the query reads, and the version of the index it was counted on
 * (contracts/p15-a.md §3.1). */
export function ran(b: Record<string, unknown> | SearchDefinition, noCross = false): { definition: SearchDefinition; index_version: string } {
  const r = b as SearchDefinition;
  const layers = Object.fromEntries(kindsRead(r.query, r.aligned).flatMap((k) => (r.layers?.[k] ? [[k, r.layers[k]]] : [])));
  return {
    definition: {
      scope: r.scope,
      query: r.query,
      match: r.match ?? "word",
      script_variants: r.script_variants ?? false,
      case_sensitive: r.case_sensitive ?? false,
      no_cross: r.no_cross ?? noCross,
      ...(r.aligned ? { aligned: r.aligned } : {}),
      ...(Object.keys(layers).length ? { layers } : {}),
      ...(r.collocate ? { collocate: { ...r.collocate, unit: r.collocate.unit ?? "word" } } : {}),
    },
    index_version: "v1",
  };
}
