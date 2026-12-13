import { useQueryClient } from "@tanstack/react-query";
import { App } from "antd";
import { useEffect } from "react";
import { Link } from "react-router";
import type { User } from "../../api";
import { fmt } from "../../lib/format";
import { unsavedIn } from "../../lib/unsaved";

/** Asks before the tab closes while something of the user is not saved. Tells of what failed after its page was left, and
 * again to a user who then stays: the browser's question does not say what it is about. */
export function Unsaved() {
  const qc = useQueryClient();
  const { message } = App.useApp();
  useEffect(() => {
    const book = unsavedIn(qc);
    const leaving = (e: BeforeUnloadEvent) => {
      const user = qc.getQueryData<User>(["me"])?.id;
      for (const queue of book.queues.values()) {
        if (queue.user !== user || !queue.all().length) continue;
        e.preventDefault();
        const lost = queue.lost();
        if (lost) book.tell(lost);
      }
    };
    window.addEventListener("beforeunload", leaving);
    book.tell = ({ key, name, count, to }) =>
      void message.error({
        key,
        duration: 10,
        content: (
          <span className="ins-done">
            「{name}」有 {fmt(count)} 处没有保存
            <Link to={to} onClick={() => message.destroy(key)}>
              去处理
            </Link>
          </span>
        ),
      });
    return () => {
      window.removeEventListener("beforeunload", leaving);
      book.tell = () => {};
    };
  }, [qc, message]);
  return null;
}
