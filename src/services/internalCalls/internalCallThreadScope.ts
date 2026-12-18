import type { PilotPair } from "./internalCallPilot";

type ThreadScope = {
  id?: unknown;
  estate_id?: unknown;
  home_id?: unknown;
  user_a_id?: unknown;
  user_b_id?: unknown;
  kind?: unknown;
  is_archived?: unknown;
};
export const PILOT_THREAD_FIELDS = "id,estate_id,home_id,user_a_id,user_b_id,kind,is_archived";
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function pilotThreadId(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
}

export function matchingPilotThread(thread: ThreadScope | null | undefined, pair: PilotPair): boolean {
  if (!thread || !pilotThreadId(thread.id) || thread.estate_id !== pair.estateId || thread.home_id !== pair.homeId
    || thread.kind !== "direct" || thread.is_archived !== false) return false;
  return (thread.user_a_id === pair.facilityActorId && thread.user_b_id === pair.residentActorId)
    || (thread.user_b_id === pair.facilityActorId && thread.user_a_id === pair.residentActorId);
}

// Callers pass only verified active rows from the thread's exact estate and home.
export function matchingPilotThreadMembers(rows: Array<{ user_id?: unknown }> | null | undefined, pair: PilotPair): boolean {
  return rows?.length === 2 && rows.some(row => row.user_id === pair.facilityActorId)
    && rows.some(row => row.user_id === pair.residentActorId);
}
