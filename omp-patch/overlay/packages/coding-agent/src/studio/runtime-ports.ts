import { registerDaemonLocaleFormatter } from "../daemon/client";
import { registerPauseControlPort, registerQueuedCompactionPort } from "../modes/types";
import { registerRatchetBoundaryPort } from "../ratchet/prelude-definition";
import { registerCompactionPolicyResolver } from "../session/context-usage";
import { registerQueuedRichTextEditor } from "../session/queued-messages";
import { registerSessionEntryIdentityFactory } from "../thread/session-publisher";
import { registerExtraThreadService } from "../thread/services/index";
import { registerComputerObservationPort } from "../tools/computer/protocol";
import { studioComputerObservationPort } from "./computer-runtime-lifecycle";
import { runtimeText } from "./locale";
import { createStudioSessionEntryIdentity } from "./services/conversation-entry-identity";
import { studioPauseService } from "./services/pause-service";
import { queuedCompactionForSession } from "./services/queued-compaction-service";
import { editQueuedRichText } from "./services/queued-rich-text";
import { studioRatchetBoundaryPort } from "./services/ratchet-boundary";
import { resolveSessionCompactionSettings } from "./services/session-compaction-policy";
import { studioThreadService } from "./services/studio-thread-service";

/** Mount the same adapters in the CLI, Host, and each worker realm. Safe to repeat. */
export function installStudioRuntimePorts(): void {
	registerComputerObservationPort(studioComputerObservationPort);
	registerPauseControlPort(studioPauseService);
	registerQueuedCompactionPort(queuedCompactionForSession);
	registerQueuedRichTextEditor(editQueuedRichText);
	registerRatchetBoundaryPort(studioRatchetBoundaryPort);
	registerCompactionPolicyResolver(resolveSessionCompactionSettings);
	registerSessionEntryIdentityFactory(createStudioSessionEntryIdentity);
	registerExtraThreadService(studioThreadService);
	registerDaemonLocaleFormatter(runtimeText);
}

installStudioRuntimePorts();
