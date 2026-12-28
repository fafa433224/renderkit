import { lazy, Suspense, useEffect } from "react";
import { useRoute, type Route } from "./lib/router";
import { CapabilitiesProvider } from "./lib/capabilities";
import { ToastProvider } from "./lib/toast";
import { StudioProvider } from "./lib/studio";
import { ErrorBoundary } from "./components/layout/ErrorBoundary";
import { MobileNav, TopBar } from "./components/layout/TopBar";
import { Skeleton } from "./components/ui/Misc";

const StudioView = lazy(() => import("./components/studio/StudioView"));
const FilmsView = lazy(() => import("./components/films/FilmsView"));
const JobsView = lazy(() => import("./components/jobs/JobsView"));
const GalleryView = lazy(() => import("./components/gallery/GalleryView"));
const ConnectView = lazy(() => import("./components/connect/ConnectView"));

function ViewFallback() {
  return (
    <div className="space-y-4 p-4 md:p-6" aria-busy="true" aria-label="Loading view">
      <div className="flex items-end justify-between">
        <div className="space-y-2">
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-3 w-80" />
        </div>
        <Skeleton className="h-8 w-32" />
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_440px]">
        <Skeleton className="aspect-video w-full rounded-xl" />
        <Skeleton className="h-[520px] rounded-xl" />
      </div>
    </div>
  );
}

function TitleEffect() {
  const route = useRoute();
  useEffect(() => {
    const names: Record<Route["name"], string> = { studio: "Studio", films: "Films", jobs: "Jobs", gallery: "Gallery", connect: "Connect" };
    document.title = `RenderKit — ${names[route.name]}`;
  }, [route.name]);
  return null;
}

export default function App() {
  const route = useRoute();
  const view = (() => {
    switch (route.name) {
      case "films": return <FilmsView filmId={route.id} />;
      case "jobs": return <JobsView jobId={route.id} />;
      case "gallery": return <GalleryView />;
      case "connect": return <ConnectView />;
      default: return <StudioView tab={route.tab} />;
    }
  })();
  return (
    <ErrorBoundary>
      <CapabilitiesProvider>
        <ToastProvider>
          <StudioProvider>
            <TitleEffect />
            <div className="flex min-h-dvh flex-col">
              <TopBar route={route} />
              <main id="main" className="flex-1 pb-16 md:pb-0">
                <ErrorBoundary compact key={`${route.name}:${"id" in route ? route.id || "" : ""}`}>
                  <Suspense fallback={<ViewFallback />}>{view}</Suspense>
                </ErrorBoundary>
              </main>
              <MobileNav route={route} />
            </div>
          </StudioProvider>
        </ToastProvider>
      </CapabilitiesProvider>
    </ErrorBoundary>
  );
}
