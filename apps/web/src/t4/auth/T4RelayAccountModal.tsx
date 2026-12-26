import type { T4RelayAuthClient } from "@t3tools/client-runtime/t4/auth";
import type { T4RelayAuthSessionRecord, T4RelayAuthUser } from "@t3tools/shared/t4RelayAuth";
import { useGT } from "gt-react";
import { LogOutIcon, MonitorSmartphoneIcon, ServerIcon, SmartphoneIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import {
  ClerkUserProfilePage,
  ClerkUserProfileRefreshButton,
  ClerkUserProfileRow,
} from "../../components/clerk/ClerkUserProfilePage";
import { MobileClientsUserProfilePage } from "../../components/clerk/MobileClientsUserProfilePage";
import { T3ConnectUserProfilePage } from "../../components/clerk/T3ConnectUserProfilePage";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../../components/ui/empty";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";

export type T4AccountModalTab = "t3-connect" | "mobile-clients" | "sessions";

function formatRelayHost(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

export function T4RelayAccountModal(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialTab: T4AccountModalTab;
  readonly authClient: T4RelayAuthClient;
  readonly user: T4RelayAuthUser | null;
  readonly onSignOut: () => Promise<void>;
}) {
  const gt = useGT();
  const [selectedTab, setSelectedTab] = useState<T4AccountModalTab | null>(null);
  const [sessionsState, setSessionsState] = useState<{
    readonly loaded: boolean;
    readonly items: ReadonlyArray<T4RelayAuthSessionRecord>;
  }>({ loaded: false, items: [] });
  const [refreshingSessions, setRefreshingSessions] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  const activeTab = selectedTab ?? props.initialTab;
  const sessions = sessionsState.items;
  const loadingSessions = refreshingSessions || (activeTab === "sessions" && !sessionsState.loaded);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setSelectedTab(null);
    }
    props.onOpenChange(nextOpen);
  };

  const loadSessions = async () => {
    setRefreshingSessions(true);
    try {
      const list = await props.authClient.listSessions();
      setSessionsState({ loaded: true, items: list });
    } catch {
      setSessionsState({ loaded: true, items: [] });
    }
    setRefreshingSessions(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads active relay sessions when the Sessions tab is shown
  useEffect(() => {
    if (!props.open || activeTab !== "sessions") return;
    let cancelled = false;
    void props.authClient
      .listSessions()
      .then((list) => {
        if (!cancelled) {
          setSessionsState({ loaded: true, items: list });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSessionsState({ loaded: true, items: [] });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, activeTab, props.authClient]);

  const handleRevokeSession = async (sessionId: string) => {
    setRevokingId(sessionId);
    await props.authClient
      .revokeSession(sessionId)
      .then((ok) => {
        if (ok) {
          setSessionsState((current) => ({
            loaded: true,
            items: current.items.filter((item) => item.id !== sessionId),
          }));
        }
      })
      .finally(() => setRevokingId(null));
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    await props
      .onSignOut()
      .then(() => handleOpenChange(false))
      .finally(() => setSigningOut(false));
  };

  const displayName = props.user?.name || props.user?.email || "T4 Account";
  const initials = (props.user?.name || props.user?.email || "T4").slice(0, 2).toUpperCase();
  const relayHost = formatRelayHost(props.authClient.relayOrigin);

  const navItems: ReadonlyArray<{
    readonly id: T4AccountModalTab;
    readonly label: string;
    readonly icon: typeof ServerIcon;
  }> = [
    { id: "t3-connect", label: "T4 Connect", icon: ServerIcon },
    { id: "mobile-clients", label: gt`Mobile clients`, icon: SmartphoneIcon },
    { id: "sessions", label: gt`Active sessions`, icon: MonitorSmartphoneIcon },
  ];

  return (
    <Dialog open={props.open} onOpenChange={handleOpenChange}>
      <DialogPopup
        showCloseButton={false}
        className="w-full max-w-[49rem] overflow-hidden sm:h-[min(36rem,82dvh)]"
      >
        <DialogTitle className="sr-only">{displayName}</DialogTitle>
        <DialogDescription className="sr-only">{props.user?.email ?? relayHost}</DialogDescription>
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <aside className="flex shrink-0 flex-col border-b border-border/60 bg-muted/35 sm:w-56 sm:border-r sm:border-b-0 dark:bg-muted/20">
            <div className="flex items-center justify-between gap-2.5 px-4 pt-4 pb-3 sm:px-4 sm:pt-5 sm:pb-4">
              <div className="flex min-w-0 items-center gap-2.5">
                {props.user?.picture ? (
                  <img
                    src={props.user.picture}
                    alt={displayName}
                    className="size-9 shrink-0 rounded-full object-cover ring-1 ring-border/70"
                  />
                ) : (
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary ring-1 ring-primary/20">
                    {initials}
                  </div>
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm leading-tight font-semibold text-foreground">
                    {displayName}
                  </p>
                  <p className="mt-0.5 truncate text-xs leading-snug text-muted-foreground">
                    {props.user?.email ?? relayHost}
                  </p>
                </div>
              </div>
              <DialogClose
                aria-label={gt({ context: "button, closes the dialog" })`Close`}
                className="shrink-0 sm:hidden"
                render={<Button size="icon-sm" variant="ghost-muted" />}
              >
                <XIcon className="size-4" />
              </DialogClose>
            </div>

            <nav
              aria-label="T4 Connect"
              className="flex gap-1 overflow-x-auto px-3 pb-3 sm:flex-1 sm:flex-col sm:gap-0.5 sm:overflow-visible sm:px-2.5 sm:pb-2"
            >
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => setSelectedTab(item.id)}
                    className={cn(
                      "flex shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors sm:w-full",
                      active
                        ? "bg-background text-foreground shadow-xs ring-1 ring-border/60 dark:bg-accent/70"
                        : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                    )}
                  >
                    <Icon
                      aria-hidden="true"
                      className={cn(
                        "size-4 shrink-0",
                        active ? "text-foreground" : "text-muted-foreground",
                      )}
                    />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </nav>

            <div className="hidden flex-col gap-2 border-t border-border/60 p-2.5 sm:flex">
              <div className="flex items-center gap-1.5 px-2.5 pt-0.5 text-2xs text-muted-foreground">
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                <span className="truncate font-mono">{relayHost}</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost-destructive"
                className="w-full justify-start"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
              >
                {signingOut ? <Spinner size="xs" /> : <LogOutIcon className="size-3.5" />}
                {gt`Sign out`}
              </Button>
            </div>
          </aside>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-popover">
            <div className="hidden h-11 shrink-0 items-center justify-end border-b border-border/50 px-3 sm:flex">
              <DialogClose
                aria-label={gt({ context: "button, closes the dialog" })`Close`}
                render={<Button size="icon-sm" variant="ghost-muted" />}
              >
                <XIcon className="size-4" />
              </DialogClose>
            </div>

            <DialogPanel className="max-h-[68dvh] sm:max-h-none">
              <div className="t4-account-modal-body">
                {props.open && activeTab === "t3-connect" ? <T3ConnectUserProfilePage /> : null}
                {props.open && activeTab === "mobile-clients" ? (
                  <MobileClientsUserProfilePage />
                ) : null}
                {props.open && activeTab === "sessions" ? (
                  <ClerkUserProfilePage
                    title={gt`Active sessions`}
                    description={gt`Devices signed in to ${{ origin: props.authClient.relayOrigin }} via Google OAuth. Revoking a session stops it from refreshing new tokens.`}
                    action={
                      <ClerkUserProfileRefreshButton
                        isPending={loadingSessions}
                        onClick={() => void loadSessions()}
                      />
                    }
                  >
                    {loadingSessions && sessions.length === 0 ? (
                      <div className="flex items-center justify-center border-t py-10">
                        <Spinner size="sm" />
                      </div>
                    ) : sessions.length === 0 ? (
                      <div className="border-t">
                        <Empty size="compact">
                          <EmptyHeader>
                            <EmptyMedia variant="icon">
                              <MonitorSmartphoneIcon className="size-4" />
                            </EmptyMedia>
                            <EmptyTitle>{gt`No active sessions found.`}</EmptyTitle>
                            <EmptyDescription>{relayHost}</EmptyDescription>
                          </EmptyHeader>
                        </Empty>
                      </div>
                    ) : (
                      <ul className="border-t">
                        {sessions.map((item) => (
                          <ClerkUserProfileRow
                            key={item.id}
                            icon={<MonitorSmartphoneIcon className="size-4" />}
                          >
                            <div className="flex items-center gap-4">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <h3 className="truncate text-sm leading-4.5 font-medium text-foreground">
                                    {item.deviceLabel || item.clientId}
                                  </h3>
                                  {item.current ? (
                                    <Badge size="sm" variant="info">
                                      {gt`This device`}
                                    </Badge>
                                  ) : null}
                                </div>
                                <p className="mt-1 text-xs leading-4.5 text-muted-foreground">
                                  {gt`Last active ${{ date: new Date(item.lastUsedAt).toLocaleString() }}`}
                                </p>
                              </div>
                              <Button
                                type="button"
                                size="sm"
                                variant="destructive-outline"
                                disabled={revokingId === item.id}
                                onClick={() => void handleRevokeSession(item.id)}
                              >
                                {revokingId === item.id ? <Spinner size="xs" /> : null}
                                {gt`Revoke`}
                              </Button>
                            </div>
                          </ClerkUserProfileRow>
                        ))}
                      </ul>
                    )}
                  </ClerkUserProfilePage>
                ) : null}
              </div>
            </DialogPanel>

            <div className="flex items-center justify-between gap-2 border-t border-border/60 px-4 py-3 sm:hidden">
              <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
                <span className="truncate font-mono">{relayHost}</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={signingOut}
                onClick={() => void handleSignOut()}
              >
                {signingOut ? <Spinner size="xs" /> : <LogOutIcon className="size-3.5" />}
                {gt`Sign out`}
              </Button>
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
