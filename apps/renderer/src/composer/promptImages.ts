import { submitPromptWithImages } from "@omp-studio/client";
import type { CommandInput, PromptImageInput, StudioClient } from "@omp-studio/client-contract";

export { promptImagePlan, submitPromptWithImages } from "@omp-studio/client";

export function sendBtwQuestion<T>(
  client: StudioClient,
  question: string,
  images: PromptImageInput[] | undefined,
  currentSession: () => string | undefined,
  zh: boolean,
  send: (input: Pick<CommandInput<"btw.ask">, "question" | "images">) => Promise<T>,
): Promise<T> {
  return submitPromptWithImages(client, { text: question, ...(images?.length && { images }) }, currentSession, zh,
    input => send({ question, ...(input.images && { images: input.images }) }), "btw");
}
