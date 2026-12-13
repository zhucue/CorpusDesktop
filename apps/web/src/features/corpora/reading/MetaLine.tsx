import { Popover } from "antd";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Doc } from "../../../api";
import { Icon } from "../../../components/Icon";
import { fmt } from "../../../lib/format";
import { fieldLabel, rowIndexField } from "../../search/fields";
import { languageText } from "../CorpusMeta";
import { cellText } from "../documents/data";

const value = (v: unknown): ReactNode => {
  const text = cellText(v);
  return /^https?:\/\/\S+$/i.test(text) ? (
    <a href={text} target="_blank" rel="noreferrer">
      {text}
    </a>
  ) : (
    text
  );
};

/** 42 句 · 812 词 · 英语 · 年份 1994 · 体裁 新闻 on one line; what does not fit is listed under 全部. */
export default function MetaLine({ doc }: { doc: Doc }) {
  const line = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = line.current!;
    const measure = () => setCut(el.scrollWidth > el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc]);

  const size = [`${fmt(doc.sentences)} 句`, doc.tokens != null && `${fmt(doc.tokens)} 词`, doc.language && languageText(doc.language)].filter(Boolean).join(" · ");
  const fields = Object.entries(doc.metadata).filter(([field, v]) => !rowIndexField(field) && cellText(v));
  return (
    <div className="rp-meta">
      <div className="ellipsis tnum" ref={line}>
        {size}
        {fields.map(([field, v]) => (
          <span key={field}>
            {" · "}
            {fieldLabel(field)} {value(v)}
          </span>
        ))}
      </div>
      {cut && (
        <Popover
          trigger="click"
          placement="bottomRight"
          arrow={false}
          content={
            <dl className="kv rp-fields">
              {fields.map(([field, v]) => (
                <div key={field}>
                  <dt>{fieldLabel(field)}</dt>
                  <dd>{value(v)}</dd>
                </div>
              ))}
            </dl>
          }
        >
          <button type="button" className="rp-all">
            全部
            <Icon name="down" size={12} />
          </button>
        </Popover>
      )}
    </div>
  );
}
