import { countNotes, type Batch } from "./api";

/** "· 失败 n · 取消 n" after "n / m 项完成": 失败 in red, 取消 plain */
export function Notes({ batch }: { batch: Batch }) {
  return (
    <>
      {countNotes(batch).map((t) => (
        <span key={t} className={t.startsWith("失败") ? "hp-count-err" : "muted"}>
          {" "}
          · {t}
        </span>
      ))}
    </>
  );
}
