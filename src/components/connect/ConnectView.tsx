import { useCallback, useEffect, useState } from "react";
import { Activity, BookOpen, Check, ExternalLink, Github, Link2, ListTree, Plug, Settings2, Sparkles, Terminal, Wrench, Zap } from "lucide-react";
import { api } from "../../lib/api";
import { useStudio } from "../../lib/studio";
import { useToast } from "../../lib/toast";
import { copyText } from "../../lib/copy";
import { cn } from "../../lib/cn";
import { Badge, Button, ButtonLink, Card, CodeBlock, SegmentedControl, Skeleton } from "../ui";

export const MCP_URL = "https://renderkit.neuronbeyond.workers.dev/mcp";
const LIVE_ORIGIN = "https://renderkit.neuronbeyond.workers.dev";
const GITHUB = "https://github.com/fafa433224/renderkit";
const GALLERY = "https://fafa433224.github.io/renderkit/";

type Client = { id: string; name: string; kind: "cli" | "json"; code: string; note: string; file?: string };
const CLIENTS: Client[] = [
  { id: "claude-desktop", name: "Claude Desktop", kind: "json", code: JSON.stringify({ mcpServers: { renderkit: { url: MCP_URL } } }, null, 2), file: "~/Library/Application Support/Claude/claude_desktop_config.json (Windows: %APPDATA%\\Claude\\claude_desktop_config.json)", note: "Remote MCP server entry — no command needed." },
  { id: "claude-ai", name: "claude.ai", kind: "cli", code: `claude mcp add --transport http renderkit ${MCP_URL}`, note: "Run once; the connector then appears under Settings → Connectors." },
  { id: "claude-code", name: "Claude Code", kind: "cli", code: `claude mcp add --transport http renderkit ${MCP_URL}`, note: "Scope it to a project with --scope project, or user-wide by default." },
  { id: "cursor", name: "Cursor", kind: "cli", code: `cursor add-mcp '{"url": "${MCP_URL}"}'`, note: "Or Settings → MCP → Add new global MCP server with the URL." },
  { id: "codex", name: "Codex CLI", kind: "cli", code: `codex mcp add renderkit --url ${MCP_URL}`, note: "Streamable HTTP servers are configured with --url." },
  { id: "gemini", name: "Gemini CLI", kind: "cli", code: `gemini mcp add --transport http renderkit ${MCP_URL}`, note: "Or add { \"mcpServers\": { \"renderkit\": { \"httpUrl\": \"…\" } } } to ~/.gemini/settings.json." },
  { id: "vscode", name: "VS Code", kind: "json", code: JSON.stringify({ servers: { renderkit: { type: "http", url: MCP_URL } } }, null, 2), file: ".vscode/mcp.json (workspace) or User Settings → mcp.json", note: "Used by Copilot agent mode and other MCP clients in VS Code." },
  { id: "windsurf", name: "Windsurf", kind: "json", code: JSON.stringify({ mcpServers: { renderkit: { serverUrl: MCP_URL } } }, null, 2), file: "~/.codeium/windsurf/mcp_config.json", note: "Windsurf reads serverUrl for remote HTTP servers." },
];

const REST: { id: string; label: string; code: string; note: string }[] = [
  { id: "render", label: "Render", note: "202 JobRecord — poll /status/:id until done.", code: `curl -s -X POST ${LIVE_ORIGIN}/render \\
  -H "Content-Type: application/json" \\
  --data-binary @- <<'EOF'
{
  "title": "Kinetic launch",
  "scene": "kinetic-type",
  "text": { "lines": ["RENDER", "CODE", "INTO VIDEO"] },
  "aspect": "16:9", "fps": 30, "duration": 8,
  "audio": { "music": "synthwave", "sfx": [{ "type": "impact", "time": 0 }] }
}
EOF` },
  { id: "status", label: "Status", note: "Long-poll up to ?wait=25s between state changes.", code: `# poll (long-poll): returns the JobRecord
curl -s "${LIVE_ORIGIN}/status/job_58f72e36620b?wait=25"

# list recent jobs · cancel one
curl -s "${LIVE_ORIGIN}/api/jobs?limit=20"
curl -s -X DELETE "${LIVE_ORIGIN}/jobs/job_58f72e36620b"` },
  { id: "estimate", label: "Estimate", note: "Validate a spec and get machine-minutes before rendering.", code: `curl -s -X POST ${LIVE_ORIGIN}/estimate \\
  -H "Content-Type: application/json" \\
  -d '{"scene":"liquid-blobs","duration":12,"aspect":"1:1","audio":{"music":"ambient"}}'` },
  { id: "film", label: "Film", note: "Chapters render one by one and are stitched.", code: `curl -s -X POST ${LIVE_ORIGIN}/api/films?wait=0 \\
  -H "Content-Type: application/json" \\
  -d '{
    "title": "Product story",
    "transition": { "type": "fade", "duration": 0.5 },
    "segments": [
      { "name": "Hook", "scene": "starfield", "duration": 6 },
      { "name": "Feature", "scene": "geo-grid", "duration": 9 },
      { "jobId": "job_58f72e36620b" }
    ]
  }'
curl -s "${LIVE_ORIGIN}/films/film_7d2e4f6a8c1b"` },
  { id: "mcp", label: "MCP (JSON-RPC)", note: "Streamable HTTP: initialize, tools/list, tools/call.", code: `# list tools
curl -s -X POST ${LIVE_ORIGIN}/mcp -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# call a tool
curl -s -X POST ${LIVE_ORIGIN}/mcp -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"estimate_render","arguments":{"spec":{"scene":"bokeh","duration":5}}}}'` },
];

const ENDPOINTS: { method: string; path: string; desc: string }[] = [
  { method: "GET", path: "/health", desc: "Service health, version, queue, links" },
  { method: "GET", path: "/api/capabilities", desc: "Scenes, params, SFX catalog, music styles, voices, limits" },
  { method: "POST", path: "/estimate", desc: "Validate a spec → warnings + machine-minute estimate" },
  { method: "POST", path: "/render?wait=0", desc: "Submit a render → 202 JobRecord" },
  { method: "GET", path: "/status/:id?wait=25", desc: "JobRecord (long-poll up to wait seconds)" },
  { method: "GET", path: "/api/jobs?limit=20", desc: "Recent jobs (newest first)" },
  { method: "DELETE", path: "/jobs/:id", desc: "Cancel a queued/running job" },
  { method: "POST", path: "/api/films?wait=0", desc: "Submit a multi-chapter film → 202 FilmRecord" },
  { method: "GET", path: "/films/:id", desc: "FilmRecord with chapters and chapter jobs" },
  { method: "GET", path: "/api/gallery", desc: "Published videos + films" },
  { method: "POST", path: "/mcp", desc: "MCP Streamable HTTP JSON-RPC (initialize, tools/list, tools/call, ping)" },
  { method: "GET", path: "/openapi.json", desc: "OpenAPI 3 schema" },
  { method: "GET", path: "/llms.txt", desc: "Agent manual (scenes, styles, SFX, endpoints)" },
];

export default function ConnectView() {
  const toast = useToast();
  const studio = useStudio();
  const [client, setClient] = useState(CLIENTS[0].id);
  const [rest, setRest] = useState(REST[0].id);
  const [copied, setCopied] = useState<string | null>(null);
  const [result, setResult] = useState<{ id: string; json: string; ms: number; error?: boolean; note?: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toolCount, setToolCount] = useState<number | null>(null);

  const copy = async (key: string, text: string, label: string) => {
    const ok = await copyText(text);
    setCopied(ok ? key : null);
    if (ok) toast.copied(`${label} copied`); else toast.push({ title: "Copy failed", tone: "err" });
    window.setTimeout(() => setCopied(null), 1500);
  };

  const call = useCallback(async (id: string, fn: () => Promise<unknown>, label: string) => {
    setBusy(id);
    const t0 = performance.now();
    try {
      const data = await fn();
      // tools/call results carry the payload as a JSON (or text) string in content[0].text — unwrap it
      const r = data as { result?: { content?: { type?: string; text?: string }[]; isError?: boolean } } | null;
      let payload: unknown = data;
      let note: string | undefined;
      if (r?.result?.content?.[0]?.text !== undefined) {
        const text = r.result.content[0].text;
        try { payload = JSON.parse(text); } catch { payload = text; }
        if (r.result.isError) note = "tool error";
        if (typeof payload === "string" && id === "manual") note = "manual (plain text)";
      }
      const json = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
      setResult({ id: label, json, ms: Math.round(performance.now() - t0), error: r?.result?.isError === true, note });
      if (id === "tools" && data && typeof data === "object" && Array.isArray((data as { tools?: unknown[] }).tools)) setToolCount((data as { tools: unknown[] }).tools.length);
    } catch (e) {
      setResult({ id: label, json: (e as Error).message, ms: Math.round(performance.now() - t0), error: true });
    } finally { setBusy(null); }
  }, []);

  useEffect(() => {
    api.mcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }).then((r) => {
      const tools = (r as { result?: { tools?: unknown[] } }).result?.tools;
      if (tools) setToolCount(tools.length);
    }).catch(() => undefined);
  }, []);

  const TRY: { id: string; label: string; icon: typeof Activity; run: () => Promise<unknown> }[] = [
    { id: "health", label: "Health", icon: Activity, run: () => api.health() },
    { id: "init", label: "Initialize", icon: Plug, run: () => api.mcp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "renderkit-studio", version: "2.0.0" } } }) },
    { id: "tools", label: "Tools list", icon: ListTree, run: () => api.mcp({ jsonrpc: "2.0", id: 2, method: "tools/list" }) },
    { id: "caps", label: "Capabilities", icon: Wrench, run: () => api.mcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_capabilities", arguments: {} } }) },
    { id: "manual", label: "Manual", icon: BookOpen, run: () => api.mcp({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_manual", arguments: {} } }) },
    { id: "estimate", label: "Estimate Studio spec", icon: Zap, run: () => api.mcp({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "estimate_render", arguments: { spec: studio.input } } }) },
    { id: "jobs", label: "Jobs", icon: Terminal, run: () => api.mcp({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "list_jobs", arguments: { limit: 5 } } }) },
  ];
  const clientDef = CLIENTS.find((c) => c.id === client) || CLIENTS[0];
  const restDef = REST.find((r) => r.id === rest) || REST[0];

  return (
    <div className="mx-auto max-w-[1400px] space-y-8 p-4 md:p-6">
      {/* hero */}
      <section className="relative overflow-hidden rounded-2xl border border-line bg-surface rk-grid-bg">
        <div className="pointer-events-none absolute -right-20 -top-24 size-[420px] rounded-full bg-accent/10 blur-3xl" aria-hidden />
        <div className="pointer-events-none absolute -bottom-32 left-1/3 size-[360px] rounded-full bg-violet/10 blur-3xl" aria-hidden />
        <div className="relative gap-6 p-6 md:p-8 lg:flex lg:items-end lg:justify-between">
          <div className="max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="accent" size="xs">MCP · Streamable HTTP</Badge>
              {toolCount !== null ? <Badge size="xs" mono>{toolCount} tools</Badge> : <Badge size="xs">JSON-RPC 2.0</Badge>}
              <Badge size="xs" tone="neutral">no API key</Badge>
            </div>
            <h1 className="mt-3 font-display text-3xl font-semibold leading-[1.05] tracking-tight md:text-4xl">One URL for every agent.</h1>
            <p className="mt-3 text-sm leading-[1.5] text-ink-2">Claude, Cursor, Codex, Gemini or any MCP client can render video the moment you paste this link: 21 procedural scenes, 89 synthesized sound effects, 15 music styles, Kokoro voiceover, burned-in captions — published to GitHub Releases.</p>
          </div>
          <div className="flex flex-col gap-2">
            <label className="text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-4" htmlFor="mcp-url">MCP server URL</label>
            <div className="flex items-stretch gap-2">
              <div className="flex h-11 min-w-0 flex-1 items-center rounded-xl border border-line-2 bg-[#0a0a0c] px-3 font-mono text-xs text-ink md:text-[13px]">
                <span className="truncate" id="mcp-url">{MCP_URL}</span>
              </div>
              <Button size="lg" variant="primary" icon={copied === "mcp" ? Check : Link2} onClick={() => copy("mcp", MCP_URL, "MCP URL")}>{copied === "mcp" ? "Copied" : "Copy"}</Button>
              <ButtonLink size="lg" variant="secondary" icon={BookOpen} href={`${LIVE_ORIGIN}/llms.txt`} target="_blank" rel="noreferrer">Manual</ButtonLink>
            </div>
            <p className="text-[11px] text-ink-4">Same origin as this Studio · POST JSON-RPC · `initialize`, `tools/list`, `tools/call`, `ping`</p>
          </div>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {/* clients */}
        <Card padding="md">
          <h2 className="text-sm font-semibold text-ink">Connect your agent</h2>
          <p className="mt-0.5 text-xs text-ink-3">One-click config for the common MCP clients. {clientDef.file ? <span className="text-ink-4">{clientDef.file}</span> : null}</p>
          <div className="mt-3 flex flex-wrap gap-1.5" role="tablist" aria-label="MCP client">
            {CLIENTS.map((c) => (
              <button key={c.id} type="button" role="tab" aria-selected={client === c.id} onClick={() => setClient(c.id)}
                className={cn("inline-flex h-7 items-center rounded-lg border px-2.5 text-xs font-medium transition-colors", client === c.id ? "border-accent/50 bg-accent/10 text-accent" : "border-line text-ink-3 hover:border-line-2 hover:text-ink")}>
                {c.name}
              </button>
            ))}
          </div>
          <CodeBlock key={clientDef.id} className="mt-3" lang={clientDef.kind === "cli" ? "bash" : "json"} code={clientDef.code} title={clientDef.kind === "cli" ? "CLI" : clientDef.file?.split(" ")[0]} copyable onCopy={() => toast.copied(`${clientDef.name} config copied`)} />
          <p className="mt-2 text-[11px] leading-snug text-ink-3">{clientDef.note}</p>
        </Card>

        {/* try it */}
        <Card padding="md">
          <h2 className="text-sm font-semibold text-ink">Try it live</h2>
          <p className="mt-0.5 text-xs text-ink-3">Real calls from this page to {LIVE_ORIGIN.replace("https://", "")} — the same endpoints agents use.</p>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {TRY.map((t) => (
              <button key={t.id} type="button" disabled={busy !== null} onClick={() => call(t.id, t.run, t.label)} aria-pressed={result?.id === t.label}
                className={cn("flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors disabled:opacity-60", result?.id === t.label ? "border-accent/50 bg-accent/[0.06] text-ink" : "border-line text-ink-2 hover:border-line-2 hover:text-ink")}>
                {busy === t.id ? <Skeleton className="size-3.5 shrink-0 rounded-full" /> : <t.icon className="size-3.5 shrink-0 text-ink-3" aria-hidden />}
                <span className="truncate">{t.label}</span>
              </button>
            ))}
          </div>
          <div className="mt-3">
            {result ? (
              <div key={`${result.id}-${result.ms}`}>
                <div className="mb-1.5 flex items-center gap-2 text-[11px]">
                  <Badge tone={result.error ? "err" : "ok"} size="xs" dot>{result.error ? "error" : "200"}</Badge>
                  <span className="text-ink-3">{result.id}{result.note ? ` · ${result.note}` : ""}</span>
                  <span className="ml-auto font-mono text-ink-4 tabular">{result.ms} ms</span>
                </div>
                {result.error ? <pre className="whitespace-pre-wrap rounded-lg border border-err/40 bg-err/10 p-3 font-mono text-[11px] text-err">{result.json}</pre>
                  : <CodeBlock code={result.json} lang={result.note === "manual (plain text)" ? "text" : "json"} copyable maxHeight={320} initialLines={result.id === "Manual" ? 24 : undefined} />}
              </div>
            ) : <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-line-2 text-xs text-ink-4">Pick a call to see the raw response.</div>}
          </div>
        </Card>
      </div>

      {/* REST */}
      <Card padding="md">
        <h2 className="text-sm font-semibold text-ink">REST, with curl</h2>
        <p className="mt-0.5 text-xs text-ink-3">Prefer plain HTTP? Every MCP tool has a REST twin. Errors are `{`{ "error": { "code", "message", "field?" } }`}` with proper status codes (400 / 413 / 422 / 429).</p>
        <div className="mt-3">
          <SegmentedControl size="xs" ariaLabel="Example" value={rest} onChange={setRest} options={REST.map((r) => ({ value: r.id, label: r.label }))} />
        </div>
        <CodeBlock key={restDef.id} className="mt-3" lang="bash" code={restDef.code} title="curl" onCopy={() => toast.copied("curl example copied")} />
        <p className="mt-2 text-[11px] text-ink-3">{restDef.note}</p>
      </Card>

      {/* endpoints */}
      <Card padding="md">
        <h2 className="text-sm font-semibold text-ink">Endpoints</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-[10px] uppercase tracking-wider text-ink-4"><tr className="text-left"><th className="pb-2 pr-4 font-medium">Method</th><th className="pb-2 pr-4 font-medium">Path</th><th className="pb-2 font-medium">Description</th></tr></thead>
            <tbody>
              {ENDPOINTS.map((e) => (
                <tr key={e.path} className="border-t border-line/60">
                  <td className="py-1.5 pr-4"><span className={cn("rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold", e.method === "GET" ? "bg-ok/10 text-ok" : e.method === "DELETE" ? "bg-err/10 text-err" : "bg-accent/10 text-accent")}>{e.method}</span></td>
                  <td className="py-1.5 pr-4 font-mono text-[11px] text-ink">{e.path}</td>
                  <td className="py-1.5 text-ink-3">{e.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* links */}
      <Card padding="md">
        <h2 className="text-sm font-semibold text-ink">For developers and agents</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <ButtonLink size="sm" icon={Sparkles} href={`${LIVE_ORIGIN}/openapi.json`} target="_blank" rel="noreferrer">OpenAPI schema</ButtonLink>
          <ButtonLink size="sm" icon={Sparkles} href={`${LIVE_ORIGIN}/llms.txt`} target="_blank" rel="noreferrer">llms.txt manual</ButtonLink>
          <ButtonLink size="sm" icon={Github} href={GITHUB} target="_blank" rel="noreferrer">GitHub repo</ButtonLink>
          <ButtonLink size="sm" icon={ExternalLink} href={GALLERY} target="_blank" rel="noreferrer">Public gallery</ButtonLink>
          <Button size="sm" variant="ghost" icon={Settings2} onClick={() => copy("tools", MCP_URL, "MCP URL")}>Re-copy MCP URL</Button>
        </div>
        <p className="mt-3 text-[11px] leading-snug text-ink-4">Rate limits and budgets live in <span className="font-mono text-ink-3">GET /api/capabilities</span> (<span className="font-mono text-ink-3">limits</span>, <span className="font-mono text-ink-3">queue</span>). The mock in this dev build proxies the same shape; production is the Cloudflare Worker at the URL above.</p>
      </Card>
    </div>
  );
}
