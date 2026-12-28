import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { JobStatusRecord } from "../types/renderkit";

interface PipelineViewProps {
  selectedJobId: string | null;
  onSelectJob: (jobId: string) => void;
}

const LIFECYCLE_STAGES: Array<{ id: JobStatusRecord["state"]; label: string; detail: string }> = [
  { id: "queued", label: "queued", detail: "KV lock active_job check (429 if busy)" },
  { id: "creating", label: "creating", detail: "POST /v1/machines { snapshotId: renderkit-v1, 4 vCPU, 8 GiB }" },
  { id: "uploading", label: "uploading", detail: "PUT payload.json to /data/job/" },
  { id: "rendering", label: "rendering", detail: "Detached run.sh + 5s poll + 10m anti-idle exec + 25m cap" },
  { id: "uploading_to_github", label: "uploading_to_github", detail: "ReadableStream MP4 pipe to GitHub Releases (<= 2 GiB/part)" },
  { id: "updating_gallery", label: "updating_gallery", detail: "GitHub Contents API append to docs/videos.json" },
  { id: "cleanup", label: "cleanup", detail: "finally: DELETE /v1/machines/{id} with X-Confirm-Delete" },
  { id: "done", label: "done", detail: "Zero InstaBox storage retained · KV lock released" },
];

const FREE_TIER_LIMITS = [
  { resource: "Concurrent Machines", limit: "1 concurrent", guardrail: "KV active_job lock; returns HTTP 429 if busy" },
  { resource: "Compute", limit: "4 vCPU / 8 GiB RAM", guardrail: "720p ultrafast previews, 1080p veryfast libx264" },
  { resource: "Persistent Disk", limit: "20 GiB (/data)", guardrail: "Models & temp frames under /data; deleted on exit" },
  { resource: "GPU Acceleration", limit: "None (CPU only)", guardrail: "Requests with gpu: true rejected with HTTP 402" },
  { resource: "Idle Pause", limit: "30 minutes inactivity", guardrail: "Worker sends no-op exec every 10 minutes" },
  { resource: "Hard Job Timeout", limit: "8 hours max run", guardrail: "Worker enforces 25-minute job cap + machine delete" },
  { resource: "Monthly Egress", limit: "100 GiB / month", guardrail: "KV byte counter warns above 50 GiB / month" },
];

const AUDIO_STAGES = [
  { stage: "1. Impulse Spike Removal", ugen: "Median.ar(3..31, sig)", purpose: "Eliminates single-sample crackles before master effects" },
  { stage: "2. DC Offset Guard", ugen: "LeakDC.ar(sig)", purpose: "Removes low-frequency rumble on every bus & post-limiter" },
  { stage: "3. Anti-Aliasing", ugen: "Resample(48k -> 192k -> 48k)", purpose: "4x oversampling around nonlinear FM and waveshapers" },
  { stage: "4. Level-Weighted Saturation", ugen: "x.tanh * x.abs.min(1)", purpose: "Keeps quiet passages pristine; saturates only on peaks" },
  { stage: "5. Resonator Headroom", ugen: "MiRings / MiPlaits / MiElements", purpose: "Attenuates excitation input below 0 dBFS before resonance" },
  { stage: "6. Spatial Glue & Ducking", ugen: "JPverb + Compander", purpose: "Bus 16 lush tail ducked smoothly under Bus 18 SFX & Kokoro VO" },
  { stage: "7. True Lookahead Peak Limit", ugen: "Limiter.ar(mix, 0.96, 0.01)", purpose: "Zero overshoot and zero inter-sample clipping" },
];

export function PipelineView({ selectedJobId, onSelectJob }: PipelineViewProps) {
  const [jobs, setJobs] = useState<JobStatusRecord[]>([]);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadJobs = async () => {
    try {
      const res = await fetch("/api/jobs");
      const data = await res.json();
      setJobs(Array.isArray(data.jobs) ? data.jobs : []);
      setActiveJobId(data.activeJobId || null);
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadJobs();
    const timer = window.setInterval(() => {
      void loadJobs();
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const currentJob = jobs.find((j) => j.jobId === selectedJobId) || jobs[0] || null;
  const activeStageIndex = currentJob
    ? LIFECYCLE_STAGES.findIndex((s) => s.id === currentJob.state)
    : -1;

  return (
    <section className="max-w-[1280px] mx-auto px-6 py-10 space-y-10">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-zinc-800/80">
        <div>
          <p className="text-xs font-mono text-zinc-400 mb-2">
            Plane A + Plane B · Control & Compute State Machine
          </p>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-zinc-50">
            Render Pipeline & Free-Tier Guardrails
          </h1>
        </div>
        <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-zinc-300">
          <span>
            Active Lock: {activeJobId ? activeJobId : "Idle (0 / 1 machines)"}
          </span>
          <button
            type="button"
            onClick={() => void loadJobs()}
            className="px-3 py-1.5 bg-zinc-900 border border-zinc-700 rounded-lg hover:border-zinc-500 flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Live Job Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-5 bg-[#0E0E11] border border-zinc-800 rounded-xl p-5">
          <h2 className="text-sm font-semibold text-zinc-100 mb-3">Recent Jobs</h2>
          {loading ? (
            <div className="text-xs text-zinc-500 py-6">Loading job queue...</div>
          ) : jobs.length === 0 ? (
            <div className="text-xs text-zinc-400 py-6 border border-dashed border-zinc-800 rounded-lg px-4 text-center">
              No render jobs submitted in this session yet. Submit a scene from the Composer or Agent API view to watch live state transitions.
            </div>
          ) : (
            <div className="divide-y divide-zinc-800 border border-zinc-800 rounded-lg overflow-hidden">
              {jobs.map((job) => (
                <button
                  key={job.jobId}
                  type="button"
                  onClick={() => onSelectJob(job.jobId)}
                  className={`w-full text-left px-3.5 py-3 transition-colors cursor-pointer ${
                    currentJob?.jobId === job.jobId ? "bg-zinc-900" : "bg-zinc-950/60 hover:bg-zinc-900/60"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-100 truncate">{job.title}</span>
                    <span
                      className={`text-[11px] font-mono ${
                        job.state === "done"
                          ? "text-emerald-400"
                          : job.state === "failed" || job.state === "timeout"
                            ? "text-red-400"
                            : "text-[#F2B705]"
                      }`}
                    >
                      {job.state}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-zinc-400 mt-1 tabular-nums">
                    {job.jobId} · {job.aspect} · {job.width}x{job.height} · {job.duration}s
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-7 bg-[#0E0E11] border border-zinc-800 rounded-xl p-5">
          <div className="flex items-center justify-between gap-4 mb-4">
            <h2 className="text-sm font-semibold text-zinc-100">
              Job Lifecycle State Machine
            </h2>
            {currentJob && (
              <span className="text-xs font-mono text-zinc-400 tabular-nums">
                {currentJob.jobId} · mode={currentJob.mode}
              </span>
            )}
          </div>

          <div className="space-y-2">
            {LIFECYCLE_STAGES.map((stage, idx) => {
              const isCurrent = currentJob?.state === stage.id;
              const isCompleted = activeStageIndex > idx || currentJob?.state === "done";
              return (
                <div
                  key={stage.id}
                  className={`px-3.5 py-2.5 rounded-lg border flex items-center justify-between gap-4 text-xs ${
                    isCurrent
                      ? "border-[#F2B705] bg-[#F2B705]/10 text-zinc-100"
                      : isCompleted
                        ? "border-emerald-900/60 bg-emerald-950/20 text-zinc-200"
                        : "border-zinc-800/80 bg-zinc-950/50 text-zinc-400"
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-mono w-5 text-zinc-500 tabular-nums">
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                    <span className="font-mono font-semibold shrink-0">{stage.label}</span>
                    <span className="text-zinc-400 truncate hidden sm:inline">{stage.detail}</span>
                  </div>
                  <span className="font-mono text-[11px] shrink-0">
                    {isCurrent ? "ACTIVE" : isCompleted ? "OK" : "WAIT"}
                  </span>
                </div>
              );
            })}
          </div>

          {currentJob?.warnings && currentJob.warnings.length > 0 && (
            <div className="mt-4 pt-3 border-t border-zinc-800 text-xs text-amber-300 space-y-1">
              {currentJob.warnings.map((w, i) => (
                <div key={i}>Warning: {w}</div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Free-Tier Guardrails & Clean Audio Mastering Tables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        <div className="bg-[#0E0E11] border border-zinc-800 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-zinc-800">
            <h2 className="text-sm font-semibold text-zinc-100">InstaBox Free Tier Operational Limits</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-950/70 text-zinc-400 border-b border-zinc-800">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Resource</th>
                  <th className="py-2.5 px-4 font-medium">Hard Limit</th>
                  <th className="py-2.5 px-4 font-medium">Enforcement</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/80">
                {FREE_TIER_LIMITS.map((row) => (
                  <tr key={row.resource} className="hover:bg-zinc-900/40">
                    <td className="py-2.5 px-4 font-medium text-zinc-200 whitespace-nowrap">{row.resource}</td>
                    <td className="py-2.5 px-4 font-mono text-zinc-300 whitespace-nowrap tabular-nums">{row.limit}</td>
                    <td className="py-2.5 px-4 text-zinc-400">{row.guardrail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-[#0E0E11] border border-zinc-800 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-zinc-800">
            <h2 className="text-sm font-semibold text-zinc-100">SuperCollider NRT Clean Audio Chain</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-950/70 text-zinc-400 border-b border-zinc-800">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Stage</th>
                  <th className="py-2.5 px-4 font-medium">UGen / Method</th>
                  <th className="py-2.5 px-4 font-medium">Signal Rule</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/80">
                {AUDIO_STAGES.map((row) => (
                  <tr key={row.stage} className="hover:bg-zinc-900/40">
                    <td className="py-2.5 px-4 font-medium text-zinc-200 whitespace-nowrap">{row.stage}</td>
                    <td className="py-2.5 px-4 font-mono text-[#F2B705] whitespace-nowrap">{row.ugen}</td>
                    <td className="py-2.5 px-4 text-zinc-400">{row.purpose}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
