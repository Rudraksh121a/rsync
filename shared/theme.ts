/**
 * RDrop unified design system tokens shared across Android (React Native / NativeWind),
 * PC Web (Expo Web / Tailwind CSS), and native Android surfaces.
 */
export const themeColors = {
  primary: '#37474F',
  background: '#DEE4E7',
  white: '#FFFFFF',
  black: '#222222',
  label: '#757575',
} as const;

export type ThemeColorName = keyof typeof themeColors;

export const theme = {
  colors: themeColors,
  semantic: {
    canvas: themeColors.background,
    surface: themeColors.white,
    brand: themeColors.primary,
    textPrimary: themeColors.black,
    textSecondary: themeColors.label,
    textOnPrimary: themeColors.white,
    border: '#CFD6DA',
    progressTrack: themeColors.background,
    progressFill: themeColors.primary,
  },
} as const;
