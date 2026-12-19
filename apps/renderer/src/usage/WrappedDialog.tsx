import { useEffect, useRef, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { WrappedCardView, WrappedDeck } from "@omp-studio/studio-protocol";
import { ComposerDialog } from "../composer/ComposerDialog";
import { hostErrorMessage } from "../hostError";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewWrappedDeck } from "../preview/wrappedPreview";
import { downloadWrappedGif, playWrappedMusic } from "./wrappedMedia";
import "./wrapped.css";

const chapters: Record<WrappedCardView["category"], [string, string]> = {
  intro: ["开场", "Opening"], time: ["时间与节奏", "Time & rhythm"], voice: ["你的表达", "Your voice"],
  models: ["模型探索", "Models"], agent: ["助手与工具", "Agents & tools"],
  projects: ["项目与里程碑", "Projects"], outro: ["年度总结", "Highlights"],
};

const cardTitles: Record<string, string> = {
  intro: "与 OMP 一起的这一年", hours: "共同工作的时间", streak: "连续活跃天数", "latest-night": "最晚收工的一夜",
  "biggest-month": "最忙的月份", "night-owl": "深夜工作", "peak-hour": "最专注的时段", words: "你写下的词",
  sentences: "提问长度的变化", "swear-jar": "情绪记录", manners: "礼貌用语", esc: "手动中止", "ride-or-die": "最常用的模型",
  eras: "模型更替", explorer: "用过的模型", receipt: "用量估算与缓存节省", "first-prompt": "第一条消息",
  "read-library": "读取的内容", "top-tools": "常用工具", "type-once": "一次提问的工作量", army: "子代理协作",
  marathon: "工具调用最多的会话", milestones: "提问里程碑", project: "持续投入的项目", titles: "每月会话",
  comeback: "重拾旧项目", growth: "这一年的变化", outro: "年度总结",
};

type Props = { client: StudioClient; sessionId: string | undefined; initialYear: string; onClose(): void };

export function WrappedDialog({ client, sessionId, initialYear, onClose }: Props) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const [year, setYear] = useState(initialYear || (preview ? String(new Date().getFullYear()) : ""));
  const [request, setRequest] = useState({ year: initialYear });
  const [loaded, setLoaded] = useState<{ client: StudioClient; sessionId: string; report?: WrappedDeck; failure?: unknown }>();
  const [index, setIndex] = useState(0);
  const [stars, setStars] = useState<string[]>([]);
  const [playing, setPlaying] = useState(false);
  const [music, setMusic] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [musicError, setMusicError] = useState(false);
  const exportRef = useRef<AbortController | null>(null);
  const current = useRef<HTMLButtonElement>(null);
  const previewYear = Number(request.year) || new Date().getFullYear();
  const scoped = loaded && loaded.client === client && loaded.sessionId === sessionId ? loaded : undefined;
  const report = scoped?.report;
  const failure = scoped?.failure;
  const deck = preview ? previewWrappedDeck(previewYear, zh) : report;
  const cards = deck?.available ? deck.cards : [];
  const safeIndex = index < cards.length ? index : 0;
  const card = cards[safeIndex];
  const label = (entry: WrappedCardView) => zh && !preview ? cardTitles[entry.id] ?? entry.title : entry.title;

  useEffect(() => {
    if (preview || !sessionId) return;
    let active = true;
    void client.query("stats.wrapped.read", { sessionId, ...(request.year && { year: request.year }) }).then(value => {
      if (!active) return;
      setLoaded({ client, sessionId, report: value });
      setYear(draft => draft === request.year ? String(value.year) : draft);
    }, error => { if (active) setLoaded({ client, sessionId, failure: error }); });
    return () => { active = false; };
  }, [client, preview, sessionId, request]);

  useEffect(() => () => exportRef.current?.abort(), [client, sessionId]);
  useEffect(() => {
    if (!music) return;
    const failed = () => { setMusic(false); setMusicError(true); };
    try { return playWrappedMusic(failed); } catch { failed(); }
  }, [music]);

  const duration = deck?.available ? deck.durationMs : 0;
  useEffect(() => {
    if (!playing || !duration) return;
    const timer = setTimeout(() => {
      if (safeIndex + 1 === cards.length) setPlaying(false);
      else setIndex(safeIndex + 1);
    }, duration);
    return () => clearTimeout(timer);
  }, [safeIndex, playing, duration, cards.length]);
  useEffect(() => { current.current?.scrollIntoView?.({ block: "nearest" }); }, [safeIndex, card?.id]);

  function load(next: string) {
    setPlaying(false);
    setMusic(false);
    setSaveError(false);
    setStars([]);
    setIndex(0);
    setLoaded(undefined);
    setYear(next);
    setRequest({ year: next });
  }
  function go(to: number) {
    setIndex(Math.min(cards.length - 1, Math.max(0, to)));
  }
  function toggleStar(id: string) {
    setStars(previous => previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id]);
  }
  function togglePlay() {
    if (!playing && safeIndex === cards.length - 1) setIndex(0);
    setPlaying(!playing);
  }
  async function download() {
    if (!card || !deck?.available || !sessionId || preview || saving) return;
    const controller = new AbortController();
    exportRef.current = controller;
    setPlaying(false);
    setSaving(true);
    setSaveError(false);
    try {
      await downloadWrappedGif(client, sessionId, deck, stars.length ? stars : [card.id], controller.signal);
    } catch {
      if (!controller.signal.aborted) setSaveError(true);
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }
  const title = zh ? "年度回顾" : "Year in review";
  const empty = !preview && !sessionId
    ? (zh ? "请连接支持年度回顾的 Runtime。" : "Connect a Runtime that supports Wrapped.")
    : failure ? hostErrorMessage(failure, zh ? "读取年度回顾失败" : "Couldn't load Wrapped")
    : deck && !deck.available ? (zh
      ? `${deck.year} 年的记录还不够。年度回顾需要至少 ${deck.minimumPrompts} 条提问，分布在 ${deck.minimumDays} 天或更多天。`
      : `The ${deck.year} recap needs at least ${deck.minimumPrompts} prompts across ${deck.minimumDays} or more days.`)
    : (zh ? "正在汇总会话记录…" : "Gathering your session history…");
  const playLabel = playing ? (zh ? "暂停" : "Pause") : (zh ? "自动播放" : "Play slideshow");
  const musicLabel = zh ? "播放配乐" : "Soundtrack";
  return (
    <ComposerDialog className="wrapped-dialog" aria-label={title} onDismiss={onClose}
      onKey={event => {
        if (!card || event.altKey || event.ctrlKey || event.metaKey || (event.target as Element)?.tagName === "INPUT") return;
        if (event.key === "ArrowLeft") go(safeIndex - 1);
        else if (event.key === "ArrowRight") go(safeIndex + 1);
        else if (event.key === " " && (event.target as Element)?.tagName !== "BUTTON") togglePlay();
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}>
      <header className="wrapped-head">
        <Icon name="sparkles" /><strong>{title}</strong>
        {preview && marks && <span className="wrapped-demo">{zh ? "演示" : "Demo"}</span>}
        <form onSubmit={event => { event.preventDefault(); if (!saving) load(year.trim()); }}>
          <input inputMode="numeric" maxLength={4} value={year} disabled={saving}
            aria-label={zh ? "年份" : "Year"} placeholder={zh ? "年份" : "Year"} onChange={event => setYear(event.target.value)} />
          <button type="submit" disabled={saving} aria-label={zh ? "查看该年" : "Show year"}><Icon name="arrow-r" extra="sm" /></button>
        </form>
        <button type="button" data-initial-focus aria-label={zh ? "关闭" : "Close"} onClick={onClose}><Icon name="x" /></button>
      </header>
      {card ? <div className="wrapped-body">
        <section className="wrapped-stage" aria-label={zh ? "回顾卡片" : "Recap card"}>
          <img key={card.id} alt={`${label(card)} · ${card.description}`}
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(card.svg)}`} draggable={false} />
          <div className="wrapped-player">
            <button type="button" aria-label={zh ? "上一张" : "Previous card"} disabled={safeIndex === 0} onClick={() => go(safeIndex - 1)}><Icon name="chevron-l" /></button>
            <button type="button" aria-label={playLabel} data-tip={playLabel} aria-pressed={playing} onClick={togglePlay}><Icon name={playing ? "pause" : "play"} /></button>
            <span aria-live="polite">{String(safeIndex + 1).padStart(2, "0")} / {cards.length}</span>
            <button type="button" aria-label={musicLabel} data-tip={musicLabel} aria-pressed={music} onClick={() => { setMusicError(false); setMusic(!music); }}><Icon name="speaker" /></button>
            <button type="button" aria-label={zh ? "下一张" : "Next card"} disabled={safeIndex + 1 === cards.length} onClick={() => go(safeIndex + 1)}><Icon name="chevron-r" /></button>
          </div>
        </section>
        <div className="wrapped-side">
          <div className="wrapped-list" role="list" aria-label={zh ? "卡片目录" : "Cards"}>
            {cards.map((entry, n) => <div key={entry.id} role="listitem">
              {entry.category !== cards[n-1]?.category && <h3>{chapters[entry.category][zh ? 0 : 1]}</h3>}
              <div className="wrapped-row" data-current={n === safeIndex}>
                <button type="button" ref={n === safeIndex ? current : undefined} aria-current={n === safeIndex} onClick={() => go(n)}>
                  <span>{String(n + 1).padStart(2, "0")}</span>{label(entry)}
                </button>
                <button type="button" className="wrapped-star" aria-pressed={stars.includes(entry.id)} disabled={saving}
                  aria-label={`${zh ? "收藏" : "Star"} ${label(entry)}`} onClick={() => toggleStar(entry.id)}>
                  <span aria-hidden="true">{stars.includes(entry.id) ? "★" : "☆"}</span>
                </button>
              </div>
            </div>)}
          </div>
          <footer className="wrapped-export">
            <p>{zh ? "已隐藏提问原文、会话标题和项目名称。仅下载到本机。" : "Prompts, session titles and project names are hidden. Downloads stay on this device."}</p>
            {saveError && <p role="alert">{zh ? "下载失败，请重试或重新打开回顾。" : "Download failed. Try again or reopen Wrapped."}</p>}
            {musicError && <p role="alert">{zh ? "配乐播放失败。" : "Soundtrack unavailable."}</p>}
            <button className="btn primary" type="button" disabled={saving || preview} onClick={() => void download()}>
              <Icon name="download" extra="sm" />
              {saving ? (zh ? "正在生成动图…" : "Rendering GIF…") : stars.length
                ? (zh ? `下载收藏卡片 GIF（${stars.length}）` : `Download starred GIF (${stars.length})`)
                : (zh ? "下载当前卡片 GIF" : "Download this card as GIF")}
            </button>
          </footer>
        </div>
      </div> : <div className="wrapped-empty" role="status">
        <Icon name="chart" /><p>{empty}</p>
        {failure ? <button type="button" className="btn outline small" onClick={() => load(year)}>{zh ? "重试" : "Retry"}</button> : null}
      </div>}
    </ComposerDialog>
  );
}
