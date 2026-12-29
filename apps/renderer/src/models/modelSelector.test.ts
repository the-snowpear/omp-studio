import { expect, it } from "vitest";
import { projectSessionRoles, resolveModelSelector } from "./modelSelector";
import { roleSelector } from "./config/drafts";

it("projects literal model IDs, their explicit effort and cleared assignments without changing YAML", () => {
  const models = ["coding-router", "coding-router:max"].map(id => ({ id, selector: `nanogpt/${id}` }));
  const base = { id: "plan", alias: "@plan", name: "Plan", builtin: true, desc: "", scope: "global" as const,
    primary: "nanogpt/coding-router", thinking: "max" };
  const roles = projectSessionRoles([base], { plan: "nanogpt/coding-router:max", task: "nanogpt/coding-router:max:high" }, {}, models);
  expect(roles[0]?.primary).toBe("nanogpt/coding-router:max");
  expect(roles[0]?.thinking).toBeUndefined();
  expect(roles[1]).toMatchObject({ id: "task", primary: "nanogpt/coding-router:max", thinking: "high" });
  expect(projectSessionRoles([base], {}, { plan: null }, models)[0]?.primary).toBe("");
  for (const plan of ["nanogpt/coding-router:max", "nanogpt/coding-router:high:fast", "nanogpt/coding-router:std:low"]) {
    expect(roleSelector(projectSessionRoles([base], { plan }, {}, models)[0]!)).toBe(plan);
  }
  expect(base).toMatchObject({ primary: "nanogpt/coding-router", thinking: "max" });
});

it("matches native literal-ID-first precedence for speed and thinking suffix combinations", () => {
  const models = ["chat", "chat:fast", "chat:high", "chat:std"].map(id => ({ id, selector: `provider/${id}` }));
  expect(resolveModelSelector("provider/chat:fast", models)).toEqual({ model: models[1] });
  expect(resolveModelSelector("CHAT:STD", models)).toEqual({ model: models[3] });
  expect(resolveModelSelector("provider/chat:high:slow", models)).toEqual({ model: models[2], speed: "slow" });
  expect(resolveModelSelector("provider/chat:ultrafast:max", models)).toEqual({ model: models[0], speed: "ultrafast", thinking: "max" });
  expect(resolveModelSelector("provider/chat:std", models.slice(0, 1))).toEqual({ model: models[0], speed: "normal" });
  expect(resolveModelSelector("provider/chat:high:fast", models.slice(0, 1))).toEqual({ model: models[0], speed: "fast", thinking: "high" });
});
