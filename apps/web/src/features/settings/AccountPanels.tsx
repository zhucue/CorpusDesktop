import { useQuery } from "@tanstack/react-query";
import { App, Spin } from "antd";
import { api, type MyLlmUsage } from "../../api";
import { ErrorAlert, Progress } from "../../components/common";
import { fmt } from "../../lib/format";
import { PasswordForm } from "../auth/ChangePassword";
import { useSystemInfo } from "./system";

export function PasswordCard() {
  const { message } = App.useApp();
  return (
    <section className="card" aria-label="修改密码">
      <div className="card-head">
        <h2>修改密码</h2>
      </div>
      <div className="set-body">
        <PasswordForm idPrefix="set-pw" onDone={() => message.success("密码已修改，其他设备需重新登录")} />
      </div>
    </section>
  );
}

const MODEL_ACTIONS = ["助手对话", "LLM 片段与关系预标", "对齐候选（选用模型时）", "文献摘要", "术语抽取"];

/** Where data lives and what leaves the server (contracts/p7.md §六). */
export function PrivacyCard() {
  const info = useSystemInfo();
  const d = info.data;
  const modelHost = d ? (d.model.configured ? (d.model.host ?? "已配置") : "未配置，以上操作不可用") : "";
  const embedText = d ? (d.embed.mode === "remote" ? `发送到 ${d.embed.host ?? "远程服务"}` : "本机模型处理，不外发") : "";
  return (
    <section className="card" aria-label="数据与隐私">
      <div className="card-head">
        <h2 className="grow">数据与隐私</h2>
        {d && <span className="small muted tnum">版本 {d.version}</span>}
      </div>
      <ErrorAlert error={info.error} style={{ margin: 16 }} />
      {info.isPending ? (
        <Spin style={{ display: "block", margin: 24 }} />
      ) : (
        <dl className="privacy">
          <dt>数据存放</dt>
          <dd>本平台服务器的数据库和文件目录：语料、索引、标注、资料、导出文件、助手会话。</dd>
          <dt>管理员可见</dt>
          <dd>全部账号及其课题数、课题名称与负责人、各课题磁盘占用、全局任务、模型用量、审计记录与反馈；不通过界面读取他人课题内的语料、标注与资料内容。</dd>
          <dt>外发内容</dt>
          <dd>
            <ul>
              {MODEL_ACTIONS.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
            <div>
              模型主机：<b>{modelHost}</b>
              {d?.model.configured && d.model.model_id && (
                <>
                  ，模型：<b>{d.model.model_id}</b>
                </>
              )}
            </div>
          </dd>
          <dt>资料向量化</dt>
          <dd>{embedText}</dd>
          <dt>备份</dt>
          <dd>保留期限与存放位置由部署方决定。</dd>
        </dl>
      )}
    </section>
  );
}

/** GET /me/llm-usage: this month's model tokens against the per-user limit (contracts/p9.md §二). */
export function LlmUsageCard() {
  const usage = useQuery({ queryKey: ["my-llm-usage"], queryFn: () => api.get<MyLlmUsage>("/me/llm-usage") });
  const d = usage.data;
  const pct = d?.limit ? Math.min(100, (d.total_tokens / d.limit) * 100) : null;
  return (
    <section className="card" aria-label="模型用量">
      <div className="card-head">
        <h2 className="grow">本月模型用量</h2>
        {d && <span className="small muted num">{d.month}</span>}
      </div>
      <ErrorAlert error={usage.error} style={{ margin: 16 }} />
      {usage.isPending ? (
        <Spin style={{ display: "block", margin: 24 }} />
      ) : (
        d && (
          <div className="set-body col" style={{ gap: 10 }}>
            <div className="usage-kpi" data-testid="llm-usage">
              <span className="count">
                {fmt(d.total_tokens)} <span className="unit">token</span>
              </span>{" "}
              <span className="muted">/ 上限 {d.limit ? `${fmt(d.limit)} token` : "不限"}</span>
            </div>
            {pct != null && <Progress done={d.total_tokens} total={d.limit} state={pct >= 100 ? "failed" : undefined} thin />}
          </div>
        )
      )}
    </section>
  );
}
