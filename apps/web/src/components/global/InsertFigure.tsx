import { useMutation } from "@tanstack/react-query";
import { Input, Modal } from "antd";
import { useMemo, useState } from "react";
import { api, type Excerpt, type SearchDefinition, type StatResult } from "../../api";
import { useLayers } from "../../features/annotate/data";
import { DemoGuard } from "../../features/demo/demo";
import { useDocumentTitles } from "../../features/search/definition";
import { statSearch } from "../../features/stats/conditions";
import { ErrorAlert } from "../common";
import { Icon } from "../Icon";
import { fits, paperPng, paperSvg, type Figure } from "../results/paper/draw";
import { statPaper, type PaperOptions } from "../results/paper/fromStat";
import { WIDTH_CM, type Width } from "../results/paper/style";
import { BarLabel } from "../shell/barLabel";
import { useExcerpts } from "./excerpts";
import "./insert.css";

type Chart = Pick<PaperOptions, "view" | "measure" | "rows">;
const WIDTHS: [Width, string][] = [
  ["half", "半页"],
  ["full", "整页"],
];

function FigureDialog({ stat, chart, figure, onClose }: { stat: StatResult; chart: Chart; figure: Figure; onClose: () => void }) {
  const ex = useExcerpts()!;
  const [typed, setTyped] = useState<string | null>(null);
  const [width, setWidth] = useState<Width>("full");
  const half = useMemo(() => fits(figure, "half"), [figure]);
  const drawing = useMemo(() => paperSvg(figure, width), [figure, width]);

  const items = (stat.params as { items?: { search?: { definition: SearchDefinition } }[] }).items;
  const searches = [statSearch(stat), ...(stat.method === "compare" ? (items ?? []).map((i) => i.search?.definition) : [])];
  const layers = useLayers(searches.some((d) => d?.layers) ? ex.projectId : undefined).data;
  const documents = useDocumentTitles(ex.projectId, searches.map((d) => d?.scope));
  const title = typed ?? statPaper(stat, { ...chart, layers, documents })!.caption.slice(0, 200);

  const insert = useMutation({
    mutationFn: async () => {
      const form = new FormData();
      form.set("file", await paperPng(drawing), "figure.png");
      form.set("stat_id", stat.id);
      form.set("width", width);
      form.set("title", title.trim());
      return api.post<Excerpt>(`/projects/${ex.projectId}/excerpts/figure`, form);
    },
    onSuccess: (item) => {
      ex.inserted(item);
      onClose();
    },
  });
  return (
    <Modal
      title="插入图"
      open
      centered
      width={720}
      rootClassName="modal-scroll"
      onCancel={onClose}
      onOk={() => insert.mutate()}
      okText="插入"
      cancelText="取消"
      okButtonProps={{ disabled: !title.trim(), loading: insert.isPending }}
    >
      <div className="ins-form">
        <ErrorAlert error={insert.error} />
        <label htmlFor="ins-title">图题</label>
        <Input.TextArea id="ins-title" autoSize={{ maxRows: 4 }} maxLength={200} value={title} onChange={(e) => setTyped(e.target.value.replace(/\n/g, ""))} />
        <span>宽度</span>
        <div className="seg-mini" role="tablist" aria-label="宽度">
          {WIDTHS.map(([w, label]) => {
            const off = w === "half" && !half;
            return (
              <button key={w} type="button" role="tab" aria-selected={width === w} disabled={off} title={off ? (figure.kind === "network" ? "网络图只有整页" : "类别多，只有整页") : undefined} onClick={() => setWidth(w)}>
                {label} {WIDTH_CM[w]} cm
              </button>
            );
          })}
        </div>
        <span>预览</span>
        <div className="ins-figure">
          <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawing.svg)}`} alt={title} style={{ width: `${(WIDTH_CM[width] / WIDTH_CM.full) * 100}%` }} />
        </div>
      </div>
    </Modal>
  );
}

/** 插入图: the same chart as 导出图表 beside it, with the same options. `off`: why there is none. */
export function InsertFigure({ stat, off, small, view, measure, rows }: { stat: StatResult | undefined; off?: string | null; small?: boolean } & Chart) {
  const ex = useExcerpts();
  const [open, setOpen] = useState<{ stat: StatResult; chart: Chart; figure: Figure } | null>(null);
  const chart = { view, measure, rows };
  const key = JSON.stringify(chart);
  const shown = !!ex?.canAdd;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const figure = useMemo(() => (shown && stat && !off ? statPaper(stat, chart)?.figure : undefined), [shown, stat, off, key]);
  const full = useMemo(() => !!figure && fits(figure, "full"), [figure]);
  if (!shown) return null;
  const reason = off ?? (!figure ? "没有图表" : !full ? "类别太多，一页放不下" : null);
  return (
    <>
      <DemoGuard action="excerpt">
        <BarLabel label="插入图" tip={reason}>
          <button className={`btn ${small ? "xs" : "s"}`} type="button" disabled={!!reason} aria-haspopup="dialog" onClick={() => setOpen({ stat: stat!, chart, figure: figure! })}>
            <Icon name="insert" size={14} />
            <span className="lbl">插入图</span>
          </button>
        </BarLabel>
      </DemoGuard>
      {open && <FigureDialog {...open} onClose={() => setOpen(null)} />}
    </>
  );
}
