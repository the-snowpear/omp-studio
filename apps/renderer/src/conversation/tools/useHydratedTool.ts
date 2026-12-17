import { useMemo } from "react";
import { parseBlockField } from "../../content/blockReader";
import { useBlockHydrationController } from "../../content/blocks/blockHydrationController";
import { applyHydratedOverlay, type NormalizedToolEnvelope, type HydratedToolOverlay } from "./envelope";

/** Fixed slots even as the set of omitted fields changes. No read is started
 * until the user expands a specific field. */
export function useHydratedTool(base: NormalizedToolEnvelope) {
  const fields = base.restricted ? undefined : base.omittedFields;
  const args = useBlockHydrationController(fields?.find(field => field.location.part === "arguments"));
  const output = useBlockHydrationController(fields?.find(field => field.location.part === "output"));
  const data = useBlockHydrationController(fields?.find(field => field.location.part === "data"));
  const hydrated = useMemo<HydratedToolOverlay>(() => ({
    ...(args.text !== undefined && { arguments: parseBlockField(args.text), ...(args.argumentsVerbatim && { argumentsVerbatim: true }) }),
    ...(data.text !== undefined && { data: parseBlockField(data.text) }),
    ...(output.text !== undefined && { output: output.text }),
  }), [args.text, args.argumentsVerbatim, data.text, output.text]);
  const env = useMemo(() => applyHydratedOverlay(base, hydrated), [base, hydrated]);
  return { env, slots: [args, output, data] as const };
}
