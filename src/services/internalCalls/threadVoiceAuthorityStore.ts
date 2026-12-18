import { supabaseAdmin } from "../../supabase/supabaseClient";
import { threadVoiceEnabled, validThreadVoiceScope, verifyThreadVoiceEvidence, type ThreadVoiceScope } from "./threadVoiceAuthority";

// Not routed to a production surface. Scope's actor must come from the
// authenticated socket, not wire JSON. No login/default user role is consulted.
export async function authorizeThreadVoiceFromStore(scope: ThreadVoiceScope) {
  if (!threadVoiceEnabled(process.env) || !validThreadVoiceScope(scope)) return null;
  const actors = [scope.actorId, scope.peerId];
  const [thread, home, estates, household, direct] = await Promise.all([
    supabaseAdmin.from("dm_threads").select("id,estate_id,home_id,user_a_id,user_b_id,kind,is_archived")
      .eq("id", scope.threadId).eq("estate_id", scope.estateId).eq("home_id", scope.homeId).maybeSingle(),
    supabaseAdmin.from("homes").select("id,estate_id").eq("id", scope.homeId).eq("estate_id", scope.estateId).maybeSingle(),
    supabaseAdmin.from("estate_memberships").select("user_id,estate_id,role,status,permissions").eq("estate_id", scope.estateId).in("user_id", actors),
    supabaseAdmin.from("home_memberships").select("user_id,home_id,role,status,permissions").eq("home_id", scope.homeId).in("user_id", actors),
    supabaseAdmin.from("dm_thread_members").select("user_id,thread_id,estate_id,home_id,is_active")
      .eq("thread_id", scope.threadId).eq("estate_id", scope.estateId).eq("home_id", scope.homeId).eq("is_active", true),
  ]);
  if (thread.error || home.error || estates.error || household.error || direct.error) return null;
  return verifyThreadVoiceEvidence(scope, { thread: thread.data, home: home.data, estates: estates.data || [], household: household.data || [], direct: direct.data || [] });
}
