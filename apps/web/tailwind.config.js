import brand from '@velluto/brand/tailwind-preset';

/** @type {import('tailwindcss').Config} */
export default {
  presets: [brand],
  // `relative: true` resolves globs from this file, not from the working directory.
  content: { relative: true, files: ['./index.html', './src/**/*.{ts,tsx}'] },
  theme: {
    extend: {
      fontFamily: {
        serif: ['"Cormorant Garamond"', 'Georgia', 'serif'],
        sans: ['Jost', 'system-ui', 'sans-serif'],
      },
      maxWidth: { site: '84rem' },
    },
  },
  plugins: [],
};
