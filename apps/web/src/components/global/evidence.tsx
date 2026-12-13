import type { EvidenceInput, ExcerptInput } from "../../api";
import { InsertButton, useExcerpts } from "./excerpts";

/*
 * The names of 钉住, for the pages of P17 package 3 until they use InsertButton themselves. Goes with EvidenceInput when
 * that package is merged.
 */

export const useEvidence = useExcerpts;

function inputOf({ kind, ref: { stat_id, row_key, ...ref }, text, source }: EvidenceInput): ExcerptInput {
  if (kind === "hit") return { kind: "example", ref, text };
  if (kind === "stat_row") return { kind: "table", ref: { stat_id: stat_id!, row_key: row_key! }, title: `${source.split(" · ")[0]}：${text.split(" · ")[0]}`, text };
  return { kind: "text", ref, text, source };
}

export const PinButton = ({ input, ...rest }: { input: EvidenceInput } & Omit<React.ComponentProps<typeof InsertButton>, "input">) => <InsertButton input={inputOf(input)} {...rest} />;
