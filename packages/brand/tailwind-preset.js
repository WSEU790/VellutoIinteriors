import { colors, easing } from './tokens.js';

/**
 * Shared Tailwind preset. Each app adds its own `content` globs and font stacks.
 * @type {import('tailwindcss').Config}
 */
export default {
  content: [],
  theme: {
    extend: {
      colors,
      letterSpacing: { eyebrow: '0.32em' },
      transitionTimingFunction: easing,
    },
  },
};
