// Thin typed wrapper over the ws relay (server/mp-server.mjs).
export interface LobbyPlayer { id: number; name: string; host: boolean }
export type RoomMsg = { t: string; from?: number; [k: string]: any };

export const MP_URL =
  process.env.NEXT_PUBLIC_MP_URL ??
  (typeof location !== "undefined" ? `${location.protocol === "https:" ? "wss" : "ws"}://${location.hostname}:3001` : "ws://localhost:3001");

export class Room {
  ws!: WebSocket;
  id = 0;
  code = "";
  isHost = false;
  private handlers = new Set<(m: RoomMsg) => void>();

  connect(url = MP_URL): Promise<void> {
    return new Promise((res, rej) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => res();
      this.ws.onerror = () => rej(new Error(`Cannot reach the multiplayer server at ${url}. Run "npm run mp-server".`));
      this.ws.onmessage = (ev) => {
        let m: RoomMsg;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (m.t === "created" || m.t === "joined") { this.id = m.id; this.code = m.room; this.isHost = m.t === "created"; }
        this.handlers.forEach((h) => h(m));
      };
      this.ws.onclose = () => this.handlers.forEach((h) => h({ t: "disconnected" }));
    });
  }
  on(h: (m: RoomMsg) => void) { this.handlers.add(h); return () => { this.handlers.delete(h); }; }
  send(m: RoomMsg) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m)); }
  /** Resolve with the first message matching `t` (or reject on error). */
  once(t: string): Promise<RoomMsg> {
    return new Promise((res, rej) => {
      const off = this.on((m) => {
        if (m.t === t) { off(); res(m); }
        else if (m.t === "error") { off(); rej(new Error(m.error)); }
      });
    });
  }
  close() { this.handlers.clear(); this.ws?.close(); }
}
