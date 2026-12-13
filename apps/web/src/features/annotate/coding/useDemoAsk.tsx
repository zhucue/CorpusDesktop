import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { DemoGuard, useIsDemo } from "../../demo/demo";

/**
 * 示例模式 on the coding page: its thousands of controls, and the keys that stand for them, share one guard. `ask` opens
 * its 登录后可标注 where the pointer was pressed, or at the selected card for a key; `place` goes anywhere in the page.
 */
export function useDemoAsk(): [demo: boolean, ask: () => void, place: ReactNode] {
  const demo = useIsDemo();
  const anchor = useRef<HTMLSpanElement>(null);
  const pressed = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!demo) return;
    const down = (e: PointerEvent) => void (pressed.current = { x: e.clientX, y: e.clientY });
    const key = () => void (pressed.current = null);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [demo]);
  const ask = useCallback(() => {
    const el = anchor.current;
    if (!el) return;
    const card = document.querySelector(".cd-card.on, .cd-text")?.getBoundingClientRect();
    const at = pressed.current ?? { x: card ? card.left + Math.min(card.width / 2, 240) : window.innerWidth / 2, y: card ? card.top + 40 : 120 };
    el.style.left = `${at.x}px`;
    el.style.top = `${at.y}px`;
    // after the click that asked for it, which would close the popover again
    setTimeout(() => el.click());
  }, []);
  const place = demo && (
    <DemoGuard action="annotate">
      <span ref={anchor} style={{ position: "fixed", width: 1, height: 1, pointerEvents: "none" }} />
    </DemoGuard>
  );
  return [demo, ask, place];
}
