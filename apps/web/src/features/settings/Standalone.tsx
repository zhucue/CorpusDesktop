import { Link, useLocation } from "react-router";
import { Icon } from "../../components/Icon";
import { AccountButton } from "../../components/shell/AccountMenu";
import { backTo, routes } from "../../components/shell/routes";
import "./settings.css";

/**
 * 账号 and 管理后台 (contracts/p16.md 4.8): pages beside the projects, open also to someone without one. Their sections on
 * the left; ‹ 返回课题 leads back to the page they were opened from, else to the last project or the guide.
 */
export default function Standalone({
  title,
  sections,
  current,
  heading = title,
  actions,
  fill,
  children,
}: {
  title: string;
  sections: { to: string; label: string }[];
  current: string;
  /** The topbar of a page below a section; else the title. */
  heading?: React.ReactNode;
  actions?: React.ReactNode;
  /** The page takes the height of the window and scrolls inside. */
  fill?: boolean;
  children: React.ReactNode;
}) {
  const back = backTo(useLocation());
  return (
    <div className="app">
      <aside className="side" aria-label={title}>
        <div className="side-head">
          <Link className="side-back" to={back ?? routes.home}>
            <Icon name="left" size={14} />
            返回课题
          </Link>
        </div>
        <nav className="nav" aria-label={title}>
          {sections.map((s) => (
            <div className={`ni ${s.to === current ? "on" : ""}`} key={s.to}>
              <Link to={s.to} state={{ back }} aria-current={s.to === current ? "page" : undefined}>
                {s.label}
              </Link>
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <AccountButton />
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <h1>{heading}</h1>
          {actions && (
            <>
              <div className="grow" />
              <div className="tb-actions">{actions}</div>
            </>
          )}
        </header>
        <div className={`content ${fill ? "fill" : "set-panel"}`}>{children}</div>
      </main>
    </div>
  );
}
