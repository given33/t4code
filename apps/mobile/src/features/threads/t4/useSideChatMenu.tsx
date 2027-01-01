import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  resolveThreadActivityTimestamp,
  toSortableTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import {
  resolveThreadListStatus,
  resolveThreadRequest,
} from "@t3tools/client-runtime/state/thread-status";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useMemo, useRef, useState } from "react";
import { ScrollView } from "react-native";

import type { AppBarMenuItem } from "../../../components/ui/AppBar.types";
import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListSection } from "../../../components/ui/ListSection";
import { Sheet } from "../../../components/ui/Sheet";
import {
  assistantCitationDraftWithinLimit,
  buildStandaloneAssistantCitationInsertion,
} from "../../../lib/composerContext";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import { useStableCallback } from "../../../lib/useStableCallback";
import { appAtomRegistry } from "../../../state/atom-registry";
import { readEnvironmentScope } from "../../../state/session";
import { environmentThreadShells } from "../../../state/threads";
import {
  getComposerDraftSnapshot,
  insertComposerDraftText,
  updateComposerDraftSettings,
} from "../../../state/use-composer-drafts";
import { threadRowStatusLabel } from "../thread-list-items";
import { watchShownPage } from "../threadForkNavigation";
import { useOpenLinkedThread } from "../useOpenLinkedThread";
import type { useStartSideChat } from "../useStartSideChat";
import { trackBlankSideChat } from "./useCleanupUnusedBlankSideChat";

function sideChatChoices(threads: readonly EnvironmentThreadShell[]) {
  return threads
    .filter((thread) => thread.archivedAt === null)
    .map((thread) => {
      const status = resolveThreadListStatus(thread);
      const label = threadRowStatusLabel(status, { goalActive: false, unread: false });
      return {
        id: thread.id,
        title: thread.title,
        detail: label?.label ?? label?.accessibleLabel,
        priority: resolveThreadRequest(thread)
          ? 0
          : status === "working" || status === "preparing"
            ? 1
            : 2,
        recent: Math.max(
          toSortableTimestamp(thread.lastVisitedAt ?? undefined) ?? 0,
          toSortableTimestamp(resolveThreadActivityTimestamp(thread) ?? undefined) ?? 0,
        ),
      };
    })
    .sort((a, b) => a.priority - b.priority || b.recent - a.recent);
}

export function useSideChatMenu(input: {
  readonly thread: EnvironmentThreadShell | null;
  readonly sideChats: readonly EnvironmentThreadShell[];
  readonly canStart: boolean;
  readonly start: ReturnType<typeof useStartSideChat>;
  readonly manage: AppBarMenuItem | null;
}) {
  const { thread, sideChats, canStart, start, manage } = input;
  const gt = useGT();
  const m = useMessages();
  const openLinkedThread = useOpenLinkedThread();
  const starting = useRef(false);
  const [picker, setPicker] = useState<{
    citation: AssistantCitation;
    target?: ThreadId | null;
  } | null>(null);
  if (
    picker &&
    (!canStart ||
      picker.citation.threadId !== thread?.id ||
      picker.citation.environmentId !== thread.environmentId)
  ) {
    setPicker(null);
  }
  const choices = useMemo(() => sideChatChoices(sideChats), [sideChats]);
  const newTitle = gt`New side chat`;
  const quoteTitle = choices.length ? gt`Quote in side chat` : newTitle;

  const open = useStableCallback(async (id: ThreadId | null, citation?: AssistantCitation) => {
    if (!thread || starting.current) return;
    const source = scopeThreadRef(thread.environmentId, thread.id);
    if (
      citation &&
      (citation.threadId !== source.threadId || citation.environmentId !== source.environmentId)
    )
      return;
    const stillHere = watchShownPage();
    const prepare = (targetId: ThreadId, fresh: boolean) => {
      const target = scopeThreadRef(source.environmentId, targetId);
      const chat = appAtomRegistry.get(environmentThreadShells.threadShellAtom(target));
      if (
        !chat?.lineage.sideChat ||
        chat.lineage.parentThreadId !== source.threadId ||
        chat.archivedAt !== null
      ) {
        Dialog.alert(gt`Side chat not started`, gt`The side chat is no longer available.`);
        return false;
      }
      const key = scopedThreadKey(source.environmentId, targetId);
      if (citation) {
        if (!canStart || !readEnvironmentScope(source.environmentId, AuthOrchestrationOperateScope))
          return false;
        // Ignore a previous selection in the destination editor. Keep its text and attachments.
        const { text } = getComposerDraftSnapshot(key);
        const { value, replacementRange, nextText } = buildStandaloneAssistantCitationInsertion(
          { text, start: text.length, end: text.length },
          citation,
        );
        if (!assistantCitationDraftWithinLimit(nextText)) {
          Dialog.alert(
            gt`Could not add quote`,
            gt`This quote would make the message too long to send. Shorten the draft or select less text.`,
          );
          return false;
        }
        insertComposerDraftText(key, value, replacementRange);
      }
      if (fresh) {
        updateComposerDraftSettings(key, { modelSelection: thread.modelSelection });
        if (!citation) trackBlankSideChat(key);
      }
      return true;
    };
    if (id !== null) {
      if (prepare(id, false)) openLinkedThread(scopeThreadRef(source.environmentId, id));
      return;
    }
    if (!canStart || !readEnvironmentScope(source.environmentId, AuthOrchestrationOperateScope))
      return;
    starting.current = true;
    const result = await settlePromise(() =>
      start(
        source,
        { prepareDraft: (target, fresh) => stillHere() && prepare(target.threadId, fresh) },
        thread,
      ),
    );
    starting.current = false;
    if (result._tag === "Failure") {
      Dialog.alert(
        gt`Side chat not started`,
        errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          gt`Could not start a side chat.`,
      );
    }
  });

  const onCite = useStableCallback((citation: AssistantCitation) => {
    if (
      !canStart ||
      starting.current ||
      citation.threadId !== thread?.id ||
      citation.environmentId !== thread.environmentId
    )
      return false;
    if (choices.length) setPicker({ citation });
    else void open(null, citation);
    return true;
  });
  const create = {
    id: "new-side-chat",
    title: newTitle,
    icon: "plus.bubble",
    onPress: () => void open(null),
  };
  const items: AppBarMenuItem[] = canStart ? [create] : [];
  for (const { id, title, detail } of choices) {
    items.push({
      id: `side-chat-${id}`,
      title,
      ...(detail ? { subtitle: m(detail) } : {}),
      onPress: () => void open(id),
    });
  }
  if (manage && choices.length) items.push(manage);
  const item: AppBarMenuItem | null = choices.length
    ? {
        id: "side-chats",
        title: gt`Side chats (${{ count: choices.length }})`,
        icon: "bubble.left.and.bubble.right",
        items,
      }
    : canStart
      ? create
      : null;
  return {
    item,
    quote: canStart ? { title: quoteTitle, onCite } : null,
    picker: picker ? (
      <Sheet
        title={quoteTitle}
        open={picker.target === undefined}
        onClose={() => {
          setPicker(null);
          if (picker.target !== undefined) void open(picker.target, picker.citation);
        }}
      >
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ padding: 20 }}
        >
          <ListSection separated>
            <ListActionRow
              label={newTitle}
              icon="plus.bubble"
              onPress={() => setPicker({ ...picker, target: null })}
            />
            {choices.map(({ id, title, detail }) => (
              <ListActionRow
                key={id}
                label={title}
                {...(detail ? { detail: m(detail) } : {})}
                onPress={() => setPicker({ ...picker, target: id })}
              />
            ))}
          </ListSection>
        </ScrollView>
      </Sheet>
    ) : null,
  };
}
