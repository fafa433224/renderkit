import { useEffect, useState } from "react";
import { Check, Copy, Play, ShieldAlert } from "lucide-react";
import type { BlueprintFile } from "../types/renderkit";

export function AgentApiView() {
  const [files, setFiles] = useState<BlueprintFile[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>("edge/worker.js");
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string>("");
  const [testingEndpoint, setTestingEndpoint] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/blueprint")
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data.files)) {
          setFiles(data.files);
          if (data.files.length > 0) {
            setSelectedPath(data.files[0].path);
          }
        }
      })
      .catch(() => {});
  }, []);

  const selectedFile = files.find((f) => f.path === selectedPath);

  const runApiCheck = async (kind: "health" | "llms" | "mcp_list" | "mcp_call") => {
    setTestingEndpoint(kind);
    try {
      if (kind === "health") {
        const res = await fetch("/health");
        setTestResult(JSON.stringify(await res.json(), null, 2));
      } else if (kind === "llms") {
        const res = await fetch("/llms.txt");
        setTestResult(await res.text());
      } else if (kind === "mcp_list") {
        const res = await fetch("/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        setTestResult(JSON.stringify(await res.json(), null, 2));
      } else if (kind === "mcp_call") {
        const res = await fetch("/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "render_video",
              arguments: {
                title: "MCP Test Probe",
                concept: "Verify Streamable HTTP MCP render submission",
                aspect: "16:9",
                width: 1280,
                height: 720,
                fps: 30,
                duration: 2,
                html: "<canvas id='rk-canvas'></canvas>",
              },
            },
          }),
        });
        setTestResult(JSON.stringify(await res.json(), null, 2));
      }
    } catch (err) {
      setTestResult(err instanceof Error ? err.message : "Request failed");
    } finally {
      setTestingEndpoint(null);
    }
  };

  const handleCopyFile = async (file: BlueprintFile) => {
    await navigator.clipboard.writeText(file.content);
    setCopiedPath(file.path);
    setTimeout(() => setCopiedPath(null), 1600);
  };

  return (
    <section className="max-w-[1280px] mx-auto px-6 py-10 space-y-8">
      <div className="pb-6 border-b border-zinc-800/80">
        <p className="text-xs font-mono text-zinc-400 mb-2">
          MCP Streamable HTTP · REST API · Complete Repository Blueprint
        </p>
        <h1 className="font-display text-3xl font-semibold tracking-tight text-zinc-50">
          Agent API & Deployment Files
        </h1>
        <p className="text-sm text-zinc-400 mt-2 max-w-2xl">
          Test the live MCP JSON-RPC and REST endpoints directly against this server, or inspect and copy every generated file for Cloudflare Workers, InstaBox snapshots, and GitHub Pages.
        </p>
      </div>

      {/* Security Reminder on Exposed Tokens */}
      <div className="p-4 rounded-xl border border-amber-800/70 bg-amber-950/20 flex items-start gap-3 text-xs text-amber-200/90">
        <ShieldAlert className="w-4 h-4 text-[#F2B705] shrink-0 mt-0.5" />
        <div className="space-y-1">
          <div className="font-semibold text-zinc-100">Credential Hygiene Verification</div>
          <p className="text-zinc-300 leading-relaxed">
            No API tokens are stored in any repository file or client bundle. Rotate the GitHub PAT, Cloudflare API token, and InstaBox key that were pasted into the conversation, then provision fresh secrets exclusively with{" "}
            <code className="text-zinc-100">wrangler secret put</code>, GitHub Actions Secrets, and AI Studio Secrets.
          </p>
        </div>
      </div>

      {/* Live Endpoint Tester */}
      <div className="bg-[#0E0E11] border border-zinc-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-zinc-100">Live Control-Plane Endpoint Tester</h2>
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: "health", label: "GET /health" },
                { id: "llms", label: "GET /llms.txt" },
                { id: "mcp_list", label: "POST /mcp (tools/list)" },
                { id: "mcp_call", label: "POST /mcp (render_video)" },
              ] as const
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                disabled={testingEndpoint !== null}
                onClick={() => void runApiCheck(btn.id)}
                className="px-3 py-1.5 text-xs font-mono bg-zinc-900 border border-zinc-700 text-zinc-200 rounded-lg hover:border-[#F2B705] hover:text-[#F2B705] flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-3 h-3" />
                {btn.label}
              </button>
            ))}
          </div>
        </div>

        <pre className="p-4 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-zinc-300 overflow-auto max-h-64 whitespace-pre-wrap">
          {testResult || "Click an endpoint button above to execute a live request against this server."}
        </pre>
      </div>

      {/* Repository Blueprint Explorer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-4 bg-[#0E0E11] border border-zinc-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800 text-xs font-semibold text-zinc-200">
            Generated Repository Tree ({files.length} files)
          </div>
          <div className="divide-y divide-zinc-800/70 max-h-[540px] overflow-y-auto">
            {files.map((f) => (
              <button
                key={f.path}
                type="button"
                onClick={() => setSelectedPath(f.path)}
                className={`w-full text-left px-4 py-2.5 text-xs font-mono transition-colors cursor-pointer ${
                  selectedPath === f.path
                    ? "bg-[#F2B705]/10 text-[#F2B705] font-medium"
                    : "text-zinc-300 hover:bg-zinc-900/60"
                }`}
              >
                {f.path}
              </button>
            ))}
          </div>
        </div>

        <div className="lg:col-span-8 bg-[#0E0E11] border border-zinc-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between gap-3">
            <span className="text-xs font-mono text-zinc-200">{selectedFile?.path || "Select a file"}</span>
            {selectedFile && (
              <button
                type="button"
                onClick={() => void handleCopyFile(selectedFile)}
                className="px-3 py-1.5 text-xs font-medium bg-zinc-900 border border-zinc-700 text-zinc-200 rounded-md hover:border-zinc-500 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedPath === selectedFile.path ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedPath === selectedFile.path ? "Copied" : "Copy File"}
              </button>
            )}
          </div>
          <pre className="p-4 text-xs font-mono text-zinc-300 bg-zinc-950 overflow-auto max-h-[540px] leading-relaxed">
            {selectedFile?.content || "Loading repository file..."}
          </pre>
        </div>
      </div>
    </section>
  );
}
