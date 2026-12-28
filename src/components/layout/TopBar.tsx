import { useEffect, useRef, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { hrefFor, navItems, type Route } from "../../lib/router";
import { useHealth } from "../../lib/health";
import { useStudio } from "../../lib/studio";
import { useToast } from "../../lib/toast";
import { cn } from "../../lib/cn";
import { relTime } from "../../lib/format";
import { Button, Dot } from "../ui";
import { NAV_ICONS } from "./navIcons";

/** Wordmark mark (same glyph as the favicon). */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cn("size-6", className)} aria-hidden>
      <rect width="64" height="64" rx="14" fill="#0e0e11" stroke="#3f3f46" />
      <path d="M14 46V18h16a10 10 0 0 1 0 20h-6l12 8" fill="none" stroke="#F2B705" strokeWidth="7" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1 text-xs">
      <span className="text-ink-3">{k}</span>
      <span className="font-mono text-[11px] text-ink tabular">{v}</span>
    </div>
  );
}

/** Health dot (green when /health ok) with a details popover. */
export function HealthPill() {
  const h = useHealth();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [open]);
  const tone = h.ok ? "ok" : h.ok === false ? "err" : "neutral";
  const label = h.ok ? "Live" : h.ok === false ? "Down" : "Checking";
  const d = h.data;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Service status: ${label}`}
        onClick={() => setOpen((o) => !o)}
        className={cn("flex h-8 items-center gap-2 rounded-lg border bg-surface px-2.5 text-xs transition-colors hover:border-line-2 hover:text-ink", open ? "border-line-2 text-ink" : "border-line text-ink-2")}
      >
        <Dot tone={tone} pulse={h.ok !== true || h.loading} />
        <span className="font-medium">{label}</span>
        <span className="hidden font-mono text-[10px] text-ink-3 lg:inline">{d ? `${d.queue?.active ?? 0}·${d.queue?.queued ?? 0}` : ""}</span>
      </button>
      {open && (
        <div role="dialog" aria-label="Service health" className="absolute right-0 top-10 z-50 w-[290px] rounded-xl border border-line bg-surface-2 p-4 shadow-[0_20px_50px_-20px_rgba(0,0,0,0.8)] animate-zoom-in">
          <div className="flex items-center gap-2">
            <Dot tone={tone} pulse={h.ok !== true} />
            <span className="text-sm font-semibold text-ink">{d?.product || "RenderKit"} {d ? `v${d.version}` : ""}</span>
            <span className={cn("ml-auto text-[11px] font-medium", h.ok ? "text-ok" : "text-err")}>{label}</span>
          </div>
          <p className="mt-1 text-[11px] leading-snug text-ink-3">{h.error ? `Last check failed: ${h.error}` : d?.uptimeHint || "Checking /health…"}</p>
          <div className="mt-3 divide-y divide-line border-t border-line">
            <Row k="Queue" v={d ? `${d.queue?.active ?? 0} active · ${d.queue?.queued ?? 0} queued` : "—"} />
            <Row k="InstaBox" v={d ? (d.instaboxConfigured ? "configured" : "missing") : "—"} />
            <Row k="GitHub" v={d ? (d.githubConfigured ? "configured" : "missing") : "—"} />
          </div>
          <div className="mt-3 flex items-center justify-between">
            <span className="text-[10px] text-ink-4">{h.at ? `Checked ${relTime(new Date(h.at).toISOString())}` : "Not checked yet"}</span>
            <a href="/health" target="_blank" rel="noreferrer" className="text-[11px] font-medium text-accent hover:text-accent-hi">Open /health</a>
          </div>
        </div>
      )}
    </div>
  );
}

interface TopBarProps { route: Route }

/** Three-zone top bar: wordmark + v2 badge · nav · health dot + "New render". */
export function TopBar({ route }: TopBarProps) {
  const studio = useStudio();
  const toast = useToast();
  const onNewRender = () => {
    studio.reset();
    toast.push({ title: "New draft started", description: "Pick a scene, then tune text, audio and look.", tone: "accent" });
  };
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-canvas/85 backdrop-blur-md">
      <div className="flex h-14 items-center gap-3 px-4 md:px-6">
        {/* zone 1: wordmark */}
        <button type="button" onClick={onNewRender} className="flex shrink-0 items-center gap-2 rounded-lg pr-2 text-ink transition-opacity hover:opacity-90" aria-label="RenderKit — new render">
          <Logo />
          <span className="font-display text-[17px] font-bold tracking-tight">RenderKit</span>
          <span className="rounded border border-accent/30 bg-accent/10 px-1.5 py-px font-mono text-[10px] font-medium text-accent">v2</span>
        </button>
        {/* zone 2: nav */}
        <nav aria-label="Primary" className="mx-auto hidden items-center md:flex">
          {navItems.map((n) => {
            const active = route.name === n.id;
            return (
              <a
                key={n.id}
                href={hrefFor({ name: n.id })}
                aria-current={active ? "page" : undefined}
                className={cn("relative flex h-14 items-center px-3 text-[13px] font-medium transition-colors", active ? "text-ink" : "text-ink-3 hover:text-ink")}
              >
                {n.label}
                {active && <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-accent" aria-hidden />}
              </a>
            );
          })}
        </nav>
        {/* zone 3: health + primary action */}
        <div className="ml-auto flex items-center gap-2 md:ml-0">
          <HealthPill />
          <span className="hidden sm:inline-flex"><Button variant="primary" size="sm" icon={Plus} onClick={onNewRender}>New render</Button></span>
          <span className="sm:hidden"><Button variant="primary" size="icon" icon={Plus} onClick={onNewRender} aria-label="New render" /></span>
        </div>
      </div>
    </header>
  );
}

/** Bottom tab bar for phones (the header nav collapses into this below md). */
export function MobileNav({ route }: TopBarProps) {
  return (
    <nav aria-label="Primary" className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-canvas/95 backdrop-blur-md md:hidden" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
      <div className="grid h-16 grid-cols-5">
        {navItems.map((n) => {
          const active = route.name === n.id;
          const Icon = NAV_ICONS[n.id];
          return (
            <a
              key={n.id}
              href={hrefFor({ name: n.id })}
              aria-current={active ? "page" : undefined}
              className={cn("relative flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors", active ? "text-accent" : "text-ink-3 hover:text-ink")}
            >
              {active && <span className="absolute inset-x-5 top-0 h-0.5 rounded-full bg-accent" aria-hidden />}
              <Icon className="size-[18px]" aria-hidden />
              {n.label}
            </a>
          );
        })}
      </div>
    </nav>
  );
}
