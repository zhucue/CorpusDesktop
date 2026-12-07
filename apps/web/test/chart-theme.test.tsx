import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EChart, type ChartTokens } from "../src/components/results/EChart";
import { ThemeProvider, useTheme } from "../src/theme/theme";

function Toggle() {
  const { toggle } = useTheme();
  return (
    <button type="button" onClick={toggle}>
      切换
    </button>
  );
}

describe("charts follow the theme", () => {
  let style: HTMLStyleElement;
  beforeEach(() => {
    localStorage.setItem("theme", "light");
    style = document.createElement("style");
    style.textContent = ':root { --surface: #ffffff; --text-3: #6b7280; } :root[data-theme="dark"] { --surface: #161a22; --text-3: #98a2b3; }';
    document.head.appendChild(style);
  });
  afterEach(() => {
    style.remove();
    localStorage.removeItem("theme");
    document.documentElement.removeAttribute("data-theme");
  });

  it("rebuilds with the new colours in the same switch, both ways", async () => {
    const seen: ChartTokens[] = [];
    const build = vi.fn((t: ChartTokens) => {
      seen.push(t);
      return { series: [] };
    });
    render(<ThemeProvider>{() => <><Toggle /><EChart build={build} height={120} /></>}</ThemeProvider>);
    expect(seen.at(-1)?.surface).toBe("#ffffff");

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "切换" })));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(seen.at(-1)).toMatchObject({ surface: "#161a22", text3: "#98a2b3" });

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "切换" })));
    expect(seen.at(-1)).toMatchObject({ surface: "#ffffff", text3: "#6b7280" });
  });
});
