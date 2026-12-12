import { useSyncExternalStore } from "react";

let open = false;
const listeners = new Set<() => void>();

function setOpen(next: boolean): void {
  if (open === next) return;
  open = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const isAppUpdateDialogOpen = () => open;
export const openAppUpdateDialog = () => setOpen(true);
export const closeAppUpdateDialog = () => setOpen(false);
export const useAppUpdateDialogOpen = () => useSyncExternalStore(subscribe, isAppUpdateDialogOpen, isAppUpdateDialogOpen);
