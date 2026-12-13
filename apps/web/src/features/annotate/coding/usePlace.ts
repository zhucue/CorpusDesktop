import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigationType, useSearchParams } from "react-router";
import { segmentOf, type LineRange } from "../../../components/reading";

/** The address was brought up to date by the page itself: the text stays where it is. Coming back to such an entry is
 * going to the place it names. */
type Own = { own?: true } | null;

const numberIn = (params: URLSearchParams, name: string) => (/^\d+$/.test(params.get(name) ?? "") ? Number(params.get(name)) : null);
const placeIn = (params: URLSearchParams): LineRange | null => {
  const s = numberIn(params, "s");
  return s === null ? null : { from: s, to: Math.max(s, numberIn(params, "e") ?? s) };
};

/** The address follows the sentence being read by this much. */
const FOLLOWS = 600;

/**
 * Where the coding page is: the document, its segment and the current sentence, as the address has them (?doc=, ?s=, ?e=,
 * ?from=). The address follows the current sentence, so that a reload or 返回 comes back to it. `fallback`: the document
 * opened without one in the address.
 */
export function usePlace(fallback: string | null) {
  const [params, setParams] = useSearchParams();
  const loc = useLocation();
  const back = useNavigationType() === "POP";
  const asked = params.get("doc");
  const document = asked ?? fallback;
  const [at, setAt] = useState(() => ({ key: loc.key, target: placeIn(params), current: placeIn(params) }));
  let place = at;
  if (at.key !== loc.key) {
    const there = placeIn(params);
    place = !back && (loc.state as Own)?.own ? { ...at, key: loc.key } : { key: loc.key, target: there, current: there };
    setAt(place);
  }
  const { target, current } = place;
  const setCurrent = useCallback((idx: number) => setAt((now) => (now.current?.from === idx && now.current.to === idx ? now : { ...now, current: { from: idx, to: idx } })), []);

  const line = current && current.from;
  const written = params.get("s");
  useEffect(() => {
    if (!document || (asked && (line === null || String(line) === written))) return;
    const write = () =>
      setParams(
        (now) => {
          const next = new URLSearchParams(now);
          next.set("doc", document);
          if (line !== null) {
            next.set("s", String(line));
            next.delete("e");
            next.delete("from");
          }
          return next;
        },
        { replace: true, state: { own: true } satisfies Own },
      );
    if (!asked) return write();
    const timer = setTimeout(write, FOLLOWS);
    return () => clearTimeout(timer);
  }, [document, asked, line, written]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Opens a document, at a sentence or at the beginning of a segment. Another document can be gone back from. */
  const open = (id: string, where: { s?: number; from?: number } = {}) => {
    const next = new URLSearchParams(params);
    for (const name of ["s", "e", "from"]) next.delete(name);
    next.set("doc", id);
    if (where.s !== undefined) next.set("s", String(where.s));
    if (where.from !== undefined) next.set("from", String(where.from));
    setParams(next, { replace: id === document });
  };
  return { document, segment: segmentOf(numberIn(params, "from") ?? line ?? 0), target, current, setCurrent, open };
}
