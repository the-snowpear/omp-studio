/** Fields shared by custom models and catalog overrides in models.yml. */
export interface ModelRequestOptions {
  readonly extraBody?: Readonly<Record<string, unknown>>;
  readonly sideTurnCache?: "always" | "turn-end" | "never";
  readonly encryptedReasoningTrace?: boolean;
  readonly bedrockMessagesApi?: boolean;
  readonly requiresThinkingPresence?: boolean;
  readonly extendedCacheTtlBeta?: boolean;
  readonly statefulResponses?: boolean;
  readonly uncachedInstructions?: boolean;
  readonly supportsNoneToolChoice?: boolean;
  readonly supportsPromptCacheBreakpoints?: boolean;
  readonly neutralizeDeepseekSpecialTokens?: boolean;
  readonly thinkingFormat?: string;
  readonly promptCacheSessionHeader?: string;
  readonly sessionHeader?: string;
  readonly voice?: string;
  readonly speechFormats?: readonly string[];
}

export const MODEL_COMPAT_BOOLEAN_KEYS = [
  "bedrockMessagesApi", "requiresThinkingPresence", "extendedCacheTtlBeta", "statefulResponses", "uncachedInstructions",
  "encryptedReasoningTrace", "supportsNoneToolChoice", "supportsPromptCacheBreakpoints", "neutralizeDeepseekSpecialTokens",
] as const;
export const MODEL_COMPAT_TEXT_KEYS = ["thinkingFormat", "promptCacheSessionHeader", "sessionHeader"] as const;
export const MODEL_REQUEST_KEYS = [...MODEL_COMPAT_BOOLEAN_KEYS, ...MODEL_COMPAT_TEXT_KEYS, "extraBody", "sideTurnCache", "voice", "speechFormats"] as const;
export const MODEL_THINKING_FORMATS = ["openai", "openrouter", "zai", "kimi", "qwen", "qwen-chat-template", "chat-template"] as const;
export const MODEL_SPEECH_FORMATS = ["mp3", "wav", "pcm", "opus", "aac", "flac"] as const;

export function modelRequestOptions(model: ModelRequestOptions): ModelRequestOptions {
  return Object.fromEntries(MODEL_REQUEST_KEYS.filter(key => model[key] !== undefined).map(key => [key, model[key]]));
}
