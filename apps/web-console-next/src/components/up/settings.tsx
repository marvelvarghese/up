"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import {
  ArrowLeft,
  Bell,
  HardDriveDownload,
  Database,
  Camera,
  ChevronRight,
  CircleUser,
  Download,
  Hand,
  Info,
  Keyboard,
  Laptop,
  Link2,
  LogOut,
  Monitor,
  Moon,
  Palette,
  Sun,
  UserPlus,
  Users,
  Trash2,
  Waypoints,
  Star,
} from "lucide-react";
import { cryptoModuleInfo } from "@saas/crypto";
import type { PublicDevice } from "@saas/contracts/messaging";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { buildProfilePatch, DISPLAY_NAME_MAX, validateDisplayName } from "@/components/account/profile";
import { wrap } from "@/lib/api";
import { brandName } from "@/lib/app-config";
import { cn } from "@/lib/cn";
import { clearLastOrgSlug } from "@/lib/last-org";
import { parseLinkCodeInput, wrapIdentityForLink } from "@/lib/up/device-link";
import {
  getActivePushSubscription,
  isIosSafari,
  isPushSupported,
  isStandaloneMode,
  subscribeDeviceToPush,
  unsubscribeDeviceFromPush,
} from "@/lib/up/push";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import { isNotFound, leaveWorkspace } from "@/lib/up/api";
import { buildInfo, integrityToHex, LICENCE_NAME, LICENCE_SPDX, SOURCE_REPOSITORY_URL } from "@/lib/up/build-info";
import { checkRunningBuild, loadedAssets, type BuildCheck } from "@/lib/up/build-check";
import { platformLabel, upPlatform } from "@/lib/up/platform";
import { panicWipe } from "@/lib/up/panic-wipe";
import { AlertSettings } from "./flow/alert-settings";
import { ShortcutsList } from "./flow/shortcuts";
import { FLOW_STRINGS } from "@/lib/up/flow/strings";
import { ABOUT_MAX, ABOUT_PRESETS, canAdminister, personName, roleLabel, validateAbout } from "@/lib/up/people";
import type { Encoded } from "@/lib/up/image";
import { SETTINGS_SECTIONS, settingsPath, workspacePath, type SettingsSection } from "@/lib/up/routes";
import { PersonAvatar, PhotoViewer } from "./avatar";
import { AddNumberFlow } from "./add-number";
import { BackupPanel, RestorePanel } from "./backup-settings";
import { ReceiveTransferPanel, SendTransferPanel } from "./transfer-settings";
import { phoneOfInvitationAddress } from "@saas/contracts/auth";
import { PhotoCropDialog, usePicturePicker } from "./photo-crop";
import { StarredList } from "./actions/starred";
import { DetailHeader } from "./conversation";
import { useNavStyle } from "./nav";
import { OnlyCopyWarning } from "./device-gate";
import { useDevice } from "./device-provider";
import { InviteDialog } from "./invite-dialog";
import { MeshSection } from "./mesh-settings";
import { LinkPreviewsPanel } from "./media/link-preview";
import { StorageSection } from "./media/storage-settings";
import { readReadReceiptsPref, useMessenger, writeReadReceiptsPref } from "./messenger-provider";
import { CallSettings } from "./calls/call-settings";
import { UpMark } from "./up-mark";
import { AppLockSettings } from "./safety/app-lock";
import { BlockedPeopleList } from "./safety/blocking";
import { ReportsQueue } from "./safety/reporting";
import { ScreenSecuritySettings, hasScreenSecurity } from "./safety/screen-security";
import { AppearanceChoices } from "./appearance-settings";
import { devicesKey, peopleKey, usePeople, useWorkspace } from "./workspace-context";

const SECTION_ICON: Record<SettingsSection, React.ComponentType<{ className?: string }>> = {
  profile: CircleUser,
  devices: Laptop,
  notifications: Bell,
  privacy: Hand,
  starred: Star,
  backup: HardDriveDownload,
  storage: Database,
  workspace: Users,
  mesh: Waypoints,
  appearance: Palette,
  shortcuts: Keyboard,
  about: Info,
};

/** The settings menu in groups: you, your chats, the app. Every section is in exactly one. */
export const SETTINGS_GROUPS: readonly (readonly SettingsSection[])[] = [
  ["profile", "devices", "notifications", "privacy"],
  ["starred", "backup", "storage", "workspace"],
  ["mesh", "appearance", "shortcuts", "about"],
];

/** Each group's heading, in the same order (UP-24). */
export const SETTINGS_GROUP_TITLES = ["Account", "Chats and people", "App"] as const;

/**
 * Apple's settings put each row's icon on a small coloured tile (UP-24). The
 * 600 shades keep the white icon at 3:1 or better.
 */
const SECTION_TILE: Record<SettingsSection, string> = {
  profile: "bg-sky-600",
  devices: "bg-indigo-600",
  notifications: "bg-red-600",
  privacy: "bg-teal-600",
  starred: "bg-amber-600",
  backup: "bg-emerald-600",
  storage: "bg-teal-600",
  workspace: "bg-orange-600",
  mesh: "bg-amber-600",
  appearance: "bg-fuchsia-600",
  shortcuts: "bg-teal-600",
  about: "bg-slate-500",
};

/** The left pane while settings are open: who you are, then the sections. */
export function SettingsMenuPane({ active }: { active: SettingsSection | null }) {
  const { org, user } = useWorkspace();
  const style = useNavStyle();
  const ios = style === "ios";
  const self = { userId: user.id, displayName: user.displayName, email: user.email, photo: user.photo ?? null };
  return (
    <>
      <header className="flex shrink-0 items-center gap-2 px-2 pb-2 pt-safe wide:h-14 wide:pb-0">
        <Link
          href={workspacePath(org.slug)}
          aria-label="Back to chats"
          data-testid="settings-back"
          className="hidden h-10 w-10 place-items-center rounded-full text-muted-foreground outline-none wide:grid hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="h-5 w-5" />
        </Link>
      </header>
      {/*
        Drawn as each platform draws its own settings (UP-24): on Apple's, a
        large title and plain rows with coloured icon tiles under small
        capitals; on Android, Material's list, two lines a row under a heading
        in the accent colour. Neither puts the rows in cards.
      */}
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto pb-6" data-testid="settings-menu" data-style={style}>
        <h1
          className={cn(
            "px-4 pb-2 pt-1 font-bold tracking-[-0.02em] wide:text-[22px] wide:leading-7",
            ios ? "text-[34px] leading-[41px]" : "text-[22px] font-semibold leading-7 tracking-normal",
          )}
        >
          Settings
        </h1>
        <Link
          href={settingsPath(org.slug, "profile")}
          data-testid="settings-menu-profile"
          className="flex items-center gap-4 px-4 py-3 outline-none transition-colors hover:bg-up-row focus-visible:bg-up-accent-soft"
        >
          <PersonAvatar person={self} size="lg" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[18px] font-semibold leading-6">{personName(self)}</span>
            <span className="block truncate text-[14px] leading-5 text-muted-foreground" data-testid="settings-menu-about">{user.about?.trim() || user.email}</span>
          </span>
          {ios && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60 wide:hidden" aria-hidden />}
        </Link>
        <nav aria-label="Settings sections">
          {SETTINGS_GROUPS.map((group, groupIndex) => (
            <section key={group.join()} aria-labelledby={`settings-group-${groupIndex}`}>
              <h2
                id={`settings-group-${groupIndex}`}
                className={cn(
                  "px-4 pb-1.5",
                  ios
                    ? "pt-5 text-[13px] font-medium uppercase tracking-[0.04em] text-muted-foreground"
                    : "pt-4 text-[14px] font-semibold text-up-accent",
                )}
              >
                {SETTINGS_GROUP_TITLES[groupIndex]}
              </h2>
              <ul>
                {group.map((id, index) => {
                  const section = SETTINGS_SECTIONS.find((item) => item.id === id)!;
                  const Icon = SECTION_ICON[section.id];
                  const current = active === section.id;
                  return (
                    <li key={section.id}>
                      <Link
                        href={settingsPath(org.slug, section.id)}
                        data-testid={`settings-link-${section.id}`}
                        aria-current={current ? "page" : undefined}
                        className={cn(
                          "flex items-center outline-none transition-colors focus-visible:bg-up-accent-soft",
                          ios ? "gap-3.5 pl-4" : "gap-4 px-4",
                          current ? "wide:bg-up-accent-soft" : "hover:bg-up-row",
                        )}
                      >
                        {ios ? (
                          <span className={cn("grid h-[30px] w-[30px] shrink-0 place-items-center rounded-lg text-white", SECTION_TILE[section.id])}>
                            <Icon className="h-[18px] w-[18px]" />
                          </span>
                        ) : (
                          <Icon className="h-6 w-6 shrink-0 text-muted-foreground" />
                        )}
                        {ios ? (
                          <span className={cn("flex min-h-12 min-w-0 flex-1 items-center gap-2 pr-4", index > 0 && "border-t border-foreground/[0.08]")}>
                            <span className="min-w-0 flex-1 truncate text-[16px] leading-[22px] wide:text-[15px]">{section.label}</span>
                            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60 wide:hidden" aria-hidden />
                          </span>
                        ) : (
                          <span className="flex min-h-[72px] min-w-0 flex-1 flex-col justify-center gap-0.5 py-2">
                            <span className="block text-[16px] leading-6">{section.label}</span>
                            <span className="block truncate text-[14px] leading-5 text-muted-foreground">{section.hint}</span>
                          </span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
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
          {section === "notifications" && <NotificationsSection />}
          {section === "privacy" && (
            <>
              <Panel title="App lock" testid="app-lock-panel">
                <AppLockSettings />
              </Panel>
              {hasScreenSecurity() && (
                <Panel title="Screen security" testid="screen-security-panel">
                  <ScreenSecuritySettings />
                </Panel>
              )}
              <Panel title="Blocked people" testid="blocked-panel">
                <BlockedPeopleList />
              </Panel>
              <LinkPreviewsPanel />
            </>
          )}
          {section === "starred" && (
            <div className="overflow-hidden rounded-xl border bg-up-pane">
              <StarredList />
            </div>
          )}
          {section === "shortcuts" && (
            <Panel title={FLOW_STRINGS.shortcutsTitle} testid="shortcuts-panel">
              <p className="mb-1 text-sm text-muted-foreground">{FLOW_STRINGS.shortcutsBody}</p>
              <ShortcutsList />
            </Panel>
          )}
          {section === "backup" && (
            <>
              <Panel title="Back up your chats">
                <BackupPanel />
              </Panel>
              <Panel title="Restore from a backup">
                <RestorePanel />
              </Panel>
              <Panel title="Move chats to a new device">
                <ReceiveTransferPanel />
              </Panel>
              <Panel title="Send to my new device">
                <SendTransferPanel />
              </Panel>
            </>
          )}
          {section === "workspace" && <WorkspaceSection />}
          {section === "mesh" && <MeshSection />}
          {section === "storage" && <StorageSection />}
          {section === "appearance" && <AppearanceSection />}
          {section === "about" && <AboutSection />}
        </div>
      </div>
    </>
  );
}

function Panel({
  title,
  action,
  children,
  testid,
}: {
  title?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  testid?: string;
}) {
  return (
    <section className="rounded-xl border bg-up-pane p-4" data-testid={testid}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

function ProfileSection() {
  const { org, user } = useWorkspace();
  const { client, setToken } = useSession();
  const { toast } = useToast();
  const router = useRouter();
  const qc = useQueryClient();
  const [name, setName] = React.useState(user.displayName ?? "");
  const [about, setAbout] = React.useState(user.about ?? "");
  const [saving, setSaving] = React.useState(false);
  const [savingAbout, setSavingAbout] = React.useState(false);
  const [cropping, setCropping] = React.useState<File | null>(null);
  const [removing, setRemoving] = React.useState(false);
  const [viewing, setViewing] = React.useState(false);
  const picker = usePicturePicker(setCropping);

  React.useEffect(() => {
    setName(user.displayName ?? "");
  }, [user.id, user.displayName]);
  React.useEffect(() => {
    setAbout(user.about ?? "");
  }, [user.id, user.about]);

  const validation = validateDisplayName(name);
  const patch = buildProfilePatch(user.displayName, name);
  const aboutCheck = validateAbout(about);
  const aboutChanged = aboutCheck.ok && aboutCheck.value !== (user.about ?? "").trim();

  const refreshProfile = async () => {
    await qc.invalidateQueries({ queryKey: qk.profile() });
    await qc.invalidateQueries({ queryKey: peopleKey(org.id) });
  };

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
    await refreshProfile();
    toast({ kind: "success", title: "Name saved" });
  };

  const saveAbout = async (value: string) => {
    const checked = validateAbout(value);
    if (!checked.ok) return;
    setAbout(checked.value);
    setSavingAbout(true);
    const result = await wrap(() => client.auth.updateProfile({ about: checked.value }));
    setSavingAbout(false);
    if (!result.ok) {
      toast({ kind: "error", title: "Couldn't save your about", description: result.error.message });
      return;
    }
    await refreshProfile();
    toast({ kind: "success", title: "About saved" });
  };

  const upload = async (photo: Encoded) => {
    const result = await wrap(() => client.auth.setProfilePhoto(photo.blob, photo.type));
    if (!result.ok) throw new Error(result.error.message);
    setCropping(null);
    await refreshProfile();
    toast({ kind: "success", title: "Profile photo updated" });
  };

  const remove = async () => {
    setRemoving(true);
    const result = await wrap(() => client.auth.deleteProfilePhoto());
    setRemoving(false);
    if (!result.ok) {
      toast({ kind: "error", title: "Couldn't remove your photo", description: result.error.message });
      return;
    }
    await refreshProfile();
  };

  const self = { userId: user.id, displayName: user.displayName, email: user.email, photo: user.photo ?? null };

  return (
    <>
      <Panel>
        <div className="mb-5 flex flex-col items-center gap-3">
          <div className="relative">
            <button
              type="button"
              className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={user.photo ? "View your photo" : "Add a profile photo"}
              data-testid="profile-photo"
              onClick={() => (user.photo ? setViewing(true) : picker.pick())}
            >
              <PersonAvatar person={self} size="xl" className="h-32 w-32 text-4xl" />
            </button>
            <button
              type="button"
              aria-label={user.photo ? "Change your photo" : "Add a profile photo"}
              data-testid="profile-photo-edit"
              onClick={picker.pick}
              className="absolute bottom-1 right-1 grid h-10 w-10 place-items-center rounded-full border-2 border-card bg-up-accent text-up-accent-foreground shadow outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Camera className="h-[18px] w-[18px]" />
            </button>
            {picker.input}
          </div>
          {user.photo && (
            <button
              type="button"
              className="text-xs font-medium text-destructive hover:underline disabled:opacity-60"
              onClick={() => void remove()}
              disabled={removing}
              data-testid="profile-photo-remove"
            >
              {removing ? "Removing…" : "Remove photo"}
            </button>
          )}
          <p className="max-w-sm text-center text-xs leading-relaxed text-muted-foreground">
            Your name, photo and about are what people in your workspaces see. The server keeps them, like your email
            address; your messages and Status updates it cannot read.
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
      <Panel title="About">
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void saveAbout(about);
          }}
        >
          <div className="flex gap-2">
            <Input
              value={about}
              onChange={(event) => setAbout(event.target.value)}
              maxLength={ABOUT_MAX + 10}
              placeholder="Say something about yourself"
              aria-label="About"
              data-testid="profile-about"
            />
            <Button type="submit" loading={savingAbout} disabled={!aboutChanged} data-testid="profile-about-save">
              Save
            </Button>
          </div>
          <div className="flex justify-between text-[11px] text-muted-foreground">
            <span>{!aboutCheck.ok ? <span className="text-destructive">{aboutCheck.message}</span> : "One line, shown under your name."}</span>
            <span className="tabular-nums">{ABOUT_MAX - [...about.trim()].length}</span>
          </div>
        </form>
        <div className="mt-3 flex flex-wrap gap-1.5" data-testid="about-presets">
          {ABOUT_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => void saveAbout(preset)}
              className={cn(
                "h-7 rounded-full px-3 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                (user.about ?? "") === preset ? "bg-up-accent-soft font-medium text-up-accent" : "bg-up-row text-muted-foreground hover:text-foreground",
              )}
            >
              {preset}
            </button>
          ))}
        </div>
      </Panel>
      <PhotoCropDialog file={cropping} onCancel={() => setCropping(null)} onDone={upload} />
      <PhotoViewer open={viewing} onClose={() => setViewing(false)} person={self} title={personName(self)} />
      <PhoneNumbersPanel phones={user.phones} onChanged={() => void refreshProfile()} />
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
      <DeleteAccountPanel email={user.email ?? ""} />
    </>
  );
}

/**
 * Your mobile numbers (up-phone PH-4): the numbers that sign this account in,
 * and a way to add one. Numbers are verified by a texted code.
 */
function PhoneNumbersPanel({ phones, onChanged }: { phones: string[] | undefined; onChanged: () => void }) {
  const [adding, setAdding] = React.useState(false);
  if (phones === undefined) return null;
  return (
    <Panel title="Phone number" testid="phone-numbers">
      {phones.length > 0 ? (
        <ul className="mb-3 space-y-1 text-sm" data-testid="phone-numbers-list">
          {phones.map((phone) => (
            <li key={phone} className="tabular-nums">
              {phone}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
          Add your mobile number to sign in with a texted code.
        </p>
      )}
      <Button variant="outline" onClick={() => setAdding(true)} data-testid="phone-add-open">
        {phones.length > 0 ? "Add another number" : "Add your number"}
      </Button>
      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="flex max-h-[90dvh] flex-col">
          <DialogHeader>
            <DialogTitle className="sr-only">Add a phone number</DialogTitle>
          </DialogHeader>
          <AddNumberFlow
            onAdded={() => {
              setAdding(false);
              onChanged();
            }}
            onCancel={() => setAdding(false)}
            cancelLabel="Cancel"
          />
        </DialogContent>
      </Dialog>
    </Panel>
  );
}

/**
 * Delete account (up-launch LN-4). Typing the account's email is the
 * confirmation. The server deletes everything it holds (devices, keys,
 * Mailboxes, photo, Status, memberships, the account) or nothing: a last
 * owner of a shared workspace is told which workspaces need another owner
 * first. Afterwards this browser's keys are deleted too and the person is
 * signed out.
 */
function DeleteAccountPanel({ email }: { email: string }) {
  const { client, setToken } = useSession();
  const { session } = useDevice();
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  // A phone-only account has no email to type (up-phone): it types DELETE,
  // and the account's own address is fetched to confirm with the server.
  const phoneAccount = email === "";
  const matches = phoneAccount ? typed.trim() === "DELETE" : typed.trim().toLowerCase() === email.trim().toLowerCase();

  const remove = async () => {
    setBusy(true);
    setProblem(null);
    let confirm = typed.trim();
    if (phoneAccount) {
      const profile = await wrap(() => client.auth.getProfile());
      if (profile.ok) confirm = profile.data.user.email;
    }
    const result = await wrap(() => client.auth.deleteAccount(confirm));
    if (!result.ok) {
      setBusy(false);
      const workspaces = (result.error.details?.["workspaces"] as Array<{ name?: string; slug?: string }> | undefined) ?? [];
      setProblem(
        result.error.reason === "last_owner"
          ? `You are the last owner of ${workspaces.map((w) => w.name ?? w.slug).join(", ") || "a workspace"}, which still has other members. Make someone else an owner there first (Workspace → Members), then try again.`
          : result.error.code === "confirmation_mismatch"
            ? "That is not your account's email address."
            : "Your account could not be deleted just now. Nothing more was deleted; try again.",
      );
      return;
    }
    try {
      await session?.discardLocal();
    } catch {
      // The account is gone either way; the keys go with the next sign-in here.
    }
    setToken(null);
    router.replace("/login?deleted=1");
  };

  return (
    <Panel title="Delete account" testid="delete-account">
      <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
        Deletes your account and everything Up's server holds about you: your devices and their keys, messages waiting
        for you, your photo and about, your Status, and your place in every workspace and chat. Messages you already
        sent stay on the devices of the people you sent them to. This cannot be undone.
      </p>
      <Button variant="outline" className="text-destructive" onClick={() => setOpen(true)} data-testid="delete-account-open">
        <Trash2 /> Delete account…
      </Button>
      <Dialog open={open} onOpenChange={(next) => (busy ? undefined : (setOpen(next), setTyped(""), setProblem(null)))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete your account?</DialogTitle>
            <DialogDescription>
              Everything Up's server holds about you is deleted, and this browser's keys with it. Type{" "}
              <span className="font-medium text-foreground">{phoneAccount ? "DELETE" : email}</span> to confirm.
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            type={phoneAccount ? "text" : "email"}
            autoComplete="off"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            aria-label={phoneAccount ? "Type DELETE" : "Your email address"}
            data-testid="delete-account-email"
          />
          {problem && (
            <p role="alert" className="text-sm text-destructive" data-testid="delete-account-problem">
              {problem}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => void remove()} disabled={!matches || busy} data-testid="delete-account-confirm">
              {busy ? "Deleting…" : "Delete account"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Panel>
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
  const { org, user } = useWorkspace();
  const { client } = useSession();
  const { state, session } = useDevice();
  const { toast } = useToast();
  const devices = useApiQuery(devicesKey(org.id), () =>
    wrap(async () => (await client.messaging.listDevices(org.id)).devices),
  );
  const [revoking, setRevoking] = React.useState<PublicDevice | null>(null);
  const [leaving, setLeaving] = React.useState(false);
  const [linkOpen, setLinkOpen] = React.useState(false);
  const [linkInput, setLinkInput] = React.useState("");
  const [approving, setApproving] = React.useState(false);
  const [linkError, setLinkError] = React.useState<string | null>(null);

  const thisDeviceId = state.status === "ready" ? state.device.deviceId : null;
  const rows = [...(devices.data ?? [])].sort((a, b) =>
    a.id === thisDeviceId ? -1 : b.id === thisDeviceId ? 1 : b.lastSeenAt.localeCompare(a.lastSeenAt),
  );
  const onlyDevice = rows.length <= 1;

  const approveLink = async (event: React.FormEvent) => {
    event.preventDefault();
    const code = parseLinkCodeInput(linkInput);
    if (!code) {
      setLinkError("Enter the 8-character code shown on the new browser.");
      return;
    }
    const store = session?.store;
    if (!store) {
      setLinkError("This browser's keys are not ready yet.");
      return;
    }
    setApproving(true);
    setLinkError(null);
    try {
      const { link } = await client.messaging.getDeviceLink(org.id, code);
      if (link.status !== "pending") {
        setLinkError("That code has already been used.");
        return;
      }
      const identityKeyPair = await store.exportIdentityKeyPair();
      const wrapped = await wrapIdentityForLink({
        identityKeyPair,
        peerPublicKeyBase64: link.ephemeralPublicKey,
        orgId: org.id,
        userId: user.id,
        code: link.code,
      });
      await client.messaging.approveDeviceLink(org.id, link.code, wrapped);
      toast({ kind: "success", title: `Approved ${link.deviceName}` });
      setLinkOpen(false);
      setLinkInput("");
      // Refresh device list shortly after the linked browser finishes registering.
      setTimeout(() => devices.reload(), 2000);
    } catch (cause) {
      setLinkError(cause instanceof Error ? cause.message : "Could not approve that linking code.");
    } finally {
      setApproving(false);
    }
  };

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
          <p className="mt-2 text-xs text-muted-foreground">
            Link a second browser below so your keys live in more than one place.
          </p>
        </Panel>
      )}
      <Panel
        title="Linked devices"
        action={
          <Button
            size="sm"
            data-testid="link-device-button"
            onClick={() => {
              setLinkInput("");
              setLinkError(null);
              setLinkOpen(true);
            }}
          >
            <Link2 className="h-4 w-4" /> Link a device
          </Button>
        }
        testid="device-list"
      >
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
      <Dialog open={linkOpen} onOpenChange={(open) => !approving && setLinkOpen(open)}>
        <DialogContent className="max-w-sm" data-testid="link-device-dialog">
          <DialogHeader>
            <DialogTitle>Link a device</DialogTitle>
            <DialogDescription>
              Sign in on the new browser, click “Link this browser”, and enter the 8-character code shown there.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => void approveLink(event)} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="link-code-input">Linking code</Label>
              <Input
                id="link-code-input"
                value={linkInput}
                onChange={(event) => setLinkInput(event.target.value)}
                placeholder="XXXX-XXXX"
                autoComplete="off"
                autoFocus
                data-testid="approve-code-input"
                className="font-mono uppercase tracking-wider"
              />
              {linkError && (
                <p className="text-xs text-destructive" role="alert" data-testid="approve-link-error">
                  {linkError}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={approving} onClick={() => setLinkOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={approving} disabled={!linkInput.trim()} data-testid="approve-link-submit">
                Approve
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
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
                  <span className="block truncate text-sm">{phoneOfInvitationAddress(invitation.email) ?? invitation.email}</span>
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

      <ReportsQueue />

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
      {/* up-reach RC-5: text size and chat backgrounds. */}
      <AppearanceChoices />
    </Panel>
  );
}

// ---------------------------------------------------------------------------
// About
// ---------------------------------------------------------------------------

/** Check the scripts this page loaded against the hashes the deploy published (HD-1). */
function BuildIntegrity({ commit }: { commit: string | null }) {
  const [state, setState] = React.useState<{ check: BuildCheck } | { error: string } | "checking" | null>(null);
  const run = () => {
    setState("checking");
    checkRunningBuild(loadedAssets()).then(
      (check) => setState({ check }),
      (error: unknown) => setState({ error: error instanceof Error ? error.message : "The check failed." }),
    );
  };
  if (state === null || state === "checking") {
    return (
      <button type="button" onClick={run} disabled={state === "checking"} data-testid="build-check" className="text-up-accent underline-offset-4 hover:underline disabled:opacity-60">
        {state === "checking" ? "Checking…" : "Check this build"}
      </button>
    );
  }
  if ("error" in state) {
    return (
      <span className="text-destructive" data-testid="build-check-result">
        {state.error}
      </span>
    );
  }
  const { manifest, matched, mismatched } = state.check;
  const commitAgrees = !commit || !manifest.commit || manifest.commit === commit;
  const ok = mismatched.length === 0 && matched.length > 0 && commitAgrees;
  return (
    <div className="space-y-1" data-testid="build-check-result" data-ok={ok ? "true" : "false"}>
      <p className={ok ? "text-foreground" : "text-destructive"}>
        {ok
          ? `${matched.length} files this page loaded match the published hashes.`
          : mismatched.length > 0
            ? `${mismatched.length} files this page loaded do not match the published hashes.`
            : !commitAgrees
              ? "The published hashes are for a different commit."
              : "This page loaded no files the list names."}
      </p>
      <p className="break-all text-xs text-muted-foreground">
        Digest <code className="font-mono" data-testid="build-digest">sha256:{manifest.digest}</code>. Compare it with the deploy run for this
        commit on GitHub, or rebuild the commit.
      </p>
    </div>
  );
}

/** Wipes this phone and leaves for the sign-in screen (up-mesh MS-11). */
async function wipeAndLeave(): Promise<void> {
  await panicWipe();
  window.location.replace("/login");
}

/**
 * The app's mark, which is also the panic button: three taps within a second
 * and a half wipe everything on this phone at once, with no question asked
 * (that is what a panic button is for).
 */
function PanicMark() {
  const taps = React.useRef<number[]>([]);
  return (
    <button
      type="button"
      aria-label="Up"
      data-testid="panic-mark"
      className="rounded-[28%] outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => {
        const now = Date.now();
        taps.current = [...taps.current.filter((t) => now - t < 1500), now];
        if (taps.current.length >= 3) {
          taps.current = [];
          void wipeAndLeave();
        }
      }}
    >
      <UpMark className="h-12 w-12" />
    </button>
  );
}

/** The same wipe, from a button that asks first. */
function WipePanel() {
  const [armed, setArmed] = React.useState(false);
  const [wiping, setWiping] = React.useState(false);
  return (
    <Panel title="Wipe this device">
      <p className="text-sm text-muted-foreground">
        Deletes your keys, every message, and the offline mesh's keys and pack from this device, then signs it out. Your
        account and your other devices are not touched. Messages waiting for this device can no longer be read. In an
        emergency, tap the Up mark above three times.
      </p>
      <div className="mt-3 flex gap-2">
        {!armed ? (
          <Button variant="outline" className="text-destructive" data-testid="wipe-arm" onClick={() => setArmed(true)}>
            Wipe this device…
          </Button>
        ) : (
          <>
            <Button
              variant="destructive"
              data-testid="wipe-confirm"
              disabled={wiping}
              onClick={() => {
                setWiping(true);
                void wipeAndLeave();
              }}
            >
              {wiping ? "Wiping…" : "Wipe everything now"}
            </Button>
            <Button variant="ghost" onClick={() => setArmed(false)} disabled={wiping}>
              Cancel
            </Button>
          </>
        )}
      </div>
    </Panel>
  );
}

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
          <PanicMark />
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
          <Row label="App">
            <span data-testid="about-platform">{platformLabel(upPlatform())}</span>
          </Row>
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
          <Row label="Integrity">
            <BuildIntegrity commit={info.commit} />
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
      <WipePanel />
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

// ---------------------------------------------------------------------------
// Notifications & install (UP5)
// ---------------------------------------------------------------------------

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function NotificationsSection() {
  const { org, user } = useWorkspace();
  const { client } = useSession();
  const { state } = useDevice();
  const { messenger } = useMessenger();
  const { toast } = useToast();
  const deviceId = state.status === "ready" ? state.device.deviceId : null;
  const [readReceipts, setReadReceipts] = React.useState(() => readReadReceiptsPref(user.id));

  const toggleReadReceipts = () => {
    const next = !readReceipts;
    setReadReceipts(next);
    writeReadReceiptsPref(user.id, next);
    messenger?.setReadReceiptsEnabled(next);
    toast({
      kind: "success",
      title: next ? "Read receipts turned on" : "Read receipts turned off",
    });
  };

  const pushConfig = useApiQuery(
    ["up", "push-config", org.id] as const,
    () => wrap(() => client.messaging.getPushConfig(org.id)),
  );

  const [supported, setSupported] = React.useState(false);
  const [permission, setPermission] = React.useState<NotificationPermission>("default");
  const [subscribed, setSubscribed] = React.useState(false);
  const [checking, setChecking] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [standalone, setStandalone] = React.useState(false);
  const [iosSafari, setIosSafari] = React.useState(false);
  const [installPrompt, setInstallPrompt] = React.useState<BeforeInstallPromptEvent | null>(null);

  React.useEffect(() => {
    setSupported(isPushSupported());
    setStandalone(isStandaloneMode());
    setIosSafari(isIosSafari());
    if (typeof Notification !== "undefined") setPermission(Notification.permission);

    let cancelled = false;
    void getActivePushSubscription().then((sub) => {
      if (!cancelled) {
        setSubscribed(sub !== null);
        setChecking(false);
      }
    });

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => {
      cancelled = true;
      window.removeEventListener("beforeinstallprompt", onPrompt);
    };
  }, []);

  async function onEnable() {
    if (!deviceId || !pushConfig.data?.vapidPublicKey) return;
    setBusy(true);
    try {
      const result = await subscribeDeviceToPush(client.messaging, org.id, deviceId, pushConfig.data.vapidPublicKey);
      if (typeof Notification !== "undefined") setPermission(Notification.permission);
      if (result.ok) {
        setSubscribed(true);
        toast({ kind: "success", title: "Notifications enabled", description: "You will get a wake-up alert when messages arrive." });
      } else if (result.reason === "denied") {
        toast({
          kind: "error",
          title: "Permission blocked",
          description: "Allow notifications for this site in your browser settings.",
        });
      } else {
        toast({ kind: "error", title: "Could not enable notifications" });
      }
    } finally {
      setBusy(false);
    }
  }

  async function onDisable() {
    if (!deviceId) return;
    setBusy(true);
    try {
      await unsubscribeDeviceFromPush(client.messaging, org.id, deviceId);
      setSubscribed(false);
      toast({ kind: "success", title: "Notifications turned off for this browser" });
    } finally {
      setBusy(false);
    }
  }

  async function onInstall() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === "accepted") {
      setInstallPrompt(null);
      setStandalone(true);
    }
  }

  const serverEnabled = pushConfig.data?.enabled === true;

  return (
    <>
      <Panel title="Wake-up notifications" testid="notifications-panel">
        <p className="text-sm text-muted-foreground">
          Notifications only wake {brandName()} when a new message arrives while the tab is closed. No sender, chat name,
          or message text ever leaves your device.
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm" data-testid="push-status">
            {checking || pushConfig.loading ? (
              <span className="text-muted-foreground">Checking notification status…</span>
            ) : !supported ? (
              <span className="text-muted-foreground">
                {iosSafari && !standalone
                  ? "Add this app to your Home Screen first to enable notifications on iOS."
                  : "This browser does not support Web Push notifications."}
              </span>
            ) : !serverEnabled ? (
              <span className="text-muted-foreground">
                Push is not configured on this server yet (VAPID keys required).
              </span>
            ) : permission === "denied" ? (
              <span className="text-destructive">Notifications are blocked in your browser settings.</span>
            ) : subscribed ? (
              <span className="font-medium text-foreground">Enabled on this browser</span>
            ) : (
              <span className="text-muted-foreground">Off on this browser</span>
            )}
          </div>

          {supported && serverEnabled && permission !== "denied" && deviceId && (
            subscribed ? (
              <Button
                variant="outline"
                size="sm"
                onClick={onDisable}
                disabled={busy}
                data-testid="push-disable-button"
              >
                {busy ? "Turning off…" : "Turn off"}
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={onEnable}
                disabled={busy}
                data-testid="push-enable-button"
              >
                <Bell className="mr-1.5 h-3.5 w-3.5" />
                {busy ? "Enabling…" : "Enable notifications"}
              </Button>
            )
          )}
        </div>
      </Panel>

      <Panel title="Read receipts" testid="read-receipts-panel">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-foreground">
              {readReceipts ? "On" : "Off"}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              If turned off, you won&apos;t send or receive read receipts. Ticks stay grey on both sides.
            </p>
          </div>
          <Button
            variant={readReceipts ? "outline" : "default"}
            size="sm"
            onClick={toggleReadReceipts}
            data-testid="read-receipts-toggle"
          >
            {readReceipts ? "Turn off" : "Turn on"}
          </Button>
        </div>
      </Panel>

      <AlertSettings userId={user.id} />

      <CallSettings userId={user.id} Panel={Panel} />

      <Panel title="Install app" testid="install-app-panel">
        {standalone ? (
          <p className="text-sm text-muted-foreground">
            {brandName()} is installed and running in app mode.
          </p>
        ) : installPrompt ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              Install {brandName()} on your home screen or desktop for faster access.
            </p>
            <Button size="sm" variant="outline" onClick={onInstall} data-testid="install-app-button">
              <Download className="mr-1.5 h-3.5 w-3.5" />
              Install {brandName()}
            </Button>
          </div>
        ) : iosSafari ? (
          <p className="text-sm text-muted-foreground">
            In Safari, tap the <span className="font-medium text-foreground">Share</span> button and choose{" "}
            <span className="font-medium text-foreground">Add to Home Screen</span> to install {brandName()} and enable
            notifications.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Use your browser&apos;s <span className="font-medium text-foreground">Install app</span> or{" "}
            <span className="font-medium text-foreground">Add to Home Screen</span> option to open {brandName()} straight
            to your chats.
          </p>
        )}
      </Panel>
    </>
  );
}
