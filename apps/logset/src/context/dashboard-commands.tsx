import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
type Commands = { settingsOpen: boolean; setSettingsOpen: (open: boolean) => void; openSettings: (() => void) | null; setOpenSettings: (command: (() => void) | null) => void };
const Context = createContext<Commands | null>(null);
export function DashboardCommandsProvider({ children }: { children: ReactNode }) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [openSettings, setCommand] = useState<(() => void) | null>(null);
  return <Context.Provider value={{ settingsOpen, setSettingsOpen, openSettings, setOpenSettings: command => setCommand(() => command) }}>{children}</Context.Provider>;
}
export function useDashboardCommands(): Commands {
  const value = useContext(Context); if (!value) throw new Error('DashboardCommandsProvider is required'); return value;
}
export function useRegisterSettingsCommand(command: (() => void) | null) {
  const { setOpenSettings } = useDashboardCommands();
  const enabled = command !== null;
  const latest = useRef(command);
  latest.current = command;
  useEffect(() => { setOpenSettings(enabled ? () => latest.current?.() : null); return () => setOpenSettings(null); }, [enabled]);
}

export function useSettingsOpen(open: boolean) {
  const { setSettingsOpen } = useDashboardCommands();
  useEffect(() => { setSettingsOpen(open); return () => setSettingsOpen(false); }, [open]);
}
