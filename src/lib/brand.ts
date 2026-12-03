import meta from "../../project_meta.json"

export const BRAND = meta

export type ThemePreference = "system" | "light" | "dark"

const THEME_STORAGE_KEY = meta.storageKeys.theme

export function getStoredTheme(): ThemePreference {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY)
    if (v === "light" || v === "dark" || v === "system") return v
  } catch { /* ignore */ }
  return "system"
}

export function applyThemePreference(pref: ThemePreference) {
  const root = document.documentElement
  root.classList.remove("light", "dark")
  if (pref === "light") {
    root.classList.add("light")
    root.dataset.theme = "light"
  } else if (pref === "dark") {
    root.classList.add("dark")
    root.dataset.theme = "dark"
  } else {
    delete root.dataset.theme
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, pref)
  } catch { /* ignore */ }
}
