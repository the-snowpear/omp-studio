import { preloadPage } from "./secondaryPanels";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AppSelect } from "./AppSelect";
import { Icon, type IconName } from "./icons";
import { pageDir, pagePhaseClass, useDeferredKey } from "./pageTransition";
import { useI18n } from "./i18n";

export type PageRoute = "home" | "workbench" | "canvas" | "history" | "agent-hub" | "capabilities" | "model-config" | "settings" | "diagnostics" | "media" | "evaluation" | "statistics";

/** The persistent AppNavRail is an additional entry point; the page header keeps
 *  the original full tab row so both surfaces stay in sync. Chat and Canvas are
 *  the workbench's two modes, so the row has one 「工作台」 entry: it wears the
 *  icon of the mode the user came from and leads back to it (`workbenchMode`). */
export type WorkbenchMode = "workbench" | "canvas";
const MODE_ICON: Record<WorkbenchMode, IconName> = { workbench: "workbench", canvas: "canvas" };
const PAGE_NAV_DEFS: ReadonlyArray<{ id: PageRoute; icon: IconName; key: string }> = [
  { id: "workbench", icon: "workbench", key: "nav.workbench" },
  { id: "home", icon: "home", key: "nav.home" },
  { id: "history", icon: "history", key: "nav.history" },
  { id: "capabilities", icon: "package", key: "nav.capabilities" },
  { id: "model-config", icon: "server", key: "nav.modelConfig" },
  { id: "evaluation", icon: "pulse", key: "nav.evaluation" },
  { id: "media", icon: "image", key: "media.title" },
  { id: "settings", icon: "settings", key: "nav.settings" },
  { id: "diagnostics", icon: "pulse", key: "nav.diagnostics" },
];

/** Where a page sits in the navigation order (the header row and the rail list
 *  the same pages in the same order). Pages are siblings, so a later one
 *  arrives from the right and an earlier one from the left: the content
 *  travels the way the active indicator does (see "Space" in styles/motion.css). */
function pageOrder(route: PageRoute): number {
  // Statistics opens from the home page's token card and returns to it.
  if (route === "statistics") return pageOrder("home") + 0.5;
  // The canvas is the workbench's other mode: it sits where the workbench entry does.
  if (route === "canvas") return pageOrder("workbench");
  const at = PAGE_NAV_DEFS.findIndex((item) => item.id === route);
  return at < 0 ? PAGE_NAV_DEFS.length : at;
}

/** Secondary routes whose top-level content begins with a sticky `<PageTabBar>`.
 *  Applied synchronously via `data-page-tabbar` on `.page-body` so the sticky
 *  gutter and zero top padding take effect on the very first paint (no `:has()`
 *  one-frame jump). */
const TABBED_PAGE_ROUTES: ReadonlySet<PageRoute> = new Set([
  "history",
  "agent-hub",
  "model-config",
  "evaluation",
  "media",
  "diagnostics",
]);

/** Pages that bring their own chrome: the canvas is a workbench mode, so it
 *  owns the whole window below the title bar and draws its own bar. */
export function isImmersiveRoute(route: PageRoute): boolean {
  return route === "canvas";
}

function isAppRoute(id: string): id is Exclude<PageRoute, "agent-hub"> {
  return id === "home" || id === "workbench" || id === "canvas" || id === "history" || id === "capabilities" || id === "model-config" || id === "settings" || id === "diagnostics" || id === "media" || id === "evaluation" || id === "statistics";
}

export function SecondaryPage({
  route,
  title,
  titleIcon,
  theme,
  className,
  onRoute,
  onToggleTheme,
  backRoute = "workbench",
  workbenchMode = "workbench",
  status,
  children,
}: {
  route: PageRoute;
  title: string;
  titleIcon?: IconName;
  theme: "light" | "dark";
  className?: string;
  onRoute: (route: PageRoute) => void;
  onToggleTheme: () => void;
  /** 页头返回按钮的目标页。多数二级页回工作台；统计页由首页 Token 卡进入，回首页。 */
  backRoute?: PageRoute;
  /** The workbench mode the user last left (chat or canvas): the 「工作台」
   *  entry shows its icon and returns to it. */
  workbenchMode?: WorkbenchMode;
  /** App-wide status capsules (Runtime, Host). They live in the header so a
   *  quiet state never pushes the page down; an immersive page floats them. */
  status?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const pageRootRef = useRef<HTMLDivElement>(null);
  const [pageSize, setPageSize] = useState<"narrow" | "compact" | "wide">("wide");
  const navRef = useRef<HTMLElement>(null);
  const winRef = useRef<HTMLSpanElement>(null);
  const mirrorRef = useRef<HTMLSpanElement>(null);
  const heldChildren = useRef(children);
  const { shown, phase, dir } = useDeferredKey(route, pageOrder);
  if (route === shown) heldChildren.current = children;
  const body = route === shown ? children : heldChildren.current;
  const bodyMotionLive = useRef(false);
  if (!Object.is(route, shown)) bodyMotionLive.current = true;
  const bodyPhase = bodyMotionLive.current ? phase : null;
  /* The header follows the page actually on screen, so it leaves and returns
     with the body swap rather than ahead of it. Returning from the canvas it
     unfolds back into place. */
  const immersive = isImmersiveRoute(shown);
  const wasImmersive = useRef(immersive);
  const headReturning = wasImmersive.current && !immersive;
  useLayoutEffect(() => {
    wasImmersive.current = immersive;
  }, [immersive]);

  useLayoutEffect(() => {
    const page = pageRootRef.current;
    if (!page) return;
    const sync = () => {
      const width = page.clientWidth;
      // Hidden pages keep their last layout until the shell gives them space.
      if (width > 0) setPageSize(width <= 560 ? "narrow" : width <= 860 ? "compact" : "wide");
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(page);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const nav = navRef.current;
    const win = winRef.current;
    const mirror = mirrorRef.current;
    if (!nav || !win || !mirror) return;

    const sync = () => {
      const active = nav.querySelector<HTMLElement>(`[data-nav="${route}"]`);
      if (!active) return;
      // Keep the active entry reachable when the header is too narrow for all
      // links: scroll only as far as needed, never re-center the row.
      const left = active.offsetLeft;
      const right = left + active.offsetWidth;
      const inset = 8;
      if (left < nav.scrollLeft + inset) nav.scrollLeft = Math.max(0, left - inset);
      else if (right > nav.scrollLeft + nav.clientWidth - inset) nav.scrollLeft = right - nav.clientWidth + inset;
      win.style.left = `${active.offsetLeft}px`;
      win.style.width = `${active.offsetWidth}px`;
      mirror.style.left = `${-active.offsetLeft}px`;
    };

    sync();

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => sync());
      observer.observe(nav);
      for (const linkEl of nav.querySelectorAll("[data-nav]")) {
        observer.observe(linkEl);
      }
      return () => observer.disconnect();
    }
  }, [route, t, immersive, pageSize]);

  const link = (id: (typeof PAGE_NAV_DEFS)[number]["id"], extra?: string) => {
    const item = PAGE_NAV_DEFS.find((entry) => entry.id === id);
    if (!item) return null;
    const label = t(item.key);
    const wired = isAppRoute(item.id);
    return (
      <a
        key={`${extra ?? ""}-${item.id}`}
        href={`#!${item.id}`}
        data-nav={item.id}
        className={route === item.id ? "active" : undefined}
        aria-disabled={wired ? undefined : true}
        data-tip={wired ? undefined : t("common.notImplemented")}
        tabIndex={extra === "mirror" ? -1 : undefined}
        aria-hidden={extra === "mirror" ? true : undefined}
        onPointerDown={() => preloadPage(item.id)}
        onFocus={() => preloadPage(item.id)}
        onClick={(event) => {
          event.preventDefault();
          // 「工作台」 returns to whichever mode the user left: chat or canvas.
          if (item.id === "workbench") onRoute(workbenchMode);
          else if (isAppRoute(item.id)) onRoute(item.id);
        }}
      >
        <Icon name={item.id === "workbench" ? MODE_ICON[workbenchMode] : item.icon} extra="sm" />
        {label}
      </a>
    );
  };

  /* 返回按钮的提示跟随真实目标页，避免「回首页」却挂着「工作台」。画布是工作台的另一种模式，同样叫「工作台」。 */
  const backLabel = backRoute === "workbench" || backRoute === "canvas" ? t("nav.workbench") : t(PAGE_NAV_DEFS.find((entry) => entry.id === backRoute)?.key ?? "nav.workbench");
  const row = (extra?: string) => PAGE_NAV_DEFS.map((item) => link(item.id, extra));

  return (
    <div className={className ? `page ${className}` : "page"} id="pageRoot" ref={pageRootRef} data-page-size={pageSize} data-immersive={immersive || undefined}>
      {immersive ? null : (
        <header className={headReturning ? "page-head is-returning" : "page-head"} id="pageHead">
          <button className="icon-btn" data-tip={backLabel} aria-label={backLabel} onClick={() => onRoute(backRoute)}>
            <Icon name="arrow-l" />
          </button>
          <span className="ph-title">{titleIcon ? <Icon name={titleIcon} extra="sm" /> : null}<span className="ph-title-text">{title}</span></span>
          <nav className={`page-nav${PAGE_NAV_DEFS.some((item) => item.id === route) ? "" : " no-bubble"}`} ref={navRef} aria-label={t("home.secondaryNav")}>
            {row()}
            <span className="nav-window" ref={winRef} aria-hidden="true">
              <span className="nav-mirror" ref={mirrorRef}>{row("mirror")}</span>
            </span>
          </nav>
          <AppSelect
            className="page-route-switch"
            aria-label={t("home.switchPage")}
            data-tip={t("home.switchPage")}
            value={PAGE_NAV_DEFS.some((item) => item.id === route) ? route : ""}
            placeholder={title}
            onChange={(event) => {
              const next = event.target.value;
              if (next === "workbench") onRoute(workbenchMode);
              else if (isAppRoute(next)) onRoute(next);
            }}
          >
            {PAGE_NAV_DEFS.map((item) => <option key={item.id} value={item.id}>{t(item.key)}</option>)}
          </AppSelect>
          <span className="spacer" />
          {status ? <span className="page-status">{status}</span> : null}
          <button className="icon-btn" data-tip={t("shell.theme")} aria-label={t("shell.toggleTheme")} onClick={onToggleTheme}>
            <Icon name={theme === "dark" ? "moon" : "light"} />
          </button>
        </header>
      )}
      {immersive && status ? <span className="page-status is-floating">{status}</span> : null}
      <div
        className={bodyPhase ? `page-body ${pagePhaseClass(bodyPhase)}` : "page-body"}
        data-page-axis="x"
        data-page-dir={pageDir(dir)}
        id="pageBody"
        tabIndex={-1}
        data-route={shown}
        data-page-tabbar={TABBED_PAGE_ROUTES.has(shown) ? "" : undefined}
      >
        {body}
      </div>
    </div>
  );
}
