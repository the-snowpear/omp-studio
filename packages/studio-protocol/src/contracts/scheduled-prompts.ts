/** A native /schedule time expression, resolved in the Runtime's local timezone. */
export type ScheduledPromptWhen =
  | string
  | { kind: "duration" | "clock" | "expression"; value: string }
  | { kind: "reset" };

export interface ScheduledPromptEntry {
  id: number;
  text: string;
  dueAt: number;
  createdAt: number;
}

export interface ScheduledPromptsReadModel {
  sessionId: string;
  prompts: ScheduledPromptEntry[];
}

export type ScheduledPromptsOperation =
  | { kind: "session.schedule.list"; sessionId: string }
  | { kind: "session.schedule.add"; sessionId: string; when: ScheduledPromptWhen; text: string }
  | { kind: "session.schedule.cancel"; sessionId: string; id: number }
  | { kind: "session.schedule.cancelAll"; sessionId: string };

export const SCHEDULED_PROMPTS_KINDS = [
  "session.schedule.list",
  "session.schedule.add",
  "session.schedule.cancel",
  "session.schedule.cancelAll",
] as const;

export type ScheduledPromptsResultMap = {
  [K in ScheduledPromptsOperation["kind"]]: ScheduledPromptsReadModel;
};

export function isScheduledPromptsKind(kind: string): kind is ScheduledPromptsOperation["kind"] {
  return (SCHEDULED_PROMPTS_KINDS as readonly string[]).includes(kind);
}
