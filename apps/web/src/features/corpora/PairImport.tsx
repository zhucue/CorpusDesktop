import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { Checkbox, Form, InputNumber, Segmented, Select, Upload, type UploadFile } from "antd";
import { Fragment, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { api, ApiError, errorText, type AlignCheck, type ImportPair } from "../../api";
import { Tip } from "../../components/common";
import { Icon } from "../../components/Icon";
import { fmt } from "../../lib/format";
import {
  allPairedByName,
  chooseFile,
  fileKind,
  matchPairs,
  readLines,
  SIDE_NAMES,
  SIDES,
  type FileKind,
  type LinePair,
  type PairSide,
  type SideKey,
} from "./linePairs";
import { uploadLanguageOptions } from "./UploadDialog";
import { parseUploadLanguage, txtSample, type SampleInfo } from "./zhSegment";

type Mode = "each" | "pairs";
export const PAIRS_HINT = "原文、译文各一份 TXT，或一份两列的 TXT、TSV、CSV、XLSX";

const PAIR_BYTES = 50 * 1024 * 1024;

/** A pair with its check result; language and column as chosen, otherwise as found by the check. */
interface PairView extends LinePair {
  table: boolean;
  report?: AlignCheck;
  sheets?: string[];
  checking: boolean;
  error: unknown;
  retry: () => void;
  ready: boolean;
}

/** The pair as the API takes it; `at` gives a file's place among the files sent. */
function pairBody(p: LinePair, at: (uid: string) => number): ImportPair {
  const side = ({ uid, column, language }: PairSide) => {
    const { language: code, zhScript } = parseUploadLanguage(language);
    return {
      file: at(uid!),
      ...(column === undefined ? {} : { column }),
      ...(language ? { language: code } : {}),
      ...(zhScript === "auto" ? {} : { zh_script: zhScript }),
    };
  };
  return {
    source: side(p.source),
    target: side(p.target),
    ...(p.skipBlank ? { skip_blank: true } : {}),
    ...(p.header === undefined ? {} : { header: p.header }),
    ...(p.sheet ? { sheet: p.sheet } : {}),
  };
}

async function checkPair(files: File[], pair: ImportPair): Promise<AlignCheck> {
  if (files.reduce((n, f) => n + f.size, 0) > PAIR_BYTES) throw new ApiError(422, "PAIR_TOO_LARGE", "一对文件不超过 50 MB，请拆成几份");
  const body = new FormData();
  for (const f of files) body.append("files", f);
  body.append("pair", JSON.stringify(pair));
  return api.post<AlignCheck>("/imports/align-check", body);
}

/** Line-aligned import of one upload batch: the import mode, the pairs and their checks. */
export function usePairImport(files: UploadFile[], setFiles: Dispatch<SetStateAction<UploadFile[]>>) {
  // picked: the user's own choice, which the file names no longer change
  const [picked, setPicked] = useState<Mode | null>(null);
  const [auto, setAuto] = useState(false);
  const active = (picked ?? (auto ? "pairs" : "each")) === "pairs";
  const [kinds, setKinds] = useState<Record<string, FileKind>>({});
  const [pairs, setPairs] = useState<LinePair[]>([]);
  // the last result of a pair stays in view while the next check runs, and the worksheets also where one cannot be read
  const last = useRef(new Map<number, AlignCheck>());
  const books = useRef(new Map<number, string[]>());

  const fileOf = (uid: string | null) => files.find((f) => f.uid === uid)?.originFileObj as File | undefined;
  const filesKey = files.map((f) => f.uid).join("|");
  useEffect(() => {
    if (!active) return;
    let stale = false;
    void Promise.all(
      files.map(async (f) => ({ uid: f.uid, name: f.name, kind: kinds[f.uid] ?? (await fileKind(f.originFileObj as File).catch(() => "text" as const)) })),
    ).then((list) => {
      if (stale) return;
      setKinds(Object.fromEntries(list.map((f) => [f.uid, f.kind])));
      setPairs((prev) => matchPairs(prev, list));
    });
    return () => {
      stale = true;
    };
  }, [active, filesKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const checks = useQueries({
    queries: pairs.map((p) => {
      const list = [...new Set([p.source.uid, p.target.uid])];
      const sent = list.map(fileOf).filter((f): f is File => !!f);
      const enabled = active && !list.includes(null) && sent.length === list.length;
      const body = enabled ? pairBody(p, (uid) => list.indexOf(uid)) : null;
      return {
        queryKey: ["align-check", ...list, body],
        enabled,
        staleTime: Infinity,
        retry: (n: number, e: Error) => n < 1 && e instanceof ApiError && (e.status === 0 || e.status >= 500),
        queryFn: async () => {
          // other tables have none
          const keep = (sheets: string[] | undefined) => sheets?.length && books.current.set(p.id, sheets);
          try {
            const report = await checkPair(sent, body!);
            last.current.set(p.id, report);
            keep(report.sheets);
            return report;
          } catch (e) {
            if (e instanceof ApiError) keep(e.details?.sheets);
            throw e;
          }
        },
        placeholderData: () => last.current.get(p.id),
      };
    }),
  });

  const views = pairs.map((p, i): PairView => {
    const q = checks[i];
    const complete = !!p.source.uid && !!p.target.uid;
    const report = complete ? q.data : undefined;
    const side = (k: SideKey): PairSide => ({
      uid: p[k].uid,
      language: p[k].language ?? report?.[k].language ?? undefined,
      column: p[k].column ?? report?.[k].column,
    });
    const checking = complete && (q.isFetching || q.isPlaceholderData);
    const v = { ...p, source: side("source"), target: side("target") };
    return {
      ...v,
      header: p.header ?? report?.header,
      sheet: p.sheet ?? report?.sheet ?? undefined,
      table: complete && p.source.uid === p.target.uid,
      report,
      sheets: books.current.get(p.id),
      checking,
      error: checking ? null : q.error,
      retry: () => void q.refetch(),
      ready: complete && !checking && !!q.data && !q.data.problems.length && !!v.source.language && !!v.target.language,
    };
  });

  const known = files.every((f) => kinds[f.uid]) && pairs.every((p) => SIDES.every((k) => p[k].uid === null || !!fileOf(p[k].uid)));
  const inPair = (uid: string) => pairs.some((p) => p.source.uid === uid || p.target.uid === uid);
  const free = known ? files.filter((f) => !inPair(f.uid)) : [];
  const unpaired = free.filter((f) => kinds[f.uid] !== "other");
  const unsupported = free.filter((f) => kinds[f.uid] === "other");

  // Chinese word segmentation: only the Chinese sides are sampled
  const zh = views.flatMap((v) => SIDES.filter((k) => v[k].language && parseUploadLanguage(v[k].language).language === "zh").map((k) => ({ v, k })));
  const zhLanguages = [...new Set(zh.map(({ v, k }) => v[k].language))];
  const columns = zh
    .filter(({ v }) => v.table)
    .map(({ v, k }) => ({ name: fileOf(v[k].uid)?.name ?? "", text: (v.report?.rows ?? []).map((r) => r[v[k].column ?? 0] ?? "").join("\n") }));
  const columnsKey = JSON.stringify(columns);
  const samples = useMemo<SampleInfo[]>(() => columns.map((c) => txtSample(c.name, c.text)), [columnsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const update = (id: number, patch: (p: LinePair) => Partial<LinePair>) => setPairs((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch(p) } : p)));
  return {
    active,
    auto: auto && picked === null,
    pick: setPicked,
    /** For the file picker: names that all pair up turn the dialog to line-aligned import. */
    changeFiles: (next: UploadFile[]) => {
      setFiles(next);
      if (!next.length) setAuto(false);
      else if (allPairedByName(next)) setAuto(true);
    },
    reset: () => {
      setPicked(null);
      setAuto(false);
      setPairs([]);
      last.current.clear();
      books.current.clear();
    },
    views,
    files,
    texts: files.filter((f) => kinds[f.uid] === "text"),
    unpaired,
    unsupported,
    fileOf,
    update,
    choose: (id: number | null, key: SideKey, uid: string) => setPairs((prev) => chooseFile(prev, id, key, uid)),
    remove: (uids: (string | null)[]) => {
      setPairs((prev) => prev.filter((p) => !uids.includes(p.source.uid) && !uids.includes(p.target.uid)));
      setFiles((prev) => prev.filter((f) => !uids.includes(f.uid)));
    },
    /** Another version of one side's file: the pair, its language and all other pairs stay. */
    reselect: (id: number, key: SideKey, file: File & { uid: string }) => {
      const old = pairs.find((p) => p.id === id)?.[key].uid;
      setFiles((prev) => prev.map((f) => (f.uid === old ? { uid: file.uid, name: file.name, size: file.size, originFileObj: file as UploadFile["originFileObj"] } : f)));
      update(id, (p) => ({ [key]: { ...p[key], uid: file.uid } }));
    },
    swap: () =>
      setPairs(views.map(({ id, source, target, header, sheet, skipBlank, open }) => ({ id, source: target, target: source, header, sheet, skipBlank, open }))),
    checking: active && files.length > 0 && (!known || views.some((v) => v.checking)),
    ready: !active || (known && files.length > 0 && free.length === 0 && views.every((v) => v.ready)),
    zhFiles: zh.filter(({ v }) => !v.table).flatMap(({ v, k }) => fileOf(v[k].uid) ?? []),
    // 简体 or 繁体 chosen for a pair: which dictionary is used needs no word
    zhLanguage: zh.length ? (zhLanguages.find((l) => l !== "zh") ?? "zh") : undefined,
    zhSamples: active && files.length ? samples : undefined,
    body: (): ImportPair[] | undefined => (active ? views.map((v) => pairBody(v, (uid) => files.findIndex((f) => f.uid === uid))) : undefined),
  };
}

type PairImport = ReturnType<typeof usePairImport>;

export function ImportModeField({ state }: { state: PairImport }) {
  return (
    <Form.Item label="导入方式">
      <Segmented<Mode>
        aria-label="导入方式"
        value={state.active ? "pairs" : "each"}
        onChange={state.pick}
        options={[
          { value: "each", label: "逐个文件" },
          { value: "pairs", label: "按行对齐的双语" },
        ]}
      />
      {state.auto && (
        <div className="alert info zh-seg-alert" role="status" style={{ marginTop: 8 }}>
          <span className="grow">文件名成对，已按双语导入</span>
          <button className="btn xs" type="button" onClick={() => state.pick("each")}>
            改为逐个文件
          </button>
        </div>
      )}
    </Form.Item>
  );
}

const languageLabel = (value: string | undefined) => uploadLanguageOptions.find((o) => o.value === value)?.label;

/** The pairs with their languages, columns and check results. */
export function PairFields({ state }: { state: PairImport }) {
  const { views, files, texts, unpaired, unsupported, checking } = state;
  // once new files are checked, the first pair to mend comes into view, or the files left over, or the list
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef("");
  const filesKey = files.map((f) => f.uid).join("|");
  useEffect(() => {
    if (checking || shown.current === filesKey || !root.current) return;
    shown.current = filesKey;
    const bad = root.current.querySelector("tr.bad");
    if (bad) bad.scrollIntoView?.({ block: "start" });
    else (root.current.querySelector(".pair-free") ?? root.current).scrollIntoView?.({ block: "nearest" });
  });
  if (!state.active || (!views.length && !unpaired.length && !unsupported.length)) return null;
  // two files of the same name are told apart by their language
  const label = (f: UploadFile) => {
    const side = views.flatMap((v) => SIDES.map((k) => v[k])).find((s) => s.uid === f.uid);
    const language = files.some((g) => g !== f && g.name === f.name) && languageLabel(side?.language);
    return language ? `${f.name} · ${language.replace("（自动）", "")}` : f.name;
  };
  const isFree = (f: UploadFile) => unpaired.includes(f);
  const options = [...texts.filter(isFree), ...texts.filter((f) => !isFree(f))].map((f) => ({ value: f.uid, label: label(f) }));
  const fileSelect = (id: number | null, k: SideKey, uid: string | null) => (
    <Select
      size="small"
      aria-label={SIDE_NAMES[k]}
      placeholder={`选择${SIDE_NAMES[k]}`}
      value={uid}
      options={options}
      popupMatchSelectWidth={false}
      onChange={(v: string) => state.choose(id, k, v)}
    />
  );
  return (
    <div className="pair-map" ref={root}>
      {(views.length > 0 || unpaired.length > 1) && (
        <table className="pair-table">
          <colgroup>
            <col style={{ width: "28%" }} />
            <col style={{ width: "28%" }} />
            <col />
            <col style={{ width: 44 }} />
          </colgroup>
          <thead>
            <tr>
              <th>原文</th>
              <th>译文</th>
              <th colSpan={2}>
                <div className="pair-head">
                  检查结果
                  <button className="btn xs" type="button" disabled={!views.length || checking} onClick={state.swap}>
                    <Icon name="arrowleftright" size={12} />
                    交换原文与译文
                  </button>
                </div>
              </th>
            </tr>
          </thead>
          <tbody>
            {views.map((v) => (
              <PairRow key={v.id} view={v} state={state} fileSelect={fileSelect} />
            ))}
            {unpaired.length > 1 && views.every((v) => v.source.uid && v.target.uid) && (
              <tr>
                {SIDES.map((k) => (
                  <td key={k}>{fileSelect(null, k, null)}</td>
                ))}
                <td colSpan={2} />
              </tr>
            )}
          </tbody>
        </table>
      )}
      {unpaired.length > 0 && (
        <div className="pair-free" role="alert">
          未配对：
          {unpaired.map((f) => (
            <FileChip key={f.uid} name={label(f)} onRemove={() => state.remove([f.uid])} />
          ))}
        </div>
      )}
      {unsupported.map((f) => (
        <div className="pair-free" role="alert" key={f.uid}>
          <FileChip name={f.name} onRemove={() => state.remove([f.uid])} />
          {/\.tmx$/i.test(f.name) ? "TMX 自带对齐，请改为逐个文件" : "按行对齐只支持 TXT、TSV、CSV、XLSX"}
        </div>
      ))}
    </div>
  );
}

function FileChip({ name, onRemove }: { name: string; onRemove: () => void }) {
  return (
    <span className="pair-chip">
      {name}
      <button type="button" aria-label={`移除 ${name}`} onClick={onRemove}>
        <Icon name="x" size={12} />
      </button>
    </span>
  );
}

function PairRow({
  view,
  state,
  fileSelect,
}: {
  view: PairView;
  state: PairImport;
  fileSelect: (id: number | null, k: SideKey, uid: string | null) => ReactNode;
}) {
  const { id, table, report, error, checking } = view;
  const file = state.fileOf(view.source.uid);
  const mismatch = !!report && report.source.lines !== report.target.lines;
  // a file the server cannot read has no lines to show, only the buttons to choose it again
  const open = !table && !!view.source.uid && !!view.target.uid && (view.open ?? (mismatch || !!error));
  const setSide = (k: SideKey, patch: Partial<PairSide>) => state.update(id, (p) => ({ [k]: { ...p[k], ...patch } }));
  const setColumn = (k: SideKey, column: number) => {
    const other = k === "source" ? "target" : "source";
    const next = { uid: view[k].uid, column };
    // the other side's column: the two change places
    state.update(id, () => (view[other].column === column ? { [k]: view[other], [other]: view[k] } : { [k]: next, [other]: view[other] }));
  };
  return (
    <>
      <tr className={[(open || table) && "joined", (error || (!checking && report?.problems.length)) && "bad"].filter(Boolean).join(" ")}>
        {SIDES.map((k) => (
          <td key={k}>
            <div className="pair-side">
              {table ? (
                <Select
                  size="small"
                  aria-label={`${SIDE_NAMES[k]}列`}
                  placeholder={`选择${SIDE_NAMES[k]}列`}
                  value={view[k].column}
                  options={(report?.columns ?? []).map((c, i) => ({ value: i, label: c ? `第 ${i + 1} 列 · ${c}` : `第 ${i + 1} 列` }))}
                  popupMatchSelectWidth={false}
                  onChange={(c: number) => setColumn(k, c)}
                />
              ) : (
                fileSelect(id, k, view[k].uid)
              )}
              <Select
                size="small"
                aria-label={`${SIDE_NAMES[k]}语言`}
                placeholder="请选择语言"
                disabled={!view.source.uid || !view.target.uid}
                value={view[k].language}
                status={report && !checking && !view[k].language ? "error" : undefined}
                options={uploadLanguageOptions.slice(1)}
                onChange={(language: string) => setSide(k, { language })}
              />
            </div>
          </td>
        ))}
        <td>
          <div className="pair-result">
            <CheckResult view={view} />
            {!table && report && (
              <button className="btn xs" type="button" aria-expanded={open} onClick={() => state.update(id, () => ({ open: !open }))}>
                {open ? "收起对照" : "查看对照"}
              </button>
            )}
          </div>
        </td>
        <td className="pair-x">
          <Tip title="移除">
            <button className="btn ghost icon xs" type="button" aria-label="移除这一对" onClick={() => state.remove([view.source.uid, view.target.uid])}>
              <Icon name="x" size={14} />
            </button>
          </Tip>
        </td>
      </tr>
      {table && file && (
        <tr>
          <td colSpan={4}>
            <TableOptions view={view} file={file} update={(patch) => state.update(id, () => patch)} />
          </td>
        </tr>
      )}
      {open && (
        <tr>
          <td colSpan={4}>
            <ComparePanel view={view} state={state} />
          </td>
        </tr>
      )}
    </>
  );
}

function CheckResult({ view: { source, target, report, checking, error, retry } }: { view: PairView }) {
  if (!source.uid || !target.uid) return <div className="grow" />;
  if (checking) return <div className="grow muted">正在检查…</div>;
  if (error)
    return (
      <>
        <div className="grow pair-err" role="alert">
          {errorText(error)}
        </div>
        {!(error instanceof ApiError && error.status === 422) && (
          <button className="btn xs" type="button" onClick={retry}>
            重试
          </button>
        )}
      </>
    );
  if (!report) return null;
  const problems = [...new Set(report.problems.map((p) => p.message))];
  return (
    <div className="grow">
      {problems.map((m) => (
        <div className="pair-err" role="alert" key={m}>
          {m}
        </div>
      ))}
      {!problems.length && <div>两侧各 {fmt(report.source.lines)} 行</div>}
      {report.warnings.map((w) => (
        <div className="pair-warn" key={w.message}>
          {w.message}
        </div>
      ))}
    </div>
  );
}

/** File name, worksheet and header row of a two-column file, with its first five rows in the chosen columns. */
function TableOptions({ view, file, update }: { view: PairView; file: File; update: (patch: Partial<LinePair>) => void }) {
  const { source, target, header, report, sheets } = view;
  const rows = report?.rows ?? [];
  return (
    <div className="pair-panel">
      <div className="pair-bar">
        <b className="ellipsis" title={file.name}>
          {file.name}
        </b>
        {sheets && (
          <label className="pair-field">
            工作表
            <Select
              size="small"
              aria-label="工作表"
              placeholder="选择工作表"
              value={view.sheet}
              options={sheets.map((s) => ({ value: s, label: s }))}
              popupMatchSelectWidth={false}
              style={{ minWidth: 120 }}
              onChange={(sheet: string) => update({ sheet, header: undefined, source: { uid: source.uid }, target: { uid: target.uid } })}
            />
          </label>
        )}
        {report && (
          <Checkbox checked={!!header} onChange={(e) => update({ header: e.target.checked })}>
            第一行是列名
          </Checkbox>
        )}
      </div>
      {rows.length > 0 && (
        <LineTable
          rows={rows.map((r, i) => {
            const n = i + 1 + Number(!!report?.header);
            return { source: [n, r[source.column ?? 0] ?? ""], target: [n, r[target.column ?? 1] ?? ""] };
          })}
        />
      )}
    </div>
  );
}

type Line = [number, string];
interface LineRow {
  source?: Line;
  target?: Line;
  className?: string;
}

/** Line number, source and target; `both`: each side with its own number (blank lines left out). */
function LineTable({ rows, both }: { rows: LineRow[]; both?: boolean }) {
  return (
    <table className="pair-lines">
      <thead>
        <tr>
          <th className="n">行号</th>
          <th>原文</th>
          {both && <th className="n">行号</th>}
          <th>译文</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.source?.[0]}-${r.target?.[0]}`} className={r.className}>
            <td className="n">{both ? r.source?.[0] : (r.source ?? r.target)?.[0]}</td>
            {SIDES.map((k) => (
              <Fragment key={k}>
                {both && k === "target" && <td className="n">{r.target?.[0]}</td>}
                <td>
                  <div className="pair-line" title={r[k]?.[1]}>
                    {r[k]?.[1]}
                  </div>
                </td>
              </Fragment>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const AROUND = 10;
const STEP = 20;

/** The two texts side by side, to find the line where they come apart (contracts/p15-import.md §3.4). */
function ComparePanel({ view, state }: { view: PairView; state: PairImport }) {
  const { id, report, checking, skipBlank } = view;
  const [source, target] = SIDES.map((k) => state.fileOf(view[k].uid));
  const texts = useQuery({
    queryKey: ["pair-lines", view.source.uid, view.target.uid, report?.source.encoding, report?.target.encoding],
    enabled: !checking && !!source && !!target && !!report?.source.encoding && !!report.target.encoding,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    placeholderData: keepPreviousData,
    queryFn: () => Promise.all([readLines(source!, report!.source.encoding!), readLines(target!, report!.target.encoding!)]),
  });
  const rows = useMemo<LineRow[]>(() => {
    if (!texts.data) return [];
    const [a, b] = texts.data.map((lines) => lines.map((t, i): Line => [i + 1, t]).filter(([, t]) => t || !skipBlank));
    return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => ({ source: a[i], target: b[i] }));
  }, [texts.data, skipBlank]);

  // neighbouring lines missing together are one place
  const shifts = (report?.shifts ?? []).map((s) => s.from).filter((n, i, all) => i === 0 || n - all[i - 1] > 1);
  const [place, setPlace] = useState(0);
  const [line, setLine] = useState(1);
  useEffect(() => {
    setPlace(0);
    setLine(report?.shifts[0]?.from ?? report?.warnings.find((w) => w.lines.length)?.lines[0] ?? 1);
  }, [report]);

  const number = (r: LineRow | undefined) => (r?.source ?? r?.target)?.[0] ?? 1;
  const found = rows.findIndex((r) => number(r) >= line);
  const current = found < 0 ? rows.length - 1 : found;
  const go = (index: number) => setLine(number(rows[Math.min(Math.max(index, 0), rows.length - 1)]));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = box.current?.querySelector<HTMLElement>("tr.current");
    if (row) box.current!.scrollTop = row.offsetTop - (box.current!.clientHeight - row.offsetHeight) / 2;
  }, [current, rows]);

  const gap = report ? Math.abs(report.source.lines - report.target.lines) : 0;
  const uneven = gap > 0 || !!report?.warnings.some((w) => w.code === "ONE_SIDED");
  const jump = (i: number) => {
    setPlace(i);
    setLine(shifts[i]);
  };
  return (
    <div className="pair-panel">
      <div className="pair-bar">
        <span className="grow">
          {shifts.length > 0 ? `可能从第 ${shifts[place] ?? shifts[0]} 行附近开始错开` : gap > 10 ? `两侧相差 ${fmt(gap)} 行，请先确认是同一篇` : null}
        </span>
        {shifts.length > 1 && (
          <>
            <button className="btn xs" type="button" disabled={place === 0} onClick={() => jump(place - 1)}>
              上一处
            </button>
            <button className="btn xs" type="button" disabled={place >= shifts.length - 1} onClick={() => jump(place + 1)}>
              下一处
            </button>
          </>
        )}
        {SIDES.map((k) => (
          <Upload
            key={k}
            accept=".txt"
            showUploadList={false}
            beforeUpload={(f) => {
              state.reselect(id, k, f);
              return Upload.LIST_IGNORE;
            }}
          >
            <button className="btn xs" type="button">
              重新选择{SIDE_NAMES[k]}
            </button>
          </Upload>
        ))}
      </div>
      {report && (skipBlank || (report.nonblank !== null && uneven)) && (
        <div className="pair-bar">
          {report.nonblank !== null && <span>去掉空行后两侧都是 {fmt(report.nonblank)} 行</span>}
          <button className="btn xs" type="button" onClick={() => state.update(id, () => ({ skipBlank: !skipBlank, open: true }))}>
            {skipBlank ? "恢复空行" : "忽略空行"}
          </button>
        </div>
      )}
      {texts.error && <div className="pair-err">{errorText(texts.error)}</div>}
      {report && (rows.length > 0 || texts.isLoading) && (
        <>
          <div className="pair-scroll" ref={box} tabIndex={0} aria-label="左右对照">
            <LineTable
              both={skipBlank}
              rows={rows.slice(Math.max(current - AROUND, 0), current + AROUND + 1).map((r, i) => {
                const index = Math.max(current - AROUND, 0) + i;
                return { ...r, className: [index === current && "current", !skipBlank && shifts.includes(index + 1) && "shift"].filter(Boolean).join(" ") };
              })}
            />
          </div>
          <div className="pair-bar">
            <label className="pair-field">
              到第
              <InputNumber size="small" min={1} max={rows.length ? number(rows[rows.length - 1]) : undefined} precision={0} value={line} onChange={(n) => n && setLine(n)} aria-label="行号" />
              行
            </label>
            <button className="btn xs" type="button" disabled={current <= 0} onClick={() => go(current - STEP)}>
              前 20 行
            </button>
            <button className="btn xs" type="button" disabled={current === rows.length - 1} onClick={() => go(current + STEP)}>
              后 20 行
            </button>
          </div>
        </>
      )}
    </div>
  );
}
