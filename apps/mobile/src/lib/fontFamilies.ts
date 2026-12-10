import { Platform } from "react-native";

export const FONT_FAMILIES =
  Platform.OS === "ios"
    ? ({
        regular: "System",
        medium: "System",
        semibold: "System",
        bold: "System",
      } as const)
    : ({
        regular: "DMSans-Regular",
        medium: "DMSans-Medium",
        semibold: "DMSans-Bold",
        bold: "DMSans-Bold",
      } as const);
