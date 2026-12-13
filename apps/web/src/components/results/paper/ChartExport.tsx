import { App, Popover } from "antd";
import { useEffect, useMemo, useState } from "react";
import { errorText, type SearchDefinition, type StatResult } from "../../../api";
import { useLayers } from "../../../features/annotate/data";
import { DemoGuard } from "../../../features/demo/demo";
import { useDocumentTitles } from "../../../features/search/definition";
import { scopeNames, statSearch } from "../../../features/stats/conditions";
import { methodLabels } from "../../../features/stats/methodLabels";
import { COPIED, COPY_FAILED, copyText } from "../../../lib/clipboard";
import { Icon } from "../../Icon";
import { BarLabel } from "../../shell/barLabel";
import { download, downloadText } from "../EChart";
import { fits, paperPng, paperSvg } from "./draw";
import { type PaperOptions, statPaper } from "./fromStat";
import { type Width, WIDTH_CM } from "./style";

const WIDTHS: [Width, string][] = [
  ["half", `半页 ${WIDTH_CM.half} cm`],
  ["full", `整页 ${WIDTH_CM.full} cm`],
];
/** The width chosen last, for every chart until the page is loaded again. */
let chosen: Width = "full";

/** The suggested caption in the notice after an export; copied, it has served and the notice closes. */
function Caption({ text, close }: { text: string; close: () => void }) {
  const [state, setState] = useState("复制");
  useEffect(() => {
    if (state !== COPIED) return;
    const timer = setTimeout(close, 2000);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <div>
      <div style={{ userSelect: "text", overflowWrap: "anywhere" }}>建议图题：{text}</div>
      <button className="btn xs" type="button" style={{ marginTop: 8 }} onClick={() => void copyText(text).then((ok) => setState(ok ? COPIED : COPY_FAILED))}>
        {state}
      </button>
    </div>
  );
}

/** 导出图表 ▾: the chart of a result as a figure for papers. `off`: why there is none. */
export function ChartExport({
  stat,
  projectId,
  off,
  small,
  view,
  measure,
  rows,
}: {
  stat: StatResult | undefined;
  projectId: string;
  off?: string | null;
  /** Under the card of an answer. */
  small?: boolean;
} & Pick<PaperOptions, "view" | "measure" | "rows">) {
  const { message, notification } = App.useApp();
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState(chosen);

  const items = (stat?.params as { items?: { search?: { definition: SearchDefinition } }[] } | undefined)?.items;
  const searches = stat ? [statSearch(stat), ...(stat.method === "compare" ? (items ?? []).map((i) => i.search?.definition) : [])] : [];
  const layers = useLayers(searches.some((d) => d?.layers) ? projectId : undefined).data;
  const documents = useDocumentTitles(projectId, searches.map((d) => d?.scope));

  const chart = { view, measure, rows };
  const key = JSON.stringify(chart);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const figure = useMemo(() => (stat && !off ? statPaper(stat, chart)?.figure : undefined), [stat, off, key]);
  const full = useMemo(() => !!figure && fits(figure, "full"), [figure]);
  const half = useMemo(() => !!figure && fits(figure, "half"), [figure]);
  const reason = off ?? (!figure ? "没有图表" : !full ? "类别太多，一页放不下" : null);
  const width = half ? wanted : "full";

  const run = async (format: "svg" | "png") => {
    setOpen(false);
    if (!stat || !figure) return;
    const name = `${methodLabels[stat.method]}-${scopeNames(stat).replaceAll(" / ", "-")}-${stat.id.slice(0, 8)}-${WIDTH_CM[width]}cm.${format}`;
    try {
      const drawing = paperSvg(figure, width);
      if (format === "svg") downloadText(drawing.svg, "image/svg+xml", name);
      else {
        const url = URL.createObjectURL(await paperPng(drawing));
        download(url, name);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      const { caption } = statPaper(stat, { ...chart, layers, documents })!;
      notification.success({ key: "chart-export", message: `已导出 ${format.toUpperCase()}`, description: <Caption key={Date.now()} text={caption} close={() => notification.destroy("chart-export")} />, placement: "bottomRight", duration: 0 });
    } catch (e) {
      message.error(`图表导出失败：${errorText(e)}`);
    }
  };

  const panel = (
    <div style={{ display: "grid", gap: 10 }}>
      <div className="seg-mini" role="tablist" aria-label="宽度">
        {WIDTHS.map(([w, label]) => (
          <button
            key={w}
            type="button"
            role="tab"
            aria-selected={width === w}
            disabled={w === "half" && !half}
            title={w === "half" && !half ? (figure?.kind === "network" ? "网络图只有整页" : "类别多，只有整页") : undefined}
            onClick={() => {
              chosen = w;
              setWanted(w);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <button className="btn s" type="button" onClick={() => void run("svg")}>
          SVG
        </button>
        <button className="btn s" type="button" onClick={() => void run("png")}>
          PNG（600 dpi）
        </button>
      </div>
    </div>
  );
  return (
    <DemoGuard action="export">
      <Popover
        trigger="click"
        placement={small ? "bottomLeft" : "bottomRight"}
        open={open && !reason}
        onOpenChange={(next) => {
          // another chart on the page may have changed it
          setWanted(chosen);
          setOpen(next && !reason);
        }}
        content={panel}
      >
        <BarLabel label="导出图表" tip={reason ?? (open ? "" : "导出论文用的图")}>
          <button className={`btn ${small ? "xs" : "s"}`} type="button" disabled={!!reason} aria-haspopup="dialog" aria-expanded={open}>
            <Icon name="download" size={14} />
            <span className="lbl">导出图表</span>
            <Icon name="down" size={12} />
          </button>
        </BarLabel>
      </Popover>
    </DemoGuard>
  );
}
