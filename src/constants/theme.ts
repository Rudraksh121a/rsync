import '@/global.css';

import { Platform } from 'react-native';
import { themeColors } from '../../shared/theme';

export const RDropTheme = themeColors;

export const Colors = {
  light: {
    primary: themeColors.primary,
    text: themeColors.black,
    background: themeColors.background,
    surface: themeColors.white,
    backgroundElement: themeColors.white,
    backgroundSelected: '#CFD6DA',
    textSecondary: themeColors.label,
  },
  dark: {
    primary: themeColors.primary,
    text: themeColors.black,
    background: themeColors.background,
    surface: themeColors.white,
    backgroundElement: themeColors.white,
    backgroundSelected: '#CFD6DA',
    textSecondary: themeColors.label,
  },
} as const;

export type ThemeColor = keyof typeof Colors.light;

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

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 960;
