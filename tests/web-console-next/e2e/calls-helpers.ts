// What the calls specs share (up-calls): a microphone for every engine, a
// check that the engine's test build can carry WebRTC media at all, and a way
// to listen to what a page is playing.
//
// A MICROPHONE AND A CAMERA. Chromium and Firefox play fake devices
// (playwright.config.ts). WebKit has no such switch, so its pages get
// stand-ins: `getUserMedia` answers a tone made with the Web Audio API and,
// when a camera is asked for, a canvas that keeps changing. That replaces the
// devices and nothing of Up: the app's own code asks for the streams, makes
// the connection and plays the other side exactly as in a person's browser.
import type { BrowserContext, Page } from "@playwright/test";

export async function giveMicrophone(context: BrowserContext, browserName: string): Promise<void> {
  const standIn = (webkit: boolean) => {
    const marked = window as unknown as { __upTestCalls?: true; __upTestConnections?: RTCPeerConnection[] };
    if (marked.__upTestCalls) return;
    marked.__upTestCalls = true;

    // For `heardLevel`: the page's connections, so a test can ask a receiver what it decoded. Nothing of Up reads this.
    const Real = window.RTCPeerConnection;
    if (typeof Real === "function") {
      const made: RTCPeerConnection[] = [];
      marked.__upTestConnections = made;
      // WebKit hides a device's address behind a one-time `.local` name unless a real microphone or camera is
      // open, which the stand-in is not. Whether the other page can then resolve that name depends on the
      // machine's mDNS (none in a container; slow on a busy runner), so the name is put back to an address as
      // it arrives: this machine's own, since both pages are on it. A person's Safari, with a real microphone
      // open, sends its address itself.
      const named = /[0-9a-f-]{36}\.local/gi;
      const plain = (text: string) => (webkit ? text.replace(named, "127.0.0.1") : text);
      window.RTCPeerConnection = class extends Real {
        constructor(configuration?: RTCConfiguration) {
          super(configuration);
          made.push(this);
        }
        addIceCandidate(candidate?: RTCIceCandidateInit | null): Promise<void> {
          if (!candidate?.candidate) return super.addIceCandidate(candidate);
          // Written out: an RTCIceCandidate's fields are not its own properties, so a spread would lose them.
          return super.addIceCandidate({
            candidate: plain(candidate.candidate),
            sdpMid: candidate.sdpMid ?? null,
            sdpMLineIndex: candidate.sdpMLineIndex ?? null,
            usernameFragment: candidate.usernameFragment ?? null,
          });
        }
        setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
          return super.setRemoteDescription(description.sdp ? { type: description.type, sdp: plain(description.sdp) } : description);
        }
      };
    }

    // On the prototype: WebKit can drop a property set on `navigator.mediaDevices` itself when it collects that object.
    if (!webkit || typeof MediaDevices !== "function") return;
    MediaDevices.prototype.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      const stream = new MediaStream();
      if (constraints?.audio) {
        const audio = new AudioContext();
        const oscillator = audio.createOscillator();
        const out = audio.createMediaStreamDestination();
        oscillator.frequency.value = 440;
        oscillator.connect(out);
        oscillator.start();
        for (const track of out.stream.getAudioTracks()) stream.addTrack(track);
      }
      if (constraints?.video) {
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 240;
        const pen = canvas.getContext("2d")!;
        let frame = 0;
        setInterval(() => {
          pen.fillStyle = `hsl(${(frame += 7) % 360} 70% 50%)`;
          pen.fillRect(0, 0, canvas.width, canvas.height);
        }, 50);
        for (const track of canvas.captureStream(20).getVideoTracks()) stream.addTrack(track);
      }
      return stream;
    };
  };
  await context.addInitScript(standIn, browserName === "webkit");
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

/**
 * What the page's call element is playing, measured over about a second: 0
 * when silent or nothing is attached.
 *
 * Where the engine's audio context runs (Chromium, WebKit) this is the
 * loudest sample of the stream on the element. A headless Firefox has no
 * sound output to drive an audio context, so there it is the level the
 * connection's own receiver reports for the track on the element (the RMS of
 * what was decoded in that second, from `totalAudioEnergy`).
 */
export async function heardLevel(page: Page, ms = 1_200): Promise<number> {
  return page.evaluate(async (wait) => {
    const element = document.querySelector<HTMLAudioElement>('[data-testid="call-audio"]');
    const stream = element?.srcObject as MediaStream | null | undefined;
    const track = stream?.getAudioTracks()[0];
    if (!stream || !track) return 0;
    const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

    type Received = { energy: number; duration: number; level: number };
    const received = async (): Promise<Received | null> => {
      const connections = (window as unknown as { __upTestConnections?: RTCPeerConnection[] }).__upTestConnections ?? [];
      for (const connection of connections) {
        const receiver = connection.connectionState === "closed" ? undefined : connection.getReceivers().find((r) => r.track === track);
        if (!receiver) continue;
        let found: Received | null = null;
        (await receiver.getStats()).forEach((report: { type: string; kind?: string; totalAudioEnergy?: number; totalSamplesDuration?: number; audioLevel?: number }) => {
          if (report.type !== "inbound-rtp" || report.kind !== "audio") return;
          found = { energy: report.totalAudioEnergy ?? 0, duration: report.totalSamplesDuration ?? 0, level: report.audioLevel ?? 0 };
        });
        if (found) return found;
      }
      return null;
    };

    const audio = new AudioContext();
    try {
      await Promise.race([audio.resume(), pause(1_000)]);
      const startedAt = audio.currentTime;
      const before = await received();
      const analyser = audio.createAnalyser();
      audio.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let loudest = 0;
      const until = Date.now() + wait;
      while (Date.now() < until) {
        await pause(60);
        analyser.getFloatTimeDomainData(samples);
        for (const sample of samples) loudest = Math.max(loudest, Math.abs(sample));
      }
      if (audio.state === "running" && audio.currentTime > startedAt) return loudest;
      // The audio context is not running: ask the receiver what it decoded meanwhile.
      const after = await received();
      if (!before || !after) throw new Error("this engine can neither run an audio context nor report what the call received");
      const seconds = after.duration - before.duration;
      if (seconds > 0) return Math.sqrt(Math.max(0, after.energy - before.energy) / seconds);
      return after.duration > 0 ? 0 : after.level;
    } finally {
      void audio.close().catch(() => undefined);
    }
  }, ms);
}

/** Whether anything from the other side is attached to the element that plays the call. */
export const callAudioAttached = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const element = document.querySelector<HTMLAudioElement>('[data-testid="call-audio"]');
    return Boolean(element?.srcObject);
  });

/**
 * Whether a `<video>` on the page is showing a moving picture: it has a size,
 * and frames keep coming. Firefox counts no frames for a live stream
 * (`totalVideoFrames` stays 0), so there it is the element's clock that must
 * move while it plays; an engine that counts frames is held to the count.
 */
export async function videoPlaying(page: Page, testid: string, ms = 1_500): Promise<boolean> {
  return page.evaluate(
    async ({ id, wait }) => {
      const video = document.querySelector<HTMLVideoElement>(`[data-testid="${id}"]`);
      if (!video || video.videoWidth === 0 || video.videoHeight === 0) return false;
      const frames = () => video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
      const before = { frames: frames(), time: video.currentTime };
      await new Promise((resolve) => setTimeout(resolve, wait));
      const after = { frames: frames(), time: video.currentTime };
      if (after.frames > 0) return after.frames > before.frames;
      return !video.paused && video.readyState >= 2 && after.time > before.time;
    },
    { id: testid, wait: ms },
  );
}
