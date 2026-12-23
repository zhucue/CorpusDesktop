import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Input, Popconfirm } from "antd";
import { useState } from "react";
import { Link } from "react-router";
import { api, errorText } from "../../api";
import { Empty, ErrorAlert, RelTime, Skeleton } from "../../components/common";
import { Icon } from "../../components/Icon";
import { downloadFile } from "../../lib/download";
import { fmt, fmtShortTime, fmtTime } from "../../lib/format";
import { NameDialog } from "../results/NameDialog";
import { BATCH_STATE, BATCH_TAG, finished, helperKeys, helperRoutes, lastSeen, total, useDevices, useMyBatches, type HelperDevice } from "./api";
import { Notes } from "./Notes";
import "./helper.css";

/** 8 letters and digits, shown as XXXX-XXXX; typed in any case, with or without the dash. */
export const pairCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

function DownloadCard() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const download = async () => {
    setBusy(true);
    setFailed(null);
    try {
      await downloadFile("/api/helper/download", "桌面助手.zip");
    } catch (e) {
      setFailed(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card" aria-label="下载桌面助手">
      <div className="card-head">
        <h2>下载桌面助手</h2>
      </div>
      <div className="set-body col" style={{ gap: 12 }}>
        <p className="hp-text">
          在你的 Windows 电脑上运行 AntConc，按平台的复现步骤建库、设置、运行，截图并导出，结果传回平台自动核对。需要本机已安装 AntConc 4.4.1 或 4.4.2。
        </p>
        <div className="row" style={{ gap: 10 }}>
          <button className="btn p" type="button" disabled={busy} onClick={() => void download()}>
            {busy ? <span className="spin" /> : <Icon name="download" size={14} />}
            下载桌面助手（Windows）
          </button>
          <span className="small muted">解压后运行 启动桌面助手.cmd，把窗口里的配对码填到下面</span>
        </div>
        {failed && <span className="hp-err">{failed}</span>}
      </div>
    </section>
  );
}

function PairCard() {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const [code, setCode] = useState("");
  const pair = useMutation({
    mutationFn: () => api.post<HelperDevice>("/helper/devices", { pair_code: pairCode(code) }),
    onSuccess: (d) => {
      setCode("");
      void qc.invalidateQueries({ queryKey: helperKeys.devices });
      message.success(`已连接 ${d.name}`);
    },
  });
  const ready = pairCode(code).length === 8;
  return (
    <section className="card" aria-label="连接桌面助手">
      <div className="card-head">
        <h2>连接桌面助手</h2>
      </div>
      <form
        className="set-body col"
        style={{ gap: 10 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !pair.isPending) pair.mutate();
        }}
      >
        <label className="hp-label" htmlFor="hp-code">
          配对码
        </label>
        <div className="row" style={{ gap: 10 }}>
          <Input
            id="hp-code"
            className="hp-code"
            value={code}
            maxLength={11}
            placeholder="XXXX-XXXX"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setCode(e.target.value);
              pair.reset();
            }}
          />
          <button className="btn p" type="submit" disabled={!ready || pair.isPending}>
            {pair.isPending && <span className="spin" />}
            连接
          </button>
        </div>
        <ErrorAlert error={pair.error} />
      </form>
    </section>
  );
}

function DeviceRow({ device }: { device: HelperDevice }) {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const [naming, setNaming] = useState(false);
  const [open, setOpen] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: helperKeys.devices });
  const disconnect = useMutation({
    mutationFn: () => api.del(`/helper/devices/${device.id}`),
    onSuccess: () => {
      refresh();
      void qc.invalidateQueries({ queryKey: ["helper-batches"] });
      message.success(`已断开 ${device.name}`);
    },
    onError: (e) => void message.error(errorText(e)),
  });
  const libs = device.libraries ?? [];
  return (
    <li className="hp-device">
      <div className="hp-device-main">
        <Icon name="monitor" size={16} />
        <div className="hp-device-name">
          <b className="ellipsis" title={device.name}>
            {device.name}
          </b>
          <span className={`hp-online ${device.online ? "on" : ""}`}>
            <span className="dot" />
            {device.online ? "在线" : `离线（${lastSeen(device.last_seen_at)}）`}
          </span>
        </div>
        <span className="hp-device-meta" title={device.antconc?.path}>
          {device.antconc ? `AntConc ${device.antconc.version}` : "未检测到 AntConc"}
        </span>
        <span className="hp-device-meta">
          连接于 <RelTime at={device.created_at} />
        </span>
        <span className="hp-device-act">
          <button className="btn xs ghost" type="button" onClick={() => setNaming(true)} aria-label={`改名「${device.name}」`}>
            改名
          </button>
          <Popconfirm
            title={`断开 ${device.name}？`}
            description="断开后这台电脑上的桌面助手需要重新配对，正在运行的批次会停止。"
            okText="断开"
            okButtonProps={{ danger: true }}
            cancelText="取消"
            onConfirm={() => disconnect.mutate()}
          >
            <button className="btn xs ghost danger" type="button" disabled={disconnect.isPending}>
              断开
            </button>
          </Popconfirm>
        </span>
      </div>
      <button className="hp-libs-toggle" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? "down" : "right"} size={12} />
        助手建的库 {libs.length} 个
      </button>
      {open &&
        (libs.length ? (
          <div className="hp-libs">
            <table className="tbl mid">
              <thead>
                <tr>
                  <th>库名</th>
                  <th>范围</th>
                  <th>建库时间</th>
                </tr>
              </thead>
              <tbody>
                {libs.map((l) => (
                  <tr key={l.name}>
                    <td className="mono">{l.name}</td>
                    <td>{l.scope_name}</td>
                    <td title={fmtTime(l.built_at)}>{fmtTime(l.built_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="small muted">桌面助手不会删除库，不需要的请在 AntConc 的 Corpus Library 中删除。</p>
          </div>
        ) : (
          <p className="hp-libs small muted">还没有建过库。</p>
        ))}
      {naming && (
        <NameDialog
          title="改名"
          name={device.name}
          save={async (name) => {
            await api.patch(`/helper/devices/${device.id}`, { name });
            refresh();
          }}
          onClose={() => setNaming(false)}
        />
      )}
    </li>
  );
}

function DevicesCard() {
  const devices = useDevices();
  const list = devices.data ?? [];
  return (
    <section className="card" aria-label="已连接的电脑">
      <div className="card-head">
        <h2>已连接的电脑</h2>
      </div>
      <ErrorAlert error={devices.error} style={{ margin: 16 }} />
      {devices.isPending ? (
        <Skeleton rows={2} />
      ) : list.length ? (
        <ul className="hp-devices">
          {list.map((d) => (
            <DeviceRow key={d.id} device={d} />
          ))}
        </ul>
      ) : (
        !devices.error && <Empty icon="monitor" text="还没有连接桌面助手" />
      )}
    </section>
  );
}

function RunsCard() {
  const batches = useMyBatches();
  const list = batches.data ?? [];
  return (
    <section className="card" aria-label="运行记录">
      <div className="card-head">
        <h2>运行记录</h2>
      </div>
      <ErrorAlert error={batches.error} style={{ margin: 16 }}>
        <button className="btn xs" type="button" disabled={batches.isFetching} onClick={() => void batches.refetch()}>
          重试
        </button>
      </ErrorAlert>
      {batches.isPending ? (
        <Skeleton rows={2} />
      ) : list.length ? (
        <table className="tbl mid hp-runs">
          <thead>
            <tr>
              <th>时间</th>
              <th>课题</th>
              <th>批次</th>
              <th>项数</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            {list.map((b) => (
              <tr key={b.id}>
                <td title={fmtTime(b.created_at)}>{fmtShortTime(b.created_at)}</td>
                <td className="ellipsis" title={b.project_name}>
                  {b.project_name}
                </td>
                <td>
                  <Link to={helperRoutes.batch(b.project_id, b.id)} className="ellipsis" title={b.name}>
                    {b.name}
                  </Link>
                </td>
                <td className="tnum">
                  {fmt(finished(b))} / {fmt(total(b))}
                  <Notes batch={b} />
                </td>
                <td>
                  <span className={`tag ${BATCH_TAG[b.state]}`}>{BATCH_STATE[b.state]}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !batches.error && <Empty icon="monitor" text="还没有运行记录" />
      )}
    </section>
  );
}

/** 账号 › 桌面助手 (contracts/p13-3.md 6.1). */
export default function HelperSettings() {
  return (
    <div className="settings-narrow">
      <DownloadCard />
      <PairCard />
      <DevicesCard />
      <RunsCard />
    </div>
  );
}
