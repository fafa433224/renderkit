import { forwardRef, useEffect, useRef } from "react";
import type { VideoHTMLAttributes } from "react";
import type HlsType from "hls.js";

type Props = Omit<VideoHTMLAttributes<HTMLVideoElement>, "src"> & { src: string };

/** True for the HLS playlists RenderKit publishes for outputs above the 100 MiB request cap. */
export const isHlsUrl = (url: unknown) => /\.m3u8([?#]|$)/i.test(String(url || ""));

/**
 * <video> that also plays HLS (.m3u8): Safari natively, other browsers through hls.js.
 * Long films publish as HLS + exact byte parts of the MP4 (job.result.mp4Parts) — see docs/llms.txt → FILMS.
 */
export const MediaVideo = forwardRef<HTMLVideoElement, Props>(function MediaVideo({ src, ...rest }, forwarded) {
  const inner = useRef<HTMLVideoElement | null>(null);
  const hls = useRef<HlsType | null>(null);

  useEffect(() => {
    const el = inner.current;
    if (typeof forwarded === "function") forwarded(el);
    else if (forwarded) forwarded.current = el;
    return () => {
      if (typeof forwarded === "function") forwarded(null);
      else if (forwarded) forwarded.current = null;
    };
  }, [forwarded]);

  useEffect(() => {
    const el = inner.current;
    if (!el || !src) return;
    const detach = () => {
      hls.current?.destroy();
      hls.current = null;
      el.removeAttribute("src");
      el.load();
    };
    if (!isHlsUrl(src)) {
      el.src = src;
      el.load();
      return detach;
    }
    if (el.canPlayType("application/vnd.apple.mpegurl")) {
      el.src = src;
      el.load();
      return detach;
    }
    let disposed = false;
    let inst: HlsType | null = null;
    // hls.js (~600 kB) is loaded on demand, so only viewers of long films pay for it.
    import("hls.js")
      .then(({ default: Hls }) => {
        if (disposed) return;
        if (!Hls.isSupported()) {
          el.src = src;
          el.load();
          return;
        }
        inst = new Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 60 });
        if (rest.autoPlay) inst.on(Hls.Events.MANIFEST_PARSED, () => el.play().catch(() => {}));
        inst.loadSource(src);
        inst.attachMedia(el);
        hls.current = inst;
      })
      .catch(() => console.warn("[studio] hls.js could not be loaded"));
    return () => {
      disposed = true;
      detach();
    };
  }, [src]); // eslint-disable-line react-hooks/exhaustive-deps

  return <video ref={inner} {...rest} />;
});

/** Links to the byte parts of a large output plus the command that joins them. */
export function PartDownloads({ id, parts }: { id: string; parts: { url: string; bytes?: number }[] }) {
  if (!parts?.length) return null;
  const cmd = `cat ${id}.part_*.bin > ${id}.mp4`;
  return (
    <div className="rounded-lg border border-line bg-surface-2 p-3 text-xs">
      <div className="font-medium text-ink">MP4 in {parts.length} byte parts</div>
      <div className="mt-1 text-ink-3">The original file, split for the 100 MiB request cap. Download all parts and join them:</div>
      <ol className="mt-2 space-y-1">
        {parts.map((p, i) => (
          <li key={p.url}>
            <a className="link" href={p.url} download={`${id}.part_${String(i).padStart(2, "0")}.bin`}>
              Part {i + 1}
              {p.bytes ? ` · ${(p.bytes / 1048576).toFixed(1)} MB` : ""}
            </a>
          </li>
        ))}
      </ol>
      <code className="mt-2 block rounded bg-black/30 px-2 py-1 font-mono text-[11px] text-ink-2">{cmd}</code>
    </div>
  );
}
