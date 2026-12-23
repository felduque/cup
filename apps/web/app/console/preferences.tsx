"use client";

import {Icon} from "../lib/ui";
import {useApp} from "./context";

export function ThemeToggle() {
  const {t, theme, setTheme} = useApp();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="btn btn-ghost btn-small"
      onClick={() => setTheme(next)}
      aria-label={`${t("common.theme")}: ${t(next === "dark" ? "common.dark" : "common.light")}`}
      title={t("common.theme")}
    >
      <Icon name={theme === "dark" ? "sun" : "moon"} />
      <span className="pref-label">{t(next === "dark" ? "common.dark" : "common.light")}</span>
    </button>
  );
}

export function LocaleToggle() {
  const {t, locale, setLocale} = useApp();
  const next = locale === "en" ? "es" : "en";
  return (
    <button
      type="button"
      className="btn btn-ghost btn-small"
      onClick={() => setLocale(next)}
      aria-label={`${t("common.language")}: ${next === "es" ? "Español" : "English"}`}
      title={t("common.language")}
    >
      <Icon name="globe" />
      <span className="pref-label">{locale === "en" ? "EN" : "ES"}</span>
    </button>
  );
}

export function PreferencesControls() {
  return (
    <div className="preferences-controls">
      <LocaleToggle />
      <ThemeToggle />
    </div>
  );
}
