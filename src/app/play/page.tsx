import Link from "next/link";
import Lobby from "~/components/Lobby";
import RoomCodeForm from "~/components/RoomCodeForm";

export default function PlayPage() {
  return (
    <Lobby title="Play lobby">
      <div className="play-options">
        <Link className="lobby-panel play-mode" href="/watch?mode=play">
          <svg viewBox="0 0 48 48" width="48" height="48" aria-hidden="true">
            <circle cx="24" cy="14" r="8" />
            <path d="M9 41v-3c0-7 6-11 15-11s15 4 15 11v3" />
          </svg>
          <h2>Solo match</h2>
          <p>Choose your color and play with nine AI agents.</p>
          <span className="btn">Play solo →</span>
        </Link>
        <Link className="lobby-panel play-mode" href="/online">
          <svg viewBox="0 0 48 48" width="48" height="48" aria-hidden="true">
            <circle cx="18" cy="14" r="8" />
            <path d="M3 41v-3c0-7 6-11 15-11s15 4 15 11v3M31 7a8 8 0 0 1 0 15m5 6c6 1 9 5 9 10v3" />
          </svg>
          <h2>Online match</h2>
          <p>Host a room or join friends by code.</p>
          <span className="btn">Play online →</span>
        </Link>
      </div>
      <RoomCodeForm action="play" />
    </Lobby>
  );
}
