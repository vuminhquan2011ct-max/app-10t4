/**
 * Cross-platform visibility and reduced-motion hooks used to pause decorative
 * animations whenever the app/tab is hidden or the user prefers reduced motion.
 */

import { useEffect, useState } from 'react';
import { AccessibilityInfo, AppState, Platform } from 'react-native';

function getInitialVisibility(): boolean {
  if (Platform.OS === 'web') {
    return typeof document === 'undefined' ? true : document.visibilityState !== 'hidden';
  }
  return AppState.currentState === 'active';
}

function getInitialReducedMotion(): boolean {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  }
  return false;
}

/** Returns `true` when the OS/browser indicates reduced motion is preferred. */
export function useReducedMotionPref(): boolean {
  const [reduced, setReduced] = useState<boolean>(getInitialReducedMotion);

  useEffect(() => {
    if (Platform.OS === 'web') {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
      }
      return;
    }

    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) setReduced(Boolean(enabled));
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      setReduced(Boolean(enabled));
    });
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  return reduced;
}

/**
 * Returns `true` only when the screen/tab is foreground-visible AND reduced
 * motion is not enabled. Ambient loops should pause and cancel animations when `false`.
 */
export function useAnimationActive(): boolean {
  const [visible, setVisible] = useState<boolean>(getInitialVisibility);
  const reducedMotion = useReducedMotionPref();

  useEffect(() => {
    if (Platform.OS === 'web') {
      if (typeof document === 'undefined') return;
      const onVisibility = () => {
        setVisible(document.visibilityState !== 'hidden');
      };
      document.addEventListener('visibilitychange', onVisibility);
      return () => document.removeEventListener('visibilitychange', onVisibility);
    }

    const sub = AppState.addEventListener('change', (nextState) => {
      setVisible(nextState === 'active');
    });
    return () => sub.remove();
  }, []);

  return visible && !reducedMotion;
}
