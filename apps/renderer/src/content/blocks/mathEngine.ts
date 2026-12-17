import { render } from "katex";
import "katex/dist/katex.min.css";

export function typeset(element: HTMLElement, tex: string, displayMode: boolean) {
  render(tex, element, { trust: false, maxExpand: 1000, maxSize: 100, strict: false, throwOnError: false, output: "htmlAndMathml", displayMode });
}
