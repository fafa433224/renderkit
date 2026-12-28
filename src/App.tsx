import { useState } from "react";
import { AgentApiView } from "./components/AgentApiView";
import { ComposerView } from "./components/ComposerView";
import { GalleryView } from "./components/GalleryView";
import { PipelineView } from "./components/PipelineView";
import { INITIAL_COMPOSITIONS } from "./lib/renderkitRuntime";
import type { RenderComposition } from "./types/renderkit";

type ActiveView = "gallery" | "composer" | "pipeline" | "api";

export default function App() {
  const [view, setView] = useState<ActiveView>("gallery");
  const [compositions, setCompositions] = useState<RenderComposition[]>(INITIAL_COMPOSITIONS);
  const [activeCompId, setActiveCompId] = useState<string>(INITIAL_COMPOSITIONS[0].id);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);

  const activeComposition =
    compositions.find((c) => c.id === activeCompId) || compositions[0];

  const handleCompositionChange = (next: RenderComposition) => {
    setCompositions((prev) => prev.map((c) => (c.id === next.id ? next : c)));
  };

  const handleOpenInComposer = (comp: RenderComposition) => {
    setActiveCompId(comp.id);
    setView("composer");
  };

  const handleCreateNewComposition = () => {
    const newId = `comp_${Date.now().toString(36)}`;
    const base = compositions[0];
    const nextComp: RenderComposition = {
      ...base,
      id: newId,
      title: `Procedural Scene ${compositions.length + 1}`,
      concept: "Demonstrate audio-synchronized generative geometry in 5 seconds.",
    };
    setCompositions((prev) => [nextComp, ...prev]);
    setActiveCompId(newId);
    setView("composer");
  };

  return (
    <div className="min-h-screen bg-[#050505] text-[#F4F4F5] flex flex-col">
      {/* Three-Zone Top Bar Contract */}
      <header className="border-b border-zinc-800/90 bg-[#050505]/95 backdrop-blur sticky top-0 z-40">
        <div className="max-w-[1360px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setView("gallery")}
            className="font-display text-lg font-bold tracking-tight text-zinc-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            RenderKit
          </button>

          {/* Zone 2: 4 Single-line Navigation Links */}
          <nav className="flex items-center gap-6 overflow-x-auto" aria-label="Primary navigation">
            {(
              [
                { id: "gallery", label: "Gallery" },
                { id: "composer", label: "Composer" },
                { id: "pipeline", label: "Pipeline" },
                { id: "api", label: "Agent API" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setView(item.id)}
                className={`text-sm font-medium whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors cursor-pointer ${
                  view === item.id
                    ? "text-zinc-50 border-[#F2B705]"
                    : "text-zinc-400 border-transparent hover:text-zinc-100"
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={handleCreateNewComposition}
              className="px-4 py-2 text-xs font-semibold bg-[#F2B705] text-zinc-950 rounded-lg hover:bg-[#eab308] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              New Render
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {view === "gallery" && (
          <GalleryView
            compositions={compositions}
            onOpenInComposer={handleOpenInComposer}
          />
        )}
        {view === "composer" && (
          <ComposerView
            composition={activeComposition}
            onChange={handleCompositionChange}
            onJobSubmitted={(jobId) => {
              setSelectedJobId(jobId);
              setView("pipeline");
            }}
          />
        )}
        {view === "pipeline" && (
          <PipelineView
            selectedJobId={selectedJobId}
            onSelectJob={(jobId) => setSelectedJobId(jobId)}
          />
        )}
        {view === "api" && <AgentApiView />}
      </main>

      <footer className="border-t border-zinc-800/80 py-6 px-6 text-xs text-zinc-500">
        <div className="max-w-[1360px] mx-auto flex flex-wrap items-center justify-between gap-4">
          <span>RenderKit v1 · Cloudflare Worker + InstaBox Free Tier + GitHub Pages</span>
          <div className="flex items-center gap-4">
            <a href="/llms.txt" target="_blank" rel="noreferrer" className="hover:text-zinc-300">
              llms.txt
            </a>
            <a href="/health" target="_blank" rel="noreferrer" className="hover:text-zinc-300">
              Health
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
