/**
 * Design tokens and customizable brand accent palettes for the class manager app.
 *
 * Colors are defined for light and dark mode. Every key must exist in both
 * palettes because `ThemeColor` is the intersection of the two.
 */

import '@/global.css';

import { Platform } from 'react-native';

export const Colors = {
  light: {
    text: '#0F172A',
    textSecondary: '#475569',
    textMuted: '#64748B',
    background: '#F0F2F5',
    card: '#FFFFFF',
    backgroundElement: '#E8ECF2',
    backgroundSelected: '#DCE3EC',
    border: '#DFE3EA',
    accent: '#1877F2',
    accentText: '#1558B0',
    accentSoft: '#EBF3FF',
    accentOnFill: '#FFFFFF',
    success: '#059669',
    successSoft: '#ECFDF5',
    warning: '#D97706',
    warningSoft: '#FEF3C7',
    danger: '#DC2626',
    dangerSoft: '#FEE2E2',
    purple: '#7C3AED',
    purpleSoft: '#F3E8FF',
    gradientStart: '#1877F2',
    gradientEnd: '#4F46E5',
    gold: '#D97706',
    goldSoft: '#FEF3C7',
    silver: '#64748B',
    silverSoft: '#F1F5F9',
    bronze: '#C2762E',
    bronzeSoft: '#FFF3E6',
  },
  dark: {
    text: '#F8FAFC',
    textSecondary: '#CBD5E1',
    textMuted: '#8A96A8',
    background: '#0A0D14',
    card: '#141923',
    backgroundElement: '#1D2433',
    backgroundSelected: '#273145',
    border: '#242D3F',
    accent: '#3B82F6',
    accentText: '#93C5FD',
    accentSoft: '#162644',
    accentOnFill: '#FFFFFF',
    success: '#34D399',
    successSoft: '#0E2A22',
    warning: '#FBBF24',
    warningSoft: '#2C2213',
    danger: '#F87171',
    dangerSoft: '#2E171B',
    purple: '#A78BFA',
    purpleSoft: '#231A3D',
    gradientStart: '#2563EB',
    gradientEnd: '#6366F1',
    gold: '#FBBF24',
    goldSoft: '#35250E',
    silver: '#94A3B8',
    silverSoft: '#1E2532',
    bronze: '#E0954F',
    bronzeSoft: '#2D2013',
  },
} as const;

export type ThemePalette = {
  [K in keyof typeof Colors.light]: string;
};

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export type ThemeMode = 'system' | 'light' | 'dark';

export type AccentKey =
  | 'ocean'
  | 'aurora'
  | 'sunset'
  | 'emerald'
  | 'rose'
  | 'indigo'
  | 'sakura'
  | 'cyber'
  | 'matcha'
  | 'amber';

type AccentOverride = {
  accent: string;
  accentText: string;
  accentSoft: string;
  accentOnFill: string;
  gradientStart: string;
  gradientEnd: string;
};

export type AccentPreset = {
  key: AccentKey;
  label: string;
  preview: [string, string];
  light: AccentOverride;
  dark: AccentOverride;
};

export const ACCENT_PRESETS: Record<AccentKey, AccentPreset> = {
  ocean: {
    key: 'ocean',
    label: 'Đại dương',
    preview: ['#1877F2', '#4F46E5'],
    light: {
      accent: '#1877F2',
      accentText: '#1558B0',
      accentSoft: '#EBF3FF',
      accentOnFill: '#FFFFFF',
      gradientStart: '#1877F2',
      gradientEnd: '#4F46E5',
    },
    dark: {
      accent: '#3B82F6',
      accentText: '#93C5FD',
      accentSoft: '#162644',
      accentOnFill: '#FFFFFF',
      gradientStart: '#2563EB',
      gradientEnd: '#6366F1',
    },
  },
  aurora: {
    key: 'aurora',
    label: 'Cực quang',
    preview: ['#06B6D4', '#8B5CF6'],
    light: {
      accent: '#0E7490',
      accentText: '#0E7490',
      accentSoft: '#CFFAFE',
      accentOnFill: '#FFFFFF',
      gradientStart: '#06B6D4',
      gradientEnd: '#8B5CF6',
    },
    dark: {
      accent: '#22D3EE',
      accentText: '#67E8F9',
      accentSoft: '#0E2D38',
      accentOnFill: '#08141C',
      gradientStart: '#0891B2',
      gradientEnd: '#7C3AED',
    },
  },
  sunset: {
    key: 'sunset',
    label: 'FPT Cam',
    preview: ['#F97316', '#EC4899'],
    light: {
      accent: '#C2410C',
      accentText: '#C2410C',
      accentSoft: '#FFEDD5',
      accentOnFill: '#FFFFFF',
      gradientStart: '#F97316',
      gradientEnd: '#EC4899',
    },
    dark: {
      accent: '#FB923C',
      accentText: '#FDBA74',
      accentSoft: '#361E11',
      accentOnFill: '#1A1108',
      gradientStart: '#EA580C',
      gradientEnd: '#DB2777',
    },
  },
  emerald: {
    key: 'emerald',
    label: 'Ngọc lục bảo',
    preview: ['#059669', '#0EA5E9'],
    light: {
      accent: '#047857',
      accentText: '#047857',
      accentSoft: '#DCFCE7',
      accentOnFill: '#FFFFFF',
      gradientStart: '#059669',
      gradientEnd: '#0EA5E9',
    },
    dark: {
      accent: '#34D399',
      accentText: '#6EE7B7',
      accentSoft: '#0D2B22',
      accentOnFill: '#08141C',
      gradientStart: '#059669',
      gradientEnd: '#0284C7',
    },
  },
  rose: {
    key: 'rose',
    label: 'Hồng Ruby',
    preview: ['#E11D48', '#8B5CF6'],
    light: {
      accent: '#E11D48',
      accentText: '#BE123C',
      accentSoft: '#FFE4E6',
      accentOnFill: '#FFFFFF',
      gradientStart: '#E11D48',
      gradientEnd: '#8B5CF6',
    },
    dark: {
      accent: '#FB7185',
      accentText: '#FDA4AF',
      accentSoft: '#351520',
      accentOnFill: '#1A1108',
      gradientStart: '#E11D48',
      gradientEnd: '#7C3AED',
    },
  },
  indigo: {
    key: 'indigo',
    label: 'Chàm Cyber',
    preview: ['#4F46E5', '#06B6D4'],
    light: {
      accent: '#4F46E5',
      accentText: '#3730A3',
      accentSoft: '#E0E7FF',
      accentOnFill: '#FFFFFF',
      gradientStart: '#4F46E5',
      gradientEnd: '#06B6D4',
    },
    dark: {
      accent: '#818CF8',
      accentText: '#C7D2FE',
      accentSoft: '#1D1E42',
      accentOnFill: '#08141C',
      gradientStart: '#4F46E5',
      gradientEnd: '#0891B2',
    },
  },
  sakura: {
    key: 'sakura',
    label: 'Hoa Anh Đào',
    preview: ['#F472B6', '#FB7185'],
    light: {
      accent: '#C81E73',
      accentText: '#BE185D',
      accentSoft: '#FCE7F3',
      accentOnFill: '#FFFFFF',
      gradientStart: '#F472B6',
      gradientEnd: '#FB7185',
    },
    dark: {
      accent: '#F472B6',
      accentText: '#FBCFE8',
      accentSoft: '#3B162B',
      accentOnFill: '#1A1108',
      gradientStart: '#EC4899',
      gradientEnd: '#E11D48',
    },
  },
  cyber: {
    key: 'cyber',
    label: 'Neon Galaxy',
    preview: ['#00B4D8', '#A855F7'],
    light: {
      accent: '#9333EA',
      accentText: '#7E22CE',
      accentSoft: '#F3E8FF',
      accentOnFill: '#FFFFFF',
      gradientStart: '#00B4D8',
      gradientEnd: '#A855F7',
    },
    dark: {
      accent: '#C084FC',
      accentText: '#E9D5FF',
      accentSoft: '#2A1647',
      accentOnFill: '#08141C',
      gradientStart: '#06B6D4',
      gradientEnd: '#9333EA',
    },
  },
  matcha: {
    key: 'matcha',
    label: 'Matcha Xanh',
    preview: ['#10B981', '#84CC16'],
    light: {
      accent: '#15803D',
      accentText: '#15803D',
      accentSoft: '#DCFCE7',
      accentOnFill: '#FFFFFF',
      gradientStart: '#10B981',
      gradientEnd: '#84CC16',
    },
    dark: {
      accent: '#4ADE80',
      accentText: '#BBF7D0',
      accentSoft: '#0F2E1D',
      accentOnFill: '#08141C',
      gradientStart: '#059669',
      gradientEnd: '#65A30D',
    },
  },
  amber: {
    key: 'amber',
    label: 'Trống Đồng Đông Sơn',
    preview: ['#B91C1C', '#D97706'],
    light: {
      accent: '#B91C1C',
      accentText: '#881313',
      accentSoft: '#FCE8E2',
      accentOnFill: '#FFFFFF',
      gradientStart: '#B91C1C',
      gradientEnd: '#D97706',
    },
    dark: {
      accent: '#F59E0B',
      accentText: '#FDE68A',
      accentSoft: '#36200D',
      accentOnFill: '#1A1108',
      gradientStart: '#991B1B',
      gradientEnd: '#D97706',
    },
  },
};

export const ACCENT_PRESET_LIST: AccentPreset[] = [
  ACCENT_PRESETS.ocean,
  ACCENT_PRESETS.aurora,
  ACCENT_PRESETS.sunset,
  ACCENT_PRESETS.emerald,
  ACCENT_PRESETS.rose,
  ACCENT_PRESETS.indigo,
  ACCENT_PRESETS.sakura,
  ACCENT_PRESETS.cyber,
  ACCENT_PRESETS.matcha,
  ACCENT_PRESETS.amber,
];

export const Fonts = Platform.select({
  ios: {
    sans: 'system-ui',
    serif: 'ui-serif',
    rounded: 'ui-rounded',
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const Radius = {
  xs: 8,
  sm: 12,
  md: 16,
  lg: 22,
  xl: 28,
  pill: 999,
} as const;

/** Subtle hairline-era elevation used by cards on iOS, mapped to `elevation` on Android. */
export const Shadow = {
  card: {
    shadowColor: '#0F172A',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 2 },
    elevation: 2,
  },
  floating: {
    shadowColor: '#0F172A',
    shadowOpacity: 0.12,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
} as const;

/** Brand gradient default (overridden dynamically by ThemePreferenceProvider). */
export const BrandGradient = {
  light: ['#1877F2', '#4F46E5'],
  dark: ['#2563EB', '#6366F1'],
} as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;

/** Height reserved at the bottom of every screen for the social bottom tab bar. */
export const TabBarSpace = 96;

export const MaxContentWidth = 680;
