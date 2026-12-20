"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import GameCanvas from "~/components/GameCanvas";
import SpectatorLobby from "~/components/SpectatorLobby";

function Inner() {
  const params = useSearchParams();
  if (params.get("mode") === "play") return <GameCanvas key="play" mode="play" />;
  const room = params.get("room")?.trim().toUpperCase();
  const match = params.get("match")?.trim();
  if (room) return <GameCanvas key={`room-${room}`} mode="watch" room={room} />;
  if (match) return <GameCanvas key={`match-${match}`} mode="watch" match={match} />;
  return <SpectatorLobby />;
}

export default function WatchPage() {
  return (
    <Suspense>
      <Inner />
    </Suspense>
  );
}
