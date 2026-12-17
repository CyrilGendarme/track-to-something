import { StyleSheet } from "react-native";
import { nativeTheme } from "@popuri/kit/native";

export const t = nativeTheme;
export const c = nativeTheme.colors;

export const ui = StyleSheet.create({
  screen: { flex: 1, backgroundColor: c.bg },
  panel: { backgroundColor: c.panel, borderColor: c.border, borderWidth: 1, padding: 12, gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  label: { fontFamily: t.fonts.textBold, fontSize: 12, color: c.textDim, textTransform: "uppercase", letterSpacing: 0.8 },
  body: t.text.body,
  dim: t.text.dim,
  heading: t.text.heading,
});
