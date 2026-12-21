import { afterEach, expect, it, vi } from "vitest";
import { associationKey, readAssociations, updateAssociation } from "./associations";
import { resolveLanguage } from "./resolve";

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

it("keeps only language rules across reloads and isolates the project, installation and preview", async () => {
  const scope = associationKey("target:one", "ssh", "project", false)!;
  const rule = { kind: "suffix" as const, match: "m" };
  expect(updateAssociation(scope, rule, "octave")).toBe(true);
  expect(JSON.parse(localStorage.getItem(scope)!)).toEqual([{ ...rule, language: "octave" }]);
  vi.resetModules();
  const next = await import("./associations");
  const lookup = (key?: string) => resolveLanguage("any/solve.m", { rules: next.readAssociations(key) }).language?.id;
  expect(lookup(scope)).toBe("octave");
  expect(lookup(associationKey("target:one", "ssh", "other", false))).toBeUndefined();
  expect(lookup(associationKey("target:two", "ssh", "project", false))).toBeUndefined();
  expect(associationKey(undefined, "ssh", "project", false)).toBeUndefined();
  const demo = associationKey("target:one", "ssh", "project", true)!;
  expect(lookup(demo)).toBeUndefined();
  next.updateAssociation(demo, rule, "objective-c");
  expect(lookup(demo)).toBe("objective-c");
  expect(lookup(scope)).toBe("octave");
  expect(localStorage.getItem(demo)).toBeNull();
  next.updateAssociation(scope, rule, "mathematica");
  expect(lookup(scope)).toBe("mathematica");
  next.updateAssociation(scope, rule);
  expect(lookup(scope)).toBeUndefined();
  expect(localStorage.getItem(scope)).toBeNull();
});
it("keeps a non-persistent choice when storage is blocked", () => {
  const key = associationKey("desktop", null, "blocked", false)!;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  expect(updateAssociation(key, { kind: "name", match: "custom" }, "lua")).toBe(false);
  expect(resolveLanguage("custom", { rules: readAssociations(key) }).language?.id).toBe("lua");
});
