import { canonicalRole } from "../../core/foundation";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import type { CallHistoryEntry, PilotPair } from "./internalCallPilot";
import { matchingPilotThread, matchingPilotThreadMembers, PILOT_THREAD_FIELDS } from "./internalCallThreadScope";

const operator = (role: unknown) => ["estate_admin", "facility_manager"].includes(canonicalRole(String(role || "")));

// Recheck the current records, even if socket token hydration used cached
// claims. No account can register or accept based on a client surface hint.
export async function qualifiesInternalCallPair(pair: PilotPair) {
  const [home, users, estates, member] = await Promise.all([
    supabaseAdmin.from("homes").select("id").eq("id", pair.homeId).eq("estate_id", pair.estateId).maybeSingle(),
    supabaseAdmin.from("users").select("id,role,estate_id").in("id", [pair.facilityActorId, pair.residentActorId]).eq("estate_id", pair.estateId),
    supabaseAdmin.from("estate_memberships").select("user_id,role").eq("estate_id", pair.estateId).eq("status", "active").in("user_id", [pair.facilityActorId, pair.residentActorId]),
    supabaseAdmin.from("home_memberships").select("user_id,role").eq("home_id", pair.homeId).eq("status", "active").in("user_id", [pair.facilityActorId, pair.residentActorId]),
  ]);
  if (home.error || users.error || estates.error || member.error || !home.data?.id) return false;
  const active = member.data || [];
  return Boolean(
    users.data?.some(row => row.id === pair.facilityActorId && operator(row.role)) &&
    users.data.some(row => row.id === pair.residentActorId) &&
    estates.data?.some(row => row.user_id === pair.facilityActorId && operator(row.role)) &&
    estates.data.some(row => row.user_id === pair.residentActorId) &&
    active.some(row => row.user_id === pair.residentActorId && ["owner", "admin", "resident"].includes(row.role)) &&
    !active.some(row => row.user_id === pair.facilityActorId)
  );
}

export async function verifyInternalCallThread(pair: PilotPair, threadId: string) {
  const [thread, members] = await Promise.all([
    supabaseAdmin.from("dm_threads").select(PILOT_THREAD_FIELDS).eq("id", threadId)
      .eq("estate_id", pair.estateId).eq("home_id", pair.homeId).maybeSingle(),
    supabaseAdmin.from("dm_thread_members").select("user_id").eq("thread_id", threadId)
      .eq("estate_id", pair.estateId).eq("home_id", pair.homeId).eq("is_active", true),
  ]);
  return !thread.error && !members.error && thread.data?.id === threadId
    && matchingPilotThread(thread.data, pair) && matchingPilotThreadMembers(members.data, pair);
}


export async function resolveExistingInternalCallThread(pair: PilotPair): Promise<string | null> {
  const { data, error } = await supabaseAdmin.from("dm_threads").select(PILOT_THREAD_FIELDS)
    .eq("estate_id", pair.estateId).eq("home_id", pair.homeId).eq("is_archived", false).eq("kind", "direct")
    .in("user_a_id", [pair.facilityActorId, pair.residentActorId])
    .in("user_b_id", [pair.facilityActorId, pair.residentActorId]).limit(2);
  const exact = data?.filter(row => matchingPilotThread(row, pair)) || [];
  if (error || exact.length !== 1) return null;
  const id = exact[0].id;
  return await verifyInternalCallThread(pair, id) ? id : null;
}

export async function persistInternalCallHistory(pair: PilotPair, entry: CallHistoryEntry): Promise<boolean> {
  if (!await qualifiesInternalCallPair(pair)) return false;
  const { data, error } = await supabaseAdmin.rpc("append_internal_call_thread_history_v2", {
    p_id: entry.callId, p_thread: entry.threadId, p_estate: pair.estateId, p_home: pair.homeId,
    p_operator: pair.facilityActorId, p_resident: pair.residentActorId,
    p_caller: entry.callerId, p_outcome: entry.outcome, p_ended_at: entry.endedAt,
  });
  if (error) { console.warn("internal_call_history_write_failed", { code: error.code }); return false; }
  return data === true;
}
