/**
 * The people of a workspace as the chat list shows them. Pure: how a person
 * is named, their avatar's initials and colour, and how the list is searched
 * and filtered. Dependency-free.
 */

import { t } from "../i18n";
import type { DirectoryMember, PhotoRef } from "./api";

export interface Person {
  /** The member's subject id (`usr_…`): also the name half of their address. */
  userId: string;
  displayName: string | null;
  email: string | null;
  role: string;
  joinedAt: string;
  /** The about line (UP7); "" or absent when unset or unknown. */
  about?: string;
  /** The profile photo (UP7), when they have one. */
  photo?: PhotoRef | null;
}

/** A baseline member row: an id and roles, no name. */
export interface MemberRow {
  subjectType: string;
  subjectId: string;
  status: string;
  joinedAt: string;
  roles: { role: string; scopeKind: string }[];
}

export function personFromDirectory(member: DirectoryMember): Person {
  return { ...member };
}

/** The fallback where there is no directory: people only, names unknown. */
export function peopleFromMembers(members: readonly MemberRow[]): Person[] {
  return members
    .filter((member) => member.subjectType === "user" && member.status === "active")
    .map((member) => ({
      userId: member.subjectId,
      displayName: null,
      email: null,
      about: "",
      photo: null,
      role: member.roles.find((role) => role.scopeKind === "organization")?.role ?? member.roles[0]?.role ?? "viewer",
      joinedAt: member.joinedAt,
    }));
}

/**
 * What to call someone: their name, else the part of their email before the
 * @, else a short label made from their id. The last is what a workspace
 * shows until its server lists names.
 */
export function personName(person: Pick<Person, "userId" | "displayName" | "email">): string {
  const name = person.displayName?.trim();
  if (name) return name;
  const local = person.email?.split("@")[0]?.trim();
  if (local) return local;
  const tail = person.userId.replace(/^usr_/, "").slice(-6).toUpperCase();
  return tail ? t("people.member", { tail }) : t("people.member2");
}

/** Whether the server told us who this is (a name or an email). */
export function personIsNamed(person: Pick<Person, "displayName" | "email">): boolean {
  return Boolean(person.displayName?.trim() || person.email?.trim());
}

/** WhatsApp-like quick picks for the about line, by their key: what is picked is saved in the words it was shown in. */
export const ABOUT_PRESETS = [
  "people.about.available",
  "people.about.busy",
  "people.about.atWork",
  "people.about.inAMeeting",
  "people.about.atSchool",
  "people.about.atTheGym",
  "people.about.sleeping",
  "people.about.batteryAboutToDie",
  "people.about.urgentCallsOnly",
] as const;

/** The about line's limit, in code points (the server counts the same way). */
export const ABOUT_MAX = 140;

/** An about line as the server takes it, or the reason it will not. */
export function validateAbout(value: string): { ok: true; value: string } | { ok: false; message: string } {
  const trimmed = value.trim();
  if ([...trimmed].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) return { ok: false, message: t("people.keepItToOneLine") };
  if ([...trimmed].length > ABOUT_MAX) return { ok: false, message: t("people.atMostCharacters", { max: ABOUT_MAX }) };
  return { ok: true, value: trimmed };
}

/** One or two letters for an avatar. */
export function personInitials(person: Pick<Person, "userId" | "displayName" | "email">): string {
  const source = person.displayName?.trim() || person.email?.split("@")[0]?.trim() || "";
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return person.userId.replace(/^usr_/, "").slice(-2).toUpperCase() || "?";
}

/** A stable hue (0..359) from an id: the same person is the same colour everywhere. */
export function hueFor(id: string): number {
  // FNV-1a, then a final mix: ids that differ in one character land far apart.
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x2c1b3c6d) >>> 0;
  hash ^= hash >>> 12;
  return (hash >>> 0) % 360;
}

/** The words a role is shown as. Invited people are `viewer`: a plain member. */
export function roleLabel(role: string): string {
  switch (role) {
    case "owner":
      return t("people.owner");
    case "admin":
      return t("people.admin");
    case "billing_admin":
      return t("people.billing");
    default:
      return t("people.member2");
  }
}

export function canAdminister(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export type ChatFilter = "all" | "unread" | "groups";

export const CHAT_FILTERS: readonly { id: ChatFilter; label: string }[] = [
  { id: "all", get label() { return t("people.all"); } },
  { id: "unread", get label() { return t("people.unread"); } },
  { id: "groups", get label() { return t("people.groups"); } },
];

/**
 * The rows the list shows: everyone but the member themself, by name, narrowed
 * by the search field. Until conversations exist (UP3) nothing is unread and
 * there are no groups, so those two filters are honestly empty.
 */
export function visiblePeople(
  people: readonly Person[],
  options: { selfId: string | null; query: string; filter: ChatFilter },
): Person[] {
  if (options.filter !== "all") return [];
  const needle = options.query.trim().toLowerCase();
  return people
    .filter((person) => person.userId !== options.selfId)
    .filter((person) => {
      if (!needle) return true;
      return (
        personName(person).toLowerCase().includes(needle) || (person.email ?? "").toLowerCase().includes(needle)
      );
    })
    .sort((a, b) => personName(a).localeCompare(personName(b)));
}
