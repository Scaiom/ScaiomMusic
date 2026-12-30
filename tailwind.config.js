/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          'Inter',
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Microsoft YaHei UI"',
          '"Microsoft YaHei"',
          '-apple-system',
          'BlinkMacSystemFont',
          'sans-serif',
        ],
      },
      colors: {
        glass: {
          surface: 'var(--glass-bg)',
          hover: 'var(--glass-bg-hover)',
          strong: 'var(--glass-bg-strong)',
          border: 'var(--glass-border)',
        },
        accent: {
          DEFAULT: 'var(--accent)',
          soft: 'var(--accent-soft)',
          glow: 'var(--accent-glow)',
        },
      },
      transitionTimingFunction: {
        lyric: 'cubic-bezier(0.23, 1, 0.32, 1)',
        spring: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
      borderRadius: {
        '2xl': '1rem',
        '3xl': '1.375rem',
        '4xl': '1.75rem',
      },
    },
  },
  plugins: [],
};
