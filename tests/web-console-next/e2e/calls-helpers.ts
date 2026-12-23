// What the calls specs share (up-calls): a microphone for every engine, a
// check that the engine's test build can carry WebRTC media at all, and a way
// to listen to what a page is playing.
//
// A MICROPHONE. Chromium and Firefox play a fake device (playwright.config.ts).
// WebKit has no such switch, so its pages get a stand-in: `getUserMedia`
// answers a tone made with the Web Audio API. That replaces the microphone
// and nothing of Up: the app's own code asks for the stream, makes the
// connection and plays the other side exactly as in a person's browser.
import type { BrowserContext, Page } from "@playwright/test";

export async function giveMicrophone(context: BrowserContext, browserName: string): Promise<void> {
  if (browserName !== "webkit") return;
  await context.addInitScript(() => {
    const devices = navigator.mediaDevices;
    if (!devices) return;
    devices.getUserMedia = async () => {
      const audio = new AudioContext();
      const oscillator = audio.createOscillator();
      const out = audio.createMediaStreamDestination();
      oscillator.frequency.value = 440;
      oscillator.connect(out);
      oscillator.start();
      return out.stream;
    };
  });
}

/**
 * Whether two connections in this page can reach each other and carry media:
 * the least a call between two pages needs. Some engines' test builds cannot
 * (no usable network candidates in a sandbox); a call cannot connect there
 * whatever Up does, and the spec skips with that reason rather than fail.
 */
export async function canCarryMedia(page: Page): Promise<{ ok: boolean; why: string }> {
  return page.evaluate(async () => {
    if (typeof RTCPeerConnection !== "function") return { ok: false, why: "no RTCPeerConnection" };
    if (!navigator.mediaDevices?.getUserMedia) return { ok: false, why: "no getUserMedia" };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      return { ok: false, why: `no microphone: ${String(error)}` };
    }
    const a = new RTCPeerConnection();
    const b = new RTCPeerConnection();
    try {
      a.onicecandidate = (event) => event.candidate && void b.addIceCandidate(event.candidate).catch(() => undefined);
      b.onicecandidate = (event) => event.candidate && void a.addIceCandidate(event.candidate).catch(() => undefined);
      for (const track of stream.getTracks()) a.addTrack(track, stream);
      await a.setLocalDescription(await a.createOffer());
      await b.setRemoteDescription(a.localDescription!);
      await b.setLocalDescription(await b.createAnswer());
      await a.setRemoteDescription(b.localDescription!);
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (a.connectionState === "connected" && b.connectionState === "connected") return { ok: true, why: "" };
        if (a.connectionState === "failed" || b.connectionState === "failed") break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return { ok: false, why: `two connections in one page did not connect (${a.connectionState}, ${a.iceConnectionState})` };
    } catch (error) {
      return { ok: false, why: `WebRTC refused: ${String(error)}` };
    } finally {
      for (const track of stream.getTracks()) track.stop();
      a.close();
      b.close();
    }
  });
}

/** What the page's call element is playing, measured over about a second: the loudest sample, 0 when silent or nothing is attached. */
export async function heardLevel(page: Page, ms = 1_200): Promise<number> {
  return page.evaluate(async (wait) => {
    const element = document.querySelector<HTMLAudioElement>('[data-testid="call-audio"]');
    const stream = element?.srcObject as MediaStream | null | undefined;
    if (!stream || stream.getAudioTracks().length === 0) return 0;
    const audio = new AudioContext();
    try {
      await audio.resume();
      const analyser = audio.createAnalyser();
      audio.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let loudest = 0;
      const until = Date.now() + wait;
      while (Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        analyser.getFloatTimeDomainData(samples);
        for (const sample of samples) loudest = Math.max(loudest, Math.abs(sample));
      }
      return loudest;
    } finally {
      await audio.close();
    }
  }, ms);
}

/** Whether anything from the other side is attached to the element that plays the call. */
export const callAudioAttached = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const element = document.querySelector<HTMLAudioElement>('[data-testid="call-audio"]');
    return Boolean(element?.srcObject);
  });
