import { BarChart, GraphChart, LineChart, ScatterChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { LabelLayout } from "echarts/features";
import { SVGRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";
import { CHART_COLORS } from "../../theme/chartColors";
import { reducedMotion } from "../../theme/motion";
import { type ThemeMode, useTheme } from "../../theme/theme";

echarts.use([BarChart, LineChart, ScatterChart, GraphChart, GridComponent, TooltipComponent, LabelLayout, SVGRenderer]);

export type EChartsOption = echarts.EChartsCoreOption;

type Read = (name: string) => string;

function rootVars(): Read {
  const css = getComputedStyle(document.documentElement);
  return (n) => css.getPropertyValue(n).trim();
}

/** Font lists go into SVG `style="…"` attributes: double quotes inside would end the attribute. */
const attrSafe = (s: string) => s.replace(/"/g, "'");

const pageMode = (): ThemeMode => (document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light");

/** Resolved design tokens for chart options (charts cannot read CSS variables). */
export function chartTokens(read: Read = rootVars(), mode: ThemeMode = pageMode()) {
  const v = (n: string, fallback: string) => read(n) || fallback;
  return {
    chart: CHART_COLORS[mode],
    accent: v("--accent", "#1570EF"),
    accentTint: v("--accent-tint", "#EFF8FF"),
    error: v("--error-solid", "#F04438"),
    text: v("--text", "#1A1D24"),
    text2: v("--text-2", "#475467"),
    text3: v("--text-3", "#6B7280"),
    line: v("--line", "#E6E8EE"),
    lineSoft: v("--line-soft", "#F0F1F4"),
    surface: v("--surface", "#FFFFFF"),
    tooltip: v("--toast-bg", "#1A1D24"),
    tooltipText: v("--toast-text", "#FFFFFF"),
    font: attrSafe(v("--font", "Inter, sans-serif")),
    mono: attrSafe(v("--mono", "monospace")),
  };
}
export type ChartTokens = ReturnType<typeof chartTokens>;

export function baseOption(t: ChartTokens): EChartsOption {
  const reduced = reducedMotion();
  return {
    animation: !reduced,
    animationDuration: 700,
    animationEasing: "cubicOut",
    animationDelay: (i: number) => i * 60,
    textStyle: { fontFamily: t.font, color: t.text2 },
    tooltip: {
      backgroundColor: t.tooltip,
      borderWidth: 0,
      textStyle: { color: t.tooltipText, fontSize: 12, fontFamily: t.font },
      extraCssText: "border-radius:6px;box-shadow:none;",
    },
  };
}

export interface ChartSize {
  width: number;
  height: number;
}

export type ChartBuilder = (t: ChartTokens, size?: ChartSize) => EChartsOption;

function boxSize(c: echarts.ECharts): ChartSize | undefined {
  const width = c.getWidth();
  const height = c.getHeight();
  return width > 0 && height > 0 ? { width, height } : undefined;
}

/** Minimal ECharts host: SVG renderer, resizes with its box, rebuilds on theme change. */
export function EChart({
  build,
  height,
  onClick,
  label,
}: {
  build: ChartBuilder;
  height: number;
  onClick?: (p: { dataIndex: number; seriesType?: string; data?: unknown }) => void;
  label?: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const buildRef = useRef(build);
  buildRef.current = build;
  const lastBox = useRef("");
  const { mode } = useTheme();

  useEffect(() => {
    if (!el.current) return;
    const c = echarts.init(el.current, undefined, { renderer: "svg" });
    chart.current = c;
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            c.resize();
            const sz = boxSize(c);
            const key = sz ? `${Math.round(sz.width)}x${Math.round(sz.height)}` : "";
            if (key && key !== lastBox.current) {
              lastBox.current = key;
              c.setOption({ ...buildRef.current(chartTokens(), sz), animation: false }, true);
            }
          })
        : null;
    ro?.observe(el.current);
    return () => {
      ro?.disconnect();
      c.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    const sz = boxSize(c);
    lastBox.current = sz ? `${Math.round(sz.width)}x${Math.round(sz.height)}` : "";
    c.setOption(build(chartTokens(), sz), true);
  }, [build, mode]);

  useEffect(() => {
    const c = chart.current;
    if (!c || !onClick) return;
    const h = (p: unknown) => onClick(p as { dataIndex: number; seriesType?: string; data?: unknown });
    c.on("click", h);
    return () => {
      if (!c.isDisposed()) c.off("click", h);
    };
  }, [onClick]);

  return <div ref={el} style={{ width: "100%", height }} role="img" aria-label={label} />;
}

export function download(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Save text (e.g. an SVG document) as a file. */
export function downloadText(text: string, type: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  download(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
