/**
 * Velluto brand tokens: black · gold · marine/aqua teal.
 *
 * Text contrast on onyx (#121212): ivory 16.2:1, ivory-dim 6.2:1, gold 7.0:1,
 * teal-400 5.8:1, teal-300 8.9:1
 * (all WCAG AA). Gold is for brand moments and primary actions; teal is the
 * secondary accent for status, information and charts.
 */
export const colors = {
  onyx: { DEFAULT: '#121212', 950: '#070707', 900: '#0b0b0b', 800: '#161616', 700: '#1e1e1e', 600: '#2a2a28', 500: '#3a3936' },
  ivory: { DEFAULT: '#f3eee4', muted: '#cfc8bb', dim: '#9a948a' },
  champagne: '#e6d5b8',
  gold: { DEFAULT: '#b89a64', light: '#d1b886', dark: '#8c7445' },
  teal: {
    50: '#eaf7f8',
    100: '#cdeef0',
    200: '#a3e0e3',
    300: '#5cc2c9',
    400: '#2a9da8', // aqua teal: text and icons on dark surfaces
    500: '#1a7f8a',
    600: '#136670', // marine teal: fills and badges
    700: '#0e5158',
    800: '#0a3d42',
    900: '#062b2e',
    DEFAULT: '#136670',
  },
  /** Semantic colours for state; keep these distinct from the brand accents. */
  danger: { DEFAULT: '#e07a6e', muted: '#3a1d1a' },
  warning: { DEFAULT: '#e3b55b', muted: '#3a2f17' },
};

export const easing = { luxe: 'cubic-bezier(0.22, 1, 0.36, 1)' };
