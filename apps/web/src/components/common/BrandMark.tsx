/**
 * The brand mark: a concordance line (left contexts, the node column, right contexts) in white on the accent
 * square (`.brand-mark`, sized by its page). `size` is the glyph size in px. public/favicon.svg draws the same glyph.
 */
export function BrandMark({ size = 20 }: { size?: number }) {
  return (
    <span className="brand-mark" aria-hidden>
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" focusable="false">
        <rect x="8.4" y="2.5" width="3.2" height="15" rx="1.6" fill="currentColor" />
        <path
          d="M2.6 6h3.5M4.1 10h2M1.6 14h4.5M13.9 6h2.5M13.9 10h4.3M13.9 14h1.5"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          opacity=".72"
        />
      </svg>
    </span>
  );
}
