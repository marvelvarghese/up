"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import {
  ArrowLeft,
  ChevronRight,
  CircleUser,
  Info,
  Laptop,
  LogOut,
  Monitor,
  Moon,
  Palette,
  Sun,
  UserPlus,
  Users,
} from "lucide-react";
import { cryptoModuleInfo } from "@saas/crypto";
import type { PublicDevice } from "@saas/contracts/messaging";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { buildProfilePatch, DISPLAY_NAME_MAX, validateDisplayName } from "@/components/account/profile";
import { wrap } from "@/lib/api";
import { brandName } from "@/lib/app-config";
import { cn } from "@/lib/cn";
import { clearLastOrgSlug } from "@/lib/last-org";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import { isNotFound, leaveWorkspace } from "@/lib/up/api";
import { buildInfo, integrityToHex, LICENCE_NAME, LICENCE_SPDX, SOURCE_REPOSITORY_URL } from "@/lib/up/build-info";
import { canAdminister, personName, roleLabel } from "@/lib/up/people";
import { SETTINGS_SECTIONS, settingsPath, workspacePath, type SettingsSection } from "@/lib/up/routes";
import { PersonAvatar } from "./avatar";
import { DetailHeader } from "./conversation";
import { OnlyCopyWarning } from "./device-gate";
import { useDevice } from "./device-provider";
import { InviteDialog } from "./invite-dialog";
import { UpMark } from "./up-mark";
import { devicesKey, usePeople, useWorkspace } from "./workspace-context";

const SECTION_ICON: Record<SettingsSection, React.ComponentType<{ className?: string }>> = {
  profile: CircleUser,
  devices: Laptop,
  workspace: Users,
  appearance: Palette,
  about: Info,
};

/** The left pane while settings are open: who you are, then the sections. */
export function SettingsMenuPane({ active }: { active: SettingsSection | null }) {
  const { org, user } = useWorkspace();
  const self = { userId: user.id, displayName: user.displayName, email: user.email };
  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 px-2">
        <Link
          href={workspacePath(org.slug)}
          aria-label="Back to chats"
          data-testid="settings-back"
          className="grid h-9 w-9 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <h1 className="text-[15px] font-semibold tracking-tight">Settings</h1>
      </header>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-1.5 pb-4" data-testid="settings-menu">
        <div className="flex items-center gap-3 px-2.5 py-3">
          <PersonAvatar person={self} size="lg" />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{personName(self)}</div>
            <div className="truncate text-xs text-muted-foreground">{user.email}</div>
          </div>
        </div>
        <nav aria-label="Settings sections">
          {SETTINGS_SECTIONS.map((section) => {
            const Icon = SECTION_ICON[section.id];
            const current = active === section.id;
            return (
              <Link
                key={section.id}
                href={settingsPath(org.slug, section.id)}
                data-testid={`settings-link-${section.id}`}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "flex items-center gap-3 rounded-lg px-2.5 py-2.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  current ? "wide:bg-up-accent-soft" : "hover:bg-up-row",
                )}
              >
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-up-row text-muted-foreground">
                  <Icon className="h-[18px] w-[18px]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium leading-5">{section.label}</span>
                  <span className="block truncate text-xs leading-4 text-muted-foreground">{section.hint}</span>
                </span>
                <ChevronRight className="h-4 w-4 text-muted-foreground/60 wide:hidden" aria-hidden />
              </Link>
            );
          })}
        </nav>
      </div>
    </>
  );
}

/** One settings section in the right pane. */
export function SettingsDetail({ section, backHref }: { section: SettingsSection; backHref: string }) {
  const label = SETTINGS_SECTIONS.find((item) => item.id === section)?.label ?? "Settings";
  return (
    <>
      <DetailHeader backHref={backHref}>
        <h2 className="px-1 text-sm font-semibold" data-testid="settings-title">
          {label}
        </h2>
      </DetailHeader>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto bg-up-thread" data-testid={`settings-${section}`}>
        <div className="mx-auto w-full max-w-xl space-y-4 px-4 py-5">
          {section === "profile" && <ProfileSection />}
          {section === "devices" && <DevicesSection />}
          {section === "workspace" && <WorkspaceSection />}
          {section === "appearance" && <AppearanceSection />}
          {section === "about" && <AboutSection />}
        </div>
      </div>
    </>
  );
}

function Panel({ title, children, testid }: { title?: string; children: React.ReactNode; testid?: string }) {
  return (
    <section className="rounded-xl border bg-up-pane p-4" data-testid={testid}>
      {title && <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>}
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

function ProfileSection() {
  const { user } = useWorkspace();
  const { client, setToken } = useSession();
  const { toast } = useToast();
  const router = useRouter();
  const qc = useQueryClient();
  const [name, setName] = React.useState(user.displayName ?? "");
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    setName(user.displayName ?? "");
  }, [user.id, user.displayName]);

  const validation = validateDisplayName(name);
  const patch = buildProfilePatch(user.displayName, name);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!patch || !validation.ok) return;
    setSaving(true);
    const result = await wrap(() => client.auth.updateProfile(patch));
    setSaving(false);
    if (!result.ok) {
      toast({ kind: "error", title: "Couldn't save your name", description: result.error.message });
      return;
    }
    await qc.invalidateQueries({ queryKey: qk.profile() });
    toast({ kind: "success", title: "Name saved" });
  };

  return (
    <>
      <Panel>
        <div className="mb-4 flex items-center gap-4">
          <PersonAvatar person={{ userId: user.id, displayName: user.displayName, email: user.email }} size="xl" />
          <p className="text-xs leading-relaxed text-muted-foreground">
            Your name is what people in your workspaces see. It is kept by the server, like your email address; your
            messages are not.
          </p>
        </div>
        <form onSubmit={(event) => void save(event)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="profile-name">Name</Label>
            <Input
              id="profile-name"
              value={name}
              maxLength={DISPLAY_NAME_MAX + 20}
              onChange={(event) => setName(event.target.value)}
              placeholder="Your name"
              data-testid="profile-name"
            />
            {!validation.ok && <p className="text-xs text-destructive">{validation.message}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="profile-email">Email</Label>
            <Input id="profile-email" value={user.email} readOnly disabled data-testid="profile-email" />
          </div>
          <Button type="submit" loading={saving} disabled={!patch || !validation.ok}>
            Save
          </Button>
        </form>
      </Panel>
      <Panel title="Session">
        <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
          Signing out ends this session. Your keys stay in this browser, so signing in again here carries on where you
          left off. To remove the keys as well, sign this device out under Devices.
        </p>
        <Button
          variant="outline"
          onClick={() => {
            setToken(null);
            router.replace("/login");
          }}
        >
          <LogOut /> Sign out
        </Button>
      </Panel>
    </>
  );
}

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "unknown";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function DevicesSection() {
  const { org } = useWorkspace();
  const { client } = useSession();
  const { state, session } = useDevice();
  const { toast } = useToast();
  const devices = useApiQuery(devicesKey(org.id), () =>
    wrap(async () => (await client.messaging.listDevices(org.id)).devices),
  );
  const [revoking, setRevoking] = React.useState<PublicDevice | null>(null);
  const [leaving, setLeaving] = React.useState(false);

  const thisDeviceId = state.status === "ready" ? state.device.deviceId : null;
  const rows = [...(devices.data ?? [])].sort((a, b) =>
    a.id === thisDeviceId ? -1 : b.id === thisDeviceId ? 1 : b.lastSeenAt.localeCompare(a.lastSeenAt),
  );
  const onlyDevice = rows.length <= 1;

  const revoke = async (device: PublicDevice) => {
    const result = await wrap(() => client.messaging.revokeDevice(org.id, device.id));
    if (!result.ok) {
      toast({ kind: "error", title: "Couldn't sign that device out", description: result.error.message });
      return;
    }
    toast({ kind: "success", title: `${device.name} signed out` });
    devices.reload();
  };

  const signOutHere = async () => {
    try {
      // On success the device gate sees `signed_out` and ends the session.
      await session?.signOutThisDevice();
    } catch (error) {
      toast({
        kind: "error",
        title: "Couldn't sign this device out",
        description: error instanceof Error ? error.message : undefined,
      });
    }
  };

  return (
    <>
      {onlyDevice && (
        <Panel testid="devices-notice">
          <OnlyCopyWarning className="text-sm leading-relaxed" />
          <p className="mt-2 text-xs text-muted-foreground">Linking a second device comes in a later milestone.</p>
        </Panel>
      )}
      <Panel title="Your devices" testid="device-list">
        {devices.loading ? (
          <div className="space-y-3" aria-hidden>
            <Skeleton className="h-12 w-full" />
          </div>
        ) : devices.error ? (
          <div className="text-sm text-muted-foreground">
            <p>{devices.error.message}</p>
            <Button size="sm" variant="outline" className="mt-3" onClick={devices.reload}>
              Try again
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No devices.</p>
        ) : (
          <ul className="divide-y">
            {rows.map((device) => {
              const current = device.id === thisDeviceId;
              return (
                <li
                  key={device.id}
                  className="flex items-center gap-3 py-3 first:pt-0 last:pb-0"
                  data-testid="device-row"
                  data-current={current ? "true" : "false"}
                >
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-up-row text-muted-foreground">
                    <Laptop className="h-5 w-5" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{device.name}</span>
                      {current && (
                        <span className="shrink-0 rounded-full bg-up-accent-soft px-2 py-0.5 text-[10px] font-semibold text-up-accent">
                          This device
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      Registered {formatWhen(device.createdAt)} · last active {formatWhen(device.lastSeenAt)}
                    </span>
                  </span>
                  {current ? (
                    <Button size="sm" variant="outline" data-testid="sign-out-this-device" onClick={() => setLeaving(true)}>
                      Sign out
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" data-testid="revoke-device" onClick={() => setRevoking(device)}>
                      Sign out
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title="Sign this device out?"
        description="It stops receiving your messages at once. What it already holds stays on it until its data is cleared."
        resourceName={revoking?.name}
        confirmLabel="Sign out device"
        onConfirm={() => (revoking ? revoke(revoking) : undefined)}
      />
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title="Sign out and delete this browser's keys?"
        description={
          onlyDevice
            ? "This browser stops being your device and its keys and messages are deleted. It is your only device, so there is no other copy: they cannot be restored."
            : "This browser stops being your device and its keys and messages are deleted from it. This cannot be undone."
        }
        confirmLabel="Sign out and delete"
        onConfirm={signOutHere}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

function WorkspaceSection() {
  const { org, user } = useWorkspace();
  const { client } = useSession();
  const { toast } = useToast();
  const router = useRouter();
  const qc = useQueryClient();
  const people = usePeople(org.id);
  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [confirmLeave, setConfirmLeave] = React.useState(false);

  const me = people.data?.people.find((person) => person.userId === user.id) ?? null;
  const admin = canAdminister(me?.role);
  // The pending list is an owner's and admin's to read; nobody else asks.
  const invitations = useApiQuery(
    qk.invitations(org.id),
    () => wrap(async () => (await client.memberships.listInvitations(org.id)).invitations),
    { enabled: admin },
  );
  const pending = (invitations.data ?? []).filter((invitation) => invitation.status === "pending");

  const revokeInvitation = async (id: string) => {
    const result = await wrap(() => client.memberships.revokeInvitation(org.id, id));
    if (!result.ok) toast({ kind: "error", title: "Couldn't cancel the invitation", description: result.error.message });
    invitations.reload();
  };

  const leave = async () => {
    let result = await wrap(() => leaveWorkspace(client.transport, org.id));
    // A server without the leave route: owners and admins can still remove
    // their own membership through the members API.
    const memberId = people.data?.memberIds[user.id];
    if (!result.ok && isNotFound({ status: result.status, code: result.error.code }) && memberId) {
      result = await wrap(() => client.memberships.removeMember(org.id, memberId));
    }
    if (!result.ok) {
      toast({
        kind: "error",
        title: "Couldn't leave the workspace",
        description:
          result.error.code === "not_found"
            ? "This workspace's server does not let members remove themselves yet. Ask an owner to remove you."
            : result.error.message,
      });
      return;
    }
    clearLastOrgSlug();
    await qc.invalidateQueries({ queryKey: qk.orgs() });
    toast({ kind: "success", title: `You left ${org.name}` });
    router.replace("/");
  };

  return (
    <>
      <Panel>
        <div className="flex items-center gap-3">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-up-accent text-lg font-semibold text-up-accent-foreground">
            {org.name.charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold" data-testid="workspace-settings-name">
              {org.name}
            </div>
            <div className="text-xs text-muted-foreground">
              {me ? `Your role: ${roleLabel(me.role)}` : "A closed group: only invited people can join"}
            </div>
          </div>
        </div>
      </Panel>

      <Panel title="People" testid="workspace-people">
        {people.loading ? (
          <Skeleton className="h-12 w-full" />
        ) : people.error ? (
          <p className="text-sm text-muted-foreground">
            {people.error.code === "not_found" || people.error.code === "forbidden"
              ? "This workspace's server only lists its people to owners and admins for now."
              : people.error.message}
          </p>
        ) : (
          <ul className="divide-y">
            {(people.data?.people ?? []).map((person) => (
              <li key={person.userId} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0" data-testid="workspace-person">
                <PersonAvatar person={person} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {personName(person)}
                    {person.userId === user.id && <span className="font-normal text-muted-foreground"> (you)</span>}
                  </span>
                  {person.email && <span className="block truncate text-xs text-muted-foreground">{person.email}</span>}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{roleLabel(person.role)}</span>
              </li>
            ))}
          </ul>
        )}
        <Button size="sm" className="mt-4" data-testid="workspace-invite" onClick={() => setInviteOpen(true)}>
          <UserPlus /> Invite people
        </Button>
      </Panel>

      {admin && pending.length > 0 && (
        <Panel title="Invited, not joined yet" testid="workspace-invitations">
          <ul className="divide-y">
            {pending.map((invitation) => (
              <li key={invitation.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{invitation.email}</span>
                  <span className="block text-xs text-muted-foreground">Expires {formatWhen(invitation.expiresAt)}</span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => void revokeInvitation(invitation.id)}>
                  Cancel
                </Button>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel title="Leave">
        <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
          Leaving removes you from {org.name}. You stop receiving its messages and need a new invitation to come back.
        </p>
        <Button variant="outline" data-testid="leave-workspace" onClick={() => setConfirmLeave(true)}>
          Leave workspace
        </Button>
      </Panel>

      <InviteDialog open={inviteOpen} onOpenChange={setInviteOpen} />
      <ConfirmDialog
        open={confirmLeave}
        onOpenChange={setConfirmLeave}
        title={`Leave ${org.name}?`}
        description="You lose access to this workspace and its people. Someone has to invite you again for you to return."
        confirmLabel="Leave workspace"
        onConfirm={leave}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Appearance
// ---------------------------------------------------------------------------

const THEMES = [
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
  { id: "system", label: "System", icon: Monitor },
] as const;

function AppearanceSection() {
  const { theme, setTheme } = useTheme();
  // next-themes knows the theme only in the browser: render the choice after mount.
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  return (
    <Panel title="Theme">
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Theme">
        {THEMES.map((option) => {
          const selected = mounted && theme === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={selected}
              data-testid={`theme-${option.id}`}
              onClick={() => setTheme(option.id)}
              className={cn(
                "flex flex-col items-center gap-2 rounded-lg border px-3 py-4 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                selected ? "border-up-accent bg-up-accent-soft text-up-accent" : "hover:bg-up-row",
              )}
            >
              <option.icon className="h-5 w-5" aria-hidden />
              {option.label}
            </button>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">System follows this device&apos;s own light or dark setting.</p>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// About
// ---------------------------------------------------------------------------

function AboutSection() {
  const info = buildInfo();
  const { state } = useDevice();
  // The module says what it is: the libsignal tag it was built from and the
  // digest it is fetched with. Asked of a short-lived worker, so this also
  // answers while another tab holds the store.
  const [module, setModule] = React.useState<{ libsignal: string; digest: string | null } | null>(null);
  const [moduleFailed, setModuleFailed] = React.useState(false);
  React.useEffect(() => {
    let cancelled = false;
    cryptoModuleInfo().then(
      (value) => {
        if (!cancelled) setModule({ libsignal: value.libsignal, digest: integrityToHex(value.wasmIntegrity) });
      },
      () => {
        if (!cancelled) setModuleFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  const libsignal = module?.libsignal ?? (state.status === "ready" ? state.libsignal : null);

  return (
    <>
      <Panel>
        <div className="flex items-center gap-3">
          <UpMark className="h-12 w-12" />
          <div>
            <div className="text-base font-semibold" data-testid="about-product">
              {brandName()}
            </div>
            <div className="text-xs text-muted-foreground">End-to-end encrypted messaging for closed groups.</div>
          </div>
        </div>
      </Panel>

      <Panel title="This build">
        <dl className="space-y-3 text-sm">
          <Row label="Build">
            {info.shortCommit ? (
              <code className="font-mono text-xs" data-testid="about-build" title={info.commit ?? undefined}>
                {info.shortCommit}
              </code>
            ) : (
              <span className="text-muted-foreground" data-testid="about-build">
                Unknown: this build was not told its commit
              </span>
            )}
          </Row>
          <Row label="Source">
            <a
              href={info.sourceUrl}
              target="_blank"
              rel="noreferrer noopener"
              data-testid="source-link"
              className="break-all text-up-accent underline-offset-4 hover:underline"
            >
              {info.commit ? `${SOURCE_REPOSITORY_URL.replace("https://", "")} at ${info.shortCommit}` : SOURCE_REPOSITORY_URL.replace("https://", "")}
            </a>
          </Row>
          <Row label="Licence">
            <a
              href={info.licenceUrl}
              target="_blank"
              rel="noreferrer noopener"
              data-testid="licence-link"
              className="text-up-accent underline-offset-4 hover:underline"
            >
              {LICENCE_NAME}
            </a>{" "}
            <span className="text-muted-foreground">({LICENCE_SPDX})</span>
          </Row>
        </dl>
      </Panel>

      <Panel title="Encryption">
        <dl className="space-y-3 text-sm">
          <Row label="Protocol">
            Signal Protocol, by libsignal{" "}
            <code className="font-mono text-xs" data-testid="about-libsignal">
              {libsignal ?? (moduleFailed ? "(could not load)" : "…")}
            </code>
          </Row>
          <Row label="Module">
            {module?.digest ? (
              <code className="break-all font-mono text-[11px] leading-4" data-testid="about-module-digest">
                {module.digest}
              </code>
            ) : (
              <span className="text-muted-foreground">{moduleFailed ? "Could not load" : "…"}</span>
            )}
            <span className="mt-1 block text-xs text-muted-foreground">
              SHA-256 of the WebAssembly module this browser loaded. It is the value in packages/crypto/pkg/SHA256SUMS
              of the source above, which the repository&apos;s checks rebuild from libsignal.
            </span>
          </Row>
        </dl>
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          {brandName()} uses libsignal, © Signal Messenger, LLC, under the AGPL. {brandName()} is not affiliated with
          Signal and does not talk to the Signal service.
        </p>
      </Panel>
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[5.5rem_1fr] gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}
