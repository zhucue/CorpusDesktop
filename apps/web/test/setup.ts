import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { workspaceState } from "../src/components/shell/workspace";

afterEach(() => {
  cleanup();
  workspaceState.clear();
  // Ant Design drops a component's style cache when it unmounts but leaves its <style> in the document, so the styles of
  // every earlier test pile up. jsdom's getComputedStyle (run per element by *ByRole) walks all of them, and late tests
  // in a file slowed from ~1 s to over 20 s. After cleanup nothing is mounted: the next render injects what it needs.
  document.querySelectorAll("style[data-css-hash], style[data-token-hash]").forEach((s) => s.remove());
  vi.restoreAllMocks();
});

// jsdom does not implement pseudo-element styles, which Ant Design measures for scrollbars.
const getComputedStyle = window.getComputedStyle.bind(window);
window.getComputedStyle = (elt: Element) => getComputedStyle(elt);

// Ant Design reads matchMedia in jsdom.
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
});
