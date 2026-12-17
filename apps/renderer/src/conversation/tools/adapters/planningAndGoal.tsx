import { Icon } from "../../../icons";
import { Kv, ScrollPane, ToolMarkdown } from "../primitives";
import { type ToolBodyProps } from "../envelope";
import { askAnswer, askFormRows } from "../../askMeta";
import { jsonRecord, jsonString } from "../../conversationViewModel";
import { useI18n } from "../../../i18n";

export function AskBody({ env }: ToolBodyProps) {
  const { tool } = env;
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const fields = tool.result ? env.result : env.args;
  const rows = askFormRows(tool);
  if (rows.length) return <div className="tc-ask ask-history">
    {rows.map(row => <section key={row.name}>
      <div className="ask-q">{row.question || row.name}</div>
      {row.answer && <div className="ask-response"><Icon name="check" extra="sm" /><span>{row.answer}</span></div>}
      {row.notes.map((note, index) => <div className="ask-response-note" key={index}>
        <strong>{zh ? "备注" : "Note"}{note.option && note.option !== row.answer ? " · " + note.option : ""}</strong> {note.text}
      </div>)}
    </section>)}
  </div>;
  const question = jsonString(env.args.question ?? env.args.prompt ?? env.args.target ?? fields.question) ?? "";
  const picked = askAnswer(tool);
  const raw = env.args.options ?? fields.options;
  const options: Array<{ label: string; selected: boolean; rec: boolean }> = [];
  if (Array.isArray(raw)) {
    for (const option of raw) {
      if (typeof option === "string") {
        options.push({ label: option, selected: option === picked, rec: false });
      } else {
        const record = jsonRecord(option);
        const label = jsonString(record?.label);
        if (!label) continue;
        options.push({
          label,
          selected: record?.selected === true || label === picked,
          rec: record?.rec === true,
        });
      }
    }
  }
  if (picked && !options.some((option) => option.label === picked)) {
    options.push({ label: picked, selected: true, rec: false });
  }
  if (!options.length && !question) return <div className="tc-note">{zh ? "无回答" : "No answer"}</div>;
  return (
    <div className="tc-ask">
      {question ? <div className="ask-q">{question}</div> : null}
      {options.length ? (
        <div className="ask-opts">
          {options.map((option) => (
            <div key={option.label} className={`ask-opt ${option.selected ? "is-on" : "is-off"}`}>
              <span className={`ask-mark${option.selected ? " on" : ""}`} aria-hidden="true">
                {option.selected ? <Icon name="check" extra="sm" /> : null}
              </span>
              <span className="ask-label">{option.label}</span>
              {option.rec ? <span className="chip purple xs">{zh ? "推荐" : "Recommended"}</span> : null}
              {option.selected ? <span className="ask-chosen">{zh ? "已选" : "Selected"}</span> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function TodoBody({ env }: ToolBodyProps) {
  const { result: fields, args } = env;
  const { t } = useI18n();
  const phases = Array.isArray(fields.phases) ? fields.phases : [];
  return <>
    <Kv pairs={[["op", fields.op ?? args.op], ["storage", fields.storage]]} />
    {!!fields.uncommitted && <div className="tc-warning">{t(fields.uncommitted === "refused" ? "toolCard.todoRefused" : "toolCard.todoStale")}</div>}
    <div className="tc-todo">{phases.map((entry, phaseIndex) => {
      const phase = jsonRecord(entry) ?? {};
      const tasks = Array.isArray(phase.tasks) ? phase.tasks : [];
      return <section key={phaseIndex}>
        <div className="todo-ph">{jsonString(phase.name)}</div>
        {tasks.map((taskEntry, index) => {
          const task = jsonRecord(taskEntry) ?? {};
          const status = jsonString(task.status) ?? "";
          return <div key={index} className={`todo-task ${status}`}>
            <span className="todo-box" aria-hidden="true">{status === "completed" && <Icon name="check" extra="sm" />}</span>
            <div>{jsonString(task.content)}
              {jsonString(task.details) && <div className="tc-summary">{jsonString(task.details)}</div>}
              {Array.isArray(task.notes) && task.notes.map((note, i) => <div key={i} className="tc-note">{String(note)}</div>)}
            </div>
          </div>;
        })}
      </section>;
    })}</div>
    {!phases.length && env.textOutput && <ToolMarkdown text={env.textOutput} />}
  </>;
}

export function GoalBody({ env }: ToolBodyProps) {
  const { args, result, textOutput } = env;
  const goal = jsonRecord(result.goal) ?? result;
  const objective = jsonString(goal.objective ?? args.objective);
  const report = jsonString(result.completionBudgetReport ?? result.report);
  const visibleReport = report && report !== "[redacted]" && report;
  const number = (value: unknown) => typeof value === "number" ? value : undefined;
  return <>
    <Kv pairs={[["op", result.op ?? args.op], ["status", goal.status ?? result.statusLabel],
      ["budget", number(goal.tokenBudget ?? args.budget)], ["tokensUsed", number(goal.tokensUsed)],
      ["remainingTokens", number(result.remainingTokens)]]} />
    {objective && <ScrollPane className="tc-answer tc-markdown tool-card-scroll"><ToolMarkdown text={objective} /></ScrollPane>}
    {visibleReport && <ScrollPane className="tc-summary tc-answer tc-markdown tool-card-scroll"><ToolMarkdown text={visibleReport} /></ScrollPane>}
    {!objective && !visibleReport && textOutput && <ToolMarkdown text={textOutput} />}
  </>;
}

export function PlanBody({ env }: ToolBodyProps) {
  const plan = jsonString(env.result.planContent ?? env.args.plan) ?? env.textOutput;
  return <>
    <Kv pairs={[["title", env.result.title ?? env.args.title]]} />
    {plan && <ScrollPane className="tc-markdown"><ToolMarkdown text={plan} /></ScrollPane>}
  </>;
}

export function ThinkBody({ env }: ToolBodyProps) {
  const thoughts = jsonString(env.args.thoughts ?? env.result.thoughts) ?? env.textOutput;
  return thoughts ? <div className="think-card"><ToolMarkdown text={thoughts} /></div> : null;
}
