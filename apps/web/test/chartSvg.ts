import * as echarts from "echarts/core";
import { chartTokens, type ChartBuilder } from "../src/components/results/EChart";

/** A chart of the page drawn without a page, as an SVG document. */
export function chartSvg(build: ChartBuilder, width: number, height: number): string {
  const c = echarts.init(null, undefined, { renderer: "svg", ssr: true, width, height });
  try {
    c.setOption({ ...build(chartTokens(() => ""), { width, height }), animation: false, backgroundColor: "#FFFFFF" });
    const svg = c.renderToSVGString();
    return svg.includes("xmlns=") ? svg : svg.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  } finally {
    c.dispose();
  }
}
