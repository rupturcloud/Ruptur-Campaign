/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          primary: "#1e7d55",
          secondary: "#39d9bd",
        },
        ui: {
          bg: "#e2e5dc",
          panel: "#eceee7",
          border: "#c1c7ba",
          text: "#171d1c",
          sub: "#46524f",
        },
      },
      borderRadius: {
        xl: "14px",
        "2xl": "20px",
      },
      boxShadow: {
        card: "0 4px 14px rgba(0,0,0,0.1)",
      },
    },
  },
  plugins: [],
}