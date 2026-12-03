import { useCallback, useState, type ReactNode } from "react"
import {
  I18nContext,
  applyLocalePreference,
  getStoredLocalePreference,
  toIntlLocale,
  translate,
  type AppLocale,
  type LocalePreference,
  type TranslationKey,
} from "./core"

export function I18nProvider({ children }: { children: ReactNode }) {
  const [pref, setPref] = useState<LocalePreference>(() => getStoredLocalePreference())
  const [locale, setLocale] = useState<AppLocale>(() => applyLocalePreference(getStoredLocalePreference()))

  const setLocalePreference = useCallback((next: LocalePreference) => {
    setPref(next)
    setLocale(applyLocalePreference(next))
  }, [])

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number | null | undefined>) =>
      translate(key, vars, locale),
    [locale]
  )

  return (
    <I18nContext.Provider
      value={{
        pref,
        locale,
        intlLocale: toIntlLocale(locale),
        setLocalePreference,
        t,
      }}
    >
      {children}
    </I18nContext.Provider>
  )
}
