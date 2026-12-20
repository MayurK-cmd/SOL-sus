// WebRTC audio stays peer-to-peer. The game server only relays signalling.
import type { Room, RoomMsg } from "./room";

const ICE: RTCConfiguration = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

export class VoiceMesh {
  private local: MediaStream | null = null;
  private pcs = new Map<number, RTCPeerConnection>();
  private audios = new Map<number, HTMLAudioElement>();
  private pending = new Map<number, RTCIceCandidateInit[]>();
  private members = new Set<number>();
  private sessions = new Map<number, string>();
  private retries = new Map<number, ReturnType<typeof setTimeout>>();
  private off: () => void;
  private stopped = false;
  muted = false;
  deafened = false;

  constructor(private room: Room, private onPeers?: (ids: number[]) => void) {
    this.off = room.on((m) => {
      if (m.kind !== "voice" || m.from == null || !this.local) return;
      const id = m.from;
      void this.onMsg(id, m).catch(() => {
        if (this.sessions.get(id) === m.session) this.retry(id);
      });
    });
  }

  states(): Record<number, string> {
    return Object.fromEntries([...this.pcs].map(([id, pc]) => [id, pc.connectionState]));
  }

  get active() { return !!this.local; }

  async start() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    // The user may have left the room while the permission prompt was open.
    if (this.stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
    this.local = stream;
  }

  private signal(id: number, fields: Record<string, unknown>) {
    if (this.local) this.room.send({ t: "to", to: id, kind: "voice", session: this.local.id, ...fields });
  }

  sync(peerIds: number[]) {
    if (!this.local) return;
    const members = new Set(peerIds.filter((id) => id !== this.room.id));
    for (const id of this.members) if (!members.has(id)) this.drop(id);
    for (const id of members) if (!this.members.has(id)) this.signal(id, { hello: true });
    this.members = members;
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.local?.getAudioTracks().forEach((t) => (t.enabled = !m));
  }
  setDeafened(d: boolean) {
    this.deafened = d;
    this.audios.forEach((a) => (a.muted = d));
  }

  private updateCount() {
    this.onPeers?.([...this.pcs].filter(([, pc]) => pc.connectionState === "connected").map(([id]) => id));
  }

  private makePc(id: number) {
    const pc = new RTCPeerConnection(ICE);
    this.pcs.set(id, pc);
    this.local?.getTracks().forEach((t) => pc.addTrack(t, this.local!));
    pc.onicecandidate = (e) => {
      if (e.candidate && this.pcs.get(id) === pc) this.signal(id, { cand: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => {
      if (this.pcs.get(id) !== pc) return;
      let a = this.audios.get(id);
      if (!a) {
        a = new Audio();
        a.autoplay = true;
        a.muted = this.deafened;
        this.audios.set(id, a);
      }
      a.srcObject = e.streams[0];
      void a.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      if (this.pcs.get(id) !== pc) return;
      if (pc.connectionState === "failed") return this.retry(id);
      this.updateCount();
    };
    return pc;
  }

  private async onMsg(id: number, m: RoomMsg) {
    if (!this.members.has(id) || typeof m.session !== "string") return;
    if (m.hello || m.ready) {
      // Always acknowledge a live microphone. An earlier hello may have arrived
      // before the peer enabled voice, in which case it was never received.
      if (this.sessions.get(id) !== m.session || m.reset) this.drop(id);
      this.sessions.set(id, m.session);
      if (m.hello) this.signal(id, { ready: true });
      if (this.room.id < id && !this.pcs.has(id)) {
        const pc = this.makePc(id);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (this.pcs.get(id) === pc) this.signal(id, { sdp: pc.localDescription });
      }
      return;
    }
    if (this.sessions.get(id) !== m.session) return;
    if (m.left) return this.drop(id);
    const pc = this.pcs.get(id) ?? this.makePc(id);
    if (m.sdp) {
      await pc.setRemoteDescription(m.sdp);
      if (this.pcs.get(id) !== pc) return;
      for (const c of this.pending.get(id) ?? []) await pc.addIceCandidate(c).catch(() => {});
      this.pending.delete(id);
      if (m.sdp.type === "offer") {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (this.pcs.get(id) === pc) this.signal(id, { sdp: pc.localDescription });
      }
    } else if (m.cand) {
      if (pc.remoteDescription) await pc.addIceCandidate(m.cand).catch(() => {});
      else this.pending.set(id, [...(this.pending.get(id) ?? []), m.cand]);
    }
  }

  private retry(id: number) {
    this.drop(id);
    if (!this.local || !this.members.has(id)) return;
    this.retries.set(id, setTimeout(() => {
      this.retries.delete(id);
      this.signal(id, { hello: true, reset: true });
    }, 2000));
  }

  private drop(id: number) {
    clearTimeout(this.retries.get(id));
    this.retries.delete(id);
    this.sessions.delete(id);
    this.pending.delete(id);
    const pc = this.pcs.get(id);
    this.pcs.delete(id);
    pc?.close();
    const a = this.audios.get(id);
    if (a) { a.srcObject = null; this.audios.delete(id); }
    this.updateCount();
  }

  stop() {
    this.stopped = true;
    this.off();
    for (const id of this.members) {
      this.signal(id, { left: true });
      this.drop(id);
    }
    this.members.clear();
    this.local?.getTracks().forEach((t) => t.stop());
    this.local = null;
  }
}
