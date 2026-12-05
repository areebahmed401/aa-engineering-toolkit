// User preferences: units setting and colour theme (remembered in localStorage when available).
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { UNITS_SI, type Units } from "./units";

type Theme = "light" | "dark";
type Prefs = { units: Units; setUnits: (u: Units) => void; theme: Theme; toggleTheme: () => void;
  sidebarPinned: boolean; setSidebarPinned: (p: boolean) => void };

const PrefsContext = createContext<Prefs | null>(null);

export const UNITS_KEY = "aa-units-v2";
const OLD_UNITS_KEY = "aa-units"; // "SI" | "Imperial" before the per-quantity setting

function stored<T extends string>(key: string, fallback: T): T {
  try {
    return (localStorage.getItem(key) as T) || fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode: preference just isn't remembered */
  }
}

/** The saved units setting; migrates the old "aa-units" SI/Imperial switch; anything unreadable gives SI. */
export function loadUnits(): Units {
  const raw = stored<string>(UNITS_KEY, "");
  if (raw) {
    try {
      const u = JSON.parse(raw) as Partial<Units>;
      if (u && (u.preset === "SI" || u.preset === "Imperial" || u.preset === "Custom")) {
        const custom = u.custom && typeof u.custom === "object" ? Object.fromEntries(
          Object.entries(u.custom).filter(([, v]) => typeof v === "string")) as Record<string, string> : {};
        return { preset: u.preset, custom, ...(u.base === "SI" || u.base === "Imperial" ? { base: u.base } : {}) };
      }
    } catch {
      /* fall through */
    }
  }
  const old = stored<string>(OLD_UNITS_KEY, "");
  return old === "Imperial" ? { preset: "Imperial", custom: {} } : UNITS_SI;
}

export function saveUnits(u: Units) {
  save(UNITS_KEY, JSON.stringify(u));
}

export function PrefsProvider({ children }: { children: ReactNode }) {
  const [units, setUnitsState] = useState<Units>(loadUnits);
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.classList.contains("dark") ? "dark" : "light",
  );

  const [sidebarPinned, setPinnedState] = useState<boolean>(() => stored<string>("aa-sidebar-pinned", "") === "1");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const value: Prefs = {
    sidebarPinned,
    setSidebarPinned: (p) => {
      setPinnedState(p);
      save("aa-sidebar-pinned", p ? "1" : "");
    },
    units,
    setUnits: (u) => {
      setUnitsState(u);
      saveUnits(u);
    },
    theme,
    toggleTheme: () =>
      setTheme((t) => {
        const next = t === "dark" ? "light" : "dark";
        save("aa-theme", next);
        return next;
      }),
  };
  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}

export function usePrefs(): Prefs {
  const ctx = useContext(PrefsContext);
  if (!ctx) throw new Error("usePrefs must be used inside PrefsProvider");
  return ctx;
}
