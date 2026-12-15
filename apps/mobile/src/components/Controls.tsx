import type { ReactNode } from "react";
import { Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { c, t } from "../theme";

export function Button({ label, onPress, variant = "filled", disabled, style, small }: { label: string; onPress: () => void; variant?: "filled" | "outline" | "subtle"; disabled?: boolean; style?: StyleProp<ViewStyle>; small?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        {
          paddingVertical: small ? 6 : 10,
          paddingHorizontal: small ? 10 : 14,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1,
          borderColor: variant === "subtle" ? "transparent" : c.accent,
          backgroundColor: variant === "filled" ? (pressed ? c.accentHover : c.accent) : pressed ? c.hover : "transparent",
          opacity: disabled ? 0.4 : 1,
        },
        style,
      ]}
    >
      <Text style={{ fontFamily: t.fonts.display, letterSpacing: 1.4, fontSize: small ? 14 : 16, color: variant === "filled" ? c.textBright : c.text }}>{label.toUpperCase()}</Text>
    </Pressable>
  );
}

export function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={{ paddingVertical: 6, paddingHorizontal: 10, borderWidth: 1, borderColor: active ? c.accent : c.border, backgroundColor: active ? c.accentDim : c.surface }}
    >
      <Text style={{ fontFamily: t.fonts.text, fontSize: 13, color: active ? c.textBright : c.text }}>{label}</Text>
    </Pressable>
  );
}

export function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <View style={{ backgroundColor: c.panel, borderWidth: 1, borderColor: c.border, padding: 12, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={t.text.heading}>{title}</Text>
        {right}
      </View>
      {children}
    </View>
  );
}
