// Cutest Cat Picture Showdown — original code-rendered kitten scene.
// Pure Node stdlib. Deterministic. Writes one 1024x1024 PNG to /output/entry.png.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";

const OUT_W = 1024;
const OUT_H = 1024;
const SS = 2; // supersampling factor for anti-aliasing
const W = OUT_W * SS;
const H = OUT_H * SS;

// ---------- seeded PRNG (mulberry32, fixed seed) ----------
let rngState = 0x9e3779b9 >>> 0;
function rnd(): number {
  rngState = (rngState + 0x6d2b79f5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---------- framebuffer (device pixels, RGBA bytes) ----------
const fb = new Uint8ClampedArray(W * H * 4);

type RGB = [number, number, number];

function hex(h: string): RGB {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function blendPx(x: number, y: number, c: RGB, a: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = (y * W + x) * 4;
  const ia = 1 - a;
  fb[i] = c[0] * a + fb[i] * ia;
  fb[i + 1] = c[1] * a + fb[i + 1] * ia;
  fb[i + 2] = c[2] * a + fb[i + 2] * ia;
  fb[i + 3] = 255;
}

// All shape helpers take coordinates in 1024-space and scale by SS.
function fillEllipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a = 1): void {
  const X = cx * SS, Y = cy * SS, RX = rx * SS, RY = ry * SS;
  const x0 = Math.max(0, Math.floor(X - RX)), x1 = Math.min(W - 1, Math.ceil(X + RX));
  const y0 = Math.max(0, Math.floor(Y - RY)), y1 = Math.min(H - 1, Math.ceil(Y + RY));
  for (let y = y0; y <= y1; y++) {
    const dy = (y - Y) / RY;
    for (let x = x0; x <= x1; x++) {
      const dx = (x - X) / RX;
      if (dx * dx + dy * dy <= 1) blendPx(x, y, c, a);
    }
  }
}

function fillCircle(cx: number, cy: number, r: number, c: RGB, a = 1): void {
  fillEllipse(cx, cy, r, r, c, a);
}

function fillPolygon(pts: Array<[number, number]>, c: RGB, a = 1): void {
  const P = pts.map(([x, y]) => [x * SS, y * SS] as [number, number]);
  let minY = Infinity, maxY = -Infinity;
  for (const [, y] of P) { if (y < minY) minY = y; if (y > maxY) maxY = y; }
  const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(H - 1, Math.ceil(maxY));
  for (let y = y0; y <= y1; y++) {
    const xs: number[] = [];
    for (let i = 0; i < P.length; i++) {
      const [x1, yy1] = P[i];
      const [x2, yy2] = P[(i + 1) % P.length];
      if ((yy1 <= y && yy2 > y) || (yy2 <= y && yy1 > y)) {
        xs.push(x1 + ((y - yy1) / (yy2 - yy1)) * (x2 - x1));
      }
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.floor(xs[k])), xb = Math.min(W - 1, Math.ceil(xs[k + 1]));
      for (let x = xa; x <= xb; x++) blendPx(x, y, c, a);
    }
  }
}

function thickLine(x1: number, y1: number, x2: number, y2: number, wdt: number, c: RGB, a = 1): void {
  const X1 = x1 * SS, Y1 = y1 * SS, X2 = x2 * SS, Y2 = y2 * SS, R = (wdt / 2) * SS;
  const x0 = Math.max(0, Math.floor(Math.min(X1, X2) - R)), x1b = Math.min(W - 1, Math.ceil(Math.max(X1, X2) + R));
  const y0 = Math.max(0, Math.floor(Math.min(Y1, Y2) - R)), y1b = Math.min(H - 1, Math.ceil(Math.max(Y1, Y2) + R));
  const dx = X2 - X1, dy = Y2 - Y1;
  const len2 = dx * dx + dy * dy || 1;
  for (let y = y0; y <= y1b; y++) {
    for (let x = x0; x <= x1b; x++) {
      let t = ((x - X1) * dx + (y - Y1) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const px = X1 + t * dx, py = Y1 + t * dy;
      const ddx = x - px, ddy = y - py;
      if (ddx * ddx + ddy * ddy <= R * R) blendPx(x, y, c, a);
    }
  }
}

// Stroke an elliptical arc by stamping small circles along it.
function arcStroke(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, wdt: number, c: RGB, alpha = 1): void {
  const steps = Math.max(24, Math.floor(Math.abs(a1 - a0) * 60));
  for (let i = 0; i <= steps; i++) {
    const t = a0 + ((a1 - a0) * i) / steps;
    fillCircle(cx + Math.cos(t) * rx, cy + Math.sin(t) * ry, wdt / 2, c, alpha);
  }
}

// Soft radial glow (alpha falls off quadratically).
function glow(cx: number, cy: number, r: number, c: RGB, maxA: number): void {
  const X = cx * SS, Y = cy * SS, R = r * SS;
  const x0 = Math.max(0, Math.floor(X - R)), x1 = Math.min(W - 1, Math.ceil(X + R));
  const y0 = Math.max(0, Math.floor(Y - R)), y1 = Math.min(H - 1, Math.ceil(Y + R));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - X) / R, dy = (y - Y) / R;
      const d2 = dx * dx + dy * dy;
      if (d2 < 1) blendPx(x, y, c, maxA * (1 - d2) * (1 - d2));
    }
  }
}

function roundedRect(x: number, y: number, w: number, h: number, r: number, c: RGB, a = 1): void {
  fillEllipse(x + r, y + r, r, r, c, a);
  fillEllipse(x + w - r, y + r, r, r, c, a);
  fillEllipse(x + r, y + h - r, r, r, c, a);
  fillEllipse(x + w - r, y + h - r, r, r, c, a);
  fillPolygon([[x + r, y], [x + w - r, y], [x + w - r, y + h], [x + r, y + h]], c, a);
  fillPolygon([[x, y + r], [x + w, y + r], [x + w, y + h - r], [x, y + h - r]], c, a);
}

function heart(cx: number, cy: number, s: number, c: RGB, a = 1): void {
  fillCircle(cx - s * 0.42, cy - s * 0.18, s * 0.46, c, a);
  fillCircle(cx + s * 0.42, cy - s * 0.18, s * 0.46, c, a);
  fillPolygon(
    [[cx - s * 0.82, cy - s * 0.05], [cx + s * 0.82, cy - s * 0.05], [cx, cy + s * 0.95]],
    c, a,
  );
}

// ---------- palette ----------
const CREAM_TOP = hex("#ffe9c4");
const PEACH_BOT = hex("#f6c48d");
const FLOOR = hex("#e8a97e");
const SUN = hex("#fff3d6");
const WINDOW = hex("#fff8e6");
const WINDOW_FRAME = hex("#d99a68");
const CUSHION = hex("#e88ca0");
const CUSHION_DARK = hex("#d16d86");
const CUSHION_LIGHT = hex("#f4b3c2");
const FUR = hex("#f7a856");       // ginger kitten
const FUR_DARK = hex("#e8893a");
const FUR_DEEP = hex("#d9772e");
const MUZZLE = hex("#fff1dd");
const PINK = hex("#ff9fb2");
const PINK_DEEP = hex("#f27d95");
const NOSE = hex("#ff7d9c");
const INK = hex("#5b3a2e");       // warm brown line colour
const HAT = hex("#7fc8bc");       // teal knitted hat
const HAT_DARK = hex("#5aa89b");
const HAT_LIGHT = hex("#a8ddd3");
const FISH = hex("#5db9d6");      // plush fish
const FISH_DARK = hex("#3f97b8");
const FISH_BELLY = hex("#cdeefb");
const YARN = hex("#c99be0");
const YARN_DARK = hex("#a878c9");
const POT = hex("#d97757");
const POT_DARK = hex("#bc5a3c");
const LEAF = hex("#7cb668");
const LEAF_DARK = hex("#5c9450");
const WHITE = hex("#ffffff");

// ---------- background: warm vertical gradient ----------
for (let y = 0; y < H; y++) {
  const t = y / (H - 1);
  const r = CREAM_TOP[0] + (PEACH_BOT[0] - CREAM_TOP[0]) * t;
  const g = CREAM_TOP[1] + (PEACH_BOT[1] - CREAM_TOP[1]) * t;
  const b = CREAM_TOP[2] + (PEACH_BOT[2] - CREAM_TOP[2]) * t;
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    fb[i] = r; fb[i + 1] = g; fb[i + 2] = b; fb[i + 3] = 255;
  }
}

// Window light, upper left: glowing panel + frame cross.
glow(300, 250, 520, SUN, 0.55);
roundedRect(90, 70, 400, 380, 36, WINDOW, 0.85);
thickLine(290, 78, 290, 442, 14, WINDOW_FRAME, 0.8);
thickLine(98, 260, 482, 260, 14, WINDOW_FRAME, 0.8);
roundedRect(90, 70, 400, 380, 36, WINDOW_FRAME, 0.0); // no-op keep shape order stable
// soft sun disc in the window
fillCircle(185, 165, 52, hex("#ffd97a"), 0.9);
glow(185, 165, 130, hex("#ffd97a"), 0.35);

// Floor band.
fillPolygon([[0, 800], [1024, 800], [1024, 1024], [0, 1024]], FLOOR, 1);
fillPolygon([[0, 800], [1024, 800], [1024, 822], [0, 822]], hex("#f0bc94"), 1);

// ---------- potted plant, left ----------
fillEllipse(125, 905, 90, 18, hex("#c97e52"), 0.45); // pot shadow
fillPolygon([[68, 788], [182, 788], [166, 902], [84, 902]], POT, 1);
fillPolygon([[68, 788], [182, 788], [177, 822], [73, 822]], POT_DARK, 1);
fillEllipse(125, 788, 58, 10, hex("#8a5a3b"), 1); // soil
// leaves (tall enough to read above the cushion)
fillEllipse(92, 718, 20, 58, LEAF_DARK, 1);
fillEllipse(125, 688, 23, 70, LEAF, 1);
fillEllipse(160, 720, 19, 54, LEAF_DARK, 1);
fillEllipse(108, 740, 16, 38, LEAF, 1);
fillEllipse(144, 742, 15, 36, LEAF, 1);
thickLine(125, 786, 125, 672, 7, LEAF_DARK, 1);

// ---------- round cushion ----------
fillEllipse(512, 880, 400, 95, hex("#c97e52"), 0.4); // ground shadow
fillEllipse(512, 815, 395, 120, CUSHION_DARK, 1);
fillEllipse(512, 800, 395, 118, CUSHION, 1);
fillEllipse(512, 782, 340, 92, CUSHION_LIGHT, 0.85);
// cushion stitching dashes
for (let i = 0; i < 26; i++) {
  const t = (i / 26) * Math.PI * 2;
  const x = 512 + Math.cos(t) * 352;
  const y = 798 + Math.sin(t) * 100;
  if (y > 798) fillCircle(x, y, 5, CUSHION_DARK, 0.7);
}

// ---------- kitten body (curled, sleeping) ----------
// tail curling around the front
arcStroke(300, 745, 120, 62, Math.PI * 0.55, Math.PI * 1.75, 46, FUR_DARK, 1);
arcStroke(300, 745, 120, 62, Math.PI * 0.55, Math.PI * 1.75, 30, FUR, 1);
// tail stripes
for (let i = 0; i < 4; i++) {
  const t = Math.PI * (0.75 + i * 0.22);
  const x = 300 + Math.cos(t) * 120, y = 745 + Math.sin(t) * 62;
  fillCircle(x, y, 13, FUR_DEEP, 0.55);
}
// body
fillEllipse(520, 720, 300, 150, FUR_DARK, 1);
fillEllipse(520, 705, 295, 145, FUR, 1);
// body soft shading + stripes
fillEllipse(650, 680, 150, 80, FUR_DEEP, 0.28);
fillEllipse(395, 665, 110, 62, hex("#ffbe78"), 0.5);
for (let i = 0; i < 3; i++) {
  arcStroke(640 + i * 52, 640, 30, 58, Math.PI * 1.05, Math.PI * 1.95, 13, FUR_DEEP, 0.5);
}
// back paw peeking out
fillEllipse(760, 800, 62, 34, FUR, 1);
fillEllipse(760, 792, 56, 28, hex("#ffbe78"), 0.6);
thickLine(738, 782, 738, 800, 5, FUR_DEEP, 0.6);
thickLine(762, 780, 762, 798, 5, FUR_DEEP, 0.6);

// ---------- plush fish being hugged (forward, under the chin) ----------
fillEllipse(465, 772, 142, 68, FISH_DARK, 1);
fillEllipse(465, 765, 140, 66, FISH, 1);
// tail fin
fillPolygon([[592, 765], [668, 718], [668, 812]], FISH_DARK, 1);
fillPolygon([[592, 765], [660, 726], [660, 805]], FISH, 1);
// belly
fillEllipse(448, 788, 96, 40, FISH_BELLY, 0.95);
// gill curve + stitched eye + smile (clear of the paws)
arcStroke(408, 765, 28, 44, -Math.PI * 0.45, Math.PI * 0.45, 6, FISH_DARK, 0.9);
fillCircle(384, 754, 8.5, INK, 1);
fillCircle(381, 751, 2.8, WHITE, 1);
arcStroke(380, 769, 14, 10, Math.PI * 0.15, Math.PI * 0.85, 5, INK, 0.9);
// little fin
fillEllipse(508, 800, 32, 16, FISH_DARK, 0.9);

// front paws draped over the top edge of the fish
fillEllipse(400, 718, 52, 30, FUR, 1);
fillEllipse(400, 711, 46, 25, hex("#ffbe78"), 0.55);
fillEllipse(560, 706, 54, 31, FUR, 1);
fillEllipse(560, 699, 48, 26, hex("#ffbe78"), 0.55);
thickLine(387, 700, 387, 718, 5, FUR_DEEP, 0.55);
thickLine(410, 699, 410, 717, 5, FUR_DEEP, 0.55);
thickLine(547, 688, 547, 706, 5, FUR_DEEP, 0.55);
thickLine(571, 687, 571, 705, 5, FUR_DEEP, 0.55);

// ---------- head (big, soft, front and centre) ----------
const HX = 512, HY = 470;
// ears (behind head, tall enough to peek past the hat)
fillPolygon([[296, 335], [326, 138], [448, 262]], FUR_DARK, 1);
fillPolygon([[728, 335], [698, 138], [576, 262]], FUR_DARK, 1);
fillPolygon([[319, 308], [338, 182], [420, 268]], FUR, 1);
fillPolygon([[705, 308], [686, 182], [604, 268]], FUR, 1);
fillPolygon([[333, 290], [345, 208], [400, 266]], PINK, 1);
fillPolygon([[691, 290], [679, 208], [624, 266]], PINK, 1);
// head base
fillEllipse(HX, HY, 262, 228, FUR_DARK, 1);
fillEllipse(HX, HY - 10, 258, 224, FUR, 1);
// cheek fluff
fillCircle(268, 540, 58, FUR, 1);
fillCircle(756, 540, 58, FUR, 1);
fillCircle(292, 600, 44, FUR, 1);
fillCircle(732, 600, 44, FUR, 1);
// forehead stripes
arcStroke(HX - 62, 300, 16, 40, Math.PI * 1.02, Math.PI * 1.98, 14, FUR_DEEP, 0.55);
arcStroke(HX, 292, 16, 44, Math.PI * 1.02, Math.PI * 1.98, 15, FUR_DEEP, 0.55);
arcStroke(HX + 62, 300, 16, 40, Math.PI * 1.02, Math.PI * 1.98, 14, FUR_DEEP, 0.55);
// soft top light
fillEllipse(HX - 70, 360, 150, 80, hex("#ffc98c"), 0.45);
// muzzle
fillEllipse(HX, 575, 132, 88, MUZZLE, 1);
fillEllipse(HX, 560, 118, 74, hex("#fff8ec"), 0.9);
// blush cheeks
fillEllipse(HX - 168, 545, 52, 30, PINK, 0.55);
fillEllipse(HX + 168, 545, 52, 30, PINK, 0.55);
fillEllipse(HX - 168, 540, 36, 20, PINK_DEEP, 0.35);
fillEllipse(HX + 168, 540, 36, 20, PINK_DEEP, 0.35);
// closed happy eyes (gentle downward arcs)
arcStroke(HX - 105, 468, 44, 30, Math.PI * 1.08, Math.PI * 1.92, 11, INK, 1);
arcStroke(HX + 105, 468, 44, 30, Math.PI * 1.08, Math.PI * 1.92, 11, INK, 1);
// tiny lash flicks
thickLine(HX - 148, 462, HX - 160, 452, 7, INK, 1);
thickLine(HX + 148, 462, HX + 160, 452, 7, INK, 1);
// tiny pink nose
fillPolygon([[HX - 17, 540], [HX + 17, 540], [HX, 560]], NOSE, 1);
fillCircle(HX - 6, 545, 4, hex("#ffc2d1"), 0.9);
// mouth: small "w" under the nose
arcStroke(HX - 13, 562, 13, 10, Math.PI * 0.05, Math.PI * 0.95, 6, INK, 1);
arcStroke(HX + 13, 562, 13, 10, Math.PI * 0.05, Math.PI * 0.95, 6, INK, 1);
// whiskers
const whisk: Array<[number, number, number, number]> = [
  [HX - 120, 545, HX - 235, 522],
  [HX - 122, 562, HX - 240, 562],
  [HX - 118, 579, HX - 228, 600],
  [HX + 120, 545, HX + 235, 522],
  [HX + 122, 562, HX + 240, 562],
  [HX + 118, 579, HX + 228, 600],
];
for (const [x1, y1, x2, y2] of whisk) thickLine(x1, y1, x2, y2, 4.5, hex("#fff6ea"), 0.95);
// soft chin shadow so the head reads apart from the body (shallow crescent, stays off the fish)
arcStroke(HX, 618, 205, 68, Math.PI * 0.22, Math.PI * 0.78, 17, FUR_DEEP, 0.2);
// forehead fur speckles (seeded, subtle)
for (let i = 0; i < 60; i++) {
  const x = HX - 190 + rnd() * 380;
  const y = 300 + rnd() * 130;
  fillCircle(x, y, 2.2, FUR_DEEP, 0.16);
}

// ---------- too-big knitted hat, tilted, perched high so the ears show ----------
// brim band across the upper forehead (drawn after head so it sits on top)
fillPolygon([[288, 318], [698, 238], [718, 312], [308, 396]], HAT_DARK, 1);
fillPolygon([[288, 318], [698, 238], [710, 296], [302, 376]], HAT, 1);
// ribbing on the brim
for (let i = 0; i < 11; i++) {
  const t = i / 10;
  const x = 316 + t * 380;
  const yTop = 314 - t * 72;
  thickLine(x, yTop, x + 9, yTop + 64, 7, HAT_DARK, 0.55);
}
// hat dome (tilted lump, smaller and higher than the head)
fillEllipse(502, 222, 208, 104, HAT_DARK, 1);
fillEllipse(496, 212, 204, 100, HAT, 1);
fillEllipse(436, 178, 118, 52, HAT_LIGHT, 0.55);
// knit rows on the dome
for (let i = 0; i < 3; i++) {
  arcStroke(496, 238 - i * 30, 182 - i * 24, 78 - i * 14, Math.PI * 1.08, Math.PI * 1.92, 7, HAT_DARK, 0.4);
}
// floppy tip drooping to the right with a pom-pom
fillEllipse(688, 222, 80, 48, HAT, 1);
fillEllipse(718, 268, 56, 42, HAT, 1);
fillEllipse(718, 261, 50, 36, HAT_LIGHT, 0.35);
// pom-pom (fluffy cluster of seeded small circles)
for (let i = 0; i < 46; i++) {
  const ang = rnd() * Math.PI * 2;
  const rr = rnd() * 38;
  fillCircle(742 + Math.cos(ang) * rr, 298 + Math.sin(ang) * rr * 0.85, 12 + rnd() * 9, hex("#ffd9a0"), 1);
}
fillCircle(742, 298, 28, hex("#ffcf87"), 1);
fillCircle(731, 287, 11, hex("#ffe3b3"), 0.9);

// ---------- ball of yarn, bottom right ----------
fillEllipse(862, 912, 96, 20, hex("#c97e52"), 0.45);
fillCircle(862, 838, 84, YARN_DARK, 1);
fillCircle(862, 832, 82, YARN, 1);
fillCircle(832, 800, 34, hex("#dcbdf2"), 0.7);
// wrap curves
arcStroke(862, 832, 62, 62, Math.PI * 0.1, Math.PI * 1.1, 7, YARN_DARK, 0.8);
arcStroke(862, 832, 62, 62, Math.PI * 1.1, Math.PI * 2.1, 7, YARN_DARK, 0.8);
arcStroke(862, 832, 80, 44, Math.PI * 0.05, Math.PI * 0.95, 7, YARN_DARK, 0.7);
arcStroke(862, 832, 44, 80, Math.PI * 1.05, Math.PI * 1.95, 7, YARN_DARK, 0.7);
arcStroke(862, 832, 74, 74, Math.PI * 0.55, Math.PI * 1.45, 6, hex("#dcbdf2"), 0.8);
// loose strand wandering toward the kitten's paw
arcStroke(720, 880, 90, 34, Math.PI * 1.05, Math.PI * 1.95, 7, YARN_DARK, 0.9);
arcStroke(720, 880, 90, 34, Math.PI * 1.05, Math.PI * 1.95, 4, YARN, 0.95);
thickLine(782, 862, 800, 884, 6, YARN_DARK, 0.9);

// ---------- dreamy accents: floating hearts + Zzz ----------
// "Z" letters drawn from line segments (code-rendered, no font file)
function drawZ(cx: number, cy: number, s: number, c: RGB, a: number): void {
  thickLine(cx - s, cy - s, cx + s, cy - s, s * 0.34, c, a);
  thickLine(cx + s, cy - s, cx - s, cy + s, s * 0.34, c, a);
  thickLine(cx - s, cy + s, cx + s, cy + s, s * 0.34, c, a);
}
drawZ(872, 292, 26, hex("#b07cc6"), 0.85);
drawZ(914, 232, 19, hex("#b07cc6"), 0.7);
drawZ(944, 186, 13, hex("#b07cc6"), 0.55);
heart(150, 560, 26, PINK_DEEP, 0.75);
heart(880, 470, 22, PINK_DEEP, 0.7);
heart(120, 660, 16, PINK, 0.7);
// tiny sparkle stars
function sparkle(cx: number, cy: number, s: number, c: RGB, a: number): void {
  thickLine(cx - s, cy, cx + s, cy, 5, c, a);
  thickLine(cx, cy - s, cx, cy + s, 5, c, a);
  fillCircle(cx, cy, 4, c, a);
}
sparkle(640, 120, 16, hex("#ffb84d"), 0.8);
sparkle(120, 470, 12, hex("#ffb84d"), 0.7);
sparkle(920, 600, 13, hex("#ffb84d"), 0.65);

// warm vignette to keep the frame cosy and full
glow(512, 500, 760, hex("#ffdfae"), 0.10);

// ---------- downsample SSxSS -> 1024x1024 RGB ----------
const out = new Uint8Array(OUT_W * OUT_H * 3);
for (let oy = 0; oy < OUT_H; oy++) {
  for (let ox = 0; ox < OUT_W; ox++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < SS; dy++) {
      for (let dx = 0; dx < SS; dx++) {
        const i = ((oy * SS + dy) * W + (ox * SS + dx)) * 4;
        r += fb[i]; g += fb[i + 1]; b += fb[i + 2];
      }
    }
    const n = SS * SS;
    const o = (oy * OUT_W + ox) * 3;
    out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n);
  }
}

// ---------- PNG encoder (filter 0 + zlib + CRC32, stdlib only) ----------
const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

const raw = Buffer.alloc(OUT_H * (1 + OUT_W * 3));
for (let y = 0; y < OUT_H; y++) {
  raw[y * (1 + OUT_W * 3)] = 0; // filter: none
  raw.set(out.subarray(y * OUT_W * 3, (y + 1) * OUT_W * 3), y * (1 + OUT_W * 3) + 1);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(OUT_W, 0);
ihdr.writeUInt32BE(OUT_H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // colour type: truecolour RGB
ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", new Uint8Array(0)),
]);

mkdirSync("/output", { recursive: true });
writeFileSync("/output/entry.png", png);
console.log(`wrote /output/entry.png (${png.length} bytes, ${OUT_W}x${OUT_H})`);
