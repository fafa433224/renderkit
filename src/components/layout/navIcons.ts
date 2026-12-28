import { Film, LayoutGrid, ListVideo, Plug, Sparkles, type LucideIcon } from "lucide-react";
import type { Route } from "../../lib/router";

export const NAV_ICONS: Record<Route["name"], LucideIcon> = {
  studio: Sparkles,
  films: Film,
  jobs: ListVideo,
  gallery: LayoutGrid,
  connect: Plug,
};
