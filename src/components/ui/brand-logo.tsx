import { memo, useId } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  Line,
  LinearGradient,
  Path,
  Polygon,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';

import { useBrandGradient, useIsDark } from '@/hooks/use-theme';

/* -------------------------------------------------------------------------- */
/* Master 512x512 Precision Cyber-Core Vector Geometry (matches app icon PNG) */
/* -------------------------------------------------------------------------- */

const OUTER_CHASSIS_PATH =
  'M 148 76 L 364 76 Q 378 76 387.9 85.9 L 426.1 124.1 Q 436 134 436 148 L 436 364 Q 436 378 426.1 387.9 L 387.9 426.1 Q 378 436 364 436 L 148 436 Q 134 436 124.1 426.1 L 85.9 387.9 Q 76 378 76 364 L 76 148 Q 76 134 85.9 124.1 L 124.1 85.9 Q 134 76 148 76 Z';

const INNER_GLASS_PATH =
  'M 150 92 L 362 92 Q 372 92 379.07 99.07 L 412.93 132.93 Q 420 140 420 150 L 420 362 Q 420 372 412.93 379.07 L 379.07 412.93 Q 372 420 362 420 L 150 420 Q 140 420 132.93 412.93 L 99.07 379.07 Q 92 372 92 362 L 92 150 Q 92 140 99.07 132.93 L 132.93 99.07 Q 140 92 150 92 Z';

const INNER_HAIRLINE_PATH =
  'M 152 102 L 360 102 Q 368 102 373.66 107.66 L 404.34 138.34 Q 410 144 410 152 L 410 360 Q 410 368 404.34 373.66 L 373.66 404.34 Q 368 410 360 410 L 152 410 Q 144 410 138.34 404.34 L 107.66 373.66 Q 102 368 102 360 L 102 152 Q 102 144 107.66 138.34 L 138.34 107.66 Q 144 102 152 102 Z';

// Custom geometric cyber-tech "10T4" monogram (x: 128..384, y: 208..304, centered at 256)
const GLYPH_1 = 'M 146 208 H 164 V 304 H 145 V 231 L 130 244 V 224 Z';
const GLYPH_0 =
  'M 193 208 H 223 L 239 224 V 288 L 223 304 H 193 L 177 288 V 224 Z M 201 226 H 215 L 221 232 V 280 L 215 286 H 201 L 195 280 V 232 Z';
const GLYPH_0_CORE = 'M 208 244 L 216 256 L 208 268 L 200 256 Z';
const GLYPH_T =
  'M 251 208 H 311 V 219 L 304 226 H 290 V 304 H 272 V 226 H 258 L 251 219 Z';
const GLYPH_4 =
  'M 354 208 H 372 V 266 H 384 V 278 L 378 284 H 372 V 304 H 354 V 284 H 315 V 266 Z M 336 266 H 354 V 235 Z';

// Quantum prism chevron crest & neural data-bus
const CREST_LEFT_WING = 'M 250 135 L 250 152 L 216 175 L 204 166 Z';
const CREST_RIGHT_WING = 'M 262 135 L 308 166 L 296 175 L 262 152 Z';
const CREST_DIAMOND = 'M 256 157 L 266 168 L 256 179 L 246 168 Z';
const DATA_BUS_BAR = 'M 176 337 H 336 L 341 342 L 336 347 H 176 L 171 342 Z';
const DATA_BUS_CORE = 'M 224 339 H 288 L 291 342 L 288 345 H 224 L 221 342 Z';

const OCEAN_START_COLORS = new Set(['#1877F2', '#2563EB']);

export type BrandLogoProps = {
  /** Square display size in dp/px (default: 44). */
  size?: number;
  /**
   * `theme`: harmonizes neon edge & circuit accents with the active brand accent preset
   * (using flagship Electric Cyan → Cobalt → Indigo on the default Ocean preset).
   * `cyber`: locks to the signature Electric Cyan → Cobalt → Cyber Indigo palette.
   */
  tone?: 'theme' | 'cyber';
  /** Force detailed HUD brackets + processor edge pins on/off (auto-enabled when size >= 46). */
  detailed?: boolean;
  style?: StyleProp<ViewStyle>;
};

/**
 * High-Tech 10T4 Quantum Cyber-Core vector logo emblem.
 *
 * Pure `react-native-svg` vector paths guarantee razor-sharp, identical rendering
 * across iOS, Android, and Web at any DPI with smart level-of-detail scaling.
 */
export const BrandLogo = memo(function BrandLogo({
  size = 44,
  tone = 'theme',
  detailed,
  style,
}: BrandLogoProps) {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const brandGradient = useBrandGradient();

  const isDetailed = detailed ?? size >= 46;
  const isDefaultOcean =
    tone === 'cyber' || OCEAN_START_COLORS.has(brandGradient[0].toUpperCase());

  // Signature Cyber-Tech neon spectrum (adapts cleanly to user's chosen brand preset)
  const neonPrimary = isDefaultOcean ? '#00F5FF' : brandGradient[0];
  const neonMid = isDefaultOcean ? '#38BDF8' : brandGradient[0];
  const neonSecondary = isDefaultOcean ? '#6366F1' : brandGradient[1];
  const neonBrightCore = isDefaultOcean ? '#E0FCFF' : '#FFFFFF';

  // Optical framing: compact marks crop tighter onto the chamfered octagon so small badges read boldly
  const viewBox = isDetailed ? '48 48 416 416' : '64 64 384 384';

  const rimId = `${uid}-rim`;
  const chassisId = `${uid}-chassis`;
  const coreId = `${uid}-core`;
  const backlightId = `${uid}-backlight`;
  const sheenId = `${uid}-sheen`;
  const monoId = `${uid}-mono`;
  const busId = `${uid}-bus`;
  const clipId = `${uid}-clip`;

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel="Logo công nghệ Lớp 10T4"
      style={[{ width: size, height: size }, style]}>
      <Svg width={size} height={size} viewBox={viewBox}>
        <Defs>
          <LinearGradient id={rimId} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0%" stopColor={neonPrimary} />
            <Stop offset="38%" stopColor={neonMid} />
            <Stop offset="74%" stopColor={neonSecondary} />
            <Stop offset="100%" stopColor={neonPrimary} />
          </LinearGradient>

          <LinearGradient id={chassisId} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0%" stopColor="#132245" />
            <Stop offset="52%" stopColor="#091126" />
            <Stop offset="100%" stopColor="#141C3C" />
          </LinearGradient>

          <LinearGradient id={coreId} x1="0" y1="0" x2="0.4" y2="1">
            <Stop offset="0%" stopColor="#0E1B3A" />
            <Stop offset="50%" stopColor="#070E22" />
            <Stop offset="100%" stopColor="#0B142E" />
          </LinearGradient>

          <RadialGradient id={backlightId} cx="50%" cy="48%" r="54%">
            <Stop offset="0%" stopColor={neonPrimary} stopOpacity={0.26} />
            <Stop offset="56%" stopColor={neonSecondary} stopOpacity={0.12} />
            <Stop offset="100%" stopColor="#070E22" stopOpacity={0} />
          </RadialGradient>

          <LinearGradient id={sheenId} x1="0" y1="0" x2="0.3" y2="1">
            <Stop offset="0%" stopColor="#FFFFFF" stopOpacity={0.16} />
            <Stop offset="48%" stopColor={neonBrightCore} stopOpacity={0.05} />
            <Stop offset="100%" stopColor="#FFFFFF" stopOpacity={0} />
          </LinearGradient>

          <LinearGradient id={monoId} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor="#FFFFFF" />
            <Stop offset="70%" stopColor="#ECFAFF" />
            <Stop offset="100%" stopColor="#C8EEFF" />
          </LinearGradient>

          <LinearGradient id={busId} x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0%" stopColor={neonPrimary} />
            <Stop offset="50%" stopColor={neonMid} />
            <Stop offset="100%" stopColor={neonSecondary} />
          </LinearGradient>

          <ClipPath id={clipId}>
            <Path d={INNER_GLASS_PATH} />
          </ClipPath>
        </Defs>

        {/* Soft layered outer cyber glow (filter-free for 60fps cross-platform rendering) */}
        <Path
          d={OUTER_CHASSIS_PATH}
          fill="none"
          stroke={`url(#${rimId})`}
          strokeWidth={isDetailed ? 16 : 18}
          strokeOpacity={0.18}
        />

        {isDetailed ? (
          <>
            {/* 4 Precision HUD Corner Brackets */}
            <G
              fill="none"
              stroke={`url(#${rimId})`}
              strokeWidth={4.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.9}>
              <Path d="M 62 146 V 126 L 126 62 H 146" />
              <Path d="M 366 62 H 386 L 450 126 V 146" />
              <Path d="M 450 366 V 386 L 386 450 H 366" />
              <Path d="M 146 450 H 126 L 62 386 V 366" />
            </G>

            {/* Processor Contact Pins */}
            <G fill={neonPrimary}>
              <Rect x={217} y={65} width={10} height={12} rx={2.5} opacity={0.85} />
              <Rect x={251} y={63} width={10} height={14} rx={2.5} />
              <Rect x={285} y={65} width={10} height={12} rx={2.5} opacity={0.85} />
              <Rect x={217} y={435} width={10} height={12} rx={2.5} opacity={0.85} />
              <Rect x={251} y={435} width={10} height={14} rx={2.5} />
              <Rect x={285} y={435} width={10} height={12} rx={2.5} opacity={0.85} />
              <Rect x={65} y={217} width={12} height={10} rx={2.5} opacity={0.75} />
              <Rect x={63} y={251} width={14} height={10} rx={2.5} />
              <Rect x={65} y={285} width={12} height={10} rx={2.5} opacity={0.75} />
              <Rect x={435} y={217} width={12} height={10} rx={2.5} opacity={0.75} />
              <Rect x={435} y={251} width={14} height={10} rx={2.5} />
              <Rect x={435} y={285} width={12} height={10} rx={2.5} opacity={0.75} />
            </G>
          </>
        ) : null}

        {/* Outer CNC-Chamfered Octagonal Chassis */}
        <Path
          d={OUTER_CHASSIS_PATH}
          fill={`url(#${chassisId})`}
          stroke={`url(#${rimId})`}
          strokeWidth={isDetailed ? 6 : 11}
        />

        {/* Inner Smoked-Glass Core */}
        <Path
          d={INNER_GLASS_PATH}
          fill={`url(#${coreId})`}
          stroke={neonMid}
          strokeOpacity={0.28}
          strokeWidth={2}
        />

        {/* Core Backlight, Glass Specular Sheen & Subtle Scanlines */}
        <G clipPath={`url(#${clipId})`}>
          <Ellipse cx={256} cy={248} rx={154} ry={116} fill={`url(#${backlightId})`} />
          <Polygon points="60,60 440,60 440,175 60,265" fill={`url(#${sheenId})`} />
          <Line
            x1={92}
            y1={194}
            x2={420}
            y2={194}
            stroke={neonPrimary}
            strokeOpacity={0.16}
            strokeWidth={1.6}
          />
          <Line
            x1={92}
            y1={318}
            x2={420}
            y2={318}
            stroke={neonSecondary}
            strokeOpacity={0.18}
            strokeWidth={1.6}
          />
        </G>

        {isDetailed ? (
          <Path
            d={INNER_HAIRLINE_PATH}
            fill="none"
            stroke={`url(#${rimId})`}
            strokeWidth={1.6}
            strokeDasharray="18 8 4 8"
            opacity={0.44}
          />
        ) : null}

        {/* Top Quantum Prism Chevron Crest */}
        <G>
          <Path d={CREST_LEFT_WING} fill={neonPrimary} />
          <Path d={CREST_RIGHT_WING} fill={neonSecondary} />
          <Path d={CREST_DIAMOND} fill={neonBrightCore} />
          {isDetailed ? (
            <>
              <Line
                x1={164}
                y1={168}
                x2={188}
                y2={168}
                stroke={neonMid}
                strokeWidth={2.5}
                strokeLinecap="round"
                opacity={0.68}
              />
              <Line
                x1={324}
                y1={168}
                x2={348}
                y2={168}
                stroke={neonSecondary}
                strokeWidth={2.5}
                strokeLinecap="round"
                opacity={0.68}
              />
              <Circle cx={154} cy={168} r={3} fill={neonPrimary} />
              <Circle cx={358} cy={168} r={3} fill={neonSecondary} />
            </>
          ) : null}
        </G>

        {/* Hero Custom Geometric "10T4" Cyber Monogram */}
        <G
          transform={
            isDetailed ? undefined : 'translate(256, 256) scale(1.06) translate(-256, -256)'
          }>
          {/* Subtle cyan aura stroke behind glyphs */}
          <G opacity={0.28} stroke={neonPrimary} strokeWidth={6} strokeLinejoin="round" fill="none">
            <Path d={GLYPH_1} />
            <Path d={GLYPH_0} />
            <Path d={GLYPH_T} />
            <Path d={GLYPH_4} />
          </G>
          <Path d={GLYPH_1} fill={`url(#${monoId})`} />
          <Path d={GLYPH_0} fill={`url(#${monoId})`} fillRule="evenodd" />
          <Path d={GLYPH_T} fill={`url(#${monoId})`} />
          <Path d={GLYPH_4} fill={`url(#${monoId})`} fillRule="evenodd" />
          {/* Glowing Quantum Core Diamond inside the "0" */}
          <Path d={GLYPH_0_CORE} fill={neonPrimary} />
        </G>

        {/* Bottom Neural Data-Bus Bar */}
        <G>
          <Path d={DATA_BUS_BAR} fill={`url(#${busId})`} />
          <Path d={DATA_BUS_CORE} fill={neonBrightCore} opacity={0.95} />
          <Circle cx={154} cy={342} r={isDetailed ? 4.8 : 6.2} fill={neonPrimary} />
          <Circle cx={358} cy={342} r={isDetailed ? 4.8 : 6.2} fill={neonSecondary} />
          {isDetailed ? (
            <>
              <Circle cx={240} cy={368} r={3.2} fill={neonMid} opacity={0.55} />
              <Circle cx={256} cy={368} r={3.8} fill={neonPrimary} opacity={0.95} />
              <Circle cx={272} cy={368} r={3.2} fill={neonSecondary} opacity={0.55} />
            </>
          ) : null}
        </G>
      </Svg>
    </View>
  );
});

export type BrandWordmarkProps = {
  /** Class display name (defaults to `10T4`). */
  label?: string;
  /** Compact mode for narrow phones (< 420px). */
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
};

/**
 * Compact horizontal cyber-tech brand lockup for top navigation bars:
 * combines the `BrandLogo` microchip emblem with crisp geometric typography.
 */
export const BrandWordmark = memo(function BrandWordmark({
  label = '10T4',
  compact = false,
  style,
}: BrandWordmarkProps) {
  const isDark = useIsDark();
  const brandGradient = useBrandGradient();

  const cleanLabel = label.trim() || '10T4';
  const isDefaultOcean = OCEAN_START_COLORS.has(brandGradient[0].toUpperCase());
  const accentGlow = isDefaultOcean ? '#00D8FF' : brandGradient[0];

  return (
    <View
      style={[
        styles.wordmarkCapsule,
        compact && styles.wordmarkCapsuleCompact,
        {
          backgroundColor: isDark ? '#0B1326' : '#0B1224',
          borderColor: `${accentGlow}55`,
        },
        style,
      ]}>
      <BrandLogo size={compact ? 24 : 28} detailed={false} />
      <View style={styles.wordmarkTextCol}>
        <Text
          style={[styles.wordmarkTitle, compact && styles.wordmarkTitleCompact]}
          numberOfLines={1}>
          {cleanLabel}
        </Text>
        {!compact ? (
          <View style={styles.wordmarkSubRow}>
            <View style={[styles.microLed, { backgroundColor: accentGlow }]} />
            <Text style={styles.wordmarkSub} numberOfLines={1}>
              FPT · TECH
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  wordmarkCapsule: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingLeft: 5,
    paddingRight: 10,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
    maxWidth: 152,
  },
  wordmarkCapsuleCompact: {
    gap: 5,
    paddingLeft: 4,
    paddingRight: 8,
    paddingVertical: 3,
    borderRadius: 10,
    maxWidth: 106,
  },
  wordmarkTextCol: {
    justifyContent: 'center',
    flexShrink: 1,
    minWidth: 0,
  },
  wordmarkTitle: {
    color: '#F8FAFC',
    fontSize: 14.5,
    fontWeight: '900',
    letterSpacing: 0.4,
    lineHeight: 16,
  },
  wordmarkTitleCompact: {
    fontSize: 13.5,
    letterSpacing: 0.2,
    lineHeight: 16,
  },
  wordmarkSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 1,
  },
  microLed: {
    width: 4.5,
    height: 4.5,
    borderRadius: 2.25,
  },
  wordmarkSub: {
    color: 'rgba(203, 213, 225, 0.82)',
    fontSize: 7.5,
    fontWeight: '800',
    letterSpacing: 1.1,
    lineHeight: 9,
  },
});
