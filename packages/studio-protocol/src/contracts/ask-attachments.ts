/** Same bounded base64 image channel as Composer. */
export interface AskImage {
  type: "image";
  mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  data: string;
}

export interface AskAnswer {
  id: string;
  selectedOptions: string[];
  /** Free-text or Other answer; its image markers index customInputImages in order. */
  customInput?: string;
  customInputImages?: AskImage[];
  note?: string;
  noteOption?: string;
  noteImages?: AskImage[];
}

export interface AskAnswerPayload {
  results: AskAnswer[];
}
