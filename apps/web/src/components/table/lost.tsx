import { App } from "antd";
import { COPIED, COPY_FAILED, copyText } from "../../lib/clipboard";
import type { Lost } from "./store";

/** Says that a change was not saved when its cell is no longer there to show it. Stays until it is closed, also on
 * other pages of the app, with what was typed. */
export function useLostNotice() {
  const { message, notification } = App.useApp();
  return ({ row, column, text, reason }: Lost) =>
    notification.error({
      message: `「${row}」的${column}没有保存`,
      description: (reason || text) && (
        <>
          {reason && <div>{reason}</div>}
          {text && (
            <>
              <div className="et-lost">{text}</div>
              <button type="button" className="btn xs" onClick={() => void copyText(text).then((ok) => (ok ? message.success(COPIED) : message.error(COPY_FAILED)))}>
                复制
              </button>
            </>
          )}
        </>
      ),
      duration: 0,
      // the page numbers are at the right
      placement: "bottom",
    });
}
