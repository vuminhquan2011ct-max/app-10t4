/**
 * Optional subtle vector wallpaper texture layer rendered behind Screen when
 * the user explicitly picks a pattern in Decoration Studio.
 * Returns `null` for `'none'` so the default social canvas stays crisp and solid.
 */

import { memo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import type { WallpaperPattern } from '@/constants/decor-meta';
import { useIsDark, useTheme } from '@/hooks/use-theme';

type WallpaperLayerProps = {
  pattern: WallpaperPattern;
};

function circlePathSegment(cx: number, cy: number, r: number): string {
  const x0 = Math.round((cx - r) * 100) / 100;
  const d = Math.round(r * 2 * 100) / 100;
  return `M${x0},${cy}a${r},${r} 0 1,0 ${d},0a${r},${r} 0 1,0 -${d},0`;
}

function diamondPath(cx: number, cy: number, r: number): string {
  return `M${cx},${cy - r} L${cx + r},${cy} L${cx},${cy + r} L${cx - r},${cy} Z`;
}

function crosshairPath(cx: number, cy: number, arm: number): string {
  return `M${cx - arm},${cy} L${cx + arm},${cy} M${cx},${cy - arm} L${cx},${cy + arm}`;
}

function starPath(cx: number, cy: number, s: number): string {
  const r = 6.5 * s;
  const i = 2.2 * s;
  return `M${cx},${cy - r} L${cx + i},${cy - i} L${cx + r},${cy} L${cx + i},${cy + i} L${cx},${cy + r} L${cx - i},${cy + i} L${cx - r},${cy} L${cx - i},${cy - i} Z`;
}

function heartPath(cx: number, cy: number, s: number): string {
  const k = 7 * s;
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
        (isSecondary ? ringSecondary : ringPrimary).push(circlePathSegment(cx, cy, 3.2));
      } else if (idx % 7 === 3) {
        diamonds.push(diamondPath(cx, cy, 2.8));
      } else if (idx % 4 === 0) {
        (isSecondary ? dotBigSecondary : dotBigPrimary).push(circlePathSegment(cx, cy, 2.5));
      } else {
        (isSecondary ? dotSmallSecondary : dotSmallPrimary).push(circlePathSegment(cx, cy, 1.7));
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
  let idx = 0;
  for (let y = 90; y <= 630; y += 90) {
    for (let x = 90; x <= 270; x += 90) {
      (idx % 2 === 0 ? crossPrimary : crossSecondary).push(crosshairPath(x, y, 3.5));
      idx += 1;
    }
  }
  return {
    major: major.join(' '),
    minor: minor.join(' '),
    crossPrimary: crossPrimary.join(' '),
    crossSecondary: crossSecondary.join(' '),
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
    .map((y) => `M-20,${y} C45,${y - 24} 115,${y + 24} 180,${y} C245,${y - 24} 315,${y + 24} 380,${y}`)
    .join(' '),
  secondary: WAVE_BANDS.filter((_, i) => i % 2 === 1)
    .map((y) => `M-20,${y} C45,${y - 24} 115,${y + 24} 180,${y} C245,${y - 24} 315,${y + 24} 380,${y}`)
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

  if (pattern === 'none') {
    return null;
  }

  const ink = theme.accent;
  const secondaryInk = theme.purple;
  const patternOpacity = isDark ? 0.085 : 0.065;

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, WEB_CONTAIN_STYLE]}>
      <Svg
        width="100%"
        height="100%"
        viewBox="0 0 360 720"
        preserveAspectRatio="xMidYMid slice">
        {pattern === 'dots' ? (
          <>
            {DOTS_PATHS.ringPrimary ? (
              <Path
                d={DOTS_PATHS.ringPrimary}
                fill="none"
                stroke={ink}
                strokeWidth={1.05}
                opacity={patternOpacity * 1.1}
              />
            ) : null}
            {DOTS_PATHS.ringSecondary ? (
              <Path
                d={DOTS_PATHS.ringSecondary}
                fill="none"
                stroke={secondaryInk}
                strokeWidth={1.05}
                opacity={patternOpacity * 1.1}
              />
            ) : null}
            {DOTS_PATHS.diamonds ? (
              <Path
                d={DOTS_PATHS.diamonds}
                fill={secondaryInk}
                opacity={patternOpacity * 1.05}
              />
            ) : null}
            {DOTS_PATHS.dotBigPrimary ? (
              <Path
                d={DOTS_PATHS.dotBigPrimary}
                fill={ink}
                opacity={patternOpacity}
              />
            ) : null}
            {DOTS_PATHS.dotBigSecondary ? (
              <Path
                d={DOTS_PATHS.dotBigSecondary}
                fill={secondaryInk}
                opacity={patternOpacity}
              />
            ) : null}
            {DOTS_PATHS.dotSmallPrimary ? (
              <Path
                d={DOTS_PATHS.dotSmallPrimary}
                fill={ink}
                opacity={patternOpacity * 0.75}
              />
            ) : null}
            {DOTS_PATHS.dotSmallSecondary ? (
              <Path
                d={DOTS_PATHS.dotSmallSecondary}
                fill={secondaryInk}
                opacity={patternOpacity * 0.75}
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
              strokeWidth={0.95}
              opacity={patternOpacity * 0.85}
            />
            <Path
              d={GRID_PATHS.minor}
              fill="none"
              stroke={secondaryInk}
              strokeWidth={0.7}
              opacity={patternOpacity * 0.45}
            />
            <Path
              d={GRID_PATHS.crossPrimary}
              fill="none"
              stroke={ink}
              strokeWidth={1.15}
              strokeLinecap="round"
              opacity={patternOpacity * 1.25}
            />
            <Path
              d={GRID_PATHS.crossSecondary}
              fill="none"
              stroke={secondaryInk}
              strokeWidth={1.15}
              strokeLinecap="round"
              opacity={patternOpacity * 1.25}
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
              opacity={patternOpacity * 0.75}
            />
            <Path
              d={STARS_PATHS.lineSecondary}
              fill="none"
              stroke={secondaryInk}
              strokeWidth={0.8}
              strokeDasharray="3 4"
              opacity={patternOpacity * 0.75}
            />
            <Path d={STARS_PATHS.starPrimary} fill={ink} opacity={patternOpacity * 1.35} />
            <Path d={STARS_PATHS.starSecondary} fill={secondaryInk} opacity={patternOpacity * 1.35} />
          </>
        ) : null}

        {pattern === 'waves' ? (
          <>
            <Path
              d={WAVES_PATHS.primary}
              fill="none"
              stroke={ink}
              strokeWidth={1.6}
              opacity={patternOpacity * 1.05}
            />
            <Path
              d={WAVES_PATHS.secondary}
              fill="none"
              stroke={secondaryInk}
              strokeWidth={1.2}
              opacity={patternOpacity * 1.05}
            />
          </>
        ) : null}

        {pattern === 'hearts' ? (
          <>
            {HEARTS_PATHS.fillPrimary ? (
              <Path
                d={HEARTS_PATHS.fillPrimary}
                fill={ink}
                opacity={patternOpacity * 1.2}
              />
            ) : null}
            {HEARTS_PATHS.fillSecondary ? (
              <Path
                d={HEARTS_PATHS.fillSecondary}
                fill={secondaryInk}
                opacity={patternOpacity * 1.2}
              />
            ) : null}
            {HEARTS_PATHS.strokePrimary ? (
              <Path
                d={HEARTS_PATHS.strokePrimary}
                fill="none"
                stroke={ink}
                strokeWidth={1.25}
                opacity={patternOpacity * 1.2}
              />
            ) : null}
            {HEARTS_PATHS.strokeSecondary ? (
              <Path
                d={HEARTS_PATHS.strokeSecondary}
                fill="none"
                stroke={secondaryInk}
                strokeWidth={1.25}
                opacity={patternOpacity * 1.2}
              />
            ) : null}
          </>
        ) : null}
      </Svg>
    </View>
  );
});
