import type { T4RelayAuthClient } from "@t3tools/client-runtime/t4/auth";
import type { T4RelayAuthSessionRecord, T4RelayAuthUser } from "@t3tools/shared/t4RelayAuth";
import { useGT } from "gt-react";
import {
  LogOutIcon,
  MonitorSmartphoneIcon,
  ServerIcon,
  SmartphoneIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { MobileClientsUserProfilePage } from "../../components/clerk/MobileClientsUserProfilePage";
import { T3ConnectUserProfilePage } from "../../components/clerk/T3ConnectUserProfilePage";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Spinner } from "../../components/ui/spinner";

export type T4AccountModalTab = "t3-connect" | "mobile-clients" | "sessions";

export function T4RelayAccountModal(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialTab: T4AccountModalTab;
  readonly authClient: T4RelayAuthClient;
  readonly user: T4RelayAuthUser | null;
  readonly onSignOut: () => Promise<void>;
}) {
  const gt = useGT();
  const [activeTab, setActiveTab] = useState<T4AccountModalTab>(props.initialTab);
  const [sessions, setSessions] = useState<ReadonlyArray<T4RelayAuthSessionRecord>>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs modal tab when opened from a specific T4 Connect shortcut
  useEffect(() => {
    if (props.open) {
      setActiveTab(props.initialTab);
    }
  }, [props.open, props.initialTab]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads active relay sessions when the Sessions tab is opened
  useEffect(() => {
    if (!props.open || activeTab !== "sessions") return;
    let cancelled = false;
    setLoadingSessions(true);
    void props.authClient
      .listSessions()
      .then((list) => {
        if (!cancelled) setSessions(list);
      })
      .catch(() => {
        if (!cancelled) setSessions([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingSessions(false);
      });
    return () => {
      cancelled = true;
    };
  }, [props.open, activeTab, props.authClient]);

  const handleRevokeSession = async (sessionId: string) => {
    setRevokingId(sessionId);
    try {
      const ok = await props.authClient.revokeSession(sessionId);
      if (ok) {
        setSessions((current) => current.filter((item) => item.id !== sessionId));
      }
    } finally {
      setRevokingId(null);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await props.onSignOut();
      props.onOpenChange(false);
    } finally {
      setSigningOut(false);
    }
  };

  const displayName = props.user?.name || props.user?.email || "T4 Account";
  const initials = (props.user?.name || props.user?.email || "T4").slice(0, 2).toUpperCase();

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              {props.user?.picture ? (
                <img
                  src={props.user.picture}
                  alt={displayName}
                  className="size-9 shrink-0 rounded-full object-cover"
                />
              ) : (
                <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">
                  {initials}
                </div>
              )}
              <div className="min-w-0">
                <DialogTitle className="truncate">{displayName}</DialogTitle>
                <DialogDescription className="truncate">
                  {props.user?.email ?? props.authClient.relayOrigin}
                </DialogDescription>
              </div>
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
          <div className="mt-3 flex flex-wrap gap-1.5 border-b border-border/60 pb-2">
            <Button
              type="button"
              size="xs"
              variant={activeTab === "t3-connect" ? "secondary" : "ghost"}
              onClick={() => setActiveTab("t3-connect")}
            >
              <ServerIcon className="size-3.5" />
              T4 Connect
            </Button>
            <Button
              type="button"
              size="xs"
              variant={activeTab === "mobile-clients" ? "secondary" : "ghost"}
              onClick={() => setActiveTab("mobile-clients")}
            >
              <SmartphoneIcon className="size-3.5" />
              {gt`Mobile clients`}
            </Button>
            <Button
              type="button"
              size="xs"
              variant={activeTab === "sessions" ? "secondary" : "ghost"}
              onClick={() => setActiveTab("sessions")}
            >
              <MonitorSmartphoneIcon className="size-3.5" />
              {gt`Active sessions`}
            </Button>
          </div>
        </DialogHeader>

        <DialogPanel className="max-h-[65vh] overflow-y-auto pt-2">
          {props.open && activeTab === "t3-connect" ? <T3ConnectUserProfilePage /> : null}
          {props.open && activeTab === "mobile-clients" ? <MobileClientsUserProfilePage /> : null}
          {props.open && activeTab === "sessions" ? (
            <div className="space-y-2.5">
              <p className="text-xs text-muted-foreground">
                {gt`Devices signed in to ${{ origin: props.authClient.relayOrigin }} via Google OAuth. Revoking a session stops it from refreshing new tokens.`}
              </p>
              {loadingSessions ? (
                <div className="flex items-center justify-center py-8">
                  <Spinner size="sm" />
                </div>
              ) : sessions.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  {gt`No active sessions found.`}
                </p>
              ) : (
                <div className="divide-y divide-border/60 rounded-lg border border-border/70">
                  {sessions.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                          <span className="truncate">{item.deviceLabel || item.clientId}</span>
                          {item.current ? (
                            <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
                              {gt`This device`}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {gt`Last active ${{ date: new Date(item.lastUsedAt).toLocaleString() }}`}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={revokingId === item.id}
                        onClick={() => void handleRevokeSession(item.id)}
                      >
                        {revokingId === item.id ? (
                          <Spinner size="xs" />
                        ) : (
                          <Trash2Icon className="size-3.5" />
                        )}
                        {gt`Revoke`}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
