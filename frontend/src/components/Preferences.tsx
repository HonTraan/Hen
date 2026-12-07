import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { english } from "./translations";

type Theme = "light" | "dark" | "system";
type Language = "vi" | "en";

const PreferencesContext = createContext({
  theme: "system" as Theme, language: "vi" as Language, locale: "vi-VN",
  setTheme: (_theme: Theme) => {}, setLanguage: (_language: Language) => {},
  t: (label: string) => label,
});

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => {
    const stored = localStorage.getItem("hen.theme");
    return stored === "light" || stored === "dark" ? stored : "system";
  });
  const [language, setLanguage] = useState<Language>(() => localStorage.getItem("hen.language") === "en" ? "en" : "vi");
  useEffect(() => {
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => { document.documentElement.dataset.theme = theme === "system" ? (system.matches ? "dark" : "light") : theme; };
    apply();
    localStorage.setItem("hen.theme", theme);
    system.addEventListener("change", apply);
    return () => system.removeEventListener("change", apply);
  }, [theme]);
  useEffect(() => {
    document.documentElement.lang = language;
    localStorage.setItem("hen.language", language);
  }, [language]);
  const t = useCallback((label: string) => language === "en" ? english[label] ?? label : label, [language]);
  return <PreferencesContext.Provider value={{
    theme, language, setTheme, setLanguage, locale: language === "en" ? "en-US" : "vi-VN",
    t,
  }}>{children}</PreferencesContext.Provider>;
}

export function usePreferences() { return useContext(PreferencesContext); }

export function PreferenceFields() {
  const { theme, language, setTheme, setLanguage, t } = usePreferences();
  return <div className="grid grid-cols-2 gap-3">
    <label className="grid gap-1 text-sm">{t("Giao diện")}
      <select className="rounded-lg border border-slate-300 px-2 py-2" value={theme} onChange={(event) => setTheme(event.target.value as Theme)}>
        <option value="system">{t("Theo hệ thống")}</option>
        <option value="light">{t("Sáng")}</option>
        <option value="dark">{t("Tối")}</option>
      </select>
    </label>
    <label className="grid gap-1 text-sm">{t("Ngôn ngữ")}
      <select className="rounded-lg border border-slate-300 px-2 py-2" value={language} onChange={(event) => setLanguage(event.target.value as Language)}>
        <option value="vi">Tiếng Việt</option><option value="en">English</option>
      </select>
    </label>
  </div>;
}
