import plugin from 'tailwindcss/plugin';

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        'on-solid': 'var(--on-solid)',
        clay: { DEFAULT: '#99442E', hover: '#823824', soft: 'rgba(201,100,66,0.10)' },
        surface: { 0: 'var(--bg-0)', 1: 'var(--bg-1)', 2: 'var(--bg-2)', 3: 'var(--bg-3)' },
        background: 'var(--bg-2)',
        foreground: 'var(--text-primary)',
        card: 'var(--bg-2)',
        'card-foreground': 'var(--text-primary)',
        popover: 'var(--bg-2)',
        'popover-foreground': 'var(--text-primary)',
        primary: 'var(--accent)',
        'primary-foreground': 'var(--on-solid)',
        secondary: 'var(--bg-1)',
        'secondary-foreground': 'var(--text-primary)',
        muted: 'var(--bg-1)',
        'muted-foreground': 'var(--text-secondary)',
        accent: 'var(--bg-3)',
        'accent-foreground': 'var(--text-primary)',
        destructive: 'var(--error)',
        'destructive-foreground': '#FFFFFF',
        border: 'var(--border)',
        input: 'var(--border)',
        ring: 'var(--ring)',
      },
      fontFamily: {
        heading: ['inherit'],
      },
    },
  },
  plugins: [
    plugin(({ addVariant }) => {
      addVariant('data-active', '&[data-active]');
      addVariant('data-open', '&[data-open]');
      addVariant('data-closed', '&[data-closed]');
      addVariant('data-checked', '&[data-checked]');
      addVariant('data-disabled', '&[data-disabled]');
      addVariant('data-placeholder', '&[data-placeholder]');
      addVariant('data-starting-style', '&[data-starting-style]');
      addVariant('data-ending-style', '&[data-ending-style]');
      addVariant('data-horizontal', '&[data-orientation="horizontal"]');
      addVariant('data-vertical', '&[data-orientation="vertical"]');
      addVariant('group-data-horizontal', ':merge(.group)[data-orientation="horizontal"] &');
      addVariant('group-data-vertical', ':merge(.group)[data-orientation="vertical"] &');
    }),
  ],
};
