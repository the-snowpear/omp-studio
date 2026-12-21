import { hostErrorMessage } from "../hostError";
import { PreviewReceiptLost } from "../preview/filesPreview";

/** One shared document may be visible in surfaces with different languages. */
export type FileFailure =
  | { kind: "host"; message: string }
  | { kind: "unknown" | "readFrame" | "writeFrame" | "previewReceiptLost" | "missingChannel" };

export function fileFailure(cause: unknown, operation: "read" | "write"): FileFailure {
  if (cause instanceof PreviewReceiptLost) return { kind: "previewReceiptLost" };
  if (cause && typeof cause === "object" && "reason" in cause && cause.reason === "fileFrameTooLarge") {
    return { kind: operation === "write" ? "writeFrame" : "readFrame" };
  }
  const message = typeof cause === "string" ? cause : hostErrorMessage(cause, "");
  return message ? { kind: "host", message } : { kind: "unknown" };
}

export function fileFailureMessage(error: FileFailure | undefined, zh: boolean): string {
  switch (error?.kind) {
    case undefined: return "";
    case "host": return error.message;
    case "unknown": return zh ? "无法读取或保存文件" : "Unable to read or save file";
    case "missingChannel": return zh ? "此连接没有桌面文件资源通道" : "Desktop file resource channel unavailable on this connection";
    case "previewReceiptLost": return zh ? "演示保存回执丢失。草稿已保留。" : "Simulated loss of the save receipt. Your draft is preserved.";
    case "writeFrame": return zh ? "草稿编码后超过传输上限，未写入磁盘。请先复制草稿。" : "Encoded draft exceeds the transfer limit. Nothing was written. Copy your draft first.";
    case "readFrame": return zh ? "文本编码后超过传输上限，请下载原件或使用外部编辑器。" : "Encoded text exceeds the transfer limit. Download the original or use an external editor.";
  }
}
