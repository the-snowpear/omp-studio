import { expect, it } from "vitest";
import { resolveModelSelector } from "./modelSelector";

it("matches native literal-ID-first precedence for speed and thinking suffix combinations", () => {
  const models = ["chat", "chat:fast", "chat:high", "chat:std"].map(id => ({ id, selector: `provider/${id}` }));
  expect(resolveModelSelector("provider/chat:fast", models)).toEqual({ model: models[1] });
  expect(resolveModelSelector("CHAT:STD", models)).toEqual({ model: models[3] });
  expect(resolveModelSelector("provider/chat:high:slow", models)).toEqual({ model: models[2], speed: "slow" });
  expect(resolveModelSelector("provider/chat:ultrafast:max", models)).toEqual({ model: models[0], speed: "ultrafast", thinking: "max" });
  expect(resolveModelSelector("provider/chat:std", models.slice(0, 1))).toEqual({ model: models[0], speed: "normal" });
  expect(resolveModelSelector("provider/chat:high:fast", models.slice(0, 1))).toEqual({ model: models[0], speed: "fast", thinking: "high" });
});
