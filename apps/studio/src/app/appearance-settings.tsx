import { Monitor, Moon, Sun } from "lucide-react";
import type { Appearance } from "./appearance";

const options = [
  ["system", "跟随系统", Monitor],
  ["light", "浅色", Sun],
  ["dark", "深色", Moon]
] as const;

export function AppearanceSettings({ value, onChange }: { value: Appearance; onChange: (value: Appearance) => void }) {
  return <fieldset className="appearance-card desktop-system-card">
    <legend>外观</legend>
    <p>选择浅色或深色，或随系统实时切换。</p>
    <div className="appearance-options">
      {options.map(([mode, label, Icon]) => <label key={mode}>
        <input type="radio" name="tapmakerwork-appearance" value={mode} checked={value === mode} onChange={() => onChange(mode)} />
        <span><Icon size={15} aria-hidden="true" />{label}</span>
      </label>)}
    </div>
  </fieldset>;
}
