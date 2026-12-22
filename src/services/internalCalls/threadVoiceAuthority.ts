import { canonicalRole, permissionsForRole } from "../../core/foundation/permissions";
import type { PilotPair } from "./internalCallPilot";

type Surface = "facility" | "consumer";
type Member = { user_id: string; status: string; role: string; permissions?: unknown };
export type ThreadVoiceScope = { actorId: string; peerId: string; estateId: string; homeId: string; threadId: string; surface: Surface };
export type ThreadVoiceEvidence = {
  thread: { id: string; estate_id: string; home_id?: string | null; user_a_id: string; user_b_id: string; kind: string; is_archived: boolean } | null;
  home: { id: string; estate_id: string } | null;
  estates: Array<Member & { estate_id: string }>;
  household: Array<Member & { home_id: string }>;
  direct: Array<{ user_id: string; thread_id: string; estate_id: string; home_id?: string | null; is_active: boolean }>;
};
export type VerifiedThreadVoice = { threadId: string; pair: PilotPair; maintenance?: { requestId:string; assignmentId:string } };
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const CONTACT_ROLES = new Set(["estate_admin", "facility_manager"]);
const HOME_ROLES = new Set(["owner", "admin", "resident", "member"]);

export function threadVoiceEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.OYI_VERIFIED_THREAD_VOICE_ENABLED === "true";
}

export function validThreadVoiceScope(scope: ThreadVoiceScope): boolean {
  return ["facility", "consumer"].includes(scope.surface) && scope.actorId !== scope.peerId
    && [scope.actorId, scope.peerId, scope.estateId, scope.homeId, scope.threadId].every(id => ID.test(id));
}

function permissionsAllow(member: Member | undefined): boolean {
  if (!member || member.status !== "active") return false;
  const p = member.permissions && typeof member.permissions === "object" ? member.permissions as Record<string, unknown> : {};
  return p["community.read"] !== false && p["community.write"] !== false;
}

export function verifyThreadVoiceEvidence(scope: ThreadVoiceScope, evidence: ThreadVoiceEvidence): VerifiedThreadVoice | null {
  if (!validThreadVoiceScope(scope)) return null;
  const { thread, home } = evidence;
  if (!home || home.id !== scope.homeId || home.estate_id !== scope.estateId ||
    !thread || thread.id !== scope.threadId || thread.estate_id !== scope.estateId || thread.home_id !== scope.homeId ||
    thread.is_archived !== false || thread.kind !== "direct") return null;
  const pair = [scope.actorId, scope.peerId].sort();
  if ([thread.user_a_id, thread.user_b_id].sort().join("/") !== pair.join("/")) return null;
  const rows = evidence.direct;
  if (rows.length !== 2 || rows.some(m => m.is_active !== true || m.home_id !== scope.homeId ||
    m.estate_id !== scope.estateId || m.thread_id !== scope.threadId) ||
    rows.map(m => m.user_id).sort().join("/") !== pair.join("/")) return null;

  const facilityActorId = scope.surface === "facility" ? scope.actorId : scope.peerId;
  const residentActorId = scope.surface === "consumer" ? scope.actorId : scope.peerId;
  const estate = (actorId: string) => evidence.estates.filter(row => row.estate_id === scope.estateId && row.user_id === actorId);
  const facilityEstate = estate(facilityActorId), residentEstate = estate(residentActorId);
  if (facilityEstate.length !== 1 || residentEstate.length !== 1 ||
    !permissionsAllow(facilityEstate[0]) || !permissionsAllow(residentEstate[0])) return null;
  const facilityRole = canonicalRole(facilityEstate[0].role);
  if (!CONTACT_ROLES.has(facilityRole) || !permissionsForRole(facilityRole).includes("community.write")) return null;

  const household = (actorId: string) => evidence.household.filter(row => row.home_id === scope.homeId && row.user_id === actorId);
  const residentHome = household(residentActorId);
  // A dual Facility+household match is ambiguous here; don't union roles or
  // let a suspended resident identity route around its household restriction.
  if (household(facilityActorId).length || residentHome.length !== 1 || !permissionsAllow(residentHome[0]) ||
    !HOME_ROLES.has(residentHome[0].role.toLowerCase())) return null;

  return { threadId: scope.threadId, pair: { estateId: scope.estateId, homeId: scope.homeId, facilityActorId, residentActorId } };
}

// Two independent opt-ins; the process-local prototype must not appear
// standard-ready in an unknown or horizontally scaled topology.
export function integratedThreadVoiceEnabled(env: NodeJS.ProcessEnv): boolean {
  return threadVoiceEnabled(env) && env.OYI_VERIFIED_THREAD_VOICE_TOPOLOGY === "single-instance" &&
    env.OYI_INTERNAL_CALL_PILOT_ENABLED !== "true" &&
    (env.NODE_ENV !== "production" || parseThreadVoiceDeviceCanary(env) !== null);
}

// Device-verification release only: never open every production chat merely
// by enabling the standard runtime flag. No identity or timestamp is baked
// into the build. The separately approved product rollout can remove this
// release guard only after multi-home acceptance and topology review.
type VoiceDeviceCanary = {
  threadId: string;
  estateId: string;
  homeId: string;
  facilityActorId: string;
  residentActorId: string;
  expires: number;
};
export function parseThreadVoiceDeviceCanary(env: NodeJS.ProcessEnv, now = Date.now()): VoiceDeviceCanary | null {
  const parts = env.OYI_VERIFIED_THREAD_VOICE_DEVICE_CANARY?.split(",") || [];
  if (parts.length !== 6 || !parts.slice(0, 5).every(value => ID.test(value))) return null;
  const [threadId, estateId, homeId, facilityActorId, residentActorId, utc] = parts;
  if (facilityActorId === residentActorId || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(utc)) return null;
  const expires = Date.parse(utc);
  if (!Number.isFinite(expires) || expires <= now || expires - now > 90 * 60_000) return null;
  return {threadId, estateId, homeId, facilityActorId, residentActorId, expires};
}

export function productionDeviceCanaryAllows(
  scope: ThreadVoiceScope,
  env: NodeJS.ProcessEnv,
  now = Date.now(),
): boolean {
  if (env.NODE_ENV !== "production") return true;
  const canary = parseThreadVoiceDeviceCanary(env, now);
  if (!canary || !validThreadVoiceScope(scope)) return false;
  return scope.threadId === canary.threadId && scope.estateId === canary.estateId &&
    scope.homeId === canary.homeId && (scope.surface === "facility"
      ? scope.actorId === canary.facilityActorId && scope.peerId === canary.residentActorId
      : scope.actorId === canary.residentActorId && scope.peerId === canary.facilityActorId);
}
