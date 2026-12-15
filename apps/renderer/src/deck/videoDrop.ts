import type { DragEvent } from "react";
import { isVideoFile } from "../composer/ingest";

/** Web browsers withhold absolute paths. Keep the supplied relative path or filename there. */
export function droppedVideoPaths(files: readonly File[]): string[] {
  return files.filter(isVideoFile).map(file =>
    window.ompStudioChrome?.getPathForFile?.(file) || file.webkitRelativePath || file.name);
}

export function videoTextDrop(change: (value: string) => void) {
  return {
    onDragOver(event: DragEvent) {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    },
    onDrop(event: DragEvent<HTMLInputElement | HTMLTextAreaElement>) {
      const field = event.currentTarget;
      const paths = droppedVideoPaths(Array.from(event.dataTransfer.files));
      if (field.disabled || !paths.length) return;
      event.preventDefault();
      event.stopPropagation();
      const start = field.selectionStart ?? field.value.length;
      const end = field.selectionEnd ?? start;
      const value = paths.join(field.tagName === "TEXTAREA" ? "\n" : " ");
      change(field.value.slice(0, start) + value + field.value.slice(end));
      field.focus();
      if (field.selectionStart !== null) queueMicrotask(() => field.setSelectionRange(start + value.length, start + value.length));
    },
  };
}
