import { createContext, useContext } from "react"
import { configureApiLocale } from "@/lib/api"
import { BRAND } from "@/lib/brand"
import { DE, type TranslationKey } from "./de"
import { EN } from "./en"

export type AppLocale = "de" | "en"
export type LocalePreference = "system" | AppLocale

const CATALOGS: Record<AppLocale, Record<TranslationKey, string>> = {
  de: DE,
  en: EN,
}

const STORAGE_KEY = BRAND.storageKeys.locale

export function getStoredLocalePreference(): LocalePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === "de" || raw === "en" || raw === "system") return raw
  } catch { /* ignore */ }
  return "system"
}

export function resolveLocale(pref: LocalePreference): AppLocale {
  if (pref === "de" || pref === "en") return pref
  try {
    const nav = typeof navigator !== "undefined" ? (navigator.languages?.[0] || navigator.language || "") : ""
    const lower = nav.toLowerCase()
    if (lower.startsWith("en")) return "en"
    if (lower.startsWith("de")) return "de"
  } catch { /* ignore */ }
  return BRAND.defaultLocale.toLowerCase().startsWith("en") ? "en" : "de"
}

export function toIntlLocale(locale: AppLocale): "de-DE" | "en-US" {
  return locale === "en" ? "en-US" : "de-DE"
}

let activeLocale: AppLocale = resolveLocale(getStoredLocalePreference())

export function getActiveLocale(): AppLocale {
  return activeLocale
}

export function getActiveIntlLocale(): "de-DE" | "en-US" {
  return toIntlLocale(activeLocale)
}

export function formatMessage(
  template: string,
  vars?: Record<string, string | number | null | undefined>
): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = vars[k]
    return v == null ? "" : String(v)
  })
}

export function translate(
  key: TranslationKey,
  vars?: Record<string, string | number | null | undefined>,
  locale: AppLocale = activeLocale
): string {
  const dict = CATALOGS[locale] || DE
  const tpl = dict[key] ?? DE[key] ?? key
  return formatMessage(tpl, vars)
}

export function applyLocalePreference(pref: LocalePreference): AppLocale {
  const resolved = resolveLocale(pref)
  activeLocale = resolved
  const intl = toIntlLocale(resolved)
  configureApiLocale(intl, (key, vars) => translate(key, vars, resolved))
  if (typeof document !== "undefined") {
    document.documentElement.lang = resolved
    document.title = BRAND.productNames[intl] || BRAND.brandName
  }
  try {
    localStorage.setItem(STORAGE_KEY, pref)
  } catch { /* ignore */ }
  return resolved
}

export type I18nContextValue = {
  pref: LocalePreference
  locale: AppLocale
  intlLocale: "de-DE" | "en-US"
  setLocalePreference: (next: LocalePreference) => void
  t: (key: TranslationKey, vars?: Record<string, string | number | null | undefined>) => string
}

export const I18nContext = createContext<I18nContextValue>({
  pref: "system",
  locale: activeLocale,
  intlLocale: toIntlLocale(activeLocale),
  setLocalePreference: () => {},
  t: (key, vars) => translate(key, vars, activeLocale),
})

export function useI18n() {
  return useContext(I18nContext)
}

export type { TranslationKey }
