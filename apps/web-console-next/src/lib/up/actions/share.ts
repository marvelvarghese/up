/**
 * Share a place or a contact (up-actions AC-8).
 *
 * Both are text messages with one more field. A location is one point the
 * device gave once, when the member asked: latitude, longitude, how sure
 * the device was, and a label the member may add. Nothing follows the
 * member afterwards, and no map is fetched to draw it: the card opens the
 * device's own maps app. A contact is a member of the workspace by id, with
 * the name as the sender saw it. The body of each says the same in plain
 * text for a client that does not know the field.
 */
import type { StoredMessage } from "../message-store";
import type { Messenger } from "../messenger";
import { validContact, validLocation, type SharedContact, type SharedLocation } from "./wire";

/** Degrees to five places: about a metre, which is more than a phone knows. */
export function formatCoordinates(location: Pick<SharedLocation, "latitude" | "longitude">): string {
  return `${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)}`;
}

export function locationBody(location: SharedLocation): string {
  return `📍 ${location.label ? `${location.label} (${formatCoordinates(location)})` : formatCoordinates(location)}`;
}

export function contactBody(contact: SharedContact): string {
  return `👤 ${contact.name}`;
}

/** Send a place to a chat. */
export async function sendLocation(messenger: Pick<Messenger, "sendText">, conversationId: string, location: SharedLocation): Promise<StoredMessage> {
  const valid = validLocation({ ...location, ...(location.label !== undefined ? { label: location.label.trim() } : {}) });
  if (!valid) throw new Error("That is not a place Up can send.");
  // Five places are kept: nothing finer leaves the device than the card shows.
  const rounded: SharedLocation = { ...valid, latitude: Number(valid.latitude.toFixed(5)), longitude: Number(valid.longitude.toFixed(5)) };
  if (rounded.accuracyMeters !== undefined) rounded.accuracyMeters = Math.round(rounded.accuracyMeters);
  return messenger.sendText(conversationId, locationBody(rounded), { extras: { location: rounded } });
}

/** Send a member's contact card to a chat. */
export async function sendContact(messenger: Pick<Messenger, "sendText">, conversationId: string, contact: SharedContact): Promise<StoredMessage> {
  const valid = validContact(contact);
  if (!valid) throw new Error("That contact cannot be sent.");
  return messenger.sendText(conversationId, contactBody(valid), { extras: { contact: valid } });
}

/**
 * The link that opens a point in the device's own maps app: Apple Maps on
 * Apple devices, the `geo:` scheme everywhere else (Android hands it to the
 * maps app the person chose; a desktop to whatever handles it).
 */
export function mapsLink(location: SharedLocation, platform: "ios" | "android" | "other"): string {
  const point = `${location.latitude.toFixed(5)},${location.longitude.toFixed(5)}`;
  if (platform === "ios") {
    const query = new URLSearchParams({ ll: point, q: location.label || "Shared location" });
    return `https://maps.apple.com/?${query.toString()}`;
  }
  return `geo:${point}?q=${encodeURIComponent(location.label ? `${point}(${location.label})` : point)}`;
}

/** What went wrong asking the device where it is, in words for the member. */
export function locationErrorText(code: number | undefined): string {
  if (code === 1) return "Up is not allowed to use your location. Allow it for this site or app in the device's settings, then try again.";
  if (code === 3) return "The device took too long to find where it is. Try again, outdoors or near a window if you can.";
  return "The device could not find where it is.";
}
