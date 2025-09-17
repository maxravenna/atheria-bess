/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: "#054758", // Atheria
          50:  "#EDF2F3",
          100: "#D8E6EA",
          600: "#06576B",
          700: "#043440",
          800: "#032831",
        },
      },
    },
  },
  plugins: [],
};
