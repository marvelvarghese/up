/**
 * Every sentence the calls' screens show, in one place and whole (up-calls
 * CL-2): no sentence is put together from pieces, so each can be translated
 * as it stands (the "reach" lane will). A sentence that names something
 * takes it as an argument.
 */
import { t } from "../../i18n";
import type { CallEnd, CallOutcome, CallView } from "./call-manager";
import type { CallNotice } from "./notice";
import type { CallMedia } from "./wire";

export const CALL_STRINGS = {
  // The button in a chat's header.
  get startVoice() { return t("calls.startVoice"); },
  startVoiceWith: (name: string) => t("calls.startVoiceWith", { name }),
  get startVideo() { return t("calls.startVideo"); },
  startVideoWith: (name: string) => t("calls.startVideoWith", { name }),
  // The call screen.
  screenLabel: (name: string) => t("calls.screenLabel", { name }),
  get calling() { return t("calls.calling"); },
  get ringing() { return t("calls.ringing"); },
  get incomingVoice() { return t("calls.incomingVoice"); },
  get incomingVideo() { return t("calls.incomingVideo"); },
  get connecting() { return t("calls.connecting"); },
  get encrypted() { return t("calls.encrypted"); },
  get accept() { return t("calls.accept"); },
  get decline() { return t("calls.decline"); },
  get hangUp() { return t("calls.hangUp"); },
  get cancel() { return t("calls.cancel"); },
  get mute() { return t("calls.mute"); },
  get unmute() { return t("calls.unmute"); },
  get speaker() { return t("calls.speaker"); },
  get speakerOn() { return t("calls.speakerOn"); },
  get audioOutput() { return t("calls.audioOutput"); },
  get cameraOn() { return t("calls.cameraOn"); },
  get cameraOff() { return t("calls.cameraOff"); },
  get switchCamera() { return t("calls.switchCamera"); },
  get acceptVoiceOnly() { return t("calls.acceptVoiceOnly"); },
  get pictureInPicture() { return t("calls.pictureInPicture"); },
  theirVideo: (name: string) => t("calls.theirVideo", { name }),
  get yourVideo() { return t("calls.yourVideo"); },
  get noCamera() { return t("calls.noCamera"); },
  get defaultOutput() { return t("calls.defaultOutput"); },
  get close() { return t("calls.close"); },
  // Why a call is over.
  get ended() { return t("calls.ended"); },
  get cancelled() { return t("calls.cancelled"); },
  get declinedByThem() { return t("calls.declinedByThem"); },
  get declinedByYou() { return t("calls.declinedByYou"); },
  get busy() { return t("calls.busy"); },
  get noAnswer() { return t("calls.noAnswer"); },
  get missed() { return t("calls.missed"); },
  get answeredElsewhere() { return t("calls.answeredElsewhere"); },
  get declinedElsewhere() { return t("calls.declinedElsewhere"); },
  get failed() { return t("calls.failed"); },
  get failedNoRelay() { return t("calls.failedNoRelay"); },
  get failedRelayDown() { return t("calls.failedRelayDown"); },
  get unverified() { return t("calls.unverified"); },
  get noMicrophone() { return t("calls.noMicrophone"); },
  get unreachable() { return t("calls.unreachable"); },
  get blocked() { return t("calls.blocked"); },
  get alreadyInCall() { return t("calls.alreadyInCall"); },
  get cannotCall() { return t("calls.cannotCall"); },
  // Settings.
  get relayOnlyTitle() { return t("calls.relayOnlyTitle"); },
  get relayOnlyBody() { return t("calls.relayOnlyBody"); },
  get relayOnlyNoRelay() { return t("calls.relayOnlyNoRelay"); },
  get on() { return t("calls.on"); },
  get off() { return t("calls.off"); },
  get turnOn() { return t("calls.turnOn"); },
  get turnOff() { return t("calls.turnOff"); },
  callDuration: (time: string) => t("calls.callDuration", { time }),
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
      get completed() { return t("calls.notice.audio.incoming.completed"); },
      get missed() { return t("calls.notice.audio.incoming.missed"); },
      get declined() { return t("calls.notice.audio.incoming.declined"); },
      get cancelled() { return t("calls.notice.audio.incoming.cancelled"); },
      get "no-answer"() { return t("calls.notice.audio.incoming.no-answer"); },
      get busy() { return t("calls.notice.audio.incoming.busy"); },
      get failed() { return t("calls.notice.audio.incoming.failed"); },
    },
    outgoing: {
      get completed() { return t("calls.notice.audio.outgoing.completed"); },
      get missed() { return t("calls.notice.audio.outgoing.missed"); },
      get declined() { return t("calls.notice.audio.outgoing.declined"); },
      get cancelled() { return t("calls.notice.audio.outgoing.cancelled"); },
      get "no-answer"() { return t("calls.notice.audio.outgoing.no-answer"); },
      get busy() { return t("calls.notice.audio.outgoing.busy"); },
      get failed() { return t("calls.notice.audio.outgoing.failed"); },
    },
  },
  video: {
    incoming: {
      get completed() { return t("calls.notice.video.incoming.completed"); },
      get missed() { return t("calls.notice.video.incoming.missed"); },
      get declined() { return t("calls.notice.video.incoming.declined"); },
      get cancelled() { return t("calls.notice.video.incoming.cancelled"); },
      get "no-answer"() { return t("calls.notice.video.incoming.no-answer"); },
      get busy() { return t("calls.notice.video.incoming.busy"); },
      get failed() { return t("calls.notice.video.incoming.failed"); },
    },
    outgoing: {
      get completed() { return t("calls.notice.video.outgoing.completed"); },
      get missed() { return t("calls.notice.video.outgoing.missed"); },
      get declined() { return t("calls.notice.video.outgoing.declined"); },
      get cancelled() { return t("calls.notice.video.outgoing.cancelled"); },
      get "no-answer"() { return t("calls.notice.video.outgoing.no-answer"); },
      get busy() { return t("calls.notice.video.outgoing.busy"); },
      get failed() { return t("calls.notice.video.outgoing.failed"); },
    },
  },
};

const NOTICE_WITH_TIME: Record<CallMedia, (time: string) => string> = {
  audio: (time) => t("calls.noticeWithTime.audio", { time }),
  video: (time) => t("calls.noticeWithTime.video", { time }),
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
