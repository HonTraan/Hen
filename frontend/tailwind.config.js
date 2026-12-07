/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Be Vietnam Pro"', 'system-ui', '-apple-system', 'sans-serif'],
      },
      colors: {
        hen: {
          50: '#E6F4F2',
          100: '#CCE9E5',
          500: '#0F8B7E',
          600: '#0D7A6F',
          700: '#095E55',
        },
      },
    },
  },
  plugins: [],
};
