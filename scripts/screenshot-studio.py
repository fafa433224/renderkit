#!/usr/bin/env python3
"""Screenshot tool for the Studio SPA (dev only).

Usage:
  python3 scripts/screenshot-studio.py [--base http://127.0.0.1:5173] [--out /tmp/render]
      [--only studio-audio,jobs] [--sizes desktop,mobile] [--settle 1500] [--prefix name-]

Prerequisites: `npm run dev:studio` (mock API on :8799 + Vite on :5173) and Python Playwright
with the Chrome binary at /home/z/.agent-browser/browsers/chrome-159.0.8154.112/chrome.
Each scenario = (name, hash route, steps). Steps: ("click", selector), ("hover", selector),
("wait", ms), ("scroll", y), ("eval", js), ("tab", label) (click a Studio tab by role).
"""
import argparse
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

CHROME = "/home/z/.agent-browser/browsers/chrome-159.0.8154.112/chrome"
SIZES = {"desktop": (1440, 900), "mobile": (390, 844), "wide": (1920, 1080)}

SCENARIOS = [
    ("studio-scene", "#/studio/scene", []),
    ("studio-text", "#/studio/text", []),
    ("studio-audio", "#/studio/audio", []),
    ("studio-voice", "#/studio/voice", []),
    ("studio-look", "#/studio/look", []),
    ("studio-review", "#/studio/review", []),
    ("studio-error", "#/studio/scene", [("eval", "localStorage.setItem('renderkit.studio.draft.v2', JSON.stringify({v:2, spec:{scene:{id:'kinetic-type'}, text:{lines:[],headline:'',subline:''}}}))"), ("reload", 0), ("tab", "Review")]),
    ("studio-reset", "#/studio/scene", [("eval", "localStorage.removeItem('renderkit.studio.draft.v2')"), ("reload", 0)]),
    ("studio-glsl", "#/studio/scene", [("click", "text=GLSL shader"), ("wait", 900)]),
    ("studio-custom", "#/studio/scene", [("click", "text=Custom code"), ("wait", 1200)]),
    ("studio-blobs", "#/studio/scene", [("click", "text=Liquid Blobs"), ("wait", 900)]),
    ("jobs", "#/jobs", [("wait", 1200)]),
    ("jobs-failed", "#/jobs", [("click", "text=Neon Wireframe — trailer"), ("wait", 800)]),
    ("jobs-done", "#/jobs", [("click", "text=Kinetic Type — Launch Teaser"), ("wait", 1200)]),
    ("jobs-cancelled", "#/jobs", [("click", "text=Data Story — Q4 metrics"), ("wait", 800)]),
    ("films", "#/films", [("wait", 1500)]),
    ("films-film", "#/films/film_7d2e4f6a8c1b", [("wait", 1500)]),
    ("gallery", "#/gallery", [("wait", 1500)]),
    ("gallery-modal", "#/gallery", [("click", "text=Liquid Ink — ambient loop"), ("wait", 1200)]),
    ("connect", "#/connect", [("wait", 1200)]),
    ("health", "#/studio", [("click", "[aria-label^='Service status']"), ("wait", 500)]),
]


def run(args):
    only = set(args.only.split(",")) if args.only else None
    sizes = args.sizes.split(",")
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    shots = []
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, args=["--autoplay-policy=no-user-gesture-required", "--disable-gpu-vsync", "--enable-unsafe-swiftshader"])
        for size_name in sizes:
            w, h = SIZES[size_name]
            ctx = browser.new_context(viewport={"width": w, "height": h}, device_scale_factor=1, is_mobile=size_name == "mobile", has_touch=size_name == "mobile")
            page = ctx.new_page()
            page.set_default_timeout(15000)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            for name, route, steps in SCENARIOS:
                if only and name not in only:
                    continue
                errors.clear()
                page.goto(args.base + "/" + route, wait_until="networkidle")
                try:
                    page.evaluate("document.fonts.ready")
                except Exception:
                    pass
                for step in steps:
                    kind, arg = step
                    try:
                        if kind == "click":
                            page.click(arg, timeout=5000)
                        elif kind == "hover":
                            page.hover(arg, timeout=3000)
                        elif kind == "wait":
                            time.sleep(arg / 1000)
                        elif kind == "scroll":
                            page.evaluate(f"window.scrollTo(0,{arg})")
                        elif kind == "eval":
                            page.evaluate(arg)
                        elif kind == "reload":
                            page.reload(wait_until="networkidle")
                        elif kind == "tab":
                            page.click(f"[role=tab]:has-text('{arg}')")
                    except Exception as e:  # keep going; report
                        errors.append(f"step {step}: {e}")
                page.wait_for_timeout(args.settle)
                path = out / f"{args.prefix}{name}-{size_name}.png"
                page.screenshot(path=str(path), full_page=False)
                shots.append(str(path))
                status = "ok" if not errors else f"{len(errors)} console/page errors"
                print(f"{path.name:40s} {status}")
                for e in errors[:5]:
                    print("   !", e[:300])
            ctx.close()
        browser.close()
    return shots


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", default="http://127.0.0.1:5173")
    ap.add_argument("--out", default="/tmp/render")
    ap.add_argument("--only", default="")
    ap.add_argument("--sizes", default="desktop,mobile")
    ap.add_argument("--settle", type=int, default=1400, help="ms to wait before the capture")
    ap.add_argument("--prefix", default="")
    sys.exit(0 if run(ap.parse_args()) else 1)
