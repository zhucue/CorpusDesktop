import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Input, Modal, Select } from "antd";
import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { api } from "../../api";
import { ErrorAlert, Skeleton } from "../../components/common";
import { Icon } from "../../components/Icon";
import { helperKeys, helperRoutes, lastSeen, useDevices, type Batch, type BatchItemInput, type PreflightRow } from "./api";
import "./helper.css";

/**
 * 用桌面助手运行 (contracts/p13-3.md 6.2): which of the chosen items can run (the server's preflight), the batch name
 * and the computer, then 开始运行 n 项, which opens the batch.
 */
export function RunDialog({ projectId, items, onClose }: { projectId: string; items: BatchItemInput[]; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const devices = useDevices();
  const check = useQuery({
    queryKey: ["helper-preflight", projectId, items],
    queryFn: () => api.post<PreflightRow[]>(`/projects/${projectId}/helper-batches/check`, { items }),
    staleTime: 0,
    gcTime: 0,
  });
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const rows = check.data ?? [];
  const ok = rows.filter((r) => r.ok);
  const bad = rows.filter((r) => !r.ok);
  const list = devices.data ?? [];
  const device = list.find((d) => d.id === chosen) ?? list[0];
  const fallbackName = ok.length ? (ok.length > 1 ? `${ok[0].name} 等 ${ok.length} 项` : ok[0].name) : "";
  const start = useMutation({
    mutationFn: () =>
      api.post<Batch>(`/projects/${projectId}/helper-batches`, {
        device_id: device!.id,
        name: name.trim() || null,
        items: ok.map((r) => items[r.index]),
      }),
    onSuccess: (b) => {
      void qc.invalidateQueries({ queryKey: helperKeys.batches(projectId) });
      onClose();
      navigate(helperRoutes.batch(projectId, b.id));
    },
  });
  const ready = !!device && ok.length > 0 && !start.isPending;

  return (
    <Modal
      open
      title="用桌面助手运行"
      width={560}
      onCancel={onClose}
      footer={
        <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
          <button className="btn" type="button" onClick={onClose}>
            取消
          </button>
          <button className="btn p" type="button" disabled={!ready} onClick={() => start.mutate()}>
            {start.isPending && <span className="spin" />}
            开始运行{ok.length ? ` ${ok.length} 项` : ""}
          </button>
        </div>
      }
    >
      <div className="hp-run col">
        <ErrorAlert error={check.error} />
        {check.isPending ? (
          <Skeleton rows={3} />
        ) : (
          rows.length > 0 && (
            <ol className="hp-run-items" aria-label="要运行的项">
              {rows.map((r) => (
                <li key={r.index} className={r.ok ? "" : "off"}>
                  <Icon name={r.ok ? "check" : "x"} size={14} />
                  <span className="ellipsis" title={r.name}>
                    {r.name}
                  </span>
                  {!r.ok && <span className="hp-run-why">{r.reason}</span>}
                </li>
              ))}
            </ol>
          )
        )}
        {bad.length > 0 && ok.length > 0 && <p className="small muted">不能运行的 {bad.length} 项不会加入批次。</p>}

        <label className="hp-label" htmlFor="hp-run-name">
          批次名
        </label>
        <Input id="hp-run-name" value={name} maxLength={80} placeholder={fallbackName} onChange={(e) => setName(e.target.value)} />

        <span className="hp-label">电脑</span>
        {devices.isPending ? (
          <Skeleton rows={1} />
        ) : list.length === 0 ? (
          <div className="hp-run-nodevice">
            还没有连接桌面助手
            <Link to={helperRoutes.settings} state={{ back: location.pathname + location.search }} onClick={onClose}>
              去设置
            </Link>
          </div>
        ) : list.length === 1 ? (
          <div className="hp-run-device">
            <Icon name="monitor" size={14} />
            <b>{device!.name}</b>
            <span className={`hp-online ${device!.online ? "on" : ""}`}>
              <span className="dot" />
              {device!.online ? "在线" : "离线，连接后开始运行"}
            </span>
          </div>
        ) : (
          <Select
            aria-label="电脑"
            value={device!.id}
            onChange={setChosen}
            options={list.map((d) => ({ value: d.id, label: `${d.name} · ${d.online ? "在线" : lastSeen(d.last_seen_at)}` }))}
          />
        )}
        <ErrorAlert error={start.error} />
      </div>
    </Modal>
  );
}
