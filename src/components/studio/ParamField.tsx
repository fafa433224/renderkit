import { useEffect, useId, useState } from "react";
import type { SceneParamDef } from "../../types/renderkit";
import { num } from "../../lib/cn";
import { Field, NumberInput, Select, Slider, Switch, TextArea } from "../ui";

const splitOptions = (help?: string) => (help && help.includes("|") ? help.split("|").map((s) => s.trim()).filter(Boolean) : null);
const stepFor = (min: number, max: number, integer: boolean) => (integer ? 1 : Math.max(0.01, Number(((max - min) / 100).toPrecision(2))));

/** Renders one scene param definition as the appropriate control. */
export function ParamField({ defKey, def, value, onChange, disabled }: {
  defKey: string; def: SceneParamDef; value: unknown; onChange: (v: unknown) => void; disabled?: boolean;
}) {
  const id = useId();
  const label = defKey.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
  const options = splitOptions(def.help);
  // for option selects the help is the option list itself — don't repeat it as a hint
  const help = !options && def.help ? def.help : undefined;
  const min = typeof def.min === "number" ? def.min : undefined;
  const max = typeof def.max === "number" ? def.max : undefined;

  if (def.type === "object") {
    return <ObjectParam id={id} label={label} hint={def.help} value={value} onChange={onChange} disabled={disabled} />;
  }
  if (def.type === "boolean") {
    return <Switch checked={value === true} onChange={onChange} label={label} description={help} disabled={disabled} />;
  }
  if ((def.type === "number" || def.type === "integer") && min !== undefined && max !== undefined) {
    const integer = def.type === "integer";
    const span = max - min;
    if (integer && span > 60) return <NumberInput value={num(value, Number(def.default) || 0)} onChange={(v) => onChange(v ?? def.default)} min={min} max={max} step={1} integer label={label} hint={help} disabled={disabled} />;
    return (
      <Slider
        value={num(value, Number(def.default) || 0)} min={min} max={max} step={stepFor(min, max, integer)}
        onChange={(v) => onChange(integer ? Math.round(v) : v)} label={label} hint={help} disabled={disabled}
      />
    );
  }
  if (def.type === "number" || def.type === "integer") {
    // unbounded / nullable number (e.g. typography-card "number")
    const nullable = def.default === null || def.default === undefined;
    return <NumberInput value={typeof value === "number" ? value : null} onChange={(v) => onChange(v)} step={def.type === "integer" ? 1 : 0.1} integer={def.type === "integer"} nullable={nullable} label={label} hint={help || (nullable ? "Optional — leave empty for none" : undefined)} disabled={disabled} />;
  }
  if (options) {
    return <Select value={typeof value === "string" ? value : String(def.default ?? options[0])} onChange={onChange as (v: string) => void} options={options.map((o) => ({ value: o, label: o }))} label={label} hint={help} disabled={disabled} ariaLabel={label} />;
  }
  return (
    <Field label={label} hint={help} htmlFor={id}>
      <input id={id} type="text" value={typeof value === "string" ? value : ""} placeholder={def.default === null || def.default === undefined ? "default" : String(def.default)} maxLength={400} disabled={disabled}
        onChange={(e) => onChange(e.target.value)} className="h-8 w-full rounded-md border border-line bg-[#0a0a0c] px-2.5 text-xs text-ink placeholder:text-ink-4 outline-none focus:border-accent/70 focus:ring-[3px] focus:ring-accent/15" />
    </Field>
  );
}

function ObjectParam({ id, label, hint, value, onChange, disabled }: { id: string; label: string; hint?: string; value: unknown; onChange: (v: unknown) => void; disabled?: boolean }) {
  const [text, setText] = useState(() => (value && typeof value === "object" ? JSON.stringify(value, null, 2) : ""));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const next = value && typeof value === "object" ? JSON.stringify(value, null, 2) : "";
    // only resync when the change came from outside (e.g. template load)
    try { if (JSON.stringify(JSON.parse(text || "null")) !== JSON.stringify(value ?? null)) { setText(next); setError(null); } } catch { /* keep local draft */ }
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const apply = (t: string) => {
    setText(t);
    if (!t.trim()) { setError(null); onChange(undefined); return; }
    try { const o = JSON.parse(t); if (o && typeof o === "object" && !Array.isArray(o)) { setError(null); onChange(o); } else setError("Must be a JSON object."); }
    catch (e) { setError(`Invalid JSON: ${(e as Error).message}`); }
  };
  return (
    <Field label={label} hint={error ? undefined : hint} error={error} htmlFor={id}>
      <TextArea id={id} rows={4} mono value={text} onChange={apply} disabled={disabled} className={error ? "border-err/60" : undefined} />
    </Field>
  );
}
