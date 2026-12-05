/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // PRESERVED — Exact existing brand colors
        primary: {
          50: '#e8edf5',
          100: '#d1dceb',
          200: '#a3b9d7',
          300: '#7596c3',
          400: '#4773af',
          500: '#1a365d',
          600: '#152b4a',
          700: '#102038',
          800: '#0a1525',
          900: '#050b13',
        },
        gold: {
          50: '#fbf3e6',
          100: '#f7e8cc',
          200: '#efd199',
          300: '#e7ba66',
          400: '#dfa333',
          500: '#d69e2e',
          600: '#b88527',
          700: '#9a6d20',
          800: '#7c5519',
          900: '#5e3d12',
        },
        // NEW — Supporting neutrals for consistent backgrounds and text
        surface: {
          DEFAULT: '#ffffff',
          subtle: '#f8fafc',
          muted: '#f1f5f9',
        },
        ink: {
          DEFAULT: '#0f172a',
          muted: '#475569',
          subtle: '#64748b',
        },
      },
      fontFamily: {
        // PRESERVED
        sans: ['Inter', 'system-ui', 'sans-serif'],
      },
      // NEW — Refined typography scale for impactful, Konna-style headings
      fontSize: {
        'display-xl': ['clamp(2.25rem, 5vw, 4rem)', { lineHeight: '1.05', letterSpacing: '-0.03em', fontWeight: '700' }],
        'display-lg': ['clamp(1.875rem, 4vw, 3rem)', { lineHeight: '1.1', letterSpacing: '-0.025em', fontWeight: '700' }],
        'display-md': ['clamp(1.5rem, 3vw, 2.25rem)', { lineHeight: '1.15', letterSpacing: '-0.02em', fontWeight: '700' }],
      },
      // NEW — Premium, softer shadows
      boxShadow: {
        'soft':  '0 1px 2px 0 rgb(15 23 42 / 0.04), 0 1px 3px 0 rgb(15 23 42 / 0.06)',
        'lift':  '0 4px 6px -1px rgb(15 23 42 / 0.06), 0 2px 4px -2px rgb(15 23 42 / 0.04)',
        'float': '0 12px 32px -8px rgb(15 23 42 / 0.12), 0 4px 12px -4px rgb(15 23 42 / 0.06)',
        'glow':  '0 0 0 1px rgb(26 54 93 / 0.04), 0 8px 24px -4px rgb(26 54 93 / 0.14)',
      },
      // NEW — Consistent border radii
      borderRadius: {
        'card':  '0.875rem',
        'panel': '1.25rem',
      },
      // NEW — Vertical rhythm
      spacing: {
        'section-sm': '3.5rem',
        'section':    '5rem',
        'section-lg': '7rem',
      },
    },
  },
  plugins: [],
}