/**
 * Museum-grade Trống Đồng Đông Sơn & Chim Lạc Lạc Việt SVG background tapestry
 * rendered behind every Screen.
 * Uses precomputed batched vector <Path> strings (zero SVG <defs> IDs and ~80%
 * fewer DOM nodes than individual circle/line elements) for smooth 60fps across
 * Web, iOS, and Android.
 */

import { memo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import Svg, { Circle, G, Line, Path } from 'react-native-svg';

import type { WallpaperPattern } from '@/constants/decor-meta';
import { useIsDark, useTheme } from '@/hooks/use-theme';

type WallpaperLayerProps = {
  pattern: WallpaperPattern;
};

const DEG_TO_RAD = Math.PI / 180;

function polar(cx: number, cy: number, r: number, angleDeg: number): [number, number] {
  const rad = angleDeg * DEG_TO_RAD;
  return [
    Math.round((cx + r * Math.cos(rad)) * 100) / 100,
    Math.round((cy + r * Math.sin(rad)) * 100) / 100,
  ];
}

function circlePathSegment(cx: number, cy: number, r: number): string {
  const x0 = Math.round((cx - r) * 100) / 100;
  const d = Math.round(r * 2 * 100) / 100;
  return `M${x0},${cy}a${r},${r} 0 1,0 ${d},0a${r},${r} 0 1,0 -${d},0`;
}

function buildCirclesBatchPath(points: [number, number][], r: number): string {
  return points.map(([cx, cy]) => circlePathSegment(cx, cy, r)).join(' ');
}

function buildConcentricRingsPath(cx: number, cy: number, radii: number[]): string {
  return radii.map((r) => circlePathSegment(cx, cy, r)).join(' ');
}

/**
 * Generates an N-pointed Đông Sơn sacred sun star path (`Ngôi sao mặt trời Đông Sơn`).
 */
function buildSunStarPath(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  points: number,
  rotationDeg = -90,
): string {
  const step = 360 / points;
  const cmds: string[] = [];
  for (let i = 0; i < points; i += 1) {
    const outerAngle = rotationDeg + i * step;
    const innerAngle = outerAngle + step / 2;
    const [ox, oy] = polar(cx, cy, outerR, outerAngle);
    const [ix, iy] = polar(cx, cy, innerR, innerAngle);
    cmds.push(`${i === 0 ? 'M' : 'L'}${ox},${oy}`);
    cmds.push(`L${ix},${iy}`);
  }
  cmds.push('Z');
  return cmds.join(' ');
}

/**
 * Generates radial peacock-feather triangular rays (`Hoa văn lông công`) between sun star points.
 */
function buildPeacockFeatherRays(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  points: number,
  rotationDeg = -90,
): string {
  const step = 360 / points;
  const cmds: string[] = [];
  for (let i = 0; i < points; i += 1) {
    const midAngle = rotationDeg + i * step + step / 2;
    const [p1x, p1y] = polar(cx, cy, innerR, midAngle - step * 0.22);
    const [tipX, tipY] = polar(cx, cy, outerR, midAngle);
    const [p2x, p2y] = polar(cx, cy, innerR, midAngle + step * 0.22);
    cmds.push(`M${p1x},${p1y} L${tipX},${tipY} L${p2x},${p2y} Z`);
  }
  return cmds.join(' ');
}

/**
 * Generates a concentric sawtooth geometric ring (`Hoa văn răng cưa Đông Sơn`).
 */
function buildCircularSawtoothPath(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  teethCount: number,
  pointOutward = true,
): string {
  const step = 360 / teethCount;
  const cmds: string[] = [];
  const baseR = pointOutward ? innerR : outerR;
  const peakR = pointOutward ? outerR : innerR;
  for (let i = 0; i < teethCount; i += 1) {
    const a1 = i * step;
    const aMid = a1 + step * 0.5;
    const a2 = a1 + step;
    const [x1, y1] = polar(cx, cy, baseR, a1);
    const [xm, ym] = polar(cx, cy, peakR, aMid);
    const [x2, y2] = polar(cx, cy, baseR, a2);
    cmds.push(`${i === 0 ? 'M' : 'L'}${x1},${y1} L${xm},${ym} L${x2},${y2}`);
  }
  cmds.push('Z');
  return cmds.join(' ');
}

/**
 * Generates radial hatch spokes between two concentric radii.
 */
function buildRadialTicksPath(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  count: number,
  offsetDeg = 0,
): string {
  const step = 360 / count;
  const cmds: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = offsetDeg + i * step;
    const [x1, y1] = polar(cx, cy, innerR, angle);
    const [x2, y2] = polar(cx, cy, outerR, angle);
    cmds.push(`M${x1},${y1} L${x2},${y2}`);
  }
  return cmds.join(' ');
}

/**
 * Generates tangential circle coordinates (`Hoa văn vòng tròn tiếp tuyến có chấm tâm`).
 */
function buildTangentialCircles(
  cx: number,
  cy: number,
  ringR: number,
  count: number,
): [number, number][] {
  const step = 360 / count;
  const pts: [number, number][] = [];
  for (let i = 0; i < count; i += 1) {
    pts.push(polar(cx, cy, ringR, i * step));
  }
  return pts;
}

/**
 * Generates an S-scroll connecting tangent line path around a tangential circle ring.
 */
function buildTangentLinkPath(
  cx: number,
  cy: number,
  ringR: number,
  circleR: number,
  count: number,
): string {
  const step = 360 / count;
  const cmds: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const a1 = i * step;
    const a2 = (i + 1) * step;
    const [x1, y1] = polar(cx, cy, ringR + circleR * 0.7, a1 + step * 0.2);
    const [x2, y2] = polar(cx, cy, ringR - circleR * 0.7, a2 - step * 0.2);
    cmds.push(`M${x1},${y1} L${x2},${y2}`);
  }
  return cmds.join(' ');
}

/**
 * Generates a horizontal geometric sawtooth frieze band (`Dải hoa văn răng cưa ngang`).
 */
function buildHorizontalSawtoothBand(
  xStart: number,
  xEnd: number,
  yBase: number,
  height: number,
  toothWidth: number,
): string {
  const cmds: string[] = [`M${xStart},${yBase}`];
  for (let x = xStart; x < xEnd; x += toothWidth) {
    const mid = x + toothWidth * 0.5;
    const next = x + toothWidth;
    cmds.push(`L${mid},${yBase + height} L${next},${yBase}`);
  }
  return cmds.join(' ');
}

/**
 * Authentic Đông Sơn Chim Lạc silhouette + feather detail paths centered at local (0, 0).
 */
const CHIM_LAC_BODY_PATH =
  'M 24,-1 L 12,-2.2 C 7,-2.5 3,-5 -2,-4 C -8,-3 -14,-1.5 -26,-3.5 L -21,-0.5 L -28,1.5 L -20,2.2 L -25,5 C -14,3.5 -7,2.8 -1,2.5 C 5,2.2 10,1.2 13,0.4 Z';
const CHIM_LAC_CREST_PATH =
  'M 11,-2.2 C 6,-6.5 -1,-10.5 -10,-12.5 C -4,-8.5 1,-5.5 6,-2.5 M 9,-1.8 C 3,-5 -4,-7.5 -12,-8.5';
const CHIM_LAC_WINGS_PATH =
  'M 3,-3.2 C 1,-11 -5,-19 -16,-24 C -11,-17 -7,-10 -5,-3.2 Z M 1,2.2 C -1,10 -7,17 -17,22 C -12,15 -8,9 -6,2.2 Z';
const CHIM_LAC_FEATHER_RAYS_PATH =
  'M -1,-7 L -11,-12 M -3,-11 L -13,-16 M -5,-15 L -15,-20 M -2,6 L -11,11 M -4,10 L -13,15 M -6,14 L -15,19 M -14,3 L -22,9';

// Precomputed Primary Trống Đồng Mandala at (180, 250)
const MAIN_INNER_TC = buildTangentialCircles(180, 250, 55, 20);
const MAIN_INNER_TC_EVEN = MAIN_INNER_TC.filter((_, i) => i % 2 === 0);
const MAIN_INNER_TC_ODD = MAIN_INNER_TC.filter((_, i) => i % 2 === 1);
const MAIN_OUTER_TC = buildTangentialCircles(180, 250, 154, 28);
const MAIN_DIVIDERS = Array.from({ length: 6 }, (_, idx) => {
  const angleDeg = idx * 60 - 30;
  const [x1, y1] = polar(180, 250, 102, angleDeg);
  const [x2, y2] = polar(180, 250, 130, angleDeg);
  const [xm, ym] = polar(180, 250, 116, angleDeg);
  return { x1, y1, x2, y2, xm, ym };
});
const MAIN_CARDINALS = [0, 90, 180, 270].map((angleDeg) => polar(180, 250, 168, angleDeg));

const MAIN_DRUM = {
  cx: 180,
  cy: 250,
  ringsBronzeThin: buildConcentricRingsPath(180, 250, [34, 64, 84, 148]),
  ringsBronzeThick: buildConcentricRingsPath(180, 250, [134, 168]),
  ringsCrimsonThin: buildConcentricRingsPath(180, 250, [46, 98, 160]),
  sunStar14: buildSunStarPath(180, 250, 28, 10.5, 14, -90),
  peacockRays14: buildPeacockFeatherRays(180, 250, 14, 31, 14, -90),
  innerTicks36: buildRadialTicksPath(180, 250, 35, 45, 36),
  innerTangentLinks: buildTangentLinkPath(180, 250, 55, 4.2, 20),
  innerTcEvenRings: buildCirclesBatchPath(MAIN_INNER_TC_EVEN, 4.4),
  innerTcOddRings: buildCirclesBatchPath(MAIN_INNER_TC_ODD, 4.4),
  innerTcEvenDots: buildCirclesBatchPath(MAIN_INNER_TC_EVEN, 1.3),
  innerTcOddDots: buildCirclesBatchPath(MAIN_INNER_TC_ODD, 1.3),
  innerSawtoothOut: buildCircularSawtoothPath(180, 250, 65, 76, 36, true),
  innerSawtoothIn: buildCircularSawtoothPath(180, 250, 74, 84, 36, false),
  midTicks48: buildRadialTicksPath(180, 250, 85, 97, 48, 3.75),
  dividerLines: MAIN_DIVIDERS.map((d) => `M${d.x1},${d.y1} L${d.x2},${d.y2}`).join(' '),
  dividerDots: buildCirclesBatchPath(
    MAIN_DIVIDERS.map((d) => [d.xm, d.ym] as [number, number]),
    2.4,
  ),
  outerSawtooth: buildCircularSawtoothPath(180, 250, 135, 147, 48, true),
  outerTangentLinks: buildTangentLinkPath(180, 250, 154, 3.5, 28),
  outerTcRings: buildCirclesBatchPath(MAIN_OUTER_TC, 3.5),
  outerTcDots: buildCirclesBatchPath(MAIN_OUTER_TC, 1.0),
  rimTicks72: buildRadialTicksPath(180, 250, 161, 168, 72),
  cardinalOuter: buildCirclesBatchPath(MAIN_CARDINALS, 5.2),
  cardinalInner: buildCirclesBatchPath(MAIN_CARDINALS, 2),
  orbitBirds: Array.from({ length: 6 }, (_, idx) => {
    const angleDeg = idx * 60 - 60;
    const [bx, by] = polar(180, 250, 116, angleDeg);
    return { bx, by, headingDeg: angleDeg - 90 };
  }),
};

// Precomputed Secondary Partial Trống Đồng Wheel at (320, 620)
const SECOND_TC = buildTangentialCircles(320, 620, 48, 16);
const SECOND_DRUM = {
  cx: 320,
  cy: 620,
  ringsBronzeThin: buildConcentricRingsPath(320, 620, [26, 57]),
  ringsBronzeThick: buildConcentricRingsPath(320, 620, [101, 129]),
  ringsCrimsonThin: buildConcentricRingsPath(320, 620, [39, 71, 116]),
  sunStar12: buildSunStarPath(320, 620, 22, 8.5, 12, -90),
  peacockRays12: buildPeacockFeatherRays(320, 620, 11, 25, 12, -90),
  innerTicks24: buildRadialTicksPath(320, 620, 28, 38, 24),
  tcRings: buildCirclesBatchPath(SECOND_TC, 3.8),
  tcDots: buildCirclesBatchPath(SECOND_TC, 1.1),
  sawtoothRing: buildCircularSawtoothPath(320, 620, 58, 70, 30, true),
  outerSawtoothRing: buildCircularSawtoothPath(320, 620, 102, 114, 36, false),
  outerRimTicks: buildRadialTicksPath(320, 620, 118, 128, 48),
  orbitBirds: Array.from({ length: 4 }, (_, idx) => {
    const angleDeg = idx * 90 - 135;
    const [bx, by] = polar(320, 620, 86, angleDeg);
    return { bx, by, headingDeg: angleDeg - 90 };
  }),
};

// Precomputed Majestic Flock of Chim Lạc soaring across the sky
const SKY_CHIM_LAC_FLOCK: {
  x: number;
  y: number;
  scale: number;
  angle: number;
  isCrimson?: boolean;
}[] = [
  { x: 54, y: 66, scale: 1.05, angle: -12 },
  { x: 132, y: 58, scale: 0.76, angle: -8, isCrimson: true },
  { x: 292, y: 74, scale: 1.12, angle: -16 },
  { x: 34, y: 158, scale: 0.82, angle: -18, isCrimson: true },
  { x: 328, y: 176, scale: 0.85, angle: -10 },
  { x: 318, y: 392, scale: 0.96, angle: -15, isCrimson: true },
  { x: 58, y: 446, scale: 1.15, angle: -12 },
  { x: 146, y: 472, scale: 0.84, angle: -9 },
  { x: 248, y: 496, scale: 0.92, angle: -14 },
  { x: 78, y: 584, scale: 1.02, angle: -11, isCrimson: true },
  { x: 184, y: 632, scale: 0.88, angle: -15 },
  { x: 46, y: 656, scale: 0.78, angle: -7 },
];

// Ancient Đông Sơn Cloud & Wave Scrolls (`Vân mây Lạc Việt`) batched into 3 paths
const LAC_VIET_CLOUD_SCROLLS = [
  'M -10,88 C 35,72 80,100 130,84 C 175,70 215,96 268,80 C 310,68 340,86 372,76',
  'M -10,428 C 48,410 102,442 162,424 C 222,406 274,438 370,416',
  'M -10,524 C 55,542 118,508 182,526 C 246,544 306,512 370,528',
  'M -10,668 C 42,654 96,678 154,664 C 212,650 264,674 370,658',
];
const CLOUD_SOLID_PATH = `${LAC_VIET_CLOUD_SCROLLS[0]} ${LAC_VIET_CLOUD_SCROLLS[2]}`;
const CLOUD_DASHED_PATH = `${LAC_VIET_CLOUD_SCROLLS[1]} ${LAC_VIET_CLOUD_SCROLLS[3]}`;
const CLOUD_ALL_PATH = LAC_VIET_CLOUD_SCROLLS.join(' ');

// Top & Bottom Horizontal Geometric Sawtooth Friezes
const TOP_SAWTOOTH_BAND = buildHorizontalSawtoothBand(-6, 366, 18, 9, 12);
const TOP_SAWTOOTH_INVERT = buildHorizontalSawtoothBand(-6, 366, 34, -7, 12);
const BOTTOM_SAWTOOTH_BAND = buildHorizontalSawtoothBand(-6, 366, 692, 9, 12);
const BOTTOM_SAWTOOTH_INVERT = buildHorizontalSawtoothBand(-6, 366, 708, -7, 12);

const TOP_BORDER_PTS_EVEN: [number, number][] = [];
const TOP_BORDER_PTS_ODD: [number, number][] = [];
for (let idx = 0; idx < 15; idx += 1) {
  const pt: [number, number] = [12 + idx * 24, 43];
  if (idx % 2 === 0) TOP_BORDER_PTS_EVEN.push(pt);
  else TOP_BORDER_PTS_ODD.push(pt);
}
const TOP_BORDER_RINGS_EVEN = buildCirclesBatchPath(TOP_BORDER_PTS_EVEN, 3.8);
const TOP_BORDER_RINGS_ODD = buildCirclesBatchPath(TOP_BORDER_PTS_ODD, 3.8);
const TOP_BORDER_DOTS_EVEN = buildCirclesBatchPath(TOP_BORDER_PTS_EVEN, 1.1);
const TOP_BORDER_DOTS_ODD = buildCirclesBatchPath(TOP_BORDER_PTS_ODD, 1.1);

// Batched Optional Pattern Overlays
function diamondPath(cx: number, cy: number, r: number): string {
  return `M${cx},${cy - r} L${cx + r},${cy} L${cx},${cy + r} L${cx - r},${cy} Z`;
}
function crosshairPath(cx: number, cy: number, arm: number): string {
  return `M${cx - arm},${cy} L${cx + arm},${cy} M${cx},${cy - arm} L${cx},${cy + arm}`;
}
function starPath(cx: number, cy: number, s: number): string {
  const r = 7 * s;
  const i = 2.4 * s;
  return `M${cx},${cy - r} L${cx + i},${cy - i} L${cx + r},${cy} L${cx + i},${cy + i} L${cx},${cy + r} L${cx - i},${cy + i} L${cx - r},${cy} L${cx - i},${cy - i} Z`;
}
function heartPath(cx: number, cy: number, s: number): string {
  const k = 7.5 * s;
  return `M${cx},${cy + k * 0.75} C${cx - k * 1.35},${cy - k * 0.15} ${cx - k * 0.95},${cy - k * 1.15} ${cx},${cy - k * 0.35} C${cx + k * 0.95},${cy - k * 1.15} ${cx + k * 1.35},${cy - k * 0.15} ${cx},${cy + k * 0.75} Z`;
}

const DOTS_PATHS = (() => {
  const ringPrimary: string[] = [];
  const ringSecondary: string[] = [];
  const diamonds: string[] = [];
  const dotBigPrimary: string[] = [];
  const dotBigSecondary: string[] = [];
  const dotSmallPrimary: string[] = [];
  const dotSmallSecondary: string[] = [];
  let idx = 0;
  for (let r = 0; r < 14; r += 1) {
    for (let c = 0; c < 8; c += 1) {
      const cx = 22 + c * 46 + (r % 2 === 0 ? 0 : 23);
      const cy = 24 + r * 52;
      const isSecondary = idx % 3 === 0;
      if (idx % 6 === 0) {
        (isSecondary ? ringSecondary : ringPrimary).push(circlePathSegment(cx, cy, 3.5));
      } else if (idx % 7 === 3) {
        diamonds.push(diamondPath(cx, cy, 3.1));
      } else if (idx % 4 === 0) {
        (isSecondary ? dotBigSecondary : dotBigPrimary).push(circlePathSegment(cx, cy, 2.8));
      } else {
        (isSecondary ? dotSmallSecondary : dotSmallPrimary).push(circlePathSegment(cx, cy, 1.9));
      }
      idx += 1;
    }
  }
  return {
    ringPrimary: ringPrimary.join(' '),
    ringSecondary: ringSecondary.join(' '),
    diamonds: diamonds.join(' '),
    dotBigPrimary: dotBigPrimary.join(' '),
    dotBigSecondary: dotBigSecondary.join(' '),
    dotSmallPrimary: dotSmallPrimary.join(' '),
    dotSmallSecondary: dotSmallSecondary.join(' '),
  };
})();

const GRID_PATHS = (() => {
  const major: string[] = [];
  const minor: string[] = [];
  for (let idx = 0; idx < 13; idx += 1) {
    const x = idx * 30;
    (idx % 3 === 0 ? major : minor).push(`M${x},0 L${x},720`);
  }
  for (let idx = 0; idx < 25; idx += 1) {
    const y = idx * 30;
    (idx % 3 === 0 ? major : minor).push(`M0,${y} L360,${y}`);
  }
  const crossPrimary: string[] = [];
  const crossSecondary: string[] = [];
  const nodes: string[] = [];
  let idx = 0;
  for (let y = 90; y <= 630; y += 90) {
    for (let x = 90; x <= 270; x += 90) {
      (idx % 2 === 0 ? crossPrimary : crossSecondary).push(crosshairPath(x, y, 4));
      if (idx % 3 === 0) {
        nodes.push(`M${x - 2},${y - 2} h4 v4 h-4 Z`);
      }
      idx += 1;
    }
  }
  return {
    major: major.join(' '),
    minor: minor.join(' '),
    crossPrimary: crossPrimary.join(' '),
    crossSecondary: crossSecondary.join(' '),
    nodes: nodes.join(' '),
  };
})();

const STARS: [number, number, number][] = [
  [36, 48, 1.0],
  [124, 30, 0.7],
  [218, 66, 1.15],
  [310, 42, 0.8],
  [68, 148, 0.85],
  [176, 134, 1.2],
  [284, 158, 0.9],
  [340, 212, 0.75],
  [30, 244, 1.1],
  [140, 260, 0.8],
  [248, 240, 1.05],
  [92, 342, 0.95],
  [208, 368, 0.75],
  [316, 336, 1.15],
  [44, 446, 0.85],
  [162, 466, 1.1],
  [272, 444, 0.8],
  [104, 560, 1.0],
  [234, 580, 0.9],
  [330, 540, 0.8],
  [54, 650, 1.1],
  [182, 676, 0.85],
  [298, 660, 1.0],
];

const CONSTELLATION_PAIRS: [number, number][] = [
  [0, 1],
  [1, 2],
  [2, 6],
  [4, 5],
  [5, 6],
  [8, 9],
  [9, 10],
  [11, 12],
  [12, 13],
  [14, 15],
  [15, 16],
  [17, 18],
  [18, 19],
  [20, 21],
];

const STARS_PATHS = (() => {
  const linePrimary: string[] = [];
  const lineSecondary: string[] = [];
  CONSTELLATION_PAIRS.forEach(([aIdx, bIdx], idx) => {
    const a = STARS[aIdx];
    const b = STARS[bIdx];
    if (!a || !b) return;
    (idx % 2 === 0 ? linePrimary : lineSecondary).push(`M${a[0]},${a[1]} L${b[0]},${b[1]}`);
  });
  const starPrimary: string[] = [];
  const starSecondary: string[] = [];
  STARS.forEach(([cx, cy, s], idx) => {
    (idx % 3 === 1 ? starSecondary : starPrimary).push(starPath(cx, cy, s));
  });
  return {
    linePrimary: linePrimary.join(' '),
    lineSecondary: lineSecondary.join(' '),
    starPrimary: starPrimary.join(' '),
    starSecondary: starSecondary.join(' '),
  };
})();

const WAVE_BANDS = [74, 162, 250, 338, 426, 514, 602, 686];
const WAVES_PATHS = {
  primary: WAVE_BANDS.filter((_, i) => i % 2 === 0)
    .map((y) => `M-20,${y} C45,${y - 26} 115,${y + 26} 180,${y} C245,${y - 26} 315,${y + 26} 380,${y}`)
    .join(' '),
  secondary: WAVE_BANDS.filter((_, i) => i % 2 === 1)
    .map((y) => `M-20,${y} C45,${y - 26} 115,${y + 26} 180,${y} C245,${y - 26} 315,${y + 26} 380,${y}`)
    .join(' '),
};

const HEARTS: [number, number, number][] = [
  [52, 68, 0.9],
  [186, 44, 0.75],
  [306, 90, 1.0],
  [112, 182, 0.85],
  [254, 198, 0.95],
  [44, 304, 0.8],
  [178, 318, 1.05],
  [318, 308, 0.85],
  [98, 434, 0.9],
  [244, 448, 0.75],
  [52, 566, 1.0],
  [192, 580, 0.85],
  [312, 558, 0.9],
  [136, 680, 0.8],
  [272, 672, 0.95],
];

const HEARTS_PATHS = (() => {
  const fillPrimary: string[] = [];
  const fillSecondary: string[] = [];
  const strokePrimary: string[] = [];
  const strokeSecondary: string[] = [];
  HEARTS.forEach(([cx, cy, s], idx) => {
    const d = heartPath(cx, cy, s);
    const isPrimary = idx % 2 === 0;
    const isOutline = idx % 4 === 1;
    if (isOutline) {
      (isPrimary ? strokePrimary : strokeSecondary).push(d);
    } else {
      (isPrimary ? fillPrimary : fillSecondary).push(d);
    }
  });
  return {
    fillPrimary: fillPrimary.join(' '),
    fillSecondary: fillSecondary.join(' '),
    strokePrimary: strokePrimary.join(' '),
    strokeSecondary: strokeSecondary.join(' '),
  };
})();

const WEB_CONTAIN_STYLE =
  Platform.OS === 'web' ? ({ contain: 'strict' } as object) : undefined;

export const WallpaperLayer = memo(function WallpaperLayer({ pattern }: WallpaperLayerProps) {
  const theme = useTheme();
  const isDark = useIsDark();

  const bronzeGold = isDark ? '#F59E0B' : '#D97706';
  const brightGold = isDark ? '#FDE047' : '#B45309';
  const lacquerCrimson = '#B91C1C';
  const baseOpacity = isDark ? 0.22 : 0.16;

  const ink = theme.accent || bronzeGold;
  const secondaryInk = theme.purple || lacquerCrimson;
  const patternOpacity = isDark ? 0.11 : 0.09;

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, WEB_CONTAIN_STYLE]}>
      <Svg
        width="100%"
        height="100%"
        viewBox="0 0 360 720"
        preserveAspectRatio="xMidYMid slice">
        {/* 1. TOP & BOTTOM ĐÔNG SƠN FRIEZES (batched paths) */}
        <G opacity={baseOpacity * 0.95}>
          <Line x1={0} y1={16} x2={360} y2={16} stroke={bronzeGold} strokeWidth={1.1} />
          <Path d={TOP_SAWTOOTH_BAND} fill="none" stroke={bronzeGold} strokeWidth={1.1} />
          <Path
            d={TOP_SAWTOOTH_INVERT}
            fill="none"
            stroke={lacquerCrimson}
            strokeWidth={0.85}
            opacity={0.75}
          />
          <Line x1={0} y1={36} x2={360} y2={36} stroke={bronzeGold} strokeWidth={0.85} />
          <Path d={TOP_BORDER_RINGS_EVEN} fill="none" stroke={bronzeGold} strokeWidth={0.9} />
          <Path d={TOP_BORDER_RINGS_ODD} fill="none" stroke={lacquerCrimson} strokeWidth={0.9} />
          <Path d={TOP_BORDER_DOTS_EVEN} fill={brightGold} />
          <Path d={TOP_BORDER_DOTS_ODD} fill={lacquerCrimson} />

          <Line x1={0} y1={690} x2={360} y2={690} stroke={bronzeGold} strokeWidth={0.95} />
          <Path d={BOTTOM_SAWTOOTH_BAND} fill="none" stroke={bronzeGold} strokeWidth={1.1} />
          <Path
            d={BOTTOM_SAWTOOTH_INVERT}
            fill="none"
            stroke={lacquerCrimson}
            strokeWidth={0.85}
            opacity={0.75}
          />
          <Line x1={0} y1={710} x2={360} y2={710} stroke={bronzeGold} strokeWidth={1.1} />
        </G>

        {/* 2. GRAND TRỐNG ĐỒNG ĐÔNG SƠN MANDALA AT (180, 250) */}
        <G opacity={baseOpacity}>
          <Circle
            cx={MAIN_DRUM.cx}
            cy={MAIN_DRUM.cy}
            r={174}
            fill="none"
            stroke={bronzeGold}
            strokeWidth={0.7}
            strokeDasharray="3 5"
            opacity={0.7}
          />
          <Path d={MAIN_DRUM.ringsBronzeThin} fill="none" stroke={bronzeGold} strokeWidth={1.05} />
          <Path d={MAIN_DRUM.ringsBronzeThick} fill="none" stroke={bronzeGold} strokeWidth={1.65} />
          <Path
            d={MAIN_DRUM.ringsCrimsonThin}
            fill="none"
            stroke={lacquerCrimson}
            strokeWidth={1.05}
          />

          <Circle cx={MAIN_DRUM.cx} cy={MAIN_DRUM.cy} r={31} fill={bronzeGold} opacity={0.14} />
          <Path d={MAIN_DRUM.peacockRays14} fill={lacquerCrimson} opacity={0.48} />
          <Path d={MAIN_DRUM.sunStar14} fill={brightGold} stroke={bronzeGold} strokeWidth={1.1} />
          <Circle
            cx={MAIN_DRUM.cx}
            cy={MAIN_DRUM.cy}
            r={8.5}
            fill="none"
            stroke={lacquerCrimson}
            strokeWidth={1.2}
          />
          <Circle cx={MAIN_DRUM.cx} cy={MAIN_DRUM.cy} r={3.8} fill={lacquerCrimson} />

          <Path d={MAIN_DRUM.innerTicks36} stroke={bronzeGold} strokeWidth={0.9} />
          <Path
            d={MAIN_DRUM.innerTangentLinks}
            stroke={bronzeGold}
            strokeWidth={0.8}
            opacity={0.8}
          />
          <Path d={MAIN_DRUM.innerTcEvenRings} fill="none" stroke={bronzeGold} strokeWidth={1} />
          <Path d={MAIN_DRUM.innerTcOddRings} fill="none" stroke={lacquerCrimson} strokeWidth={1} />
          <Path d={MAIN_DRUM.innerTcEvenDots} fill={brightGold} />
          <Path d={MAIN_DRUM.innerTcOddDots} fill={lacquerCrimson} />

          <Path
            d={MAIN_DRUM.innerSawtoothOut}
            fill="none"
            stroke={bronzeGold}
            strokeWidth={1.05}
          />
          <Path
            d={MAIN_DRUM.innerSawtoothIn}
            fill="none"
            stroke={lacquerCrimson}
            strokeWidth={0.9}
            opacity={0.82}
          />
          <Path d={MAIN_DRUM.midTicks48} stroke={bronzeGold} strokeWidth={0.95} />

          <Path
            d={MAIN_DRUM.dividerLines}
            stroke={lacquerCrimson}
            strokeWidth={1.1}
            strokeDasharray="2 2"
          />
          <Path d={MAIN_DRUM.dividerDots} fill={bronzeGold} />

          {MAIN_DRUM.orbitBirds.map((bird, idx) => (
            <G
              key={`main-orbit-bird-${idx}`}
              transform={`translate(${bird.bx}, ${bird.by}) rotate(${bird.headingDeg}) scale(0.95)`}>
              <Path d={CHIM_LAC_WINGS_PATH} fill={bronzeGold} opacity={0.85} />
              <Path
                d={CHIM_LAC_BODY_PATH}
                fill={idx % 2 === 0 ? brightGold : lacquerCrimson}
                stroke={bronzeGold}
                strokeWidth={0.8}
              />
              <Path
                d={CHIM_LAC_CREST_PATH}
                fill="none"
                stroke={brightGold}
                strokeWidth={1.15}
                strokeLinecap="round"
              />
              <Path
                d={CHIM_LAC_FEATHER_RAYS_PATH}
                fill="none"
                stroke={lacquerCrimson}
                strokeWidth={0.85}
                strokeLinecap="round"
              />
            </G>
          ))}

          <Path d={MAIN_DRUM.outerSawtooth} fill="none" stroke={bronzeGold} strokeWidth={1.1} />
          <Path
            d={MAIN_DRUM.outerTangentLinks}
            stroke={lacquerCrimson}
            strokeWidth={0.75}
            opacity={0.75}
          />
          <Path d={MAIN_DRUM.outerTcRings} fill="none" stroke={bronzeGold} strokeWidth={0.95} />
          <Path d={MAIN_DRUM.outerTcDots} fill={lacquerCrimson} />
          <Path d={MAIN_DRUM.rimTicks72} stroke={bronzeGold} strokeWidth={0.85} />
          <Path
            d={MAIN_DRUM.cardinalOuter}
            fill={lacquerCrimson}
            stroke={brightGold}
            strokeWidth={1.2}
          />
          <Path d={MAIN_DRUM.cardinalInner} fill={brightGold} />
        </G>

        {/* 3. SECOND PARTIAL TRỐNG ĐỒNG WHEEL AT (320, 620) */}
        <G opacity={baseOpacity * 0.92}>
          <Path
            d={SECOND_DRUM.ringsBronzeThin}
            fill="none"
            stroke={bronzeGold}
            strokeWidth={0.95}
          />
          <Path
            d={SECOND_DRUM.ringsBronzeThick}
            fill="none"
            stroke={bronzeGold}
            strokeWidth={1.45}
          />
          <Path
            d={SECOND_DRUM.ringsCrimsonThin}
            fill="none"
            stroke={lacquerCrimson}
            strokeWidth={0.95}
          />
          <Path d={SECOND_DRUM.peacockRays12} fill={lacquerCrimson} opacity={0.45} />
          <Path d={SECOND_DRUM.sunStar12} fill={brightGold} stroke={bronzeGold} strokeWidth={1} />
          <Path d={SECOND_DRUM.innerTicks24} stroke={bronzeGold} strokeWidth={0.85} />
          <Path d={SECOND_DRUM.tcRings} fill="none" stroke={bronzeGold} strokeWidth={0.9} />
          <Path d={SECOND_DRUM.tcDots} fill={lacquerCrimson} />
          <Path d={SECOND_DRUM.sawtoothRing} fill="none" stroke={bronzeGold} strokeWidth={1} />
          {SECOND_DRUM.orbitBirds.map((bird, idx) => (
            <G
              key={`sec-bird-${idx}`}
              transform={`translate(${bird.bx}, ${bird.by}) rotate(${bird.headingDeg}) scale(0.8)`}>
              <Path d={CHIM_LAC_WINGS_PATH} fill={bronzeGold} />
              <Path d={CHIM_LAC_BODY_PATH} fill={brightGold} />
              <Path
                d={CHIM_LAC_CREST_PATH}
                fill="none"
                stroke={lacquerCrimson}
                strokeWidth={1.1}
              />
            </G>
          ))}
          <Path
            d={SECOND_DRUM.outerSawtoothRing}
            fill="none"
            stroke={lacquerCrimson}
            strokeWidth={0.95}
          />
          <Path d={SECOND_DRUM.outerRimTicks} stroke={bronzeGold} strokeWidth={0.8} />
        </G>

        {/* 4. SOARING FLOCK OF CHIM LẠC & LẠC VIỆT CLOUD/WAVE SCROLLS */}
        <G opacity={baseOpacity * 0.95}>
          <Path
            d={CLOUD_SOLID_PATH}
            fill="none"
            stroke={bronzeGold}
            strokeWidth={1.15}
            opacity={0.72}
          />
          <Path
            d={CLOUD_DASHED_PATH}
            fill="none"
            stroke={lacquerCrimson}
            strokeWidth={1.15}
            strokeDasharray="6 4"
            opacity={0.72}
          />
          <Path
            d={CLOUD_ALL_PATH}
            fill="none"
            stroke={brightGold}
            strokeWidth={0.65}
            transform="translate(0, 5)"
            opacity={0.5}
          />

          {SKY_CHIM_LAC_FLOCK.map((bird, idx) => {
            const primaryFill = bird.isCrimson ? lacquerCrimson : bronzeGold;
            const accentStroke = bird.isCrimson ? bronzeGold : lacquerCrimson;
            return (
              <G
                key={`sky-chim-lac-${idx}`}
                transform={`translate(${bird.x}, ${bird.y}) rotate(${bird.angle}) scale(${bird.scale})`}>
                <Path
                  d="M -18,-8 C -28,-10 -36,-6 -44,-9 M -18,6 C -28,9 -35,5 -42,8"
                  fill="none"
                  stroke={bronzeGold}
                  strokeWidth={0.75}
                  strokeDasharray="2 3"
                  opacity={0.75}
                />
                <Path d={CHIM_LAC_WINGS_PATH} fill={primaryFill} opacity={0.88} />
                <Path
                  d={CHIM_LAC_BODY_PATH}
                  fill={brightGold}
                  stroke={primaryFill}
                  strokeWidth={0.85}
                />
                <Path
                  d={CHIM_LAC_CREST_PATH}
                  fill="none"
                  stroke={accentStroke}
                  strokeWidth={1.15}
                  strokeLinecap="round"
                />
                <Path
                  d={CHIM_LAC_FEATHER_RAYS_PATH}
                  fill="none"
                  stroke={accentStroke}
                  strokeWidth={0.85}
                  strokeLinecap="round"
                />
              </G>
            );
          })}
        </G>

        {/* 5. HARMONIOUS CUSTOM PATTERN OVERLAYS (batched paths) */}
        {pattern === 'dots' ? (
          <>
            {DOTS_PATHS.ringPrimary ? (
              <Path
                d={DOTS_PATHS.ringPrimary}
                fill="none"
                stroke={ink}
                strokeWidth={1.1}
                opacity={patternOpacity * 1.15}
              />
            ) : null}
            {DOTS_PATHS.ringSecondary ? (
              <Path
                d={DOTS_PATHS.ringSecondary}
                fill="none"
                stroke={secondaryInk}
                strokeWidth={1.1}
                opacity={patternOpacity * 1.15}
              />
            ) : null}
            {DOTS_PATHS.diamonds ? (
              <Path
                d={DOTS_PATHS.diamonds}
                fill={secondaryInk}
                opacity={patternOpacity * 1.1}
              />
            ) : null}
            {DOTS_PATHS.dotBigPrimary ? (
              <Path
                d={DOTS_PATHS.dotBigPrimary}
                fill={ink}
                opacity={patternOpacity * 1.05}
              />
            ) : null}
            {DOTS_PATHS.dotBigSecondary ? (
              <Path
                d={DOTS_PATHS.dotBigSecondary}
                fill={secondaryInk}
                opacity={patternOpacity * 1.05}
              />
            ) : null}
            {DOTS_PATHS.dotSmallPrimary ? (
              <Path
                d={DOTS_PATHS.dotSmallPrimary}
                fill={ink}
                opacity={patternOpacity * 0.78}
              />
            ) : null}
            {DOTS_PATHS.dotSmallSecondary ? (
              <Path
                d={DOTS_PATHS.dotSmallSecondary}
                fill={secondaryInk}
                opacity={patternOpacity * 0.78}
              />
            ) : null}
          </>
        ) : null}

        {pattern === 'grid' ? (
          <>
            <Path
              d={GRID_PATHS.major}
              fill="none"
              stroke={ink}
              strokeWidth={1}
              opacity={patternOpacity * 0.85}
            />
            <Path
              d={GRID_PATHS.minor}
              fill="none"
              stroke={secondaryInk}
              strokeWidth={0.75}
              opacity={patternOpacity * 0.45}
            />
            <Path
              d={GRID_PATHS.crossPrimary}
              fill="none"
              stroke={ink}
              strokeWidth={1.25}
              strokeLinecap="round"
              opacity={patternOpacity * 1.35}
            />
            <Path
              d={GRID_PATHS.crossSecondary}
              fill="none"
              stroke={secondaryInk}
              strokeWidth={1.25}
              strokeLinecap="round"
              opacity={patternOpacity * 1.35}
            />
            <Path
              d={GRID_PATHS.nodes}
              fill="none"
              stroke={secondaryInk}
              strokeWidth={0.85}
              opacity={patternOpacity * 1.1}
            />
          </>
        ) : null}

        {pattern === 'stars' ? (
          <>
            <Path
              d={STARS_PATHS.linePrimary}
              fill="none"
              stroke={ink}
              strokeWidth={0.8}
              strokeDasharray="3 4"
              opacity={patternOpacity * 0.72}
            />
            <Path
              d={STARS_PATHS.lineSecondary}
              fill="none"
              stroke={secondaryInk}
              strokeWidth={0.8}
              strokeDasharray="3 4"
              opacity={patternOpacity * 0.72}
            />
            <Path d={STARS_PATHS.starPrimary} fill={ink} opacity={patternOpacity * 1.4} />
            <Path d={STARS_PATHS.starSecondary} fill={secondaryInk} opacity={patternOpacity * 1.4} />
          </>
        ) : null}

        {pattern === 'waves' ? (
          <>
            <Path
              d={WAVES_PATHS.primary}
              fill="none"
              stroke={ink}
              strokeWidth={1.8}
              opacity={patternOpacity * 1.1}
            />
            <Path
              d={WAVES_PATHS.secondary}
              fill="none"
              stroke={secondaryInk}
              strokeWidth={1.3}
              opacity={patternOpacity * 1.1}
            />
          </>
        ) : null}

        {pattern === 'hearts' ? (
          <>
            {HEARTS_PATHS.fillPrimary ? (
              <Path
                d={HEARTS_PATHS.fillPrimary}
                fill={ink}
                opacity={patternOpacity * 1.25}
              />
            ) : null}
            {HEARTS_PATHS.fillSecondary ? (
              <Path
                d={HEARTS_PATHS.fillSecondary}
                fill={secondaryInk}
                opacity={patternOpacity * 1.25}
              />
            ) : null}
            {HEARTS_PATHS.strokePrimary ? (
              <Path
                d={HEARTS_PATHS.strokePrimary}
                fill="none"
                stroke={ink}
                strokeWidth={1.35}
                opacity={patternOpacity * 1.25}
              />
            ) : null}
            {HEARTS_PATHS.strokeSecondary ? (
              <Path
                d={HEARTS_PATHS.strokeSecondary}
                fill="none"
                stroke={secondaryInk}
                strokeWidth={1.35}
                opacity={patternOpacity * 1.25}
              />
            ) : null}
          </>
        ) : null}
      </Svg>
    </View>
  );
});
