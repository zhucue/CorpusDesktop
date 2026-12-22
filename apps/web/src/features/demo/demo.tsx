import { QueryClient, QueryClientContext, useQuery, useQueryClient } from "@tanstack/react-query";
import { Modal, Popover } from "antd";
import { cloneElement, useCallback, useContext, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { api, type DemoInfo, type User } from "../../api";
import { ErrorAlert, Skeleton } from "../../components/common";
import "./demo.css";

/* Demo project (contracts/p12.md §一): the shared visitor account browses one project and may search it live;
 * every write control stays where it is and answers with a popover instead of acting. */

export type DemoAction =
  | "saveQuery"
  | "export"
  | "analyze"
  | "excerpt"
  | "upload"
  | "documents"
  | "statsCompute"
  | "annotate"
  | "knowledge"
  | "terms"
  | "switchProject"
  | "methods"
  | "corpusText"
  | "antconcCheck";

/** Popover title and line per intercepted action (contracts/p12.md §1.2). */
export const DEMO_TEXT: Record<DemoAction, { title: string; body: string }> = {
  saveQuery: { title: "登录后可保存", body: "保存检索和统计结果。" },
  export: { title: "登录后可导出", body: "导出检索、统计结果和摘录。" },
  analyze: { title: "登录后可分析检索结果", body: "分解命中、候选译法、抽样编码。" },
  excerpt: { title: "登录后可使用摘录", body: "收集例句、表和图，导出 Word。" },
  upload: { title: "登录后可上传语料", body: "在自己的课题中上传 TXT、DOCX、PDF、CSV、TMX 等语料。" },
  documents: { title: "登录后可编辑语料", body: "编辑文档元数据，按条件存为子库。" },
  statsCompute: { title: "登录后可重新计算", body: "修改参数并计算新的统计结果。" },
  annotate: { title: "登录后可标注", body: "新建标注层并保存校对结果。" },
  knowledge: { title: "登录后可编辑资料", body: "写研究笔记、上传文献。" },
  terms: { title: "登录后可编辑术语", body: "新建、抽取和确认术语。" },
  switchProject: { title: "登录后可使用自己的课题", body: "新建和切换自己的研究课题。" },
  methods: { title: "登录后可生成方法说明", body: "按当前结果生成方法说明和参考文献。" },
  corpusText: { title: "登录后可下载语料文本", body: "下载自己课题的语料，在本机建库。" },
  antconcCheck: { title: "登录后可核对结果", body: "上传本机导出的结果，与平台逐行对照。" },
};

/** Shown when the admin left the 获取账号 text empty (the API returns it too; kept for a failed request). */
export const DEFAULT_SIGNUP_HINT = "本平台采用邀请制。请联系课题组导师或平台管理员获取邀请链接，打开链接即可自行设置密码开通账号。";

/** Public GET /demo: open or not, the project, the 获取账号 text and the chosen conversations. */
export function useDemoInfo(enabled = true) {
  return useQuery({
    queryKey: ["demo-info"],
    queryFn: () => api.get<DemoInfo>("/demo"),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

// Outside a QueryClientProvider (isolated component tests) nothing is cached: no session, so not a demo.
const idleClient = new QueryClient();

/** me.is_demo from the session the route guard loaded (useMe); reads the cache and never fetches by itself. */
export function useIsDemo(): boolean {
  const client = useContext(QueryClientContext) ?? idleClient;
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.get<User>("/auth/me"), enabled: false, staleTime: Infinity }, client);
  return me.data?.is_demo === true;
}

/** 登录 / 去登录 in demo mode: end the demo session first (POST /auth/logout), then the login page. */
export function useEndDemo(): () => Promise<void> {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useCallback(async () => {
    try {
      await api.post("/auth/logout");
    } catch {
      /* the demo session may have ended already (demo stopped) */
    }
    qc.clear();
    navigate("/login", { replace: true });
  }, [qc, navigate]);
}

type Props = Record<string, unknown>;
type Handler = (...args: unknown[]) => void;

/** Props a wrapping trigger (Tooltip, Dropdown) gives the guard go on to the child; shared handlers both run. */
function passOn(child: React.ReactElement, injected: Props): React.ReactElement {
  const keys = Object.keys(injected);
  if (!keys.length) return child;
  const own = child.props as Props;
  const props: Props = { ...injected };
  for (const k of keys) {
    const a = own[k];
    const b = injected[k];
    if (/^on[A-Z]/.test(k) && typeof a === "function" && typeof b === "function")
      props[k] = (...args: unknown[]) => {
        (a as Handler)(...args);
        (b as Handler)(...args);
      };
  }
  if (typeof own.className === "string" && typeof injected.className === "string") props.className = `${own.className} ${injected.className}`;
  return cloneElement(child as React.ReactElement<Props>, props);
}

/**
 * Wraps one write control. Members get the child unchanged; in demo mode a click (mouse, Enter, implicit form
 * submit) is stopped before the child's own handlers run, and the popover of the action opens beside it.
 */
export function DemoGuard(props: { action: DemoAction; children: React.ReactElement }): React.ReactElement {
  const { action, children, ...injected } = props as { action: DemoAction; children: React.ReactElement } & Props;
  const isDemo = useIsDemo();
  const child = passOn(children, injected);
  return isDemo ? <DemoIntercept action={action}>{child}</DemoIntercept> : child;
}

function DemoIntercept({ action, children }: { action: DemoAction; children: React.ReactElement }) {
  const [open, setOpen] = useState(false);
  const [account, setAccount] = useState(false);
  const endDemo = useEndDemo();
  const { title, body } = DEMO_TEXT[action];

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  // Capture phase: stopping here keeps the event from the child and from any trigger (Dropdown) inside.
  const intercept = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setOpen(true);
  };
  const own = children.props as Props;
  const anchor =
    typeof children.type === "string" ? (
      cloneElement(children as React.ReactElement<Props>, {
        "data-demo-guard": action,
        onClickCapture: (e: React.SyntheticEvent) => {
          (own.onClickCapture as Handler | undefined)?.(e);
          intercept(e);
        },
      })
    ) : (
      <span className="demo-guard" data-demo-guard={action} onClickCapture={intercept}>
        {children}
      </span>
    );

  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        trigger="click"
        placement="bottom"
        classNames={{ root: "demo-pop" }}
        content={
          <div className="demo-pop-in" role="dialog" aria-label={title}>
            <b>{title}</b>
            <p>{body}</p>
            <div className="row">
              <button
                className="btn xs"
                type="button"
                onClick={() => {
                  setOpen(false);
                  setAccount(true);
                }}
              >
                获取账号
              </button>
              <button className="btn xs p" type="button" onClick={() => void endDemo()}>
                去登录
              </button>
            </div>
          </div>
        }
      >
        {anchor}
      </Popover>
      <GetAccountDialog open={account} onClose={() => setAccount(false)} />
    </>
  );
}

/**
 * A keyboard shortcut that stands for a guarded control (annotation Enter / E / Del / Shift+Enter): in demo mode
 * it answers like a click on that control, so the control's popover opens beside it. The control carries
 * `data-demo-key={key}` inside its DemoGuard; false when no such control shows (or it is disabled), and the caller
 * goes on as without the demo.
 */
export function promptDemo(key: string): boolean {
  const el = document.querySelector<HTMLElement>(`[data-demo-key="${key}"]`);
  if (!el || !el.closest("[data-demo-guard]") || (el as HTMLButtonElement).disabled) return false;
  el.click();
  return true;
}

/** 获取账号: the admin's text (GET /demo signup_hint); 关闭 or 去登录. */
export function GetAccountDialog(props: { open: boolean; onClose: () => void }): React.ReactElement | null {
  return props.open ? <AccountDialog onClose={props.onClose} /> : null;
}

function AccountDialog({ onClose }: { onClose: () => void }) {
  const info = useDemoInfo();
  const endDemo = useEndDemo();
  return (
    <Modal
      open
      title="获取账号"
      onCancel={onClose}
      width={440}
      footer={
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button className="btn" type="button" onClick={onClose}>
            关闭
          </button>
          <button className="btn p" type="button" onClick={() => void endDemo()}>
            去登录
          </button>
        </div>
      }
    >
      {info.isPending ? (
        <Skeleton rows={2} />
      ) : info.error ? (
        <ErrorAlert error={info.error}>
          <button className="btn xs" type="button" disabled={info.isFetching} onClick={() => void info.refetch()}>
            重试
          </button>
        </ErrorAlert>
      ) : (
        <p className="demo-hint">{info.data?.signup_hint || DEFAULT_SIGNUP_HINT}</p>
      )}
    </Modal>
  );
}
