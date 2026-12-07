import { findGrepMatches, type GrepMatchRequest } from "./grepMatches";

self.onmessage = (event: MessageEvent<GrepMatchRequest>) => {
  self.postMessage(findGrepMatches(event.data));
};
