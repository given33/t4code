import { Platform } from "react-native";

export const FONT_FAMILIES =
  Platform.OS === "ios"
    ? ({
        regular: "System",
        medium: "System",
        bold: "System",
      } as const)
    : ({
        regular: "DMSans-Regular",
        medium: "DMSans-Medium",
        bold: "DMSans-Bold",
      } as const);
