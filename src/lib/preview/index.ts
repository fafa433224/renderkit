/**
 * Registry of in-browser scene renderers. Presets without a local port use the
 * animated generic placeholder. Order matters only for documentation.
 */
import type { PreviewInput, SceneRenderer } from "./engine";
import { asciiField, kineticType, matrixRain, typographyCard } from "./engines/text";
import { bokeh, inkSmoke, liquidBlobs, particleField } from "./engines/flow";
import { neonWireframe, orbitals, starfield } from "./engines/space";
import { circuitFlow, geoGrid, paperCutout, topography } from "./engines/grid";
import { radialTunnel, spectrumRing, waveform } from "./engines/audio";
import { dataStory, generic, sunsetDrive } from "./engines/misc";

const PORTED: Record<string, SceneRenderer> = {
  "kinetic-type": kineticType,
  "typography-card": typographyCard,
  "matrix-rain": matrixRain,
  "ascii-field": asciiField,
  "liquid-blobs": liquidBlobs,
  "particle-field": particleField,
  "ink-smoke": inkSmoke,
  bokeh,
  starfield,
  orbitals,
  "neon-wireframe": neonWireframe,
  "geo-grid": geoGrid,
  topography,
  "paper-cutout": paperCutout,
  "circuit-flow": circuitFlow,
  waveform,
  "spectrum-ring": spectrumRing,
  "radial-tunnel": radialTunnel,
  "sunset-drive": sunsetDrive,
  "data-story": dataStory,
};

/** ids with a real TypeScript port. */
export const PORTED_SCENES = Object.keys(PORTED);

/** Scene renderer for a built-in preset id ("glsl" and "custom" are handled by PreviewCanvas). */
export function getRenderer(id: string, desc = ""): SceneRenderer {
  return PORTED[id] || generic(id, desc);
}

/** Human-readable note about preview fidelity for a scene id. */
export function previewNote(id: string): string | null {
  if (id === "custom") return "Runs in a sandboxed iframe on a virtual clock.";
  if (id === "glsl") return "Compiled live with WebGL 2.";
  if (PORTED[id]) return "Approximated in-browser · the render machine draws the real scene.";
  return "No local port for this preset yet · placeholder until you render.";
}
export type { PreviewInput };
