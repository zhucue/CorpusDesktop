import { useState } from "react";
import { useTheme } from "../../theme/theme";
import { Tip } from "../common";
import { Icon } from "../Icon";

/** 深色 / 浅色 at the top right of the pages outside the workspace (login, change password, invite). */
export function ThemeCorner() {
  const { mode, toggle } = useTheme();
  const [spun, setSpun] = useState(false);
  return (
    <Tip title="深色 / 浅色">
      <button
        className={`btn ghost icon theme-btn theme-corner ${spun ? "spin-once" : ""}`}
        type="button"
        aria-label="切换深色模式"
        onClick={() => {
          toggle();
          setSpun((s) => !s);
        }}
      >
        <Icon name={mode === "dark" ? "moon" : "sun"} />
      </button>
    </Tip>
  );
}
