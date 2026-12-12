import { afterEach, describe, expect, it } from "vitest";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";

import {
  __resetExpandMemoryForTests,
  readExplorerExpansion,
  readExpandedProjects,
  SidebarProjectList,
  writeExplorerExpansion,
  writeExpandedProjects,
} from "./expandMemory";

afterEach(() => {
  __resetExpandMemoryForTests();
});

describe("readExpandedProjects", () => {
  it("reports no memory before anything was written", () => {
    expect(readExpandedProjects()).toEqual({ restored: false });
  });

  it("round-trips the same workspace id on different targets", () => {
    writeExpandedProjects(new Set(["local:ws-a", "ssh-1:ws-a", "wsl:ubuntu:ws-a"]));
    const memory = readExpandedProjects();
    expect(memory.restored).toBe(true);
    if (memory.restored) {
      expect([...memory.ids].sort()).toEqual(["local:ws-a", "ssh-1:ws-a", "wsl:ubuntu:ws-a"]);
    }
  });

  it("opens Chat when upgrading an older sidebar and remembers when the user collapses it", () => {
    localStorage.setItem("omp.sidebar.expandedProjects", JSON.stringify({ expandedProjects: ["ws-a"] }));
    expect(readExpandedProjects()).toEqual({ restored: true, ids: new Set(["local:ws-a", CHAT_WORKSPACE_ID]) });
    writeExpandedProjects(new Set(["local:ws-a"]));
    expect(readExpandedProjects()).toEqual({ restored: true, ids: new Set(["local:ws-a"]) });
  });

  it("restores old bare ids as local and preserves remote expansion when collapsing one row", () => {
    localStorage.setItem("omp.sidebar.expandedProjects", JSON.stringify({ expandedProjects: ["ws-a", "ssh-1:ws-a"] }));
    const sidebar = new SidebarProjectList();
    sidebar.expandInitially("local:ws-active");
    expect(sidebar.snapshot().expanded).toEqual(new Set(["local:ws-a", "ssh-1:ws-a", CHAT_WORKSPACE_ID]));
    sidebar.toggle("local:ws-a");
    expect(new SidebarProjectList().snapshot().expanded).toEqual(new Set(["ssh-1:ws-a", CHAT_WORKSPACE_ID]));
  });

  it("keeps a collapsed first-run project closed and isolates preview expansion", () => {
    const sidebar = new SidebarProjectList();
    sidebar.expandInitially("local:ws-a");
    sidebar.toggle("local:ws-a");
    sidebar.expandInitially("ssh-1:ws-a");
    new SidebarProjectList(false).toggle("demo:ws-a");
    expect(readExpandedProjects()).toEqual({ restored: true, ids: new Set([CHAT_WORKSPACE_ID]) });
  });

  it("treats an empty written set as valid memory (all collapsed)", () => {
    writeExpandedProjects(new Set());
    expect(readExpandedProjects()).toEqual({ restored: true, ids: new Set() });
  });

  it("falls back to no memory on corrupt payloads", () => {
    localStorage.setItem("omp.sidebar.expandedProjects", "{not json");
    expect(readExpandedProjects()).toEqual({ restored: false });
    localStorage.setItem("omp.sidebar.expandedProjects", JSON.stringify({ expandedProjects: [42, "ok"] }));
    expect(readExpandedProjects()).toEqual({ restored: false });
  });
});

describe("readExplorerExpansion / writeExplorerExpansion", () => {
  it("round-trips paths per workspace without cross-talk", () => {
    writeExplorerExpansion("ws-a", new Set(["src", "src/app"]));
    writeExplorerExpansion("ws-b", new Set(["docs"]));
    expect(readExplorerExpansion("ws-a")).toEqual(new Set(["src", "src/app"]));
    expect(readExplorerExpansion("ws-b")).toEqual(new Set(["docs"]));
    expect(readExplorerExpansion("ws-c")).toEqual(new Set());
  });

  it("deletes the workspace entry when the expansion becomes empty", () => {
    writeExplorerExpansion("ws-a", new Set(["src"]));
    writeExplorerExpansion("ws-a", new Set());
    expect(readExplorerExpansion("ws-a")).toEqual(new Set());
  });

  it("ignores corrupt stored payloads", () => {
    localStorage.setItem("omp.sidebar.explorerExpansion", "{not json");
    expect(readExplorerExpansion("ws-a")).toEqual(new Set());
    localStorage.setItem("omp.sidebar.explorerExpansion", JSON.stringify({ "ws-a": "not-an-array" }));
    expect(readExplorerExpansion("ws-a")).toEqual(new Set());
  });
});
