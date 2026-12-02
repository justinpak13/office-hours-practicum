/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: ["class"],
  content: [
    "./pages/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./lib/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        "background": "oklch(var(--background) / <alpha-value>)",
        "foreground": "oklch(var(--foreground) / <alpha-value>)",
        "card": {
          "DEFAULT": "oklch(var(--card) / <alpha-value>)",
          "foreground": "oklch(var(--card-foreground) / <alpha-value>)"
        },
        "popover": {
          "DEFAULT": "oklch(var(--popover) / <alpha-value>)",
          "foreground": "oklch(var(--popover-foreground) / <alpha-value>)"
        },
        "primary": {
          "DEFAULT": "oklch(var(--primary) / <alpha-value>)",
          "foreground": "oklch(var(--primary-foreground) / <alpha-value>)"
        },
        "secondary": {
          "DEFAULT": "oklch(var(--secondary) / <alpha-value>)",
          "foreground": "oklch(var(--secondary-foreground) / <alpha-value>)"
        },
        "muted": {
          "DEFAULT": "oklch(var(--muted) / <alpha-value>)",
          "foreground": "oklch(var(--muted-foreground) / <alpha-value>)"
        },
        "accent": {
          "DEFAULT": "oklch(var(--accent) / <alpha-value>)",
          "foreground": "oklch(var(--accent-foreground) / <alpha-value>)"
        },
        "destructive": {
          "DEFAULT": "oklch(var(--destructive) / <alpha-value>)",
          "foreground": "oklch(var(--destructive-foreground) / <alpha-value>)"
        },
        "border": "oklch(var(--border) / <alpha-value>)",
        "input": "oklch(var(--input) / <alpha-value>)",
        "ring": "oklch(var(--ring) / <alpha-value>)",
        "chart-1": "oklch(var(--chart-1) / <alpha-value>)",
        "chart-2": "oklch(var(--chart-2) / <alpha-value>)",
        "chart-3": "oklch(var(--chart-3) / <alpha-value>)",
        "chart-4": "oklch(var(--chart-4) / <alpha-value>)",
        "chart-5": "oklch(var(--chart-5) / <alpha-value>)",
        "sidebar": {
          "DEFAULT": "oklch(var(--sidebar) / <alpha-value>)",
          "foreground": "oklch(var(--sidebar-foreground) / <alpha-value>)"
        },
        "sidebar-primary": "oklch(var(--sidebar-primary) / <alpha-value>)",
        "sidebar-primary-foreground": "oklch(var(--sidebar-primary-foreground) / <alpha-value>)",
        "sidebar-accent": "oklch(var(--sidebar-accent) / <alpha-value>)",
        "sidebar-accent-foreground": "oklch(var(--sidebar-accent-foreground) / <alpha-value>)",
        "sidebar-border": "oklch(var(--sidebar-border) / <alpha-value>)",
        "sidebar-ring": "oklch(var(--sidebar-ring) / <alpha-value>)",
        // The app's own colours (styles/tailwind.css): bg-oh-surface, text-oh-text...
        "oh": {
          "page": "var(--oh-page)",
          "page-translucent": "var(--oh-page-translucent)",
          "surface": "var(--oh-surface)",
          "surface-alt": "var(--oh-surface-alt)",
          "surface-muted": "var(--oh-surface-muted)",
          "surface-hover": "var(--oh-surface-hover)",
          "surface-row-hover": "var(--oh-surface-row-hover)",
          "surface-selected": "var(--oh-surface-selected)",
          "surface-sunken": "var(--oh-surface-sunken)",
          "footer": "var(--oh-footer)",
          "calendar-today": "var(--oh-calendar-today)",
          "navy": "var(--oh-navy)",
          "navy-closed": "var(--oh-navy-closed)",
          "text": "var(--oh-text)",
          "text-75": "var(--oh-text-75)",
          "text-65": "var(--oh-text-65)",
          "text-caption": "var(--oh-text-caption)",
          "text-disabled": "var(--oh-text-disabled)",
          "text-black": "var(--oh-text-black)",
          "text-ink": "var(--oh-text-ink)",
          "text-nav": "var(--oh-text-nav)",
          "heading": "var(--oh-heading)",
          "text-secondary": "var(--oh-text-secondary)",
          "text-gray": "var(--oh-text-gray)",
          "text-slate": "var(--oh-text-slate)",
          "text-muted": "var(--oh-text-muted)",
          "text-faint": "var(--oh-text-faint)",
          "text-brand": "var(--oh-text-brand)",
          "text-navy": "var(--oh-text-navy)",
          "text-sky": "var(--oh-text-sky)",
          "border": "var(--oh-border)",
          "border-light": "var(--oh-border-light)",
          "border-gray": "var(--oh-border-gray)",
          "border-input": "var(--oh-border-input)",
          "border-nav": "var(--oh-border-nav)",
          "divider": "var(--oh-divider)",
          "chart-grid": "var(--oh-chart-grid)",
          "link": "var(--oh-link)",
          "link-hover": "var(--oh-link-hover)",
          "link-active": "var(--oh-link-active)",
          "blue-bg": "var(--oh-blue-bg)",
          "blue-border": "var(--oh-blue-border)",
          "green": "var(--oh-green)",
          "green-bg": "var(--oh-green-bg)",
          "green-border": "var(--oh-green-border)",
          "red": "var(--oh-red)",
          "red-bg": "var(--oh-red-bg)",
          "red-border": "var(--oh-red-border)",
          "yellow": "var(--oh-yellow)",
          "yellow-bg": "var(--oh-yellow-bg)",
          "yellow-border": "var(--oh-yellow-border)",
          "orange": "var(--oh-orange)",
          "banner-gray": "var(--oh-banner-gray)",
          "banner-yellow": "var(--oh-banner-yellow)",
          "banner-blue": "var(--oh-banner-blue)",
          "banner-green": "var(--oh-banner-green)",
          "tag-bg": "var(--oh-tag-bg)",
          "tag-text": "var(--oh-tag-text)"
        }
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
};
