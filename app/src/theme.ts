import { StyleSheet } from "react-native";

export const colors = {
  background: "#ffffff",
  text: "#171717",
  muted: "#666666",
  line: "#d9d9d9",
  accent: "#0b57d0",
  error: "#b3261e",
};

export const shared = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  text: { color: colors.text, fontSize: 16, lineHeight: 22 },
  muted: { color: colors.muted, fontSize: 13, lineHeight: 18 },
  error: { color: colors.error, fontSize: 15, lineHeight: 21 },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: colors.text,
  },
  button: {
    minHeight: 44,
    borderRadius: 8,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.accent,
  },
  disabled: { opacity: 0.5 },
  buttonText: { color: "#ffffff", fontSize: 16, fontWeight: "600" },
});
