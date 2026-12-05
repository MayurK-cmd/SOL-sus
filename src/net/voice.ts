// Voice chat (replaces game/server_voice.py + game/voice.py UDP relay): WebRTC audio mesh,
// signalled through the multiplayer relay. Audio flows peer-to-peer; up to 8 players.
import type { Room, RoomMsg } from "./room";

const ICE: RTCConfiguration = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

export class VoiceMesh {
  private local: MediaStream | null = null;
  private pcs = new Map<number, RTCPeerConnection>();
  private audios = new Map<number, HTMLAudioElement>();
  private pending = new Map<number, RTCIceCandidateInit[]>();
  private off: () => void;
  muted = false;
  deafened = false;

  constructor(private room: Room, private onPeers?: (ids: number[]) => void) {
    this.off = room.on((m) => this.onMsg(m));
  }

  /** connection state per peer (diagnostics / UI) */
  states(): Record<number, string> {
    return Object.fromEntries([...this.pcs].map(([id, pc]) => [id, pc.connectionState]));
  }

  get active() { return !!this.local; }

  async start() {
    this.local = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    for (const id of [...this.early]) await this.onMsg({ t: "to", kind: "voice", hello: true, from: id });
    this.early.clear();
  }

  private greeted = new Set<number>();
  private early = new Set<number>();

  /** Called whenever the lobby/peer list changes: say hello to new peers, drop departed ones. */
  async sync(peerIds: number[]) {
    if (!this.local) return;
    for (const id of peerIds) {
      if (id === this.room.id || this.greeted.has(id)) continue;
      this.greeted.add(id);
      this.room.send({ t: "to", to: id, kind: "voice", hello: true });
    }
    for (const id of [...this.pcs.keys()]) if (!peerIds.includes(id)) this.drop(id);
    this.onPeers?.([...this.pcs.keys()]);
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.local?.getAudioTracks().forEach((t) => (t.enabled = !m));
  }
  setDeafened(d: boolean) {
    this.deafened = d;
    this.audios.forEach((a) => (a.muted = d));
  }

  private makePc(id: number) {
    const pc = new RTCPeerConnection(ICE);
    this.pcs.set(id, pc);
    this.local?.getTracks().forEach((t) => pc.addTrack(t, this.local!));
    pc.onicecandidate = (e) => e.candidate && this.room.send({ t: "to", to: id, kind: "voice", cand: e.candidate.toJSON() });
    pc.ontrack = (e) => {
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
      if (pc.connectionState === "failed" || pc.connectionState === "closed") this.drop(id);
    };
    return pc;
  }

  private async offer(id: number, pc: RTCPeerConnection) {
    const o = await pc.createOffer();
    await pc.setLocalDescription(o);
    this.room.send({ t: "to", to: id, kind: "voice", sdp: pc.localDescription });
  }

  private async onMsg(m: RoomMsg) {
    if (m.kind !== "voice" || m.from == null) return;
    if (!this.local) {
      if (m.hello) this.early.add(m.from); // peer was faster than our mic permission prompt
      return;
    }
    const id = m.from;
    if (m.hello) {
      // peer is on voice: make sure they know we are too, then the lower id offers
      if (!this.greeted.has(id)) { this.greeted.add(id); this.room.send({ t: "to", to: id, kind: "voice", hello: true }); }
      if (!this.pcs.has(id)) {
        const p = this.makePc(id);
        if (this.room.id < id) await this.offer(id, p);
        this.onPeers?.([...this.pcs.keys()]);
      }
      return;
    }
    const pc = this.pcs.get(id) ?? this.makePc(id);
    if (m.sdp) {
      await pc.setRemoteDescription(m.sdp);
      for (const c of this.pending.get(id) ?? []) await pc.addIceCandidate(c).catch(() => {});
      this.pending.delete(id);
      if (m.sdp.type === "offer") {
        const a = await pc.createAnswer();
        await pc.setLocalDescription(a);
        this.room.send({ t: "to", to: id, kind: "voice", sdp: pc.localDescription });
      }
    } else if (m.cand) {
      if (pc.remoteDescription) await pc.addIceCandidate(m.cand).catch(() => {});
      else this.pending.set(id, [...(this.pending.get(id) ?? []), m.cand]);
    }
  }

  private drop(id: number) {
    this.pcs.get(id)?.close();
    this.pcs.delete(id);
    this.greeted.delete(id);
    const a = this.audios.get(id);
    if (a) { a.srcObject = null; this.audios.delete(id); }
  }

  stop() {
    this.off();
    [...this.pcs.keys()].forEach((id) => this.drop(id));
    this.local?.getTracks().forEach((t) => t.stop());
    this.local = null;
    this.greeted.clear();
  }
}
