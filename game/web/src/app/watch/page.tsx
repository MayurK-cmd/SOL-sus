"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import GameCanvas from "~/components/GameCanvas";

function Inner() {
  const mode = useSearchParams().get("mode") === "play" ? "play" : "watch";
  return <GameCanvas key={mode} mode={mode} />;
}

export default function WatchPage() {
  return (
    <Suspense>
      <Inner />
    </Suspense>
  );
}
