import { useMemo, useState } from "react";
import type { GenerationSpeedTelemetry } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { GenerationSpeedChart, SpeedSparkline } from "./GenerationSpeedChart";
import { generationSpeedView, type SpeedScope } from "./generationSpeedModel";
import "./generationSpeed.css";

export function GenerationSpeed({ data }: { data: GenerationSpeedTelemetry | undefined }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [scope, setScope] = useState<SpeedScope>("session");
  const [open, setOpen] = useState(true);
  const view = useMemo(() => generationSpeedView(data, scope, zh), [data, scope, zh]);
  const title = zh ? "生成速度" : "Generation speed";
  const scopes = [{ key: "session", label: zh ? "会话" : "Session" }, { key: "turn", label: zh ? "本轮" : "Turn" }] as const;
  return <details className={`usage-disclosure usage-speed${view.live ? " is-live" : ""}${view.idle ? " is-idle" : ""}`}
    open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary data-marker="none"><Icon name="pulse" extra="sm" /><span>{title}</span>
      <span className="usage-speed-meta"><SpeedSparkline plot={view.plot} />
        {view.live && <i className="usage-speed-dot" aria-hidden="true" />}
        <span className="pre">{view.reading.prefix}</span><b>{view.reading.value}</b><span>{view.reading.unit}</span>
      </span><Icon name="chevron-r" extra="sm usage-chevron" />
    </summary>
    <div className="usage-speed-body">
      <div className="usage-speed-toolbar"><span className="usage-speed-caption">{view.caption}</span>
        <div className="seg usage-speed-scope" role="radiogroup" aria-label={zh ? "曲线范围" : "Curve range"}>
          {scopes.map(item => <button key={item.key} type="button" role="radio" aria-checked={scope === item.key}
            className={scope === item.key ? "active" : ""} tabIndex={scope === item.key ? 0 : -1} onClick={() => setScope(item.key)}
            onKeyDown={event => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault(); event.stopPropagation();
              const next = event.key === "Home" ? "session" : event.key === "End" ? "turn" : scope === "session" ? "turn" : "session";
              setScope(next);
              const buttons = event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>("button");
              buttons[next === "session" ? 0 : 1]!.focus();
            }}>{item.label}</button>)}
        </div>
      </div>
      <GenerationSpeedChart key={scope === "turn" ? `turn:${data?.latestTurn?.id ?? "empty"}` : scope} plot={view.plot} />
      <dl className="usage-speed-stats">{view.stats.map(stat => <div key={stat.label}><dt>{stat.label}</dt><dd>{stat.value}{stat.unit && <small>{stat.unit}</small>}</dd></div>)}</dl>
      {view.note && <p className="usage-speed-note">{view.note}</p>}
      <div className="sr-only"><table><caption>{title} · {scope === "session" ? scopes[0].label : scopes[1].label}</caption>
        <thead><tr>{view.headers.map(header => <th scope="col" key={header}>{header}</th>)}</tr></thead>
        <tbody>{view.rows.map((row, index) => <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>)}</tbody>
      </table></div>
    </div>
  </details>;
}
