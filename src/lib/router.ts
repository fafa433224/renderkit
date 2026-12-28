import { useEffect, useState } from "react";

export type Route =
  | { name: "studio"; tab?: StudioTab }
  | { name: "films"; id?: string }
  | { name: "jobs"; id?: string }
  | { name: "gallery" }
  | { name: "connect" };

export type StudioTab = "scene" | "text" | "audio" | "voice" | "look" | "review";
export const STUDIO_TABS: StudioTab[] = ["scene", "text", "audio", "voice", "look", "review"];

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#\/?/, "");
  const [name, arg] = raw.split("/");
  if (name === "studio") return { name, tab: STUDIO_TABS.includes(arg as StudioTab) ? (arg as StudioTab) : undefined };
  if (name !== "films" && name !== "jobs" && name !== "gallery" && name !== "connect") return { name: "studio" };
  try {
    return { name, id: arg ? decodeURIComponent(arg) : undefined };
  } catch {
    return { name, id: arg };
  }
}

export function hrefFor(route: Route): string {
  if (route.name === "studio") return route.tab ? `#/studio/${route.tab}` : "#/studio";
  const id = "id" in route ? route.id : undefined;
  return id ? `#/${route.name}/${encodeURIComponent(id)}` : `#/${route.name}`;
}

/** Navigate by hash (no reload). Accepts "#/jobs/xyz", "/jobs/xyz" or "jobs/xyz". */
export function navigate(path: string, replace = false) {
  const hash = path.startsWith("#") ? path : `#/${path.replace(/^\//, "")}`;
  if (location.hash === hash) return;
  if (replace) {
    history.replaceState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    return;
  }
  location.hash = hash;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(location.hash));
  useEffect(() => {
    const onChange = () => {
      setRoute(parseHash(location.hash));
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export const navItems: { id: Route["name"]; label: string }[] = [
  { id: "studio", label: "Studio" },
  { id: "films", label: "Films" },
  { id: "jobs", label: "Jobs" },
  { id: "gallery", label: "Gallery" },
  { id: "connect", label: "Connect" },
];
