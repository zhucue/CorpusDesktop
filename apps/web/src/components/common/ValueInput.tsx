import { AutoComplete, type RefSelectProps } from "antd";
import type { AutoCompleteProps } from "antd/es/auto-complete";
import { useState, type Ref } from "react";

/* The library highlights the first choice that begins with what is typed, and the one under the pointer, and Enter and
 * Tab take what is highlighted: 说 became 说明文. With this in front no choice begins with the text, so that only the
 * arrow keys highlight one; they start at the value the field had. */
const MARK = "\0";
const plain = (v: string | undefined) => (v ?? "").replace(MARK, "");

type Props = Omit<AutoCompleteProps<string>, "options" | "onChange" | "onSelect" | "filterOption" | "defaultActiveFirstOption"> & {
  ref?: Ref<RefSelectProps>;
  value: string;
  /** Values in use, offered below: all until something is typed, then those that contain it. Others can be typed. */
  values: string[];
  onChange: (value: string) => void;
  /** A value was chosen with a click, or with the arrow keys and Enter or Tab. */
  onPick?: (value: string) => void;
};

/** One line of text with the values in use below it. What is typed stays as it is unless the user chooses a value. */
export function ValueInput({ value, values, onChange, onPick, ...rest }: Props) {
  const [typed, setTyped] = useState(false);
  const part = value.trim().toLowerCase();
  return (
    <AutoComplete<string>
      {...rest}
      value={value}
      defaultActiveFirstOption={false}
      options={values.filter((v) => !typed || (v !== value && v.toLowerCase().includes(part))).map((v) => ({ value: !typed && v === value ? v : MARK + v, label: v }))}
      popupRender={(list) => <div onMouseMoveCapture={(e) => e.stopPropagation()}>{list}</div>}
      onChange={(v) => {
        setTyped(true);
        onChange(plain(v));
      }}
      onSelect={(v) => onPick?.(plain(v))}
    />
  );
}
