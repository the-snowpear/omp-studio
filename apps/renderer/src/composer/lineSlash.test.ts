import { afterEach, describe, expect, it } from "vitest";
import { lineSlashAtCaret } from "./editorDom";

function editorWith(html: string, caret: (root: HTMLElement) => [Node, number]) {
  const root = document.createElement("div");
  root.setAttribute("contenteditable", "true");
  root.innerHTML = html;
  document.body.append(root);
  const [node, offset] = caret(root);
  const range = document.createRange();
  range.setStart(node, offset); range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges(); selection.addRange(range);
  return root;
}
afterEach(() => { document.body.innerHTML = ""; });

describe("line-start slash", () => {
  it("finds a command typed on a later line", () => {
    const root = editorWith("keep this draft\n/mo", root => [root.firstChild!, "keep this draft\n/mo".length]);
    expect(lineSlashAtCaret(root)).toMatchObject({ name: "mo", hasSpace: false, start: 16 });
  });

  it("reads arguments once a space is typed", () => {
    const text = "draft<br>";
    const root = editorWith(`${text}/move ~/code/app`, root => [root.lastChild!, "/move ~/code/app".length]);
    expect(lineSlashAtCaret(root)).toMatchObject({ name: "move", args: "~/code/app", hasSpace: true, start: 0 });
  });

  it("ignores a slash in the middle of a sentence", () => {
    const root = editorWith("see a/b", root => [root.firstChild!, 7]);
    expect(lineSlashAtCaret(root)).toBeNull();
  });

  it("ignores the token when text follows the caret on that line", () => {
    const root = editorWith("x\n/tree more", root => [root.firstChild!, 7]);
    expect(lineSlashAtCaret(root)).toBeNull();
  });
});
