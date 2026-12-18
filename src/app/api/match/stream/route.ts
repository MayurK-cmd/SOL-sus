import { matchHost, type StreamMsg } from "~/server/match";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Server-sent events: the live server-run match. Messages are StreamMsg JSON (match info, 20 Hz
 * snapshots, log events). The Imposter is hidden while the pre-game betting window is open.
 */
export async function GET(req: Request) {
  const enc = new TextEncoder();
  let unsub = () => {};
  let ping: ReturnType<typeof setInterval> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (m: StreamMsg) => controller.enqueue(enc.encode(`data: ${JSON.stringify(m)}\n\n`));
      unsub = matchHost().subscribe(send);
      ping = setInterval(() => controller.enqueue(enc.encode(": ping\n\n")), 15_000);
      req.signal.addEventListener("abort", () => {
        unsub();
        if (ping) clearInterval(ping);
        try { controller.close(); } catch { /* already closed */ }
      });
    },
    cancel() {
      unsub();
      if (ping) clearInterval(ping);
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" },
  });
}
