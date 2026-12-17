import { UserContentView, type UserContentViewProps } from "../content";

export type { CopyRichMessage, UserContentViewProps as UserMessageBodyProps } from "../content";

/** Shared by optimistic submissions and persisted transcript rows. */
export function UserMessageBody(props: UserContentViewProps) {
  return <UserContentView {...props} />;
}
