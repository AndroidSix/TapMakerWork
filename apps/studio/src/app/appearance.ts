import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from "react";

export const APPEARANCE_STORAGE_KEY = "tapmakerwork.appearance";
export type Appearance = "system" | "light" | "dark";
const systemQuery = "(prefers-color-scheme: dark)";

export function readAppearance(): Appearance {
  try {
    const value = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (value === "light" || value === "dark") return value;
  } catch { /* Follow the system if storage is unavailable. */ }
  return "system";
}

function watchSystemAppearance(listener: () => void) {
  const media = window.matchMedia(systemQuery);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}

function systemIsDark() {
  return window.matchMedia(systemQuery).matches;
}

export function useAppearance() {
  const [appearance, setPreference] = useState<Appearance>(readAppearance);
  const systemDark = useSyncExternalStore(watchSystemAppearance, systemIsDark, () => false);
  const resolvedAppearance = appearance === "system" ? (systemDark ? "dark" : "light") : appearance;
  useLayoutEffect(() => {
    document.documentElement.dataset.appearance = appearance;
  }, [appearance]);
  const setAppearance = useCallback((value: Appearance) => {
    setPreference(value);
    try { window.localStorage.setItem(APPEARANCE_STORAGE_KEY, value); } catch { /* Keep the change in this window. */ }
  }, []);
  return { appearance, setAppearance, resolvedAppearance };
}
