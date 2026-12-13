import { Popover } from "antd";
import { useState } from "react";
import { Link } from "react-router";
import type { StatMethod } from "../../api";
import { ErrorAlert, Skeleton, Tip } from "../../components/common";
import { Icon } from "../../components/Icon";
import { routes } from "../../components/shell/routes";
import { useCorpora } from "../../lib/data";
import { METHOD_GROUP, METRIC_GROUPS } from "./content";
import { MetricTable, QuerySection, Searchable, useHelpMetrics } from "./Help";

function MethodHelp({ method }: { method: StatMethod }) {
  const metrics = useHelpMetrics("gbt7714");
  const group = METRIC_GROUPS.find((g) => g.title === METHOD_GROUP[method])!;
  return (
    <>
      <h3>{group.title}</h3>
      <ErrorAlert error={metrics.error} />
      {metrics.isPending ? <Skeleton rows={4} /> : metrics.data && <MetricTable group={group} metrics={metrics.data.items} />}
    </>
  );
}

/** ? on the query card and the parameter card (contracts/p16.md 4.3): the part of 帮助 about them, and the way to it. */
export function HelpButton({ projectId, topic }: { projectId: string; topic: "query" | StatMethod }) {
  const [open, setOpen] = useState(false);
  const corpora = useCorpora(projectId).data?.items ?? [];
  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      arrow={false}
      open={open}
      onOpenChange={setOpen}
      destroyOnHidden
      content={
        <div className="help-pop">
          <div className="help-pop-body">
            <Searchable.Provider value={{ projectId, corpora }}>{topic === "query" ? <QuerySection /> : <MethodHelp method={topic} />}</Searchable.Provider>
          </div>
          <Link className="help-pop-foot" to={`${routes.help(projectId)}#help-${topic === "query" ? "query" : "metrics"}`}>
            在帮助中打开
            <Icon name="right" size={14} />
          </Link>
        </div>
      }
    >
      <span className="tip-host">
        <Tip title={open ? "" : "说明"}>
          <button className="btn ghost icon help-btn" type="button" aria-label="说明" aria-haspopup="dialog" aria-expanded={open}>
            <Icon name="help" size={16} />
          </button>
        </Tip>
      </span>
    </Popover>
  );
}
