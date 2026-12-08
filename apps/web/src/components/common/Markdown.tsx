import DOMPurify from "dompurify";
import { Marked, Tokenizer } from "marked";
import { useMemo } from "react";

/** Full-width punctuation, CJK symbols, curly quotes, dashes and ellipses: a bare URL ends before them. */
const URL_END = /[—‘-”…　-〿＀-￯]/;

/**
 * GFM autolinks stop only at spaces, so "链接：https://a.org/x；许可：CC" linked "https://a.org/x；许可：CC". The URL is cut
 * at the first such character; the rest stays text.
 */
const md = new Marked({
  async: false,
  gfm: true,
  breaks: true,
  tokenizer: {
    url(src) {
      const t = Tokenizer.prototype.url.call(this, src);
      if (!t || t.type !== "link") return t;
      const cut = t.raw.search(URL_END);
      if (cut <= 0) return t;
      const text = t.raw.slice(0, cut);
      const scheme = t.href.endsWith(t.text) ? t.href.slice(0, t.href.length - t.text.length) : "";
      return { ...t, raw: text, text, href: scheme + text, tokens: [{ type: "text", raw: text, text, escaped: false }] };
    },
  },
});

/** The body without a leading H1 that repeats the title shown in the card or dialog head. */
export function withoutTitleHeading(body: string, title: string): string {
  const m = /^\s*#[ \t]+(.+?)[ \t#]*(?:\n|$)/.exec(body);
  return m && m[1].trim() === title.trim() ? body.slice(m[0].length).replace(/^\s*\n/, "") : body;
}

/** Markdown → sanitized HTML (GFM tables, line breaks). */
export function markdownHtml(text: string): string {
  const html = md.parse(text ?? "") as string;
  return DOMPurify.sanitize(html);
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => markdownHtml(text), [text]);
  return <div className={`md ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: html }} />;
}
