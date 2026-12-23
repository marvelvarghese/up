/**
 * Every sentence the calls' screens show, in one place and whole (up-calls
 * CL-2): no sentence is put together from pieces, so each can be translated
 * as it stands (the "reach" lane will). A sentence that names something
 * takes it as an argument.
 */
import type { CallEnd, CallOutcome, CallView } from "./call-manager";
import type { CallNotice } from "./notice";
import type { CallMedia } from "./wire";

export const CALL_STRINGS = {
  // The button in a chat's header.
  startVoice: "Voice call",
  startVoiceWith: (name: string) => `Voice call with ${name}`,
  startVideo: "Video call",
  startVideoWith: (name: string) => `Video call with ${name}`,
  // The call screen.
  screenLabel: (name: string) => `Call with ${name}`,
  calling: "Calling…",
  ringing: "Ringing…",
  incomingVoice: "Incoming voice call",
  incomingVideo: "Incoming video call",
  connecting: "Connecting…",
  encrypted: "End-to-end encrypted",
  accept: "Accept",
  decline: "Decline",
  hangUp: "Hang up",
  cancel: "Cancel call",
  mute: "Mute",
  unmute: "Unmute",
  speaker: "Speaker",
  speakerOn: "Speaker on",
  audioOutput: "Sound output",
  cameraOn: "Turn camera on",
  cameraOff: "Turn camera off",
  switchCamera: "Switch camera",
  acceptVoiceOnly: "Answer without video",
  pictureInPicture: "Picture in picture",
  theirVideo: (name: string) => `${name}'s video`,
  yourVideo: "Your video",
  noCamera: "Up could not use the camera. Allow the camera for Up, then try again.",
  defaultOutput: "Default",
  close: "Close",
  // Why a call is over.
  ended: "Call ended",
  cancelled: "Call cancelled",
  declinedByThem: "Declined",
  declinedByYou: "Call declined",
  busy: "Busy on another call",
  noAnswer: "No answer",
  missed: "Missed call",
  answeredElsewhere: "Answered on another device",
  declinedElsewhere: "Declined on another device",
  failed: "The call could not connect.",
  failedNoRelay: "The call could not connect. This server has no relay for calls, so a call only works where the two devices can reach each other directly.",
  failedRelayDown: "The call could not connect. The relay for calls is not answering right now.",
  unverified: "The call was ended: its encryption could not be verified.",
  noMicrophone: "Up could not use the microphone. Allow the microphone for Up, then call again.",
  unreachable: "The call could not be sent. Check your connection and try again.",
  blocked: "This person's security code changed. Check it in their contact info before calling.",
  alreadyInCall: "You are already in a call.",
  cannotCall: "This chat cannot be called.",
  // Settings.
  relayOnlyTitle: "Always relay calls",
  relayOnlyBody: "Calls go through a relay, so the person you call never learns your IP address. Calls can sound less clear.",
  relayOnlyNoRelay: "This server has no relay for calls. While this is on, calls cannot connect.",
  on: "On",
  off: "Off",
  turnOn: "Turn on",
  turnOff: "Turn off",
  callDuration: (time: string) => `Call time ${time}`,
} as const;

/** `4:07`, or `1:02:09` from an hour up. Digits only, so it reads in any language. */
export function formatCallDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

type Wording = Record<CallOutcome, string>;

/** What a thread's notice says, by who called, whether it carried video, and how it went. */
const NOTICE: Record<CallMedia, Record<CallNotice["direction"], Wording>> = {
  audio: {
    incoming: {
      completed: "Voice call",
      missed: "Missed voice call",
      declined: "Declined voice call",
      cancelled: "Missed voice call",
      "no-answer": "Missed voice call",
      busy: "Missed voice call",
      failed: "Voice call did not connect",
    },
    outgoing: {
      completed: "Voice call",
      missed: "Voice call, no answer",
      declined: "Voice call, declined",
      cancelled: "Cancelled voice call",
      "no-answer": "Voice call, no answer",
      busy: "Voice call, busy",
      failed: "Voice call did not connect",
    },
  },
  video: {
    incoming: {
      completed: "Video call",
      missed: "Missed video call",
      declined: "Declined video call",
      cancelled: "Missed video call",
      "no-answer": "Missed video call",
      busy: "Missed video call",
      failed: "Video call did not connect",
    },
    outgoing: {
      completed: "Video call",
      missed: "Video call, no answer",
      declined: "Video call, declined",
      cancelled: "Cancelled video call",
      "no-answer": "Video call, no answer",
      busy: "Video call, busy",
      failed: "Video call did not connect",
    },
  },
};

const NOTICE_WITH_TIME: Record<CallMedia, (time: string) => string> = {
  audio: (time) => `Voice call, ${time}`,
  video: (time) => `Video call, ${time}`,
};

/** The sentence for a call's notice, in a thread and in the chat list. */
export function callNoticeText(notice: Pick<CallNotice, "media" | "direction" | "outcome" | "durationSeconds">): string {
  if (notice.outcome === "completed" && notice.durationSeconds !== null) {
    return NOTICE_WITH_TIME[notice.media](formatCallDuration(notice.durationSeconds));
  }
  return NOTICE[notice.media][notice.direction][notice.outcome];
}

/** Ends the screen explains and keeps showing until the person closes it; the others clear by themselves. */
const EXPLAINED: ReadonlySet<CallEnd> = new Set<CallEnd>(["failed", "unverified", "no-media", "unreachable", "blocked"]);

export function callEndNeedsClosing(end: CallEnd | null): boolean {
  return end !== null && EXPLAINED.has(end);
}

/** The line under the name on the call screen. `elapsed`: the running time of a connected call, already formatted. */
export function callStatusText(call: Pick<CallView, "phase" | "direction" | "media" | "ringing" | "end" | "relay">, elapsed: string): string {
  const S = CALL_STRINGS;
  switch (call.phase) {
    case "outgoing":
      return call.ringing ? S.ringing : S.calling;
    case "incoming":
      return call.media === "video" ? S.incomingVideo : S.incomingVoice;
    case "connecting":
      return S.connecting;
    case "connected":
      return elapsed;
    case "ended":
      switch (call.end) {
        case "cancelled":
          return S.cancelled;
        case "declined":
          return call.direction === "outgoing" ? S.declinedByThem : S.declinedByYou;
        case "busy":
          return S.busy;
        case "no-answer":
          return S.noAnswer;
        case "missed":
          return S.missed;
        case "answered-elsewhere":
          return S.answeredElsewhere;
        case "declined-elsewhere":
          return S.declinedElsewhere;
        case "failed":
          return call.relay === "ok" ? S.failed : call.relay === "unavailable" || call.relay === "unknown" ? S.failedRelayDown : S.failedNoRelay;
        case "unverified":
          return S.unverified;
        case "no-media":
          return S.noMicrophone;
        case "unreachable":
          return S.unreachable;
        case "blocked":
          return S.blocked;
        default:
          return S.ended;
      }
  }
}
