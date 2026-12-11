import { describe, expect, it } from "vite-plus/test";

import { mobileClientUpdatedAtLabel } from "./MobileClientsUserProfilePage.logic";

describe("mobileClientUpdatedAtLabel", () => {
  it("formats the date in the given formatting locale", () => {
    const updatedAt = "2026-11-03T15:05:00Z";
    const label = (locale: string) =>
      `Updated ${new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", hour12: false }).format(new Date(updatedAt))}`;

    expect(mobileClientUpdatedAtLabel(updatedAt, "de", "24-hour")).toBe(label("de"));
    expect(mobileClientUpdatedAtLabel(updatedAt, "ja", "24-hour")).toBe(label("ja"));
  });
});
