/** JS-driven motion (count roll, typewriter, what flies to 摘录) checks this; CSS handles the rest via @media. */
export function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
