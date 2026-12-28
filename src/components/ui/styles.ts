/** Shared control styling (Tailwind needs full class names, so these live as strings). */
export const inputBase =
  "h-8 w-full min-w-0 rounded-md border border-line bg-[#0a0a0c] px-2.5 text-xs text-ink placeholder:text-ink-4 outline-none transition-[border-color,box-shadow] duration-150 focus:border-accent/70 focus:ring-[3px] focus:ring-accent/15 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-err/70";

export const inputError = "border-err/70 focus:border-err focus:ring-err/15";

export const controlButton =
  "inline-flex items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent";
