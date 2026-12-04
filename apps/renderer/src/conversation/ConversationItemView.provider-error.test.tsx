import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { I18nProvider } from "../i18n";
import { ProviderErrorDetail } from "./ConversationItemView";

const error = {
  message: "<!DOCTYPE html>\n<title>freegg.app | 524: A timeout occurred</title>",
  status: 524,
  provider: "freegg",
  model: "gpt-6.1-sol",
};

afterEach(cleanup);

describe("ProviderErrorDetail", () => {
  it("can collapse and close a provider error without changing the raw message", () => {
    const view = render(
      <I18nProvider forcedLanguage="zh">
        <ProviderErrorDetail error={error} />
      </I18nProvider>,
    );

    expect(view.container.querySelector(".ev-provider-error-text")?.textContent).toBe(error.message);
    fireEvent.click(view.getByRole("button", { name: "收起错误详情" }));
    expect(view.getByRole("button", { name: "展开错误详情" }).getAttribute("aria-expanded")).toBe("false");
    expect(view.container.querySelector(".ev-provider-error-text")).toBeNull();

    fireEvent.click(view.getByRole("button", { name: "展开错误详情" }));
    expect(view.container.querySelector(".ev-provider-error-text")?.textContent).toBe(error.message);

    fireEvent.click(view.getByRole("button", { name: "关闭错误提示" }));
    expect(view.container.querySelector(".ev-provider-error")).toBeNull();
  });
});
