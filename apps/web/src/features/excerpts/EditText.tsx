import { Input } from "antd";
import { useRef, useState } from "react";
import { DemoGuard } from "../demo/demo";

/**
 * A text that is changed where it stands: a click opens the field; Enter or leaving it saves, Esc puts the text back.
 * `save` says whether the server took it, else the field stays open with what was written. Without `editable` it is
 * plain text.
 */
export function EditText({
  value,
  label,
  empty,
  max,
  required,
  editable,
  className = "",
  save,
}: {
  value: string;
  /** The name of the field and of the button that opens it. */
  label: string;
  /** Stands in for a text that is empty: 写备注. */
  empty?: string;
  max: number;
  required?: boolean;
  editable: boolean;
  className?: string;
  save: (text: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // the field loses the focus as it closes: its text is dealt with once
  const open = useRef(false);

  const close = async (keep: boolean) => {
    if (!open.current) return;
    open.current = false;
    const text = (draft ?? "").trim();
    setDraft(null);
    if (!keep || text === value || (required && !text)) return;
    setSaving(text);
    const saved = await save(text);
    setSaving(null);
    setFailed(!saved);
    if (saved) return;
    open.current = true;
    setDraft(text);
  };

  if (draft !== null)
    return (
      <Input.TextArea
        // after a failure the user may be writing somewhere else
        autoFocus={!failed}
        status={failed ? "error" : undefined}
        autoSize
        size="small"
        className={className}
        aria-label={label}
        maxLength={max}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
        onBlur={() => void close(true)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void close(true);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            void close(false);
          }
        }}
      />
    );
  const text = saving ?? value;
  if (!editable) return text ? <span className={className}>{text}</span> : null;
  return (
    <DemoGuard action="excerpt">
      <button
        type="button"
        className={`ex-edit ${text ? "" : "none"} ${className}`}
        title={label}
        disabled={saving !== null}
        onClick={() => {
          open.current = true;
          setFailed(false);
          setDraft(value);
        }}
      >
        {text || empty}
      </button>
    </DemoGuard>
  );
}
