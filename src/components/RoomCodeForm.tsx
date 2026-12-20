"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";

type Props = {
  action: "watch" | "play" | "join";
  initialCode?: string;
  onJoin?: (code: string) => void;
};

export default function RoomCodeForm({ action, initialCode = "", onJoin }: Props) {
  const router = useRouter();
  const id = useId();
  const [code, setCode] = useState(initialCode.toUpperCase().slice(0, 4));
  return (
    <form className="lobby-invite" onSubmit={e => {
      e.preventDefault();
      if (onJoin) onJoin(code);
      else router.push(`${action === "watch" ? "/watch" : "/online"}?room=${encodeURIComponent(code)}`);
    }}>
      <label htmlFor={id}>{initialCode ? "Join a room" : "Have a room code?"}</label>
      <input id={id} placeholder="Room code" aria-label="Room code" autoComplete="off" spellCheck={false}
        required maxLength={4} pattern="[A-Z2-9]{4}" value={code}
        onChange={e => setCode(e.target.value.trim().toUpperCase())} />
      <button className={initialCode ? "btn" : "btn ghost"} disabled={code.length !== 4}>
        {action === "watch" ? "Watch room" : action === "play" ? "Continue →" : "Join"}
      </button>
    </form>
  );
}
