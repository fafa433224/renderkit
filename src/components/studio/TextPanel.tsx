import { AlertTriangle, ArrowDown, ArrowUp, Plus, Sparkles, Trash2, Type } from "lucide-react";
import { useStudio } from "../../lib/studio";
import { textRequirement, useCapabilities } from "../../lib/capabilities";
import { sceneLabel } from "../../lib/format";
import { Badge, Button, EmptyState, Field, Section, TextArea, TextInput } from "../ui";

/** Text tab: lines list editor + headline / subline (mandatory for "text: required" scenes). */
export function TextPanel() {
  const { spec, update } = useStudio();
  const { caps } = useCapabilities();
  const req = textRequirement(caps, spec.scene.id);
  const lines = spec.text.lines;
  const setLines = (next: string[]) => update((s) => ({ ...s, text: { ...s.text, lines: next } }));
  const sample = () => setLines(["RENDER", "CODE INTO VIDEO", "ONE URL", "ANY AGENT"]);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-sm font-semibold tracking-tight">Text</h2>
        <Badge tone={req === "required" ? "accent" : req === "optional" ? "violet" : "neutral"} size="xs">
          {req === "required" ? "required" : req === "optional" ? "optional" : "not used"} by {sceneLabel(spec.scene.id)}
        </Badge>
      </div>
      <p className="text-xs leading-[1.45] text-ink-3">
        {req === "required"
          ? "This scene renders your text. Add at least one line or a headline — the validator rejects the render otherwise."
          : req === "optional"
            ? "This scene uses text when present (titles, glyph sets, captions centre)."
            : "This preset ignores spec.text. Lines below are kept for when you switch scenes."}
      </p>

      <Section title="Lines" description="One line per beat. Upper-case reads best in kinetic scenes." action={
        <div className="flex gap-1">
          <Button size="xs" variant="ghost" icon={Sparkles} onClick={sample}>Sample copy</Button>
          <Button size="xs" icon={Plus} onClick={() => setLines([...lines, "NEW LINE"])}>Add</Button>
        </div>
      }>
        {lines.length === 0 ? (
          <EmptyState compact icon={Type} title="No lines yet" description="Add a line or paste a short script." action={<Button size="sm" icon={Plus} onClick={() => setLines(["FIRST LINE", "second line"])}>Add lines</Button>} />
        ) : (
          <ul className="space-y-2" aria-label="Text lines">
            {lines.map((line, i) => (
              <li key={i} className="flex items-start gap-1.5">
                <span className="mt-2 w-4 shrink-0 text-right font-mono text-[10px] text-ink-4 tabular">{i + 1}</span>
                <input
                  aria-label={`Line ${i + 1}`}
                  value={line}
                  maxLength={160}
                  onChange={(e) => setLines(lines.map((l, j) => (j === i ? e.target.value : l)))}
                  className="h-8 w-full min-w-0 rounded-md border border-line bg-[#0a0a0c] px-2.5 text-xs text-ink outline-none focus:border-accent/70 focus:ring-[3px] focus:ring-accent/15"
                />
                <div className="flex shrink-0">
                  <Button size="icon-xs" variant="ghost" aria-label={`Move line ${i + 1} up`} disabled={i === 0} onClick={() => setLines(lines.map((l, j) => (j === i - 1 ? line : j === i ? lines[i - 1] : l)))}><ArrowUp className="size-3" /></Button>
                  <Button size="icon-xs" variant="ghost" aria-label={`Move line ${i + 1} down`} disabled={i === lines.length - 1} onClick={() => setLines(lines.map((l, j) => (j === i + 1 ? line : j === i ? lines[i + 1] : l)))}><ArrowDown className="size-3" /></Button>
                  <Button size="icon-xs" variant="ghost" aria-label={`Delete line ${i + 1}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 className="size-3" /></Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {lines.length >= 80 && <p className="text-xs text-warn">Lines are capped at 80.</p>}
      </Section>

      <Section title="Headline & subline" description="Used by typography-card and as a fallback when there are no lines.">
        <FieldGrid2>
          <TextInput label="Headline" value={spec.text.headline} maxLength={160} showCount onChange={(v) => update((s) => ({ ...s, text: { ...s.text, headline: v } }))} placeholder="Make it obvious" />
          <TextInput label="Subline" value={spec.text.subline} maxLength={160} showCount onChange={(v) => update((s) => ({ ...s, text: { ...s.text, subline: v } }))} placeholder="Chapter 01" />
        </FieldGrid2>
        <Field label="Lines joined (read-only)" hint="Preview of how the lines read as a paragraph.">
          <TextArea rows={2} value={lines.join(" ")} onChange={() => undefined} readOnly className="text-ink-3" />
        </Field>
      </Section>

      {req === "required" && !lines.some((l) => l.trim()) && !spec.text.headline.trim() && (
        <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/10 p-3 text-xs text-warn">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>No text yet — the Review tab will show a validation error until you add some.</span>
        </div>
      )}
    </div>
  );
}
function FieldGrid2({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{children}</div>;
}
