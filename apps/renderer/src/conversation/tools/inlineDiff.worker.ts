import { compareChanges, type InlineRequest, type InlineResponse } from "./inlineDiff";

self.onmessage = ({ data }: MessageEvent<InlineRequest>) => {
  self.postMessage({ id: data.id, marks: compareChanges(data.changes) } satisfies InlineResponse);
};
