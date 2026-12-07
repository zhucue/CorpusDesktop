import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { App, InputNumber, Modal, Segmented, Table } from "antd";
import { useRef, useState } from "react";
import { api, type AdminInvite, type InviteUser } from "../../api";
import { Empty, ErrorAlert } from "../../components/common";
import { Icon } from "../../components/Icon";
import { COPIED, COPY_FAILED, copyText } from "../../lib/clipboard";
import { fmt, fmtMinute } from "../../lib/format";
import { INVITE_STATUS, inviteExpiryText, inviteLink } from "../invite/inviteText";

const NOTE_MAX = 60;
const DAYS = [1, 7, 30] as const;
const USES = ["1", "10", "30", "custom"] as const;
type Uses = (typeof USES)[number];

/** 复制: the clipboard, or onFail (the list shows the link to copy by hand; tokens never show in the table). */
function useCopyLink(onFail?: (link: string) => void) {
  const { message } = App.useApp();
  return async (token: string) => {
    const link = inviteLink(token);
    if (await copyText(link)) message.success(COPIED);
    else if (onFail) onFail(link);
    else message.error(COPY_FAILED);
  };
}

/** The clipboard refused: the link, selected, to copy by hand. */
function ManualCopyDialog({ link, onClose }: { link: string | null; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Modal
      title="复制邀请链接"
      open={!!link}
      onCancel={onClose}
      afterOpenChange={(o) => o && input.current?.select()}
      footer={
        <button className="btn" type="button" onClick={onClose}>
          关闭
        </button>
      }
      destroyOnHidden
      width={520}
    >
      <div className="col" style={{ gap: 12 }}>
        <span className="sm">复制失败。链接已选中，请按 Ctrl+C（Mac 为 ⌘C）复制。</span>
        <input ref={input} className="input invite-link mono" readOnly value={link ?? ""} aria-label="邀请链接" onFocus={(e) => e.target.select()} />
      </div>
    </Modal>
  );
}

/** 生成邀请链接: note (1–60), 1 / 7 / 30 days, 1 / 10 / 30 / custom (1–200) uses → POST /admin/invites. */
function CreateDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (i: AdminInvite) => void }) {
  const [note, setNote] = useState("");
  const [days, setDays] = useState<(typeof DAYS)[number]>(7);
  const [uses, setUses] = useState<Uses>("30");
  const [custom, setCustom] = useState<number | null>(30);
  const create = useMutation({
    mutationFn: () => api.post<AdminInvite>("/admin/invites", { note: note.trim(), days, max_uses: uses === "custom" ? custom : Number(uses) }),
    onSuccess: (i) => {
      setNote("");
      setDays(7);
      setUses("30");
      setCustom(30);
      onCreated(i);
    },
  });
  const count = uses === "custom" ? custom : Number(uses);
  const ready = note.trim().length > 0 && count != null && count >= 1 && count <= 200;
  return (
    <Modal
      title="生成邀请链接"
      open={open}
      onCancel={() => {
        create.reset();
        onClose();
      }}
      okText="生成"
      cancelText="取消"
      okButtonProps={{ disabled: !ready, loading: create.isPending }}
      onOk={() => create.mutate()}
      destroyOnHidden
      width={460}
    >
      <div className="col" style={{ gap: 16 }}>
        <div className="field">
          <label htmlFor="iv-note">备注</label>
          <input
            className="input"
            id="iv-note"
            value={note}
            maxLength={NOTE_MAX}
            placeholder="如：2026 秋翻译研一"
            autoFocus
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        <div className="field">
          <span className="label">有效期</span>
          <Segmented aria-label="有效期" value={days} onChange={(v) => setDays(v as (typeof DAYS)[number])} options={DAYS.map((d) => ({ value: d, label: `${d} 天` }))} />
        </div>
        <div className="field">
          <span className="label">可用次数</span>
          <div className="row">
            <Segmented
              aria-label="可用次数"
              value={uses}
              onChange={(v) => setUses(v as Uses)}
              options={USES.map((u) => ({ value: u, label: u === "custom" ? "自定义" : u }))}
            />
            {uses === "custom" && (
              <InputNumber aria-label="自定义次数" min={1} max={200} precision={0} value={custom} onChange={(v) => setCustom(v)} className="mono" style={{ width: 96 }} autoFocus />
            )}
          </div>
        </div>
        <ErrorAlert error={create.error} />
      </div>
    </Modal>
  );
}

/** Shown right after 生成: the link once more, with 复制链接. */
function CreatedDialog({ invite, onClose }: { invite: AdminInvite | null; onClose: () => void }) {
  const copy = useCopyLink();
  return (
    <Modal
      title="邀请链接已生成"
      open={!!invite}
      onCancel={onClose}
      footer={
        <button className="btn p" type="button" onClick={onClose}>
          完成
        </button>
      }
      destroyOnHidden
      width={520}
    >
      {invite && (
        <div className="col" style={{ gap: 12 }}>
          <span className="sm">发给需要开通账号的同学；可在列表中随时复制或作废。</span>
          <div className="row temp-pw">
            <input className="invite-link mono grow" readOnly value={inviteLink(invite.token)} aria-label="邀请链接" onFocus={(e) => e.target.select()} />
            <button className="btn s" type="button" onClick={() => void copy(invite.token)}>
              <Icon name="copy" size={14} />
              复制链接
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** 名单: accounts opened with one link. */
function RosterDialog({ invite, onClose }: { invite: AdminInvite | null; onClose: () => void }) {
  const users = useQuery({
    queryKey: ["admin-invite-users", invite?.id],
    queryFn: () => api.get<{ items: InviteUser[] }>(`/admin/invites/${invite!.id}/users`),
    enabled: !!invite,
  });
  return (
    <Modal
      title={invite ? `${invite.note} · 已开通 ${fmt(invite.used)} 人` : ""}
      open={!!invite}
      onCancel={onClose}
      footer={
        <button className="btn" type="button" onClick={onClose}>
          关闭
        </button>
      }
      destroyOnHidden
      width={560}
    >
      <ErrorAlert error={users.error} style={{ marginBottom: 12 }} />
      <Table<InviteUser>
        rowKey="email"
        size="small"
        loading={users.isPending}
        dataSource={users.data?.items}
        pagination={false}
        locale={{ emptyText: "暂无账号" }}
        columns={[
          { title: "姓名", dataIndex: "display_name", width: 120 },
          { title: "邮箱", dataIndex: "email", render: (v: string) => <span className="mono small">{v}</span> },
          { title: "开通时间", width: 150, render: (_, u) => <span className="num small">{fmtMinute(u.created_at)}</span> },
        ]}
      />
    </Modal>
  );
}

/** 管理 · 用户, above the user table (contracts/p12.md §2.2). */
export function InviteCard() {
  const qc = useQueryClient();
  const { message } = App.useApp();
  const [manual, setManual] = useState<string | null>(null);
  const copy = useCopyLink(setManual);
  const [status, setStatus] = useState<"valid" | "all">("valid");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<AdminInvite | null>(null);
  const [revoking, setRevoking] = useState<AdminInvite | null>(null);
  const [roster, setRoster] = useState<AdminInvite | null>(null);
  const list = useQuery({
    queryKey: ["admin-invites", status],
    queryFn: () => api.get<{ items: AdminInvite[]; valid_count: number }>("/admin/invites", { status }),
    placeholderData: keepPreviousData,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-invites"] });
  const revoke = useMutation({
    mutationFn: (i: AdminInvite) => api.post(`/admin/invites/${i.id}/revoke`),
    onSuccess: () => {
      setRevoking(null);
      message.success("已作废");
      void refresh();
    },
  });
  const items = list.data?.items ?? [];
  const create = (
    <button className="btn s p" type="button" onClick={() => setCreating(true)}>
      <Icon name="plus" size={14} />
      生成邀请链接
    </button>
  );

  return (
    <section className="card" aria-label="邀请链接">
      <div className="card-head">
        <h2>邀请链接</h2>
        {list.data && <span className="small muted num">{fmt(list.data.valid_count)} <span className="unit">条有效</span></span>}
        <div className="grow" />
        <Segmented
          size="small"
          value={status}
          onChange={(v) => setStatus(v as "valid" | "all")}
          options={[
            { value: "valid", label: "有效" },
            { value: "all", label: "全部" },
          ]}
        />
        {create}
      </div>
      <ErrorAlert error={list.error} style={{ margin: 16 }}>
        <button className="btn xs" type="button" disabled={list.isFetching} onClick={() => void list.refetch()}>
          重试
        </button>
      </ErrorAlert>
      {list.isSuccess && items.length === 0 ? (
        status === "valid" ? (
          <Empty icon="link" text="暂无有效邀请链接">
            {create}
          </Empty>
        ) : (
          <Empty icon="link" text="暂无邀请链接" />
        )
      ) : (
        !list.error && (
          <Table<AdminInvite>
            rowKey="id"
            loading={list.isPending}
            dataSource={items}
            pagination={false}
            scroll={{ x: 760 }}
            columns={[
              { title: "备注", dataIndex: "note", render: (v: string) => <span className="ellipsis">{v}</span> },
              {
                title: "已用 / 上限",
                width: 110,
                render: (_, i) => (
                  <span className="mono num">
                    {fmt(i.used)} / {fmt(i.max_uses)}
                  </span>
                ),
              },
              { title: "有效期", width: 230, render: (_, i) => <span className="small muted">{inviteExpiryText(i.expires_at)}</span> },
              {
                title: "状态",
                width: 90,
                render: (_, i) => <span className={`tag ${INVITE_STATUS[i.status]?.cls ?? "t-gray"}`}>{INVITE_STATUS[i.status]?.label ?? i.status}</span>,
              },
              {
                title: "",
                width: 170,
                render: (_, i) => (
                  <span className="row" style={{ gap: 2, justifyContent: "flex-end" }}>
                    {i.status === "valid" && (
                      <button className="btn xs" type="button" onClick={() => void copy(i.token)}>
                        复制
                      </button>
                    )}
                    <button className="btn xs ghost" type="button" disabled={i.used === 0} onClick={() => setRoster(i)}>
                      名单
                    </button>
                    {i.status === "valid" && (
                      <button className="btn xs ghost danger" type="button" onClick={() => setRevoking(i)}>
                        作废
                      </button>
                    )}
                  </span>
                ),
              },
            ]}
          />
        )
      )}
      <CreateDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(i) => {
          setCreating(false);
          setCreated(i);
          void refresh();
        }}
      />
      <CreatedDialog invite={created} onClose={() => setCreated(null)} />
      <RosterDialog invite={roster} onClose={() => setRoster(null)} />
      <ManualCopyDialog link={manual} onClose={() => setManual(null)} />
      <Modal
        title="作废该邀请链接？"
        open={!!revoking}
        onCancel={() => {
          revoke.reset();
          setRevoking(null);
        }}
        okText="作废"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: revoke.isPending }}
        onOk={() => revoking && revoke.mutate(revoking)}
        destroyOnHidden
        width={440}
      >
        <div className="col" style={{ gap: 12 }}>
          {revoking && <span className="sm">作废「{revoking.note}」后，尚未开通的同学无法再使用此链接；已开通的账号不受影响。</span>}
          <ErrorAlert error={revoke.error} />
        </div>
      </Modal>
    </section>
  );
}
