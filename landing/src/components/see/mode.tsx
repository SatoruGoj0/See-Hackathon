import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { Mode } from "@/lib/see";

type Ctx = { mode: Mode; setMode: (m: Mode) => void; available: Mode[] };
const ModeContext = createContext<Ctx | null>(null);

export function ModeProvider({ available, children }: { available: Mode[]; children: ReactNode }) {
  const [mode, setModeState] = useState<Mode>(available[0] ?? "friendship");
  useEffect(() => {
    const saved = window.localStorage.getItem("see-mode");
    if ((saved === "friendship" || saved === "collaboration") && available.includes(saved)) setModeState(saved);
  }, [available]);
  const setMode = (m: Mode) => {
    setModeState(m);
    window.localStorage.setItem("see-mode", m);
  };
  return <ModeContext.Provider value={{ mode, setMode, available }}>{children}</ModeContext.Provider>;
}

export function useMode() {
  const c = useContext(ModeContext);
  if (!c) throw new Error("useMode outside ModeProvider");
  return c;
}
