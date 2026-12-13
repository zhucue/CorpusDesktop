import { Input } from "antd";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../Icon";

/** The text search above a table, `view.q`: runs a moment after the typing stops, or at once on Enter. */
export function TableSearch({ value, onSearch, placeholder, width = 200 }: { value: string; onSearch: (q: string) => void; placeholder: string; width?: number }) {
  const [text, setText] = useState(value);
  const [composing, setComposing] = useState(false);
  const sent = useRef(value);
  const run = (q: string) => {
    if (q === sent.current) return;
    sent.current = q;
    onSearch(q);
  };
  // the search changed elsewhere: 清除筛选, going back
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(value);
  }, [value]);
  const later = useRef(run);
  later.current = run;
  useEffect(() => {
    if (composing) return;
    const t = setTimeout(() => later.current(text.trim()), 400);
    return () => clearTimeout(t);
  }, [text, composing]);
  return (
    <Input
      size="small"
      style={{ width }}
      allowClear
      prefix={<Icon name="search" size={14} className="muted" />}
      placeholder={placeholder}
      aria-label={placeholder}
      maxLength={200}
      value={text}
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}
      onChange={(e) => setText(e.target.value)}
      onPressEnter={() => run(text.trim())}
    />
  );
}
