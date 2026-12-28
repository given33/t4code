import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { botRenameInput } from "@t3tools/client-runtime/t4/proactive-bots";
import * as Cause from "effect/Cause";
import * as Haptics from "expo-haptics";
import { useMessages, msg } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { proactiveBotsEnvironment, threadBotAtom } from "../../state/proactiveBots";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export type ThreadTitleRenameResolution =
  | { readonly action: "rename"; readonly title: string }
  | { readonly action: "noop" }
  | { readonly action: "reject-empty" };

export function resolveThreadTitleRename(input: {
  readonly title: string;
  readonly originalTitle: string;
}): ThreadTitleRenameResolution {
  const title = input.title.trim();
  if (title.length === 0) return { action: "reject-empty" };
  if (title === input.originalTitle) return { action: "noop" };
  return { action: "rename", title };
}

export function useRenameThread() {
  const m = useMessages();
  const renameThread = useAtomCommand(threadEnvironment.updateMetadata, { reportFailure: false });
  const renameBot = useAtomCommand(proactiveBotsEnvironment.upsert, { reportFailure: false });
  return (thread: Pick<EnvironmentThreadShell, "id" | "title" | "environmentId">) => {
    const { environmentId, id: threadId } = thread;
    const bot = appAtomRegistry.get(threadBotAtom(scopedThreadKey(environmentId, threadId)));
    const originalTitle = bot?.name ?? thread.title;
    Dialog.prompt({
      title: bot ? m(msg("Bot name")) : m(msg("Rename thread")),
      initialValue: originalTitle,
      confirmText: m(msg({ context: "verb, confirms renaming a thread" })`Rename`),
      onConfirm: (title) => {
        const resolution = resolveThreadTitleRename({ title, originalTitle });
        if (resolution.action === "reject-empty") {
          Dialog.alert(m(msg("Could not rename thread")), m(msg("Thread title cannot be empty.")));
          return;
        }
        if (resolution.action === "noop") return;
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        const save = bot
          ? renameBot({ environmentId, input: botRenameInput(bot, resolution.title) })
          : renameThread({ environmentId, input: { threadId, title: resolution.title } });
        void save.then((result) => {
          if (result._tag === "Success") return;
          const error = Cause.squash<unknown>(result.cause);
          Dialog.alert(
            m(msg("Could not rename thread")),
            error instanceof Error
              ? (errorDisplayMessage(error, m) ?? error.message)
              : m(msg("The thread could not be renamed.")),
          );
        });
      },
    });
  };
}
