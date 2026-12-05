"use client";
import Link from "next/link";
import { useEffect, useState } from "react";

export default function PlayButton({ className = "btn big", label = "Play now", icon }: { className?: string; label?: string; icon?: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <>
      <button className={className} onClick={() => setOpen(true)}>
        {icon && <span className="ic">{icon}</span>}
        {label}
      </button>
      {open && (
        <div className="modal-bg" onClick={() => setOpen(false)}>
          <div className="modal" role="dialog" aria-label="Choose a mode" onClick={(e) => e.stopPropagation()}>
            <button className="modal-x" onClick={() => setOpen(false)} aria-label="Close">
              ×
            </button>
            <h2>Choose how to play</h2>
            <div className="modal-opts">
              <Link className="opt" href="/watch?mode=play">
                <div className="card-icon">🎮</div>
                <h3>Play (current)</h3>
                <p>Solo match as Red. The other nine agents are AI.</p>
              </Link>
              <Link className="opt" href="/online">
                <div className="card-icon">🌐</div>
                <h3>Online (current)</h3>
                <p>Host or join a room with friends, with voice chat. AI fills the rest.</p>
              </Link>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
