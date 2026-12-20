"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import GameCanvas from "~/components/GameCanvas";

function Inner() {
  const params = useSearchParams();
  const mode = params.get("mode") === "play" ? "play" : "watch";
  const room = mode === "watch" ? params.get("room")?.trim().toUpperCase() || undefined : undefined;
  return <GameCanvas key={mode + (room ?? "")} mode={mode} room={room} />;
}

export default function WatchPage() {
  return (
    <Suspense>
      <Inner />
    </Suspense>
  );
}
