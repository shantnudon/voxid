/**
 * WebRTC wrapper. Audio-only, one peer, non-trickle ICE.
 *
 * Non-trickle = we wait for gathering to finish and ship one SDP with all
 * candidates. Fewer signaling messages (good for the free tier) at the cost
 * of ~0.5–2s extra setup time.
 *
 * Media is E2EE by construction (DTLS-SRTP is mandatory in the browser).
 * The server only relays the signed SDP fingerprint.
 */

const GATHER_TIMEOUT = 2500;

export function fingerprintOf(sdp: string): string {
  const m = /a=fingerprint:(\S+)\s+(\S+)/.exec(sdp);
  return m ? `${m[1]} ${m[2]}` : "";
}

function waitForGathering(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    pc.addEventListener("icegatheringstatechange", onChange);
    setTimeout(finish, GATHER_TIMEOUT);
  });
}

export class Peer {
  readonly pc: RTCPeerConnection;
  private mic: MediaStream | null = null;

  constructor(
    iceServers: RTCIceServer[],
    onTrack: (stream: MediaStream) => void,
    onState: (state: RTCPeerConnectionState) => void,
  ) {
    this.pc = new RTCPeerConnection({
      iceServers,
      iceCandidatePoolSize: 0,
      bundlePolicy: "max-bundle",
    });
    this.pc.addEventListener("track", (ev) => {
      const [stream] = ev.streams;
      if (stream) onTrack(stream);
    });
    this.pc.addEventListener("connectionstatechange", () => onState(this.pc.connectionState));
  }

  async addMic(): Promise<void> {
    this.mic = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    for (const track of this.mic.getAudioTracks()) this.pc.addTrack(track, this.mic);
  }

  setMuted(muted: boolean) {
    for (const t of this.mic?.getAudioTracks() ?? []) t.enabled = !muted;
  }

  async createOffer(): Promise<string> {
    const offer = await this.pc.createOffer({ offerToReceiveAudio: true });
    await this.pc.setLocalDescription(offer);
    await waitForGathering(this.pc);
    return this.pc.localDescription?.sdp ?? offer.sdp ?? "";
  }

  async accept(sdp: string): Promise<string> {
    await this.pc.setRemoteDescription({ type: "offer", sdp });
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    await waitForGathering(this.pc);
    return this.pc.localDescription?.sdp ?? answer.sdp ?? "";
  }

  async setAnswer(sdp: string): Promise<void> {
    await this.pc.setRemoteDescription({ type: "answer", sdp });
  }

  close() {
    this.mic?.getTracks().forEach((t) => t.stop());
    this.mic = null;
    try {
      this.pc.close();
    } catch {
      /* already closed */
    }
  }
}

/** Short ringtone, no assets. Stops on demand. */
export function startRing(): () => void {
  let stopped = false;
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  let ctx: AudioContext | null = null;
  try {
    ctx = new Ctx();
  } catch {
    return () => {};
  }
  const beep = () => {
    if (stopped || !ctx) return;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 480;
    g.gain.value = 0.06;
    o.connect(g).connect(ctx.destination);
    o.start();
    setTimeout(() => o.stop(), 220);
  };
  beep();
  const iv = setInterval(beep, 1600);
  // Stop rousing the CPU if nobody answers (the signaling side times out at 45s).
  const autoStop = setTimeout(() => stop(), 45_000);
  function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(iv);
    clearTimeout(autoStop);
    void ctx?.close();
  }
  return stop;
}
