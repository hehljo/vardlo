import { readFileSync } from "node:fs"
import path from "node:path"
import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

const PROJECT_META = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "./project_meta.json"), "utf8")
)

function brandHtmlPlugin() {
  const title = PROJECT_META.productNames[PROJECT_META.defaultLocale] || PROJECT_META.brandName
  return {
    name: "brand-html-meta",
    transformIndexHtml(html: string) {
      return html
        .replace(/__BRAND_NAME__/g, PROJECT_META.brandName)
        .replace(/__PRODUCT_TITLE__/g, title)
        .replace(/__THEME_LIGHT_BG__/g, PROJECT_META.theme.light.background)
        .replace(/__THEME_DARK_BG__/g, PROJECT_META.theme.dark.background)
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), brandHtmlPlugin()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "./src") } },
  server: {
    // Nur an Tailscale + localhost binden. NICHT 0.0.0.0: das Dashboard
    // darf Prozesse beenden und Container stoppen — es gehoert nicht ans
    // offene Netz. Der Vite-Dev-Server ist ohnehin nur zum Entwickeln;
    // im Betrieb liefert der Backend-Server die gebauten Dateien aus.
    host: "127.0.0.1",
    proxy: { "/api": "http://127.0.0.1:8899" },
  },
})
