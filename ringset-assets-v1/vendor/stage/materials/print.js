// The print kit: any model, a generated one included, as a clean illustration in the page's own colours.
//
//   mode 'palette'    one swatch per area with one crisp, tinted darker tone in shade (no gradient across a face)
//   mode 'halftone'   lit or not is a hard cut (light / 0.05); the shade side is a screen-space dot tile
//   mode 'engraving'  hatching that is solid in shadow and breaks up toward the light, never pure black
//   mode 'value'      brightness only, mapped between the page's ink and paper
// Drawn looks move on a stepped clock (12 steps a second by default); the camera stays smooth.

import { Vector3, Vector4, Color } from '../lib/three.module.min.js';
import { build, colour, resolve, unit3 } from './shared.js';

const MODES = { palette: 0, halftone: 1, engraving: 2, value: 3 };

const HEAD = /* glsl */ `
uniform vec3 uPrintFrom;
uniform vec3 uPrintFill;
uniform vec4 uPrint;        // follow the camera, clock steps per second, outline width, edge wobble
uniform vec3 uInkColour;
uniform vec3 uPaperColour;
uniform vec3 uSwatch[4];
uniform vec4 uPick;         // swatch count, noise scale, hard step, unused
uniform vec4 uDots;         // dots across the screen, smallest, largest, turn
uniform vec3 uDotColour;
uniform vec4 uHatch;        // lines per unit, wobble, drift speed, occlusion
uniform vec3 uHatchAxis;
uniform vec4 uValue;        // brightness, rim, highlight power, dark floor

float printClock() { return uPrint.y > 0.0 ? stepTime(uTime, uPrint.y) : uTime; }
// A threshold one pixel wide.
float softstep(float edge, float x) { float w = max(fwidth(x), 1e-4); return smoothstep(edge - w, edge + w, x); }
// Ink on the outline, constant in screen width.
float printOutline(Geo g) {
  float w = max(fwidth(g.ndv), 1e-4);
  return (1.0 - smoothstep(uPrint.z * 0.6, uPrint.z * 0.6 + w * 1.5, g.ndv)) * step(0.001, uPrint.z);
}
`;

const BODY = /* glsl */ `
vec3 materialMain(Geo g, Surface s, inout vec3 glow, inout float alpha) {
  vec3 n = stageWorldDir(g.n), v = stageWorldDir(g.v);
  vec3 key = uPrint.x > 0.5 ? stageWorldDir(uPrintFrom) : uPrintFrom;
  vec3 fill = uPrint.x > 0.5 ? stageWorldDir(uPrintFill) : uPrintFill;
  float ndl = dot(n, key);
  float t = printClock();
  vec3 c;
#if PRINT_MODE == 0
  // Palette: the swatch is chosen by a noise read from three axes with a hard step, then two tones.
  vec3 swatch = s.colour;
  float pick = stageVary(g.local * uPick.y);
  float index = floor(clamp(pick * 1.4 - 0.2, 0.0, 0.999) * uPick.x);
  if (uPick.x > 1.5) swatch = uSwatch[int(index)] * (s.colour / max(uBase, vec3(1e-3)));
  float edge = ndl + (tnoise(g.local.xy * 2.3 + g.local.z * 1.7 + floor(t * 4.0) * 0.37).g - 0.5) * uPrint.w;
  c = twoTone(swatch, edge);
  c = mix(c, uInkColour, printOutline(g) * 0.85);
#elif PRINT_MODE == 1
  // Halftone: a hard yes or no, then dots in the shade, sampled by screen pixel so they never change size.
  float lit = clamp(ndl / 0.05, 0.0, 1.0);
  vec2 sp = rot2(uDots.w) * (gl_FragCoord.xy / uResolution.x) * uDots.x;
  float boil = (hash11(floor(t * 3.0) + 3.0) - 0.5) * 0.12 * (1.0 - uReduced);
  float dots = length(fract(sp + boil) - 0.5) * 2.0;
  float size = mix(uDots.y, uDots.z, clamp(0.15 - ndl * 1.1, 0.0, 1.0));
  float w = max(fwidth(dots), 0.02);
  vec3 shadeTone = shadeOf(s.colour);
  vec3 shade = mix(uDotColour, mix(shadeTone, s.colour, 0.35), smoothstep(size - w, size + w, dots));
  c = mix(shade, s.colour, lit);
  // A tight highlight goes to paper white, as a second hard cut.
  float hl = pow(clamp(dot(n, normalize(key + v)), 0.0, 1.0), 56.0);
  c = mix(c, uPaperColour, step(0.5, hl) * lit);
  c = mix(c, uInkColour, printOutline(g) * 0.8);
#elif PRINT_MODE == 2
  // Engraving: three tones with ragged edges, then lines that break into dots toward the light.
  float coord = dot(g.local, uHatchAxis) * uHatch.x + (tnoise(g.local.xz * 0.9 + g.local.y * 0.3).g - 0.5) * uHatch.y;
  coord += stepTime(uTime, 8.0) * uHatch.z * (1.0 - uReduced);
  float H = sin(coord * STAGE_TAU);
  float N = tnoise(g.local.xy * 5.0 + g.local.z * 3.7).b * 2.0 - 1.0;
  float occ = uHatch.w * clamp(-n.y, 0.0, 1.0);
  float L = ndl;
  float mid = softstep(-0.1, L + 0.45 * H - occ);
  float high = softstep(0.55, L + 0.1 * H - occ);
  vec3 dark = max(uInkColour, vec3(0.006));                       // paper-dark, 18 / 255: never pure black
  c = mix(dark, mix(dark, uPaperColour, 0.55) * mix(vec3(1.0), s.colour / max(uBase, vec3(1e-3)), 0.5), mid);
  c = mix(c, uPaperColour, high);
  float lines = softstep(0.2, H + max(0.0, L) + N * max(0.0, L) + 0.3 * L);
  c = max(c * lines, dark);
#else
  // Value only: 0.12 ambient + 0.74 key + 0.16 fill, a mild S-curve, a tight highlight, then ink to paper.
  float value = (0.12 + 0.74 * max(ndl, 0.0) + 0.16 * max(dot(n, fill), 0.0)) * uValue.x * (0.6 + 0.8 * luma(s.colour / max(uBase, vec3(1e-3))) * 0.5);
  float lightPage = step(luma(uInkColour), luma(uPaperColour));
  float rim = pow(1.0 - g.ndv, 2.5) * uValue.y;
  value += rim * mix(1.0, -1.0, lightPage);                        // the rim darkens on a light page, lights on a dark one
  value = clamp(value, 0.0, 1.0);
  value = mix(value, value * value * (3.0 - 2.0 * value), 0.5);
  float hl = pow(clamp(dot(n, normalize(key + v)), 0.0, 1.0), uValue.z);
  value = mix(value, 1.0, smoothstep(0.35, 0.6, hl));
  // Tone follows the theme: lit is always the lighter of the two page colours.
  vec3 lightTone = mix(uInkColour, uPaperColour, lightPage), darkTone = mix(uPaperColour, uInkColour, lightPage);
  c = mix(darkTone, lightTone, mix(mix(uValue.w, 1.0, value), value, lightPage));
#endif
  return c;
}`;

/**
 * materials.print(stage?, options)
 *   mode       'palette' | 'halftone' | 'engraving' | 'value'             default 'palette'
 *   base       colour                                                     default 'accent' ('paper' for engraving and value)
 *   ink, paper the page's two colours                                     default the palette's
 *   from       light direction [-0.5, 0.65, 0.6]; fill [0.7, -0.2, 0.5]; follow true (the light rides with the camera)
 *   clock      steps per second for anything that moves in the drawing    default 12 (0 = smooth)
 *   outline    0..1 ink on the silhouette                                 default 0.25 (palette, halftone)
 *   palette:   swatches [colour, ...] up to 4, pickScale 0.35, wobble 0.06 (a hand-drawn tone edge)
 *   halftone:  dots 110 (across the screen), dotSize [0.25, 0.85], dotTurn 0.5, dotColour 'ink'
 *   engraving: lines 14 (per unit along `axis` [0,1,0]), wobble 0.6, drift 0.02, occlusion 0.3
 *   value:     value 1 (the object's one brightness), rim 0.35, highlight 56, floor 0.18
 *   plus the options every material takes
 */
export function print(a, b) {
  const [stage, o] = resolve(a, b);
  const mode = o.mode || 'palette';
  if (!(mode in MODES)) throw new Error(`Stage materials: print mode "${mode}" is not one of ${Object.keys(MODES).join(', ')}.`);
  const swatches = (o.swatches || []).slice(0, 4);
  const base = o.base == null ? (mode === 'engraving' || mode === 'value' ? 'paper' : 'accent') : o.base;
  const list = [];
  for (let i = 0; i < 4; i++) list.push(swatches.length ? colour(stage, swatches[Math.min(i, swatches.length - 1)]).value : new Color(1, 1, 1));
  const dotSize = o.dotSize || [0.25, 0.85];
  const uniforms = {
    uPrintFrom: { value: unit3(o.from, [-0.5, 0.65, 0.6]) },
    uPrintFill: { value: unit3(o.fill, [0.7, -0.2, 0.5]) },
    uPrint: { value: new Vector4(o.follow === false ? 0 : 1, o.clock == null ? 12 : o.clock, o.outline == null ? (mode === 'palette' || mode === 'halftone' ? 0.25 : 0) : o.outline, o.wobble == null ? 0.06 : o.wobble) },
    uInkColour: colour(stage, o.ink, 'ink'),
    uPaperColour: colour(stage, o.paper, 'paper'),
    uSwatch: { value: list },
    uPick: { value: new Vector4(swatches.length, o.pickScale == null ? 0.35 : o.pickScale, 0, 0) },
    uDots: { value: new Vector4(o.dots == null ? 110 : o.dots, dotSize[0], dotSize[1], o.dotTurn == null ? 0.5 : o.dotTurn) },
    uDotColour: colour(stage, o.dotColour, 'ink'),
    uHatch: { value: new Vector4(o.lines == null ? 14 : o.lines, mode === 'engraving' && o.wobble != null ? o.wobble : 0.6, o.drift == null ? 0.02 : o.drift, o.occlusion == null ? 0.3 : o.occlusion) },
    uHatchAxis: { value: unit3(o.axis, [0, 1, 0]) },
    uValue: { value: new Vector4(o.value == null ? 1 : o.value, o.rim == null ? 0.35 : o.rim, o.highlight == null ? 56 : o.highlight, o.floor == null ? 0.18 : o.floor) },
  };
  if (mode === 'engraving' && o.wobble != null) uniforms.uPrint.value.w = 0.06;
  return build(stage, {
    kind: 'print', options: { ...o, base }, head: HEAD, body: BODY, uniforms, defines: { PRINT_MODE: MODES[mode] }, roughness: 1,
    variation: mode === 'palette' ? 0 : 0.05, neverFlat: true, shades: [uniforms.uInkColour], meta: { mode },
  });
}

/** JS twin of the stepped clock: `stepped(t, 12)` holds a value for a twelfth of a second. Use it for poses, not the camera. */
export function stepped(t, rate = 12) { return Math.floor(t * rate) / rate; }
