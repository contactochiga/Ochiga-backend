import {productionVoiceRuntimeGate} from "./productionVoiceRuntimeGate";
import {productionVoiceCapability} from "./productionVoiceCapability";
import { maintenanceVoiceLease } from "./maintenanceThreadVoiceAuthority";
import { authorizeMaintenanceThreadVoiceFromStore } from "./maintenanceThreadVoiceAuthorityStore";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { integratedThreadVoiceEnabled, productionDeviceCanaryAllows, validThreadVoiceScope, verifyThreadVoiceEvidence, type ThreadVoiceScope } from "./threadVoiceAuthority";

// Scope's actor must come from the
// authenticated socket, not wire JSON. No login/default user role is consulted.
export async function authorizeThreadVoiceFromStore(scope: ThreadVoiceScope) {
  if (!integratedThreadVoiceEnabled(process.env) || !validThreadVoiceScope(scope) || !productionDeviceCanaryAllows(scope, process.env)) return null;
  // The exact maintenance lease already requires all of the fresh reads
  // below, plus assignment, job and account evidence. Avoid two serial
  // batches on the time-sensitive native answer path, with no relaxed gate.
  const maintenance = maintenanceVoiceLease(process.env);
  if (maintenance?.thread === scope.threadId) return authorizeMaintenanceThreadVoiceFromStore(scope);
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
  if (thread.error || home.error || estates.error || household.error || direct.error || !productionDeviceCanaryAllows(scope, process.env)) return null;
  if(thread.data?.kind==="maintenance") return authorizeMaintenanceThreadVoiceFromStore(scope);
  return verifyThreadVoiceEvidence(scope, { thread: thread.data, home: home.data, estates: estates.data || [], household: household.data || [], direct: direct.data || [] });
}

// Existing inbox already restricts the thread to the active reader. This
// separate lookup freshly verifies the pair and exact role for every option.
export async function standardThreadVoiceInboxCapability(input: {
  actorId: string; estateId: string; homeId: string | null; surface: unknown;
  thread: { id: string; estate_id: string; home_id?: string | null; user_a_id: string; user_b_id: string; kind: string; is_archived: boolean };
}) {
  if (!integratedThreadVoiceEnabled(process.env) || (input.surface !== "facility" && input.surface !== "consumer")) return null;
  const { thread } = input;
  if (!["direct","maintenance"].includes(thread.kind) || thread.is_archived !== false || thread.estate_id !== input.estateId ||
    !thread.home_id || (input.surface === "consumer" ? input.homeId !== thread.home_id : input.homeId && input.homeId !== thread.home_id)) return null;
  const peerId = thread.user_a_id === input.actorId ? thread.user_b_id : thread.user_b_id === input.actorId ? thread.user_a_id : "";
  const scope: ThreadVoiceScope = {
    actorId:input.actorId, peerId, estateId:input.estateId, homeId:thread.home_id, threadId:thread.id, surface:input.surface,
  };
  if(productionVoiceRuntimeGate(process.env))return productionVoiceCapability(scope);
  const { makeThreadVoiceCapability } = await import("./threadVoiceV1");
  return makeThreadVoiceCapability(scope,await authorizeThreadVoiceFromStore(scope).catch(()=>null));
}
