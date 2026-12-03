const { themeColors } = require('./shared/theme');

/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './src/**/*.{js,jsx,ts,tsx}',
    './components/**/*.{js,jsx,ts,tsx}',
  ],
  presets: [require('nativewind/preset')],
  theme: {
    extend: {
      colors: {
        primary: themeColors.primary,
        background: themeColors.background,
        white: themeColors.white,
        black: themeColors.black,
        label: themeColors.label,
      },
    },
  },
  plugins: [],
};
