"use client";

import { useRouter } from "next/navigation";
import { LockScreen } from "./LockScreen";

/** Server found the session already locked (e.g. page reloaded while locked). */
export function LockedPage({ displayName, userId }: { displayName: string; userId: string }) {
  const router = useRouter();
  return <LockScreen displayName={displayName} userId={userId} onUnlocked={() => router.refresh()} />;
}
