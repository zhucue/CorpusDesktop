import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * A bar that gives way by the width it has, one step after another: it goes on to the next step while it overflows, and
 * back once the width it needed is there again. The steps are styled as `fit-1` … (fitClass).
 */
export function useFit<T extends HTMLElement>(steps: number) {
  const ref = useRef<T>(null);
  const [step, setStep] = useState(0);
  const need = useRef<number[]>([]);
  const fit = useRef(() => {});
  useLayoutEffect(() => {
    fit.current = () => {
      const el = ref.current;
      if (!el) return;
      if (el.scrollWidth > el.clientWidth + 1) {
        if (step < steps) {
          need.current[step] = el.scrollWidth;
          setStep(step + 1);
        }
      } else if (step > 0 && el.clientWidth >= (need.current[step - 1] ?? 0)) setStep(step - 1);
    };
    fit.current();
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => fit.current());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, step] as const;
}

/** " fit-1 fit-2" at step 2. */
export const fitClass = (step: number) => Array.from({ length: step }, (_, i) => ` fit-${i + 1}`).join("");
