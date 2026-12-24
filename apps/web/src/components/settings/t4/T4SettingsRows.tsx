import { DEFAULT_UNIFIED_SETTINGS, type ServerAutoUpdateMode } from "@t3tools/contracts/settings";
import * as Equal from "effect/Equal";
import { msg, T, useGT, useMessages } from "gt-react";
import { isElectron } from "../../../env";
import { isMacPlatform } from "../../../lib/utils";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { ScopedSwitch } from "../ScopedSwitch";
import { SettingResetButton, SettingsRow, SettingsSection } from "../settingsLayout";
import { useSearchableSetting } from "../settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "../useScopedSettings";

function useT4SettingsRow() {
  return {
    gt: useGT(),
    setting: useSearchableSetting(),
    settings: useScopedSettings(),
    updateSettings: useUpdateScopedSettings(),
  };
}

export function T4SidebarSettingsRows() {
  const { gt, setting, settings, updateSettings } = useT4SettingsRow();
  return (
    <>
      <SettingsRow
        {...setting("working-shelf-position")}
        description={
          <T>
            Place the Working section at the top of the sidebar above active threads and project
            folders, or fold it at the bottom.
          </T>
        }
        resetAction={
          settings.sidebarWorkingShelfPosition !==
          DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfPosition ? (
            <SettingResetButton
              ariaLabel={gt`Reset working section position to default`}
              onClick={() =>
                updateSettings({
                  sidebarWorkingShelfPosition: DEFAULT_UNIFIED_SETTINGS.sidebarWorkingShelfPosition,
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={settings.sidebarWorkingShelfPosition}
            disabled={!settings.sidebarWorkingShelfEnabled}
            onValueChange={(value) => {
              if (value === "top" || value === "bottom") {
                updateSettings({ sidebarWorkingShelfPosition: value });
              }
            }}
          >
            <SelectTrigger className="w-32" aria-label={gt`Working section position`}>
              <SelectValue>
                {settings.sidebarWorkingShelfPosition === "top" ? gt`Top` : gt`Bottom`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              <SelectItem value="top">{gt`Top`}</SelectItem>
              <SelectItem value="bottom">{gt`Bottom`}</SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...setting("remember-project-model-and-mode")}
        description={
          <T>
            Automatically restore the last used model, interaction mode, and access mode when
            starting a new thread in a project.
          </T>
        }
        resetAction={
          settings.rememberProjectModelAndMode !==
          DEFAULT_UNIFIED_SETTINGS.rememberProjectModelAndMode ? (
            <SettingResetButton
              ariaLabel={gt`Reset remember model and mode per project to default`}
              onClick={() =>
                updateSettings({
                  rememberProjectModelAndMode: DEFAULT_UNIFIED_SETTINGS.rememberProjectModelAndMode,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.rememberProjectModelAndMode}
            onCheckedChange={(checked) =>
              updateSettings({ rememberProjectModelAndMode: Boolean(checked) })
            }
            aria-label={gt`Remember model & mode per project`}
          />
        }
      />
      {isElectron && isMacPlatform(navigator.platform) ? (
        <SettingsRow
          {...setting("menu-bar-icon")}
          description={
            <T>
              Show a T4 Code icon in the macOS menu bar with live working counts and quick thread
              switching.
            </T>
          }
          resetAction={
            settings.menuBarIconEnabled !== DEFAULT_UNIFIED_SETTINGS.menuBarIconEnabled ? (
              <SettingResetButton
                ariaLabel={gt`Reset menu bar icon to default`}
                onClick={() =>
                  updateSettings({
                    menuBarIconEnabled: DEFAULT_UNIFIED_SETTINGS.menuBarIconEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.menuBarIconEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ menuBarIconEnabled: Boolean(checked) })
              }
              aria-label={gt`Menu bar icon`}
            />
          }
        />
      ) : null}
    </>
  );
}

export function T4NavigationSettingsSection() {
  const { gt, setting, settings, updateSettings } = useT4SettingsRow();
  return (
    <SettingsSection id="navigation" title={gt`Navigation`}>
      {isElectron && isMacPlatform(navigator.platform) ? (
        <SettingsRow
          {...setting("history-swipe-navigation")}
          description={
            <T>Swipe horizontally with two fingers on a trackpad to go back or forward.</T>
          }
          resetAction={
            settings.historySwipeNavigation !== DEFAULT_UNIFIED_SETTINGS.historySwipeNavigation ? (
              <SettingResetButton
                ariaLabel={gt`Reset swipe navigation to default`}
                onClick={() =>
                  updateSettings({
                    historySwipeNavigation: DEFAULT_UNIFIED_SETTINGS.historySwipeNavigation,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.historySwipeNavigation}
              onCheckedChange={(checked) =>
                updateSettings({ historySwipeNavigation: Boolean(checked) })
              }
              aria-label={gt`Swipe to navigate`}
            />
          }
        />
      ) : null}
      <SettingsRow
        {...setting("wheel-zoom")}
        description={
          isMacPlatform(navigator.platform) ? (
            <T>
              Hold Command or Control while scrolling to zoom the window. Keyboard shortcuts (⌘+,
              ⌘−, ⌘0) stay available.
            </T>
          ) : (
            <T>
              Hold Control while scrolling to zoom the window. Keyboard shortcuts (Ctrl+, Ctrl−,
              Ctrl0) stay available.
            </T>
          )
        }
        resetAction={
          settings.wheelZoomEnabled !== DEFAULT_UNIFIED_SETTINGS.wheelZoomEnabled ? (
            <SettingResetButton
              ariaLabel={gt`Reset scroll-wheel zoom to default`}
              onClick={() =>
                updateSettings({
                  wheelZoomEnabled: DEFAULT_UNIFIED_SETTINGS.wheelZoomEnabled,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.wheelZoomEnabled}
            onCheckedChange={(checked) => updateSettings({ wheelZoomEnabled: Boolean(checked) })}
            aria-label={gt`Scroll-wheel zoom`}
          />
        }
      />
    </SettingsSection>
  );
}

export function T4MentionMenuSettingsSection() {
  const { gt, setting, settings, updateSettings } = useT4SettingsRow();
  return (
    <SettingsSection id="mention-menu" title={gt`@ mention menu`}>
      <SettingsRow
        {...setting("mention-menu-threads")}
        title={gt`Threads`}
        description={gt`Always lists recent active threads as soon as you type @. Search only waits until you type a query.`}
        resetAction={
          settings.mentionMenu.threads !== DEFAULT_UNIFIED_SETTINGS.mentionMenu.threads ? (
            <SettingResetButton
              ariaLabel={gt`Reset @ mention threads to default`}
              onClick={() =>
                updateSettings({
                  mentionMenu: {
                    ...settings.mentionMenu,
                    threads: DEFAULT_UNIFIED_SETTINGS.mentionMenu.threads,
                  },
                })
              }
            />
          ) : null
        }
        control={
          <ToggleGroup
            aria-label={gt`@ mention threads`}
            value={[settings.mentionMenu.threads]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "always" || value === "search-only" || value === "off") {
                updateSettings({
                  mentionMenu: { ...settings.mentionMenu, threads: value },
                });
              }
            }}
          >
            <Toggle value="always">{gt`Always`}</Toggle>
            <Toggle value="search-only">{gt`Search only`}</Toggle>
            <Toggle value="off">{gt`Off`}</Toggle>
          </ToggleGroup>
        }
      />
      <SettingsRow
        {...setting("mention-menu-machines")}
        title={gt`Machines`}
        description={gt`Show paired and linked machines when mentioning with @. Empty when no other machines are available.`}
        resetAction={
          settings.mentionMenu.machines !== DEFAULT_UNIFIED_SETTINGS.mentionMenu.machines ? (
            <SettingResetButton
              ariaLabel={gt`Reset @ mention machines to default`}
              onClick={() =>
                updateSettings({
                  mentionMenu: {
                    ...settings.mentionMenu,
                    machines: DEFAULT_UNIFIED_SETTINGS.mentionMenu.machines,
                  },
                })
              }
            />
          ) : null
        }
        control={
          <ToggleGroup
            aria-label={gt`@ mention machines`}
            value={[settings.mentionMenu.machines]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "always" || value === "search-only" || value === "off") {
                updateSettings({
                  mentionMenu: { ...settings.mentionMenu, machines: value },
                });
              }
            }}
          >
            <Toggle value="always">{gt`Always`}</Toggle>
            <Toggle value="search-only">{gt`Search only`}</Toggle>
            <Toggle value="off">{gt`Off`}</Toggle>
          </ToggleGroup>
        }
      />
      <SettingsRow
        {...setting("mention-menu-models")}
        title={gt`Models`}
        description={gt`Controls bare @ browsing. Typing a query always searches all available models with favorites first, unless set to Off.`}
        resetAction={
          settings.mentionMenu.models !== DEFAULT_UNIFIED_SETTINGS.mentionMenu.models ? (
            <SettingResetButton
              ariaLabel={gt`Reset @ mention models to default`}
              onClick={() =>
                updateSettings({
                  mentionMenu: {
                    ...settings.mentionMenu,
                    models: DEFAULT_UNIFIED_SETTINGS.mentionMenu.models,
                  },
                })
              }
            />
          ) : null
        }
        control={
          <ToggleGroup
            aria-label={gt`@ mention models`}
            value={[settings.mentionMenu.models]}
            onValueChange={(next) => {
              const value = next[0];
              if (
                value === "all" ||
                value === "favorites" ||
                value === "search-only" ||
                value === "off"
              ) {
                updateSettings({
                  mentionMenu: { ...settings.mentionMenu, models: value },
                });
              }
            }}
          >
            <Toggle value="all">{gt`All`}</Toggle>
            <Toggle value="favorites">{gt`Favorites`}</Toggle>
            <Toggle value="search-only">{gt`Search only`}</Toggle>
            <Toggle value="off">{gt`Off`}</Toggle>
          </ToggleGroup>
        }
      />
      <SettingsRow
        {...setting("mention-menu-files")}
        title={gt`Workspace files`}
        description={gt`Search only keeps bare @ clean and searches files when you type. Off hides files completely and skips workspace file scans.`}
        resetAction={
          settings.mentionMenu.files !== DEFAULT_UNIFIED_SETTINGS.mentionMenu.files ? (
            <SettingResetButton
              ariaLabel={gt`Reset @ mention workspace files to default`}
              onClick={() =>
                updateSettings({
                  mentionMenu: {
                    ...settings.mentionMenu,
                    files: DEFAULT_UNIFIED_SETTINGS.mentionMenu.files,
                  },
                })
              }
            />
          ) : null
        }
        control={
          <ToggleGroup
            aria-label={gt`@ mention workspace files`}
            value={[settings.mentionMenu.files]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "always" || value === "search-only" || value === "off") {
                updateSettings({
                  mentionMenu: { ...settings.mentionMenu, files: value },
                });
              }
            }}
          >
            <Toggle value="always">{gt`Always`}</Toggle>
            <Toggle value="search-only">{gt`Search only`}</Toggle>
            <Toggle value="off">{gt`Off`}</Toggle>
          </ToggleGroup>
        }
      />
    </SettingsSection>
  );
}

export function T4FallbackOnUsageLimitRow() {
  const { gt, setting, settings, updateSettings } = useT4SettingsRow();
  return (
    <SettingsRow
      serverScoped
      {...setting("switch-to-fallback-on-usage-limits")}
      description={gt`Automatically continue limited threads on your fallback model, and switch back once usage resets.`}
      status={
        settings.fallbackOnUsageLimit && settings.fallbackModelSelection === null
          ? gt`Select a Fallback model above for automatic switching to take effect.`
          : undefined
      }
      settingKeys={["fallbackOnUsageLimit"]}
      control={
        <ScopedSwitch
          settingKeys={["fallbackOnUsageLimit"]}
          checked={settings.fallbackOnUsageLimit}
          onCheckedChange={(checked) => updateSettings({ fallbackOnUsageLimit: Boolean(checked) })}
          aria-label={gt`Switch to fallback model on usage limits`}
        />
      }
    />
  );
}

export function T4AgentUsageLimitsRow() {
  const { gt, setting, settings, updateSettings } = useT4SettingsRow();
  return (
    <SettingsRow
      serverScoped
      {...setting("agent-usage-limits")}
      description={gt`Agents can read usage left and are warned when they delegate to a used-up account.`}
      settingKeys={["agentUsageLimitsVisible"]}
      control={
        <ScopedSwitch
          settingKeys={["agentUsageLimitsVisible"]}
          checked={settings.agentUsageLimitsVisible}
          onCheckedChange={(checked) =>
            updateSettings({ agentUsageLimitsVisible: Boolean(checked) })
          }
          aria-label={gt`Agents see usage limits`}
        />
      }
    />
  );
}

const SERVER_AUTO_UPDATE_MODE_LABELS: Record<ServerAutoUpdateMode, string> = {
  idle: msg("When idle"),
  auto: msg("Auto (idle, then continue)"),
  off: msg("Manual only"),
};

const SERVER_AUTO_UPDATE_INTERVAL_OPTIONS: ReadonlyArray<{
  readonly minutes: number;
  readonly label: string;
}> = [
  { minutes: 15, label: msg("Every 15 min") },
  { minutes: 30, label: msg("Every 30 min") },
  { minutes: 60, label: msg("Every hour") },
  { minutes: 120, label: msg("Every 2 hours") },
  { minutes: 360, label: msg("Every 6 hours") },
  { minutes: 1440, label: msg("Daily") },
];

export function T4ServerAutoUpdateRows({
  hasServerTargets,
}: {
  readonly hasServerTargets: boolean;
}) {
  const { gt, setting, settings, updateSettings } = useT4SettingsRow();
  const messages = useMessages();
  const serverAutoUpdate = settings.serverAutoUpdate;
  const isServerAutoUpdateDirty = !Equal.equals(
    serverAutoUpdate,
    DEFAULT_UNIFIED_SETTINGS.serverAutoUpdate,
  );
  const intervalValue = String(serverAutoUpdate.checkIntervalMinutes);
  const hasPresetInterval = SERVER_AUTO_UPDATE_INTERVAL_OPTIONS.some(
    (option) => option.minutes === serverAutoUpdate.checkIntervalMinutes,
  );

  return (
    <>
      <SettingsRow
        {...setting("server-auto-update")}
        serverScoped
        settingKeys={["serverAutoUpdate"]}
        description={gt`Automatically stage and apply updates on headless background services (\`t3 service\`). Desktop apps continue to use desktop auto-update settings.`}
        resetAction={
          hasServerTargets && isServerAutoUpdateDirty ? (
            <SettingResetButton
              ariaLabel={gt`Reset background server auto-update to default`}
              onClick={() =>
                updateSettings({
                  serverAutoUpdate: DEFAULT_UNIFIED_SETTINGS.serverAutoUpdate,
                })
              }
            />
          ) : null
        }
        control={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Select
              value={serverAutoUpdate.mode}
              disabled={!hasServerTargets}
              onValueChange={(value) => {
                if (value === "off" || value === "idle" || value === "auto") {
                  updateSettings({ serverAutoUpdate: { mode: value } });
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-48"
                aria-label={gt`Background server auto-update mode`}
              >
                <SelectValue>
                  {(value: ServerAutoUpdateMode | null) =>
                    value === null ? gt`Mixed` : messages(SERVER_AUTO_UPDATE_MODE_LABELS[value])
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                <SelectItem hideIndicator value="idle">
                  {messages(SERVER_AUTO_UPDATE_MODE_LABELS.idle)}
                </SelectItem>
                <SelectItem hideIndicator value="auto">
                  {messages(SERVER_AUTO_UPDATE_MODE_LABELS.auto)}
                </SelectItem>
                <SelectItem hideIndicator value="off">
                  {messages(SERVER_AUTO_UPDATE_MODE_LABELS.off)}
                </SelectItem>
              </SelectPopup>
            </Select>
            {serverAutoUpdate.mode !== "off" ? (
              <Select
                value={intervalValue}
                disabled={!hasServerTargets}
                onValueChange={(value) => {
                  if (value === null) return;
                  const parsed = Number.parseInt(value, 10);
                  if (Number.isSafeInteger(parsed) && parsed >= 5 && parsed <= 1440) {
                    updateSettings({ serverAutoUpdate: { checkIntervalMinutes: parsed } });
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-36"
                  aria-label={gt`Server update check frequency`}
                >
                  <SelectValue>
                    {(value: string | null) => {
                      if (value === null) return gt`Mixed`;
                      const preset = SERVER_AUTO_UPDATE_INTERVAL_OPTIONS.find(
                        (option) => String(option.minutes) === value,
                      );
                      return preset ? messages(preset.label) : gt`Every ${{ minutes: value }} min`;
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end">
                  {!hasPresetInterval ? (
                    <SelectItem hideIndicator value={intervalValue}>
                      {gt`Every ${{ minutes: intervalValue }} min`}
                    </SelectItem>
                  ) : null}
                  {SERVER_AUTO_UPDATE_INTERVAL_OPTIONS.map((option) => (
                    <SelectItem hideIndicator key={option.minutes} value={String(option.minutes)}>
                      {messages(option.label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            ) : null}
          </div>
        }
      />
      {serverAutoUpdate.mode !== "off" ? (
        <SettingsRow
          id="server-auto-update-terminals"
          title={gt`Wait for active terminals`}
          serverScoped
          settingKeys={["serverAutoUpdate"]}
          description={gt`Postpone automatic background server restarts while any terminal session is running a command.`}
          control={
            <ScopedSwitch
              settingKeys={["serverAutoUpdate"]}
              checked={serverAutoUpdate.deferWhileTerminalsActive}
              disabled={!hasServerTargets}
              onCheckedChange={(checked) =>
                updateSettings({
                  serverAutoUpdate: { deferWhileTerminalsActive: Boolean(checked) },
                })
              }
              aria-label={gt`Wait for active terminals`}
            />
          }
        />
      ) : null}
    </>
  );
}
