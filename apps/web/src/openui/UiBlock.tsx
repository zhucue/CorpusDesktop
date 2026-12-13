import { type ElementNode, type ParseResult, Renderer } from "@openuidev/react-lang";
import { useState } from "react";
import { z } from "zod/v4";
import { OutdatedNote } from "../components/common";
import { ErrorBoundary } from "../components/common/ErrorBoundary";
import { COMPONENTS, libraryFor, RENDERERS } from "./library";

/** JSON fallback: `{component, props}` (or an array of them). Returns null when the text is not that shape. */
export function parseJsonBlock(text: string): { component: string; props: Record<string, unknown> }[] | null {
  const t = text.trim();
  if (!t.startsWith("{") && !t.startsWith("[")) return null;
  try {
    const v: unknown = JSON.parse(t);
    const list = Array.isArray(v) ? v : [v];
    if (list.every((x) => x && typeof x === "object" && typeof (x as { component?: unknown }).component === "string")) {
      return list.map((x) => ({ component: (x as { component: string }).component, props: ((x as { props?: object }).props ?? {}) as Record<string, unknown> }));
    }
    return null;
  } catch {
    return null;
  }
}

/** A JSON block has every field its component cannot do without. */
function complete(component: string, props: Record<string, unknown>): boolean {
  const shape = COMPONENTS.find((c) => c.name === component)?.props.shape ?? {};
  return Object.entries(shape).every(([k, t]) => props[k] != null || z.safeParse(t as z.ZodType, props[k]).success);
}

const elements = (v: unknown): ElementNode[] =>
  Array.isArray(v)
    ? v.flatMap(elements)
    : v && typeof v === "object"
      ? [...((v as ElementNode).type === "element" ? [v as ElementNode] : []), ...Object.values(v).flatMap(elements)]
      : [];

/** Whether a finished program shows all its cards. The parser drops a card whose parameters do not fit, and the rows
 * that do not; a slip in an optional field or in one of the rows leaves the card. */
function drawn({ root, rootExpression, meta }: ParseResult): boolean {
  if (!root) return !!rootExpression;
  const cards = elements(root);
  return meta.errors
    .filter((e) => ["type-mismatch", "missing-required", "null-required"].includes(e.code))
    .every((e) => {
      const own = cards.filter((c) => c.typeName === e.component);
      const field = e.path.split("/")[1];
      return own.length > 0 && !own.some((c) => Array.isArray(c.props[field]) && !(c.props[field] as unknown[]).length);
    });
}

const UNREADABLE_TEXT = "结果卡未能显示，请重新生成";

/** The program is written wrong: no card in it, cut short, a name that stands for nothing, or one object in place of a
 * list. A card from an earlier version reads well and only has other parameters. */
const unreadable = ({ meta }: ParseResult): boolean =>
  !meta.statementCount ||
  meta.incomplete ||
  meta.unresolved.length > 0 ||
  meta.errors.some((e) => e.code === "no-root" || /expects (array but got object|object but got array)/.test(e.message));

/** A program in OpenUI Lang; once it is finished, one line in place of what cannot be drawn. */
function Program({ lang, streaming }: { lang: string; streaming: boolean }) {
  // of the finished program only: one still being written is cut short
  const [finished, setFinished] = useState<{ lang: string; result: ParseResult | null } | null>(null);
  const [threw, setThrew] = useState<string | null>(null);
  const result = finished?.lang === lang ? finished.result : null;
  const failed = !streaming && (threw === lang || (!!result && !drawn(result)));
  // a card without its rows gives way to the line; what else a layout holds stays
  const single = COMPONENTS.some((c) => c.name === result?.root?.typeName);
  return (
    <>
      {!(failed && single) && (
        <Renderer
          response={lang}
          library={libraryFor(lang)}
          isStreaming={streaming}
          onParseResult={(r) => !streaming && setFinished({ lang, result: r })}
          onError={(errors) => {
            for (const e of errors) console.warn(`[openui] ${e.source}/${e.code}: ${e.message}`);
            if (errors.some((e) => e.source === "runtime")) setThrew(lang);
          }}
        />
      )}
      {failed && <OutdatedNote text={result && unreadable(result) ? UNREADABLE_TEXT : undefined} />}
    </>
  );
}

/**
 * One `ui` message part. OpenUI Lang (the agent's format) renders through the official renderer;
 * a JSON `{component, props}` block renders the same registered components directly.
 */
export default function UiBlock({ lang, streaming, index = 0 }: { lang: string; streaming?: boolean; index?: number }) {
  const json = parseJsonBlock(lang);
  if (json) {
    return (
      <>
        {json.map((b, i) => {
          const C = RENDERERS[b.component] as React.FC<Record<string, unknown>> | undefined;
          return (
            <div key={i} style={{ ["--i" as string]: index + i }} className="ui-block">
              <ErrorBoundary resetKey={lang} fallback={<OutdatedNote />}>
                {!C ? <div className="callout warning">未注册的组件：{b.component}</div> : complete(b.component, b.props) ? <C {...b.props} /> : <OutdatedNote />}
              </ErrorBoundary>
            </div>
          );
        })}
      </>
    );
  }
  const trimmed = lang.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    // Incomplete JSON while streaming.
    return streaming ? <span className="skel h28" /> : <OutdatedNote text={UNREADABLE_TEXT} />;
  }
  return (
    <div className="ui-block" style={{ ["--i" as string]: index }}>
      <ErrorBoundary resetKey={lang} fallback={<OutdatedNote />}>
        <Program lang={lang} streaming={!!streaming} />
      </ErrorBoundary>
    </div>
  );
}
