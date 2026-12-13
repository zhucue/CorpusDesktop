import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, type Layer } from "../../../api";
import { Icon } from "../../../components/Icon";
import { layerIcon } from "../../../components/iconSets";
import { BarLabel } from "../../../components/shell/barLabel";
import { Menu, MenuItem } from "../../../components/shell/Menu";
import { routes } from "../../../components/shell/routes";
import { listOf } from "../../../lib/data";

/** 标注 ▾: the span and relation layers this document is in. One of them opens at the sentence being read. */
export default function LayersMenu({ projectId, documentId, sentence }: { projectId: string; documentId: string; sentence: () => number | null }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<null | "mouse" | "keys">(null);
  const layers = useQuery({
    queryKey: ["layers", projectId, "document", documentId],
    queryFn: async () => listOf(await api.get<Layer[] | { items: Layer[] }>(`/projects/${projectId}/layers`, { document_id: documentId })),
    meta: { background: true },
  });
  // hits drawn for 抽样编码 are coded in a table, not in the text
  const shown = (layers.data ?? []).filter((l) => (l.kind === "span" || l.kind === "relation") && !l.meta?.sample);
  if (!shown.length) return null;
  const s = open ? (sentence() ?? undefined) : undefined;
  return (
    <>
      <BarLabel label="标注">
        <button ref={button} type="button" className="btn s" aria-haspopup="menu" aria-expanded={!!open} onClick={(e) => setOpen(open ? null : e.detail === 0 ? "keys" : "mouse")}>
          <Icon name="highlighter" size={14} />
          <span className="lbl">标注</span>
          <Icon name="down" size={14} />
        </button>
      </BarLabel>
      {open && (
        <Menu anchor={button} side="below" width={240} label="标注" byKeyboard={open === "keys"} onClose={() => setOpen(null)}>
          {shown.map((l) => (
            <MenuItem key={l.id} icon={layerIcon[l.kind]} label={l.name} title={l.name} to={routes.layer(projectId, l.id, documentId, { s })} />
          ))}
        </Menu>
      )}
    </>
  );
}
