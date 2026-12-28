import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import type { Estimate, RenderSpecInput } from "../types/renderkit";

export interface EstimateError {
  status: number;
  code: string;
  message: string;
  field?: string;
  hint?: string;
  estimate?: Estimate;
  maxDurationSeconds?: number;
}

export interface EstimateState {
  /** a request is in flight (previous result kept for context) */
  loading: boolean;
  /** null = not validated yet */
  valid: boolean | null;
  warnings: string[];
  estimate: Estimate | null;
  error: EstimateError | null;
  /** transport-level failure (network / server down) */
  netError: string | null;
  at: number | null;
}

const INITIAL: EstimateState = { loading: false, valid: null, warnings: [], estimate: null, error: null, netError: null, at: null };

/**
 * Debounced live validation: POST /estimate whenever the serialized spec changes.
 * 4xx responses (ApiError) become `error` with the API's code/message/field/hint.
 */
export function useEstimate(input: RenderSpecInput | null | undefined, delay = 400): EstimateState {
  const key = input ? JSON.stringify(input) : "";
  const inputRef = useRef(input);
  inputRef.current = input;
  const [state, setState] = useState<EstimateState>(INITIAL);
  const seq = useRef(0);

  useEffect(() => {
    if (!input) { setState(INITIAL); return; }
    const my = ++seq.current;
    setState((s) => ({ ...s, loading: true }));
    const t = window.setTimeout(() => {
      api
        .estimate(inputRef.current as RenderSpecInput)
        .then((r) => {
          if (my !== seq.current) return;
          setState({ loading: false, valid: true, warnings: r.warnings || [], estimate: r.estimate, error: null, netError: null, at: Date.now() });
        })
        .catch((e: unknown) => {
          if (my !== seq.current) return;
          if (e instanceof ApiError) {
            const err = (e.body?.error || {}) as Record<string, unknown>;
            setState({
              loading: false, valid: false, warnings: [], estimate: (err.estimate as Estimate) || null,
              error: {
                status: e.status, code: String(err.code || e.code), message: String(err.message || e.message),
                field: typeof err.field === "string" ? err.field : undefined, hint: typeof err.hint === "string" ? err.hint : undefined,
                estimate: err.estimate as Estimate | undefined, maxDurationSeconds: typeof err.maxDurationSeconds === "number" ? err.maxDurationSeconds : undefined,
              },
              netError: null, at: Date.now(),
            });
          } else {
            setState((s) => ({ ...s, loading: false, valid: false, netError: (e as Error)?.message || "Estimate unavailable", at: Date.now() }));
          }
        });
    }, delay);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, delay]);

  return state;
}
