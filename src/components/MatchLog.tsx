"use client";

import { useEffect, useRef } from "react";
import { FPS } from "~/engine/constants";
import type { SimEvent } from "~/engine/sim";

/** Only display the events the current player or spectator is allowed to see. */
export default function MatchLog({ events }: { events: SimEvent[] }) {
  const list = useRef<HTMLUListElement>(null);
  const following = useRef(true);

  function scrollToLatest() {
    const el = list.current;
    if (el?.clientHeight && following.current) el.scrollTop = el.scrollHeight;
  }

  useEffect(() => {
    // Opening the log or resizing the pane changes which events fit.
    const observer = new ResizeObserver(scrollToLatest);
    observer.observe(list.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!events.length || events.at(-1)?.kind === "start") following.current = true;
    scrollToLatest();
  }, [events]);

  return (
    <details className="match-log" open>
      <summary>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M3 6h.1M8 6h13M3 12h.1M8 12h13M3 18h.1M8 18h9" />
        </svg>
        Match log
      </summary>
      <ul ref={list} role="log" aria-label="Match events" tabIndex={0}
        onScroll={e => {
          const el = e.currentTarget;
          if (el.clientHeight) following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}>
        {!events.length && <li className="empty">Match events will appear here.</li>}
        {events.map(e => {
          const seconds = Math.floor(e.tick / FPS);
          return (
            <li key={e.tick + "-" + e.kind + "-" + e.text} className={e.kind}>
              <time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</time>
              <span>{e.text}</span>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
