import { jsonRecord } from "../../conversationViewModel";
import type { ToolBodyProps } from "../envelope";
import { FallbackToolBody, Kv } from "../primitives";

export function MiscBody({ env }: ToolBodyProps) {
  const { kind, result, args } = env;
  const plan = kind === "security_scan" ? jsonRecord(result.plan) : undefined;
  return <>
    <Kv pairs={[
      ["action", result.action ?? args.action], ["status", result.status],
      ["id", result.id ?? result.entryId ?? plan?.id], ["bytes", result.bytes],
      ["started", kind === "checkpoint" ? result.startedAt : undefined],
      ["rewound", kind === "rewind" ? result.rewound : undefined],
      ["requested", kind === "new_context" ? result.requested : undefined],
      ["skill", kind === "manage_skill" ? result.name ?? args.name ?? args.skill : undefined],
      ["recorded", kind === "report_issue" ? result.recorded : undefined],
      ["category", result.category ?? args.category],
    ]} />
    <FallbackToolBody env={env} />
  </>;
}
