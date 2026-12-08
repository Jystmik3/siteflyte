import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Icon } from "@astryxdesign/core/Icon";
import { Monitor, Moon, Sun } from "lucide-react";
import { type ThemePreference, useThemePreference } from "@/client/lib/theme";

const THEME_OPTIONS = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
] as const;

/** System / Light / Dark segmented radio, in the bar of `AppShell`. */
export function ThemePreferenceRadio() {
  const { themePreference, setThemePreference } = useThemePreference();
  return (
    <SegmentedControl
      label="Color theme"
      size="sm"
      value={themePreference}
      onChange={(next) => setThemePreference(next as ThemePreference)}
    >
      {THEME_OPTIONS.map((o) => (
        <SegmentedControlItem
          key={o.value}
          value={o.value}
          label={o.label}
          isLabelHidden
          icon={<Icon icon={o.icon} size="sm" />}
        />
      ))}
    </SegmentedControl>
  );
}
