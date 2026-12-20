import type { Colour } from "../engine/constants";

// One socket per connection attempt. Local close cancels pending operations silently
// while an unexpected close notifies subscribers so they can restore their seat.
export interface LobbyPlayer {
  id: number;
  name: string;
  host: boolean;
  connected: boolean;
  ready: boolean;
  colour: Colour | null;
}
export interface LiveMatch {
  matchId: string;
  phase: Exclude<import("../engine/sim").Phase, "over">;
  humans: number;
  alive: number;
  total: number;
  seconds: number;
}
export type RoomMsg = { t: string; from?: number; [k: string]: any };

export const MP_URL =
  process.env.NEXT_PUBLIC_MP_URL?.trim() ||
  (typeof location !== "undefined" ? `${location.protocol === "https:" ? "wss" : "ws"}://${location.hostname}:3001` : "ws://localhost:3001");

export class Room {
  ws!: WebSocket;
  id = 0;
  code = "";
  isHost = false;
  private handlers = new Set<(m: RoomMsg) => void>();
  private cancellation = new Set<() => void>();

  connect(url = MP_URL): Promise<void> {
    if (this.ws) throw new Error("This connection has already been used.");
    return new Promise((resolve, reject) => {
      const ws = this.ws = new WebSocket(url);
      let opened = false;
      const cancel = () => {
        finish();
        reject(new Error("Cannot reach the game server. Please try again."));
      };
      const timeout = setTimeout(() => this.close(), 8000);
      const finish = () => {
        clearTimeout(timeout);
        this.cancellation.delete(cancel);
      };
      this.cancellation.add(cancel);
      ws.onopen = () => {
        opened = true;
        finish();
        resolve();
      };
      ws.onerror = () => { if (!opened) this.close(); };
      ws.onmessage = (ev) => {
        let m: RoomMsg;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (!m || typeof m.t !== "string") return;
        if (m.t === "created" || m.t === "joined") { this.id = m.id; this.code = m.room; this.isHost = m.t === "created"; }
        this.handlers.forEach((h) => h(m));
      };
      ws.onclose = () => {
        if (opened) this.handlers.forEach((h) => h({ t: "disconnected" }));
        this.close();
      };
    });
  }
  on(h: (m: RoomMsg) => void) { this.handlers.add(h); return () => { this.handlers.delete(h); }; }
  send(m: RoomMsg) {
    if (this.ws?.readyState !== 1) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }
  /** Resolve with the first message matching `t` (or reject on error). */
  once(t: string, timeoutMs = 8000): Promise<RoomMsg> {
    return new Promise((resolve, reject) => {
      if (this.ws?.readyState !== 1) return reject(new Error("Disconnected from the game server."));
      const cancel = () => fail("Disconnected from the game server.");
      const timeout = setTimeout(() => fail("The game server is taking too long to respond."), timeoutMs);
      const finish = () => {
        clearTimeout(timeout);
        this.cancellation.delete(cancel);
        off();
      };
      const fail = (reason: string) => { finish(); reject(new Error(reason)); };
      const off = this.on((m) => {
        if (m.t === t) { finish(); resolve(m); }
        else if (m.t === "error") fail(m.error);
        else if (m.t === "closed" || m.t === "disconnected") cancel();
      });
      this.cancellation.add(cancel);
    });
  }
  close() {
    this.cancellation.forEach((cancel) => cancel());
    this.handlers.clear();
    if (this.ws) {
      this.ws.onopen = this.ws.onmessage = this.ws.onerror = this.ws.onclose = null;
      this.ws.close();
    }
  }
}
