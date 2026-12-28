import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { Health } from "../types/renderkit";

export interface HealthState {
  data: Health | null;
  /** null while unknown */
  ok: boolean | null;
  error: string | null;
  loading: boolean;
  at: number | null;
}

/** Polls GET /health (default every 30s). */
export function useHealth(intervalMs = 30000): HealthState {
  const [state, setState] = useState<HealthState>({ data: null, ok: null, error: null, loading: true, at: null });
  const alive = useRef(true);
  const load = useCallback(() => {
    api
      .health()
      .then((h) => { if (alive.current) setState({ data: h, ok: !!h?.ok, error: null, loading: false, at: Date.now() }); })
      .catch((e: Error) => { if (alive.current) setState((s) => ({ ...s, data: s.data, ok: false, error: e?.message || "unreachable", loading: false, at: Date.now() })); });
  }, []);
  useEffect(() => {
    alive.current = true;
    load();
    const t = window.setInterval(load, intervalMs);
    const onVisible = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { alive.current = false; window.clearInterval(t); document.removeEventListener("visibilitychange", onVisible); };
  }, [load, intervalMs]);
  return state;
}
