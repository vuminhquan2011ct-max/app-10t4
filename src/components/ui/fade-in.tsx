import type { ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { Easing, FadeInDown } from 'react-native-reanimated';

import { useReducedMotionPref } from '@/components/decor/use-animation-active';

type FadeInProps = {
  children: ReactNode;
  /** Position in a staggered list; each step delays the entrance lightly (capped at 180ms). */
  index?: number;
  style?: StyleProp<ViewStyle>;
};

const MAX_STAGGER_SLOTS = 6;
const ENTERING_PRESETS = Array.from({ length: MAX_STAGGER_SLOTS + 1 }, (_, idx) =>
  FadeInDown.delay(idx * 30)
    .duration(220)
    .easing(Easing.out(Easing.cubic)),
);

/** Wraps content in a fast GPU-friendly fade + rise entrance, honoring reduced motion. */
export function FadeIn({ children, index = 0, style }: FadeInProps) {
  const reducedMotion = useReducedMotionPref();

  if (reducedMotion) {
    return <View style={style}>{children}</View>;
  }

  const slot = Math.max(0, Math.min(index, MAX_STAGGER_SLOTS));
  return (
    <Animated.View entering={ENTERING_PRESETS[slot]} style={style}>
      {children}
    </Animated.View>
  );
}
