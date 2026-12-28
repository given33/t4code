import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  AGENT_MESSAGE_SENDER_NOTE_MAX_CHARS,
  ClientSettingsSchema,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  ServerSettings,
  ServerSettingsPatch,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);

describe("T4 Code custom settings", () => {
  it("defaults sidebarWorkingShelfPosition to top and accepts bottom", () => {
    expect(decodeClientSettings({}).sidebarWorkingShelfPosition).toBe("top");
    expect(
      decodeClientSettings({ sidebarWorkingShelfPosition: "bottom" }).sidebarWorkingShelfPosition,
    ).toBe("bottom");
  });

  it("defaults agentMessageSenderNote to off and validates custom prefixes", () => {
    expect(decodeServerSettings({}).agentMessageSenderNote).toEqual({
      mode: "off",
      customPrefix: "",
    });
    expect(
      decodeServerSettingsPatch({
        agentMessageSenderNote: { mode: "custom", customPrefix: "  [Automated]  " },
      }),
    ).toEqual({
      agentMessageSenderNote: { mode: "custom", customPrefix: "[Automated]" },
    });
    expect(() =>
      decodeServerSettingsPatch({
        agentMessageSenderNote: {
          customPrefix: "x".repeat(AGENT_MESSAGE_SENDER_NOTE_MAX_CHARS + 1),
        },
      }),
    ).toThrow();
    expect(PROJECT_SCOPED_SERVER_SETTING_KEYS).not.toContain("agentMessageSenderNote");
  });
});
