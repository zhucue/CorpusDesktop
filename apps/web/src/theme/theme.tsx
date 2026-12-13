import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState } from "react";
import { CHART_COLORS, type ChartColors } from "./chartColors";

export type ThemeMode = "light" | "dark";

const KEY = "theme";

function stored(): ThemeMode | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === "dark" || v === "light" ? v : null;
  } catch {
    return null;
  }
}

function system(): ThemeMode {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** index.html applies the theme before first paint; this keeps React in sync and follows the system until the user picks one. */
export function initialTheme(): ThemeMode {
  return stored() ?? system();
}

const Ctx = createContext<{ mode: ThemeMode; toggle: () => void }>({ mode: "light", toggle: () => {} });

export function ThemeProvider({ children }: { children: (mode: ThemeMode) => React.ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>(initialTheme);

  // Layout effect: data-theme is on <html> before any child's passive effect runs, so charts read the new tokens.
  useLayoutEffect(() => {
    document.documentElement.setAttribute("data-theme", mode);
  }, [mode]);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const onChange = () => {
      if (!stored()) setMode(mq.matches ? "dark" : "light");
    };
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  const toggle = useCallback(() => {
    const next: ThemeMode = mode === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* storage unavailable */
    }
    setMode(next);
  }, [mode]);

  return <Ctx.Provider value={{ mode, toggle }}>{children(mode)}</Ctx.Provider>;
}

export const useTheme = () => useContext(Ctx);

export const useChartColors = (): ChartColors => CHART_COLORS[useTheme().mode];
