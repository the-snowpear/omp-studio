import type { WrappedCardView, WrappedDeck } from "@omp-studio/studio-protocol";

const months = [27, 41, 35, 52, 47, 67, 82, 64, 76, 91, 87, 100];
const previewCards: [WrappedCardView["category"], string, string, string, string][] = [
  ["intro", "intro", "A year in OMP", "与 OMP 一起的这一年", "OMP"],
  ["time", "hours", "Hours together", "共同工作的小时数", "384"],
  ["time", "streak", "Longest streak in days", "最长连续使用天数", "29"],
  ["voice", "words", "Words you wrote", "输入的词数", "82,305"],
  ["models", "explorer", "Models you tried", "用过的模型", "12"],
  ["agent", "top-tools", "Tool calls", "工具调用次数", "58,480"],
  ["projects", "project", "Projects you returned to", "持续投入的项目", "21"],
  ["outro", "outro", "Active days", "活跃天数", "213"],
];

export function previewWrappedDeck(year: number, zh: boolean): WrappedDeck {
  return {
    available: true, deckId: "demo", year, durationMs: 8_000,
    cards: previewCards.map(([category, id, en, cn, metric], index) => {
      const title = zh ? cn : en;
      const bars = months.map((height, i) => `<rect x="${54 + 28 * i}" y="${590 - height * 1.8}" rx="5" width="20" height="${height * 1.8}" fill="${i === 11 ? "#ffe78a" : "#b6c3ff"}" opacity="${0.43 + i * .05}"/>`).join("");
      return {
        id, category, title, description: metric,
        svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 440 760" fill="white" font-family="system-ui, sans-serif">
          <defs><linearGradient id="sky" x2="0.3" y2="1"><stop stop-color="#493099"/><stop offset="1" stop-color="#191938"/></linearGradient></defs>
          <rect width="440" height="760" fill="#111124"/><rect x="20" y="33" width="400" height="690" rx="26" fill="url(#sky)"/>
          <path fill="none" stroke="#ffffff" stroke-width="3" opacity=".26" d="M20 18h400"/><path stroke="#fff" stroke-width="3" d="M20 18h${400 * (index+1) / previewCards.length}"/>
          <text x="54" y="94" font-size="16" font-weight="600" letter-spacing="3">OMP  /  ${year}</text>
          <text x="54" y="228" font-size="24">${title}</text><text x="52" y="326" font-size="84" font-weight="750" letter-spacing="-4">${metric}</text>
          ${bars}<path d="M54 602h328" stroke="#fff" opacity=".55"/><text x="54" y="635" opacity=".8">01</text><text x="360" y="635" opacity=".8">12</text>
          <text x="220" y="747" text-anchor="middle" font-size="13" opacity=".8">omp Wrapped ${year}</text></svg>`,
      };
    }),
  };
}
