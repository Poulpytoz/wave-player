/** @type {import('tailwindcss').Config} */
export default {
  content: ['./ios/index.html', './ios/**/*.{ts,tsx}', './src/components/Library.tsx'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'Segoe UI', 'sans-serif']
      },
      colors: {
        ink: '#0d0f12',
        panel: '#15181d',
        panel2: '#1d2229',
        line: '#2b313a',
        muted: '#9aa5b1',
        orange: '#ff6a2a',
        teal: '#36d1c4'
      }
    }
  },
  plugins: []
};
