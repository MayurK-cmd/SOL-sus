import { Suspense } from "react";
import OnlineGame from "~/components/OnlineGame";

export default function OnlinePage() {
  return <Suspense><OnlineGame /></Suspense>;
}
