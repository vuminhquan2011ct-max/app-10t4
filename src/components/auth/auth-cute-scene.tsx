/**
 * Dreamy Cute-Meets-Tech Animated Login Scene for Class 10T4.
 *
 * Replaces static marketing/intro copy with a playful, interactive 60fps Reanimated + SVG
 * companion stage:
 *  - Soft drifting aurora orbs + floating twinkling stars & pastel mini hearts backdrop
 *  - Levitating `BrandLogo` Cyber-Core inside an orbiting sparkle halo ring
 *  - Expressive reactive Kawaii Mascot Squad (Mochi Cat, Foxy Fox, Nova Cyber-Bot, Hoo Owl)
 *    with natural periodic blinking, bobbing, ear/antenna wiggles, and live form reactions:
 *      • `idle`: warm smiles + gentle floating + blinking
 *      • `curious`: sparkling eyes leaning toward email/ID input
 *      • `shy`: adorable paws covering eyes with pink blush while typing password!
 *      • `peek`: one little paw peeking when password visibility is toggled on
 *      • `excited`: happy `^ ^` celebrating eyes + sparkles on submit / tap!
 *  - Tap anywhere on the stage or mascots for a joyful heart/star burst + cute greeting cycle.
 *  - Automatically pauses all loops when tab is hidden or reduced-motion is enabled.
 */

import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, useCallback, useEffect, useId, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Defs, Ellipse, G, Line, Path, Polygon, RadialGradient, Rect, Stop } from 'react-native-svg';

import { useAnimationActive } from '@/components/decor/use-animation-active';
import { BrandLogo } from '@/components/ui/brand-logo';
import { Radius, Shadow } from '@/constants/theme';
import { useBrandGradient, useIsDark, useTheme } from '@/hooks/use-theme';

export type AuthMascotMood = 'idle' | 'curious' | 'shy' | 'peek' | 'excited';

const CUTE_GREETINGS = [
  'Chào cậu đến với 10T4! ✨',
  'Hôm nay cậu thật rực rỡ~ 🌸',
  'Cùng vào lớp thui nào! 🚀',
  '10T4 mãi đĩnh luôn nha! 💙',
  'Chạm nữa đi hihi~ 🐾',
];

const MOOD_MESSAGES: Record<AuthMascotMood, string | null> = {
  idle: null,
  curious: 'Đang nhập tài khoản nè~ ✏️',
  shy: 'Che mắt rùi, yên tâm nha~ 🙈',
  peek: 'Lén nhìn xíu thuii~ 👀',
  excited: 'Chào mừng về nhà 10T4! 🎉',
};

const WEB_GLASS_PILL: ViewStyle | undefined =
  Platform.OS === 'web'
    ? ({
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
      } as unknown as ViewStyle)
    : undefined;

/**
 * GPU-friendly pre-feathered radial gradient aurora orb (avoids expensive per-frame
 * CSS `filter: blur(48px)` rasterization on Web and renders smoothly on native iOS/Android).
 */
const AuroraOrbSvg = memo(function AuroraOrbSvg({
  size,
  color,
  peakOpacity,
  midOpacity,
}: {
  size: number;
  color: string;
  peakOpacity: number;
  midOpacity: number;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gradId = `aurora_orb_${uid}`;
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Defs>
        <RadialGradient id={gradId} cx="50%" cy="50%" r="50%">
          <Stop offset="0%" stopColor={color} stopOpacity={peakOpacity} />
          <Stop offset="38%" stopColor={color} stopOpacity={midOpacity} />
          <Stop offset="72%" stopColor={color} stopOpacity={midOpacity * 0.28} />
          <Stop offset="100%" stopColor={color} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Circle cx="50" cy="50" r="50" fill={`url(#${gradId})`} />
    </Svg>
  );
});

/* -------------------------------------------------------------------------- */
/* 1. Ambient Dreamy Aurora + Twinkling Stars & Floating Mini Hearts Backdrop */
/* -------------------------------------------------------------------------- */

type FloatingCharmSpec = {
  id: string;
  kind: 'star' | 'heart' | 'dot';
  leftPct: `${number}%`;
  topPct: `${number}%`;
  size: number;
  colorLight: string;
  colorDark: string;
  durationMs: number;
  delayMs: number;
  driftY: number;
};

const AMBIENT_CHARMS: FloatingCharmSpec[] = [
  { id: 'c1', kind: 'star', leftPct: '8%', topPct: '14%', size: 18, colorLight: '#38BDF8', colorDark: '#38BDF8', durationMs: 3600, delayMs: 0, driftY: -16 },
  { id: 'c2', kind: 'heart', leftPct: '18%', topPct: '74%', size: 15, colorLight: '#F472B6', colorDark: '#FB7185', durationMs: 4200, delayMs: 400, driftY: -20 },
  { id: 'c3', kind: 'dot', leftPct: '28%', topPct: '22%', size: 10, colorLight: '#818CF8', colorDark: '#A78BFA', durationMs: 3100, delayMs: 900, driftY: -12 },
  { id: 'c4', kind: 'star', leftPct: '84%', topPct: '16%', size: 20, colorLight: '#F59E0B', colorDark: '#FDE047', durationMs: 3900, delayMs: 250, driftY: -18 },
  { id: 'c5', kind: 'heart', leftPct: '90%', topPct: '62%', size: 16, colorLight: '#EC4899', colorDark: '#F472B6', durationMs: 4500, delayMs: 700, driftY: -22 },
  { id: 'c6', kind: 'star', leftPct: '74%', topPct: '84%', size: 15, colorLight: '#06B6D4', colorDark: '#22D3EE', durationMs: 3400, delayMs: 1100, driftY: -14 },
  { id: 'c7', kind: 'dot', leftPct: '48%', topPct: '9%', size: 9, colorLight: '#34D399', colorDark: '#34D399', durationMs: 3700, delayMs: 600, driftY: -12 },
  { id: 'c8', kind: 'heart', leftPct: '6%', topPct: '48%', size: 13, colorLight: '#A855F7', colorDark: '#C084FC', durationMs: 4100, delayMs: 1300, driftY: -16 },
  { id: 'c9', kind: 'star', leftPct: '56%', topPct: '88%', size: 14, colorLight: '#60A5FA', colorDark: '#7DD3FC', durationMs: 3500, delayMs: 300, driftY: -15 },
];

const FloatingCharm = memo(function FloatingCharm({
  spec,
  isDark,
  active,
}: {
  spec: FloatingCharmSpec;
  isDark: boolean;
  active: boolean;
}) {
  const anim = useSharedValue(0);

  useEffect(() => {
    if (!active) {
      cancelAnimation(anim);
      anim.value = 0.5;
      return;
    }
    anim.value = withDelay(
      spec.delayMs,
      withRepeat(
        withSequence(
          withTiming(1, { duration: spec.durationMs, easing: Easing.inOut(Easing.sin) }),
          withTiming(0, { duration: spec.durationMs, easing: Easing.inOut(Easing.sin) }),
        ),
        -1,
        false,
      ),
    );
    return () => cancelAnimation(anim);
  }, [active, anim, spec.delayMs, spec.durationMs]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: interpolate(anim.value, [0, 0.5, 1], [0.28, isDark ? 0.78 : 0.65, 0.3]),
    transform: [
      { translateY: interpolate(anim.value, [0, 1], [0, spec.driftY]) },
      { scale: interpolate(anim.value, [0, 0.5, 1], [0.82, 1.16, 0.85]) },
      { rotate: `${interpolate(anim.value, [0, 1], [-10, 12])}deg` },
    ],
  }));

  const fill = isDark ? spec.colorDark : spec.colorLight;

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.charmItem,
        { left: spec.leftPct, top: spec.topPct },
        animStyle,
      ]}>
      {spec.kind === 'star' ? (
        <Svg width={spec.size} height={spec.size} viewBox="0 0 24 24">
          <Path
            d="M12 1.5 L14.7 9.3 L22.5 12 L14.7 14.7 L12 22.5 L9.3 14.7 L1.5 12 L9.3 9.3 Z"
            fill={fill}
          />
        </Svg>
      ) : spec.kind === 'heart' ? (
        <Svg width={spec.size} height={spec.size} viewBox="0 0 24 24">
          <Path
            d="M12 20.6l-1.35-1.23C5.8 14.95 2.6 12.05 2.6 8.5 2.6 5.6 4.88 3.3 7.75 3.3c1.64 0 3.22.76 4.25 1.97C13.03 4.06 14.61 3.3 16.25 3.3c2.87 0 5.15 2.3 5.15 5.2 0 3.55-3.2 6.45-8.05 10.87L12 20.6z"
            fill={fill}
          />
        </Svg>
      ) : (
        <View
          style={{
            width: spec.size,
            height: spec.size,
            borderRadius: spec.size / 2,
            backgroundColor: fill,
          }}
        />
      )}
    </Animated.View>
  );
});

/** Soft animated aurora clouds & cute twinkling sparkles behind the entire auth screen. */
export const AuthAmbientBackdrop = memo(function AuthAmbientBackdrop() {
  const isDark = useIsDark();
  const brandGradient = useBrandGradient();
  const active = useAnimationActive();

  const orbA = useSharedValue(0);
  const orbB = useSharedValue(0);
  const orbC = useSharedValue(0);

  useEffect(() => {
    if (!active) {
      cancelAnimation(orbA);
      cancelAnimation(orbB);
      cancelAnimation(orbC);
      return;
    }
    orbA.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 7200, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: 7200, easing: Easing.inOut(Easing.sin) }),
      ),
      -1,
      false,
    );
    orbB.value = withDelay(
      800,
      withRepeat(
        withSequence(
          withTiming(1, { duration: 8400, easing: Easing.inOut(Easing.sin) }),
          withTiming(0, { duration: 8400, easing: Easing.inOut(Easing.sin) }),
        ),
        -1,
        false,
      ),
    );
    orbC.value = withDelay(
      1400,
      withRepeat(
        withSequence(
          withTiming(1, { duration: 6800, easing: Easing.inOut(Easing.sin) }),
          withTiming(0, { duration: 6800, easing: Easing.inOut(Easing.sin) }),
        ),
        -1,
        false,
      ),
    );
    return () => {
      cancelAnimation(orbA);
      cancelAnimation(orbB);
      cancelAnimation(orbC);
    };
  }, [active, orbA, orbB, orbC]);

  const orbAStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: interpolate(orbA.value, [0, 1], [-18, 26]) },
      { translateY: interpolate(orbA.value, [0, 1], [-14, 22]) },
      { scale: interpolate(orbA.value, [0, 0.5, 1], [1, 1.12, 1]) },
    ],
  }));

  const orbBStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: interpolate(orbB.value, [0, 1], [22, -24]) },
      { translateY: interpolate(orbB.value, [0, 1], [18, -20]) },
      { scale: interpolate(orbB.value, [0, 0.5, 1], [1.06, 0.94, 1.06]) },
    ],
  }));

  const orbCStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: interpolate(orbC.value, [0, 1], [-12, 18]) },
      { translateY: interpolate(orbC.value, [0, 1], [20, -16]) },
      { scale: interpolate(orbC.value, [0, 0.5, 1], [0.95, 1.1, 0.95]) },
    ],
  }));

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View style={[styles.auroraOrb, styles.auroraTopLeft, orbAStyle]}>
        <AuroraOrbSvg
          size={360}
          color={brandGradient[0]}
          peakOpacity={isDark ? 0.24 : 0.18}
          midOpacity={isDark ? 0.11 : 0.08}
        />
      </Animated.View>
      <Animated.View style={[styles.auroraOrb, styles.auroraBottomRight, orbBStyle]}>
        <AuroraOrbSvg
          size={380}
          color={isDark ? '#EC4899' : '#F472B6'}
          peakOpacity={isDark ? 0.22 : 0.2}
          midOpacity={isDark ? 0.1 : 0.09}
        />
      </Animated.View>
      <Animated.View style={[styles.auroraOrb, styles.auroraCenterAccent, orbCStyle]}>
        <AuroraOrbSvg
          size={280}
          color={isDark ? '#06B6D4' : '#38BDF8'}
          peakOpacity={isDark ? 0.2 : 0.18}
          midOpacity={isDark ? 0.09 : 0.08}
        />
      </Animated.View>

      {AMBIENT_CHARMS.map((spec) => (
        <FloatingCharm key={spec.id} spec={spec} isDark={isDark} active={active} />
      ))}
    </View>
  );
});

/* -------------------------------------------------------------------------- */
/* 2. Reactive Kawaii Companion Mascots (Blinking + Password Eye-Covering!)   */
/* -------------------------------------------------------------------------- */

type CuteCompanionKind = 'mochi' | 'nova' | 'foxy' | 'hoo';

function CompanionSvg({
  kind,
  size,
  mood,
  blinking,
}: {
  kind: CuteCompanionKind;
  size: number;
  mood: AuthMascotMood;
  blinking: boolean;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const glowId = `${uid}-${kind}-glow`;
  const isShy = mood === 'shy';
  const isPeek = mood === 'peek';
  const isExcited = mood === 'excited';
  const isCurious = mood === 'curious';
  const eyeShiftX = isCurious ? 2 : 0;

  if (kind === 'mochi') {
    // Mochi — Fluffy Sakura Cloud Cat with adorable eye-covering paws!
    return (
      <Svg width={size} height={size} viewBox="0 0 80 80">
        <Defs>
          <RadialGradient id={glowId} cx="50%" cy="50%" r="50%">
            <Stop offset="0%" stopColor="#FCE7F3" stopOpacity={0.95} />
            <Stop offset="100%" stopColor="#FBCFE8" stopOpacity={0.18} />
          </RadialGradient>
        </Defs>
        <Circle cx="40" cy="42" r="35" fill={`url(#${glowId})`} />
        {/* Cute Cat Ears */}
        <Path d="M18 34 L19 14 Q20 11 23 13 L35 23 Z" fill="#FFFFFF" stroke="#F9A8D4" strokeWidth="2" strokeLinejoin="round" />
        <Path d="M62 34 L61 14 Q60 11 57 13 L45 23 Z" fill="#FFFFFF" stroke="#F9A8D4" strokeWidth="2" strokeLinejoin="round" />
        <Path d="M22 29 L22.5 18.5 L31 24.5 Z" fill="#FBCFE8" />
        <Path d="M58 29 L57.5 18.5 L49 24.5 Z" fill="#FBCFE8" />
        {/* Chubby Mochi Head */}
        <Ellipse cx="40" cy="45" rx="26" ry="22" fill="#FFFFFF" stroke="#F9A8D4" strokeWidth="2.2" />
        {/* Forehead Stripes */}
        <Line x1="36" y1="25" x2="36" y2="30" stroke="#F472B6" strokeWidth="2.6" strokeLinecap="round" />
        <Line x1="40" y1="24" x2="40" y2="31" stroke="#EC4899" strokeWidth="2.6" strokeLinecap="round" />
        <Line x1="44" y1="25" x2="44" y2="30" stroke="#F472B6" strokeWidth="2.6" strokeLinecap="round" />
        {/* Rosy Blushing Cheeks */}
        <Ellipse cx="23" cy="49" rx="5.2" ry="3.2" fill="#F9A8D4" opacity={isShy ? 0.95 : 0.72} />
        <Ellipse cx="57" cy="49" rx="5.2" ry="3.2" fill="#F9A8D4" opacity={isShy ? 0.95 : 0.72} />
        {/* Whiskers */}
        <Line x1="11" y1="45" x2="18" y2="46.5" stroke="#F472B6" strokeWidth="1.8" strokeLinecap="round" />
        <Line x1="11" y1="50" x2="18" y2="49.5" stroke="#F472B6" strokeWidth="1.8" strokeLinecap="round" />
        <Line x1="69" y1="45" x2="62" y2="46.5" stroke="#F472B6" strokeWidth="1.8" strokeLinecap="round" />
        <Line x1="69" y1="50" x2="62" y2="49.5" stroke="#F472B6" strokeWidth="1.8" strokeLinecap="round" />
        {/* Eyes */}
        {isExcited ? (
          <>
            <Path d="M25 43 Q30 37 35 43" fill="none" stroke="#1E293B" strokeWidth="3" strokeLinecap="round" />
            <Path d="M45 43 Q50 37 55 43" fill="none" stroke="#1E293B" strokeWidth="3" strokeLinecap="round" />
          </>
        ) : blinking ? (
          <>
            <Path d="M25 43 Q30 45.5 35 43" fill="none" stroke="#1E293B" strokeWidth="2.6" strokeLinecap="round" />
            <Path d="M45 43 Q50 45.5 55 43" fill="none" stroke="#1E293B" strokeWidth="2.6" strokeLinecap="round" />
          </>
        ) : (
          <>
            <Circle cx={30 + eyeShiftX} cy="42.5" r="4.2" fill="#1E293B" />
            <Circle cx={50 + eyeShiftX} cy="42.5" r="4.2" fill="#1E293B" />
            <Circle cx={31.5 + eyeShiftX} cy="40.8" r="1.6" fill="#FFFFFF" />
            <Circle cx={51.5 + eyeShiftX} cy="40.8" r="1.6" fill="#FFFFFF" />
            <Circle cx={28.8 + eyeShiftX} cy="44" r="0.8" fill="#FFFFFF" />
            <Circle cx={48.8 + eyeShiftX} cy="44" r="0.8" fill="#FFFFFF" />
          </>
        )}
        {/* Cute Cat Mouth `:3` */}
        <Path d="M35 50 Q37.5 53.5 40 50 Q42.5 53.5 45 50" fill="none" stroke="#EC4899" strokeWidth="2.4" strokeLinecap="round" />
        {/* Adorable Paws: Covering eyes when typing password (`shy`), or 1 paw peeking (`peek`)! */}
        {isShy || isPeek ? (
          <G>
            {/* Left Paw always covering left eye */}
            <Ellipse cx="28" cy="43" rx="8.5" ry="7.2" fill="#FFFFFF" stroke="#F472B6" strokeWidth="2" />
            <Circle cx="26" cy="43" r="1.6" fill="#F9A8D4" />
            <Circle cx="29.5" cy="41.5" r="1.6" fill="#F9A8D4" />
            <Circle cx="31.5" cy="44" r="1.5" fill="#F9A8D4" />
            {/* Right Paw covers right eye when `shy`, drops down playfully when `peek` */}
            <Ellipse
              cx="52"
              cy={isPeek ? 57 : 43}
              rx="8.5"
              ry="7.2"
              fill="#FFFFFF"
              stroke="#F472B6"
              strokeWidth="2"
            />
            <Circle cx="50" cy={isPeek ? 57 : 43} r="1.6" fill="#F9A8D4" />
            <Circle cx="53.5" cy={isPeek ? 55.5 : 41.5} r="1.6" fill="#F9A8D4" />
            <Circle cx="55.5" cy={isPeek ? 58 : 44} r="1.5" fill="#F9A8D4" />
          </G>
        ) : (
          <G>
            {/* Resting tiny paws at chin */}
            <Ellipse cx="27" cy="64" rx="6.5" ry="4.5" fill="#FFFFFF" stroke="#F9A8D4" strokeWidth="1.8" />
            <Ellipse cx="53" cy="64" rx="6.5" ry="4.5" fill="#FFFFFF" stroke="#F9A8D4" strokeWidth="1.8" />
          </G>
        )}
        {/* Floating Tiny Heart Crown on Excited */}
        {isExcited ? (
          <Path
            d="M40 16 l-1.1-1 C36.2 12.6 34.5 11.1 34.5 9.2 c0-1.5 1.2-2.7 2.7-2.7 .9 0 1.8.4 2.8 1.2 1-.8 1.9-1.2 2.8-1.2 1.5 0 2.7 1.2 2.7 2.7 0 1.9-1.7 3.4-4.4 5.8 L40 16z"
            fill="#FB7185"
          />
        ) : null}
      </Svg>
    );
  }

  if (kind === 'nova') {
    // Nova — Cute Mini Cyber-Bot matching the 10T4 Quantum Tech theme!
    return (
      <Svg width={size} height={size} viewBox="0 0 80 80">
        <Defs>
          <RadialGradient id={glowId} cx="50%" cy="50%" r="50%">
            <Stop offset="0%" stopColor="#CFFAFE" stopOpacity={0.9} />
            <Stop offset="100%" stopColor="#38BDF8" stopOpacity={0.14} />
          </RadialGradient>
        </Defs>
        <Circle cx="40" cy="42" r="35" fill={`url(#${glowId})`} />
        {/* Glowing Antenna */}
        <Line x1="40" y1="11" x2="40" y2="23" stroke="#38BDF8" strokeWidth="3.2" strokeLinecap="round" />
        <Circle cx="40" cy="10" r="5" fill={isExcited ? '#FDE047' : isShy ? '#F472B6' : '#00F5FF'} />
        <Circle cx="38.5" cy="8.5" r="1.6" fill="#FFFFFF" />
        {/* Ear Pods */}
        <Rect x="9" y="34" width="8" height="17" rx="4" fill="#38BDF8" />
        <Rect x="63" y="34" width="8" height="17" rx="4" fill="#6366F1" />
        {/* Rounded Robot Head */}
        <Rect x="16" y="22" width="48" height="40" rx="16" fill="#F8FAFC" stroke="#38BDF8" strokeWidth="2.4" />
        {/* Dark Obsidian OLED Visor */}
        <Rect x="22" y="29" width="36" height="25" rx="10" fill="#09132B" />
        {/* Expressive LED Face inside Visor */}
        {isShy ? (
          <>
            {/* Cute `> <` shy LED eyes + pink digital blush */}
            <Path d="M28 38 L34 41 L28 44" fill="none" stroke="#F472B6" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
            <Path d="M52 38 L46 41 L52 44" fill="none" stroke="#F472B6" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
            <Circle cx="27" cy="47" r="2.2" fill="#FB7185" opacity={0.8} />
            <Circle cx="53" cy="47" r="2.2" fill="#FB7185" opacity={0.8} />
            <Path d="M36 47 Q40 49.5 44 47" fill="none" stroke="#F472B6" strokeWidth="2" strokeLinecap="round" />
          </>
        ) : isPeek ? (
          <>
            <Path d="M28 38 L34 41 L28 44" fill="none" stroke="#38BDF8" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
            <Circle cx="49" cy="40.5" r="4" fill="#00F5FF" />
            <Circle cx="50.3" cy="39.2" r="1.4" fill="#FFFFFF" />
            <Path d="M36 48 Q40 50.5 44 48" fill="none" stroke="#34D399" strokeWidth="2.2" strokeLinecap="round" />
          </>
        ) : isExcited ? (
          <>
            <Path d="M27 42 Q31.5 36 36 42" fill="none" stroke="#34D399" strokeWidth="3" strokeLinecap="round" />
            <Path d="M44 42 Q48.5 36 53 42" fill="none" stroke="#34D399" strokeWidth="3" strokeLinecap="round" />
            <Path d="M35 47 Q40 52 45 47" fill="none" stroke="#34D399" strokeWidth="2.6" strokeLinecap="round" />
          </>
        ) : blinking ? (
          <>
            <Line x1="27" y1="41" x2="35" y2="41" stroke="#00F5FF" strokeWidth="2.8" strokeLinecap="round" />
            <Line x1="45" y1="41" x2="53" y2="41" stroke="#00F5FF" strokeWidth="2.8" strokeLinecap="round" />
            <Path d="M36 47.5 Q40 50.5 44 47.5" fill="none" stroke="#34D399" strokeWidth="2.2" strokeLinecap="round" />
          </>
        ) : (
          <>
            <Circle cx={31 + eyeShiftX} cy="40.5" r="4.2" fill="#00F5FF" />
            <Circle cx={49 + eyeShiftX} cy="40.5" r="4.2" fill="#00F5FF" />
            <Circle cx={32.4 + eyeShiftX} cy="39" r="1.5" fill="#FFFFFF" />
            <Circle cx={50.4 + eyeShiftX} cy="39" r="1.5" fill="#FFFFFF" />
            <Circle cx="26" cy="46.5" r="2" fill="#F472B6" opacity={0.65} />
            <Circle cx="54" cy="46.5" r="2" fill="#F472B6" opacity={0.65} />
            <Path d="M35.5 47.5 Q40 51 44.5 47.5" fill="none" stroke="#34D399" strokeWidth="2.4" strokeLinecap="round" />
          </>
        )}
        {/* Tiny Floating Robo-Hands */}
        <Circle cx="23" cy={isShy ? 44 : 65} r="4.8" fill="#E0F2FE" stroke="#38BDF8" strokeWidth="1.8" />
        <Circle cx="57" cy={isShy ? 44 : 65} r="4.8" fill="#E0F2FE" stroke="#6366F1" strokeWidth="1.8" />
      </Svg>
    );
  }

  if (kind === 'foxy') {
    // Foxy — FPT-Orange Star Fox with warm scarf vibes!
    return (
      <Svg width={size} height={size} viewBox="0 0 80 80">
        <Defs>
          <RadialGradient id={glowId} cx="50%" cy="50%" r="50%">
            <Stop offset="0%" stopColor="#FFEDD5" stopOpacity={0.92} />
            <Stop offset="100%" stopColor="#FB923C" stopOpacity={0.14} />
          </RadialGradient>
        </Defs>
        <Circle cx="40" cy="42" r="35" fill={`url(#${glowId})`} />
        {/* Big Fluffy Fox Ears */}
        <Polygon points="16,35 17,12 34,26" fill="#EA580C" />
        <Polygon points="64,35 63,12 46,26" fill="#EA580C" />
        <Polygon points="20,30 21,18 30,26" fill="#FFF7ED" />
        <Polygon points="60,30 59,18 50,26" fill="#FFF7ED" />
        {/* Head */}
        <Ellipse cx="40" cy="45" rx="25" ry="21" fill="#F97316" />
        {/* Cream Cheek Fur */}
        <Path d="M16 46 Q40 70 64 46 Q53 56 40 56 Q27 56 16 46 Z" fill="#FFF7ED" />
        {/* Blush */}
        <Ellipse cx="24" cy="49" rx="4.5" ry="2.8" fill="#FB7185" opacity={0.62} />
        <Ellipse cx="56" cy="49" rx="4.5" ry="2.8" fill="#FB7185" opacity={0.62} />
        {/* Eyes */}
        {isExcited || isShy ? (
          <>
            <Path d="M25 43 Q30 38 35 43" fill="none" stroke="#1E293B" strokeWidth="2.8" strokeLinecap="round" />
            <Path d="M45 43 Q50 38 55 43" fill="none" stroke="#1E293B" strokeWidth="2.8" strokeLinecap="round" />
          </>
        ) : blinking ? (
          <>
            <Line x1="26" y1="43" x2="34" y2="43" stroke="#1E293B" strokeWidth="2.5" strokeLinecap="round" />
            <Line x1="46" y1="43" x2="54" y2="43" stroke="#1E293B" strokeWidth="2.5" strokeLinecap="round" />
          </>
        ) : (
          <>
            <Circle cx={30 + eyeShiftX} cy="42.5" r="4" fill="#1E293B" />
            <Circle cx={50 + eyeShiftX} cy="42.5" r="4" fill="#1E293B" />
            <Circle cx={31.4 + eyeShiftX} cy="41" r="1.4" fill="#FFFFFF" />
            <Circle cx={51.4 + eyeShiftX} cy="41" r="1.4" fill="#FFFFFF" />
          </>
        )}
        {/* Cute Nose & Smile */}
        <Polygon points="37,48 43,48 40,52" fill="#1E293B" />
        <Path d="M35 55 Q40 59 45 55" fill="none" stroke="#1E293B" strokeWidth="2.2" strokeLinecap="round" />
        {/* Little Star on Forehead */}
        <Path d="M40 28 L41.5 31.8 L45.3 33.3 L41.5 34.8 L40 38.6 L38.5 34.8 L34.7 33.3 L38.5 31.8 Z" fill="#FDE047" />
      </Svg>
    );
  }

  // Hoo — Mint-Emerald Chubby Cute Star Owl
  return (
    <Svg width={size} height={size} viewBox="0 0 80 80">
      <Defs>
        <RadialGradient id={glowId} cx="50%" cy="50%" r="50%">
          <Stop offset="0%" stopColor="#D1FAE5" stopOpacity={0.9} />
          <Stop offset="100%" stopColor="#34D399" stopOpacity={0.14} />
        </RadialGradient>
      </Defs>
      <Circle cx="40" cy="42" r="35" fill={`url(#${glowId})`} />
      {/* Little Tuft Ears */}
      <Polygon points="20,27 22,15 32,23" fill="#059669" />
      <Polygon points="60,27 58,15 48,23" fill="#059669" />
      {/* Plump Owl Body/Head */}
      <Ellipse cx="40" cy="45" rx="24" ry="23" fill="#10B981" />
      <Ellipse cx="40" cy="54" rx="15" ry="12" fill="#ECFDF5" />
      {/* Big Cute Glasses-like Eye Rings */}
      <Circle cx="30" cy="41" r="9.5" fill="#FFFFFF" />
      <Circle cx="50" cy="41" r="9.5" fill="#FFFFFF" />
      {isExcited || isShy ? (
        <>
          <Path d="M25.5 41 Q30 36.5 34.5 41" fill="none" stroke="#0F172A" strokeWidth="2.6" strokeLinecap="round" />
          <Path d="M45.5 41 Q50 36.5 54.5 41" fill="none" stroke="#0F172A" strokeWidth="2.6" strokeLinecap="round" />
        </>
      ) : blinking ? (
        <>
          <Line x1="26" y1="41" x2="34" y2="41" stroke="#0F172A" strokeWidth="2.4" strokeLinecap="round" />
          <Line x1="46" y1="41" x2="54" y2="41" stroke="#0F172A" strokeWidth="2.4" strokeLinecap="round" />
        </>
      ) : (
        <>
          <Circle cx={30 + eyeShiftX} cy="41" r="4.4" fill="#0F172A" />
          <Circle cx={50 + eyeShiftX} cy="41" r="4.4" fill="#0F172A" />
          <Circle cx={31.4 + eyeShiftX} cy="39.4" r="1.6" fill="#FFFFFF" />
          <Circle cx={51.4 + eyeShiftX} cy="39.4" r="1.6" fill="#FFFFFF" />
        </>
      )}
      {/* Cute Golden Beak */}
      <Polygon points="37,46 43,46 40,51.5" fill="#FBBF24" />
      {/* Blush */}
      <Circle cx="21" cy="47" r="3" fill="#FB7185" opacity={0.55} />
      <Circle cx="59" cy="47" r="3" fill="#FB7185" opacity={0.55} />
    </Svg>
  );
}

const FloatingCompanion = memo(function FloatingCompanion({
  kind,
  size,
  mood,
  active,
  delayMs = 0,
  floatAmp = 7,
  tiltDeg = 4,
  bounceTrigger = 0,
}: {
  kind: CuteCompanionKind;
  size: number;
  mood: AuthMascotMood;
  active: boolean;
  delayMs?: number;
  floatAmp?: number;
  tiltDeg?: number;
  bounceTrigger?: number;
}) {
  const floatVal = useSharedValue(0);
  const popScale = useSharedValue(1);
  const [blinking, setBlinking] = useState(false);

  // Smooth bobbing + gentle playful tilt
  useEffect(() => {
    if (!active) {
      cancelAnimation(floatVal);
      floatVal.value = 0;
      return;
    }
    floatVal.value = withDelay(
      delayMs,
      withRepeat(
        withSequence(
          withTiming(1, { duration: 2100 + (delayMs % 500), easing: Easing.inOut(Easing.sin) }),
          withTiming(0, { duration: 2100 + (delayMs % 500), easing: Easing.inOut(Easing.sin) }),
        ),
        -1,
        false,
      ),
    );
    return () => cancelAnimation(floatVal);
  }, [active, delayMs, floatVal]);

  const canBlink = active && mood !== 'shy' && mood !== 'excited';

  // Natural occasional blinking (staggered per companion, zero busy loops)
  useEffect(() => {
    if (!canBlink) {
      return;
    }
    let blinkTimeout: ReturnType<typeof setTimeout> | null = null;
    const interval = setInterval(() => {
      setBlinking(true);
      blinkTimeout = setTimeout(() => setBlinking(false), 150);
    }, 3400 + delayMs * 2);

    return () => {
      clearInterval(interval);
      if (blinkTimeout) clearTimeout(blinkTimeout);
    };
  }, [canBlink, delayMs]);

  // Joyful spring hop on tap or mood transition to excited/shy
  useEffect(() => {
    if (!active) return;
    if (bounceTrigger > 0 || mood === 'excited' || mood === 'shy') {
      popScale.value = withSequence(
        withSpring(1.14, { damping: 9, stiffness: 260 }),
        withSpring(1, { damping: 12, stiffness: 200 }),
      );
    }
  }, [active, bounceTrigger, mood, popScale]);

  const animStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: interpolate(floatVal.value, [0, 1], [floatAmp, -floatAmp]) },
      { rotate: `${interpolate(floatVal.value, [0, 1], [-tiltDeg, tiltDeg])}deg` },
      { scale: popScale.value },
    ],
  }));

  return (
    <Animated.View style={animStyle}>
      <CompanionSvg kind={kind} size={size} mood={mood} blinking={canBlink && blinking} />
    </Animated.View>
  );
});

/* -------------------------------------------------------------------------- */
/* 3. Interactive Tap-Burst Sparkle & Heart Confetti                          */
/* -------------------------------------------------------------------------- */

const BURST_PARTICLES = [
  { angleDeg: -140, dist: 74, color: '#F472B6', kind: 'heart' as const, size: 15 },
  { angleDeg: -105, dist: 86, color: '#00F5FF', kind: 'star' as const, size: 16 },
  { angleDeg: -72, dist: 84, color: '#FDE047', kind: 'star' as const, size: 14 },
  { angleDeg: -38, dist: 72, color: '#FB7185', kind: 'heart' as const, size: 15 },
  { angleDeg: 18, dist: 64, color: '#818CF8', kind: 'star' as const, size: 13 },
  { angleDeg: 162, dist: 64, color: '#34D399', kind: 'star' as const, size: 13 },
];

const TapBurstParticle = memo(function TapBurstParticle({
  angleDeg,
  dist,
  color,
  kind,
  size,
  trigger,
}: {
  angleDeg: number;
  dist: number;
  color: string;
  kind: 'star' | 'heart';
  size: number;
  trigger: number;
}) {
  const progress = useSharedValue(0);

  useEffect(() => {
    if (trigger <= 0) return;
    progress.value = 0;
    progress.value = withTiming(1, { duration: 760, easing: Easing.out(Easing.cubic) });
  }, [progress, trigger]);

  const rad = (angleDeg * Math.PI) / 180;
  const targetX = Math.cos(rad) * dist;
  const targetY = Math.sin(rad) * dist;

  const style = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.12, 0.72, 1], [0, 1, 0.9, 0]),
    transform: [
      { translateX: interpolate(progress.value, [0, 1], [0, targetX]) },
      { translateY: interpolate(progress.value, [0, 1], [0, targetY]) },
      { scale: interpolate(progress.value, [0, 0.35, 1], [0.3, 1.25, 0.45]) },
      { rotate: `${interpolate(progress.value, [0, 1], [0, 55])}deg` },
    ],
  }));

  return (
    <Animated.View pointerEvents="none" style={[styles.burstParticle, style]}>
      {kind === 'star' ? (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M12 1.5 L14.7 9.3 L22.5 12 L14.7 14.7 L12 22.5 L9.3 14.7 L1.5 12 L9.3 9.3 Z"
            fill={color}
          />
        </Svg>
      ) : (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M12 20.6l-1.35-1.23C5.8 14.95 2.6 12.05 2.6 8.5 2.6 5.6 4.88 3.3 7.75 3.3c1.64 0 3.22.76 4.25 1.97C13.03 4.06 14.61 3.3 16.25 3.3c2.87 0 5.15 2.3 5.15 5.2 0 3.55-3.2 6.45-8.05 10.87L12 20.6z"
            fill={color}
          />
        </Svg>
      )}
    </Animated.View>
  );
});

/* -------------------------------------------------------------------------- */
/* 4. Levitating BrandLogo with Orbiting Cyber-Pastel Magic Halo Ring         */
/* -------------------------------------------------------------------------- */

const OrbitingBrandCenterpiece = memo(function OrbitingBrandCenterpiece({
  logoSize,
  ringSize,
  active,
  bounceTrigger,
}: {
  logoSize: number;
  ringSize: number;
  active: boolean;
  bounceTrigger: number;
}) {
  const brandGradient = useBrandGradient();
  const isDark = useIsDark();
  const levitate = useSharedValue(0);
  const spin = useSharedValue(0);
  const pulse = useSharedValue(0);
  const tapScale = useSharedValue(1);

  useEffect(() => {
    if (!active) {
      cancelAnimation(levitate);
      cancelAnimation(spin);
      cancelAnimation(pulse);
      return;
    }
    levitate.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 2400, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: 2400, easing: Easing.inOut(Easing.sin) }),
      ),
      -1,
      false,
    );
    spin.value = withRepeat(
      withTiming(360, { duration: 22000, easing: Easing.linear }),
      -1,
      false,
    );
    pulse.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 2000, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: 2000, easing: Easing.inOut(Easing.sin) }),
      ),
      -1,
      false,
    );
    return () => {
      cancelAnimation(levitate);
      cancelAnimation(spin);
      cancelAnimation(pulse);
    };
  }, [active, levitate, pulse, spin]);

  useEffect(() => {
    if (!active || bounceTrigger <= 0) return;
    tapScale.value = withSequence(
      withSpring(1.12, { damping: 8, stiffness: 280 }),
      withSpring(1, { damping: 12, stiffness: 210 }),
    );
  }, [active, bounceTrigger, tapScale]);

  const spinStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${spin.value}deg` }],
  }));

  const glowStyle = useAnimatedStyle(() => ({
    opacity: interpolate(pulse.value, [0, 1], [isDark ? 0.34 : 0.24, isDark ? 0.62 : 0.44]),
    transform: [{ scale: interpolate(pulse.value, [0, 1], [0.94, 1.12]) }],
  }));

  const logoFloatStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: interpolate(levitate.value, [0, 1], [5, -6]) },
      { scale: tapScale.value },
    ],
  }));

  return (
    <View style={[styles.centerpieceWrap, { width: ringSize, height: ringSize }]}>
      {/* Soft Pulsing Glow Halo */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.centerGlow,
          {
            width: logoSize * 1.48,
            height: logoSize * 1.48,
            borderRadius: logoSize * 0.74,
            backgroundColor: brandGradient[0],
          },
          glowStyle,
        ]}
      />

      {/* Slowly Orbiting Dashed Halo Ring + Sparkle Satellites */}
      <Animated.View
        pointerEvents="none"
        style={[styles.orbitRingWrap, { width: ringSize, height: ringSize }, spinStyle]}>
        <Svg width={ringSize} height={ringSize} viewBox="0 0 200 200">
          <Circle
            cx="100"
            cy="100"
            r="88"
            fill="none"
            stroke={isDark ? '#38BDF8' : brandGradient[0]}
            strokeOpacity={isDark ? 0.36 : 0.28}
            strokeWidth="1.6"
            strokeDasharray="8 8"
          />
          <Circle
            cx="100"
            cy="100"
            r="70"
            fill="none"
            stroke={isDark ? '#F472B6' : '#EC4899'}
            strokeOpacity={isDark ? 0.28 : 0.22}
            strokeWidth="1.2"
            strokeDasharray="4 10"
          />
          {/* Orbiting Cute Satellites */}
          <Circle cx="100" cy="12" r="5" fill="#00F5FF" />
          <Circle cx="188" cy="100" r="4.5" fill="#F472B6" />
          <Circle cx="100" cy="188" r="4" fill="#FDE047" />
          <Circle cx="12" cy="100" r="4.5" fill="#A855F7" />
        </Svg>
      </Animated.View>

      {/* Tap-Burst Sparkle & Heart Confetti */}
      {BURST_PARTICLES.map((p, idx) => (
        <TapBurstParticle key={idx} {...p} trigger={bounceTrigger} />
      ))}

      {/* Levitating Tech BrandLogo */}
      <Animated.View style={logoFloatStyle}>
        <BrandLogo size={logoSize} detailed={logoSize >= 48} />
      </Animated.View>
    </View>
  );
});

/* -------------------------------------------------------------------------- */
/* 5. Desktop Full Cute Interactive Stage (Replaces Static Showcase Intro!)   */
/* -------------------------------------------------------------------------- */

export const AuthCuteDesktopStage = memo(function AuthCuteDesktopStage({
  mood,
  isCloudSyncEnabled,
  studentCount,
  teacherCount,
}: {
  mood: AuthMascotMood;
  isCloudSyncEnabled: boolean;
  studentCount: number;
  teacherCount: number;
}) {
  const theme = useTheme();
  const isDark = useIsDark();
  const brandGradient = useBrandGradient();
  const active = useAnimationActive();

  const [greetingIndex, setGreetingIndex] = useState(0);
  const [tapCount, setTapCount] = useState(0);

  const handlePlayfulTap = useCallback(() => {
    if (Platform.OS !== 'web') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    }
    setTapCount((n) => n + 1);
    setGreetingIndex((i) => (i + 1) % CUTE_GREETINGS.length);
  }, []);

  const bubbleText = MOOD_MESSAGES[mood] ?? CUTE_GREETINGS[greetingIndex];

  return (
    <Pressable
      onPress={handlePlayfulTap}
      accessibilityRole="button"
      accessibilityLabel="Chạm để tương tác với linh vật dễ thương Lớp 10T4"
      style={styles.desktopStageWrap}>
      {/* Interactive Floating Speech Bubble */}
      <View
        style={[
          styles.speechBubble,
          WEB_GLASS_PILL,
          Shadow.card,
          {
            backgroundColor: isDark ? 'rgba(20, 27, 45, 0.88)' : 'rgba(255, 255, 255, 0.92)',
            borderColor: isDark ? 'rgba(56, 189, 248, 0.36)' : 'rgba(56, 189, 248, 0.34)',
          },
        ]}>
        <Text style={[styles.speechText, { color: theme.text }]}>{bubbleText}</Text>
      </View>

      {/* Main Cute Orbit Stage: 4 Adorable Companions around Levitating 10T4 Core */}
      <View style={styles.orbitStageBox}>
        {/* Soft Gradient Aura Platform */}
        <LinearGradient
          colors={
            isDark
              ? [`${brandGradient[0]}20`, 'rgba(236, 72, 153, 0.14)', 'rgba(6, 182, 212, 0.14)']
              : [`${brandGradient[0]}14`, 'rgba(244, 114, 182, 0.14)', 'rgba(56, 189, 248, 0.14)']
          }
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[
            styles.stageAuraDisc,
            { borderColor: isDark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(148, 163, 184, 0.22)' },
          ]}
        />

        {/* Top-Left: Mochi the Cloud Cat (covers eyes on password!) */}
        <View style={styles.companionTopLeft}>
          <FloatingCompanion
            kind="mochi"
            size={92}
            mood={mood}
            active={active}
            delayMs={0}
            floatAmp={8}
            tiltDeg={5}
            bounceTrigger={tapCount}
          />
        </View>

        {/* Top-Right: Nova the Mini Cyber-Bot */}
        <View style={styles.companionTopRight}>
          <FloatingCompanion
            kind="nova"
            size={88}
            mood={mood}
            active={active}
            delayMs={350}
            floatAmp={7}
            tiltDeg={4}
            bounceTrigger={tapCount}
          />
        </View>

        {/* Bottom-Left: Foxy the Star Fox */}
        <View style={styles.companionBottomLeft}>
          <FloatingCompanion
            kind="foxy"
            size={80}
            mood={mood}
            active={active}
            delayMs={650}
            floatAmp={6}
            tiltDeg={5}
            bounceTrigger={tapCount}
          />
        </View>

        {/* Bottom-Right: Hoo the Mint Owl */}
        <View style={styles.companionBottomRight}>
          <FloatingCompanion
            kind="hoo"
            size={76}
            mood={mood}
            active={active}
            delayMs={950}
            floatAmp={6}
            tiltDeg={4}
            bounceTrigger={tapCount}
          />
        </View>

        {/* Center: Levitating 10T4 Quantum Core Logo */}
        <OrbitingBrandCenterpiece
          logoSize={88}
          ringSize={216}
          active={active}
          bounceTrigger={tapCount}
        />
      </View>

      {/* Clean Minimal Brand Title & Live Status Pill (Zero Intro Paragraphs!) */}
      <View style={styles.minimalTitleBlock}>
        <Text style={[styles.stageTitle, { color: theme.text }]}>Lớp 10T4</Text>
        <View
          style={[
            styles.livePill,
            WEB_GLASS_PILL,
            {
              backgroundColor: isDark ? 'rgba(20, 27, 45, 0.85)' : 'rgba(255, 255, 255, 0.88)',
              borderColor: isDark ? '#253044' : '#E2E8F0',
            },
          ]}>
          <View
            style={[
              styles.liveDot,
              { backgroundColor: isCloudSyncEnabled ? theme.success : theme.warning },
            ]}
          />
          <Text style={[styles.livePillText, { color: theme.textSecondary }]}>
            {studentCount > 0 || teacherCount > 0
              ? `${studentCount} bạn · ${teacherCount} GV · THPT FPT`
              : 'THPT FPT'}
          </Text>
        </View>
      </View>
    </Pressable>
  );
});

/* -------------------------------------------------------------------------- */
/* 6. Mobile / Compact Cute Animated Hero (Replaces Static BrandHeroHeader!)  */
/* -------------------------------------------------------------------------- */

export const AuthCuteMobileHeader = memo(function AuthCuteMobileHeader({
  mood = 'idle',
  isCloudSyncEnabled,
  studentCount,
  teacherCount,
  customCaption,
}: {
  mood?: AuthMascotMood;
  isCloudSyncEnabled: boolean;
  studentCount: number;
  teacherCount: number;
  customCaption?: string;
}) {
  const theme = useTheme();
  const isDark = useIsDark();
  const active = useAnimationActive();

  const [greetingIndex, setGreetingIndex] = useState(0);
  const [tapCount, setTapCount] = useState(0);

  const handlePlayfulTap = useCallback(() => {
    if (Platform.OS !== 'web') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    }
    setTapCount((n) => n + 1);
    setGreetingIndex((i) => (i + 1) % CUTE_GREETINGS.length);
  }, []);

  const bubbleText = customCaption ?? MOOD_MESSAGES[mood] ?? CUTE_GREETINGS[greetingIndex];

  return (
    <Pressable
      onPress={handlePlayfulTap}
      accessibilityRole="button"
      accessibilityLabel="Chạm linh vật dễ thương Lớp 10T4"
      style={styles.mobileHeroWrap}>
      {/* Compact Animated Trio: Mochi Cat + Levitating 10T4 Core + Nova Bot */}
      <View style={styles.mobileTrioRow}>
        <FloatingCompanion
          kind="mochi"
          size={62}
          mood={mood}
          active={active}
          delayMs={0}
          floatAmp={5}
          tiltDeg={5}
          bounceTrigger={tapCount}
        />

        <OrbitingBrandCenterpiece
          logoSize={56}
          ringSize={106}
          active={active}
          bounceTrigger={tapCount}
        />

        <FloatingCompanion
          kind="nova"
          size={60}
          mood={mood}
          active={active}
          delayMs={320}
          floatAmp={5}
          tiltDeg={4}
          bounceTrigger={tapCount}
        />
      </View>

      {/* Clean Minimal Title + Reactive Cute Bubble */}
      <View style={styles.mobileTitleRow}>
        <Text style={[styles.mobileTitle, { color: theme.text }]}>Lớp 10T4</Text>
        <View
          style={[
            styles.mobileLivePill,
            {
              backgroundColor: isDark ? 'rgba(20, 27, 45, 0.85)' : 'rgba(255, 255, 255, 0.9)',
              borderColor: isDark ? '#253044' : '#E2E8F0',
            },
          ]}>
          <View
            style={[
              styles.liveDot,
              { backgroundColor: isCloudSyncEnabled ? theme.success : theme.warning },
            ]}
          />
          <Text style={[styles.mobileLiveText, { color: theme.textSecondary }]}>
            {studentCount > 0 || teacherCount > 0
              ? `${studentCount} HS · ${teacherCount} GV`
              : isCloudSyncEnabled
                ? 'Online'
                : 'Local'}
          </Text>
        </View>
      </View>

      <View
        style={[
          styles.mobileBubble,
          WEB_GLASS_PILL,
          {
            backgroundColor: isDark ? 'rgba(20, 27, 45, 0.82)' : 'rgba(255, 255, 255, 0.88)',
            borderColor: isDark ? 'rgba(56, 189, 248, 0.28)' : 'rgba(244, 114, 182, 0.3)',
          },
        ]}>
        <Text style={[styles.mobileBubbleText, { color: theme.textSecondary }]} numberOfLines={1}>
          {bubbleText}
        </Text>
      </View>
    </Pressable>
  );
});

/* -------------------------------------------------------------------------- */
/* 7. Cute Animated Loading Companion for LoadingGateView                     */
/* -------------------------------------------------------------------------- */

export const AuthCuteLoadingBadge = memo(function AuthCuteLoadingBadge() {
  const active = useAnimationActive();

  return (
    <View style={styles.loadingRow}>
      <FloatingCompanion kind="mochi" size={58} mood="excited" active={active} delayMs={0} floatAmp={6} />
      <OrbitingBrandCenterpiece logoSize={54} ringSize={96} active={active} bounceTrigger={0} />
      <FloatingCompanion kind="nova" size={56} mood="excited" active={active} delayMs={280} floatAmp={6} />
    </View>
  );
});

const styles = StyleSheet.create({
  /* Ambient Backdrop */
  auroraOrb: {
    position: 'absolute',
    borderRadius: 999,
  },
  auroraTopLeft: {
    width: 360,
    height: 360,
    top: -110,
    left: -90,
  },
  auroraBottomRight: {
    width: 380,
    height: 380,
    bottom: -120,
    right: -100,
  },
  auroraCenterAccent: {
    width: 280,
    height: 280,
    top: '36%',
    left: '26%',
  },
  charmItem: {
    position: 'absolute',
  },

  /* Centerpiece Orbit */
  centerpieceWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  centerGlow: {
    position: 'absolute',
  },
  orbitRingWrap: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  burstParticle: {
    position: 'absolute',
  },

  /* Desktop Stage */
  desktopStageWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
    paddingVertical: 12,
  },
  speechBubble: {
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  speechText: {
    fontSize: 13.5,
    fontWeight: '800',
    letterSpacing: -0.1,
  },
  orbitStageBox: {
    width: 360,
    height: 330,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  stageAuraDisc: {
    position: 'absolute',
    width: 306,
    height: 306,
    borderRadius: 153,
    borderWidth: 1,
  },
  companionTopLeft: {
    position: 'absolute',
    top: 10,
    left: 14,
  },
  companionTopRight: {
    position: 'absolute',
    top: 14,
    right: 16,
  },
  companionBottomLeft: {
    position: 'absolute',
    bottom: 12,
    left: 24,
  },
  companionBottomRight: {
    position: 'absolute',
    bottom: 14,
    right: 26,
  },
  minimalTitleBlock: {
    alignItems: 'center',
    gap: 8,
  },
  stageTitle: {
    fontSize: 34,
    fontWeight: '900',
    letterSpacing: -1,
    lineHeight: 38,
  },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 13,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  livePillText: {
    fontSize: 12,
    fontWeight: '700',
  },

  /* Mobile Compact Hero */
  mobileHeroWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingTop: 2,
    paddingBottom: 2,
  },
  mobileTrioRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  mobileTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  mobileTitle: {
    fontSize: 22,
    fontWeight: '900',
    letterSpacing: -0.5,
  },
  mobileLivePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  mobileLiveText: {
    fontSize: 11,
    fontWeight: '700',
  },
  mobileBubble: {
    paddingHorizontal: 13,
    paddingVertical: 5,
    borderRadius: Radius.pill,
    borderWidth: 1,
    maxWidth: '92%',
  },
  mobileBubbleText: {
    fontSize: 12,
    fontWeight: '700',
  },

  /* Loading Badge */
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
});
