import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient, WorkspaceFileInfo } from "@omp-studio/client-contract";
import { replaceDraft } from "../test/fileDraft";
import { FileDocument } from "./fileDocuments";
import { FileCloseDialog, requestFileClose } from "./FileCloseDialog";

afterEach(() => { const cancel = screen.queryByRole("button", { name: "取消" }); if (cancel) fireEvent.click(cancel); cleanup(); vi.restoreAllMocks(); });

it("does not discard a saving or unconfirmed write when the draft happens to match the old baseline", async () => {
  const file = { workspaceId: "workspace" as WorkspaceFileInfo["workspaceId"], id: "write", path: "x", name: "x", mime: "text/plain", size: 1, version: "v1", writable: true };
  const disk = { file, text: "x", encoding: "utf8", bom: false, lineEnding: "lf" };
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const client = { query: vi.fn().mockResolvedValueOnce(disk).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(disk),
    command: vi.fn(async () => { await gate; throw new Error("lost"); }) } as unknown as StudioClient;
  const session = new FileDocument(file, async () => client);
  await session.load(); replaceDraft(session, "y");
  const saving = session.save(); replaceDraft(session, "x");
  const closed = requestFileClose([session]);
  render(<FileCloseDialog />);
  expect(screen.getByText("文件正在保存")).toBeTruthy();
  expect(screen.queryByText("不保存")).toBeNull();
  await act(async () => { finish(); await saving; });
  expect(screen.getByText("尚未确认磁盘是否已更新")).toBeTruthy();
  expect(screen.queryByText("不保存")).toBeNull();
  fireEvent.click(screen.getByText("重新核对"));
  expect(await closed).toBe(true);
  expect(client.command).toHaveBeenCalledTimes(1);
  session.dispose();
});

it("keeps a newly requested dirty file open while another file finishes saving", async () => {
  const file = (path: string): WorkspaceFileInfo => ({ workspaceId: "workspace" as WorkspaceFileInfo["workspaceId"], id: path, path, name: path, mime: "text/plain", size: 4, version: "v1", writable: true });
  const client = async () => ({} as StudioClient);
  const first = new FileDocument(file("first.txt"), client, true), second = new FileDocument(file("second.txt"), client, true);
  await first.load(); await second.load(); replaceDraft(first, "first draft"); replaceDraft(second, "second draft");
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; }), save = first.save.bind(first);
  vi.spyOn(first, "save").mockImplementation(async () => { await gate; return save(); });
  const firstClose = requestFileClose([first]);
  render(<FileCloseDialog />);
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  let secondResolved = false;
  let secondClose!: Promise<boolean>;
  act(() => { secondClose = requestFileClose([second]); void secondClose.then(() => { secondResolved = true; }); });
  await act(async () => { finish(); await firstClose; });
  expect(await firstClose).toBe(true); expect(secondResolved).toBe(false);
  expect(screen.queryByText("first.txt")).toBeNull(); expect(screen.getByText("second.txt")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(await secondClose).toBe(false); expect(second.getSnapshot().dirty).toBe(true);
  first.dispose(); second.dispose();
});
