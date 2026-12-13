/** A choice of a few, side by side: 文档 / 待办, 本篇 / 全层, the pages of a layer. */
export function Seg<T extends string>({ label, value, options, onChange, large }: { label: string; value: T; options: { value: T; label: React.ReactNode }[]; onChange: (v: T) => void; large?: boolean }) {
  return (
    <div className={`cd-seg${large ? " lg" : ""}`} role="tablist" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
