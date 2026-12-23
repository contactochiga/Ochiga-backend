import { activeSecurityDesk, activeEstateOwner, estateOwnerContact, isSecurityDeskThread, securityDeskThreadAuthority, SECURITY_DESK_TITLE, verifiedOwnerSecurityOrigin, OWNER_SECURITY_ROUTE } from "../services/securityDeskCommunication";
import { readMaintenanceInboxContext, type MaintenanceInboxContext } from "../services/maintenanceCommunicationInbox";
import { integratedThreadVoiceEnabled } from "../services/internalCalls/threadVoiceAuthority";
import { standardThreadVoiceInboxCapability } from "../services/internalCalls/threadVoiceAuthorityStore";
import { exactMessageTimestamp } from "../services/messageReadCursor";
import { canonicalRole } from "../core/foundation/permissions";
import { Request, Response } from "express";
import { supabaseAdmin } from "../supabase/supabaseClient";
import { NotificationService } from "../services/NotificationService";
import { uploadToS3 } from "../services/s3Service";
import { getIO } from "../realtime/io";
import { getPilotDeadline, getPilotPair } from "../services/internalCalls/internalCallPilot";
import { qualifiesInternalCallPair, verifyInternalCallThread } from "../services/internalCalls/internalCallAuthority";
import { matchingPilotThread } from "../services/internalCalls/internalCallThreadScope";

const MOD_ROLES = new Set(["admin", "estate_admin", "manager", "owner", "security", "operator"]);
const PRESENCE_ONLINE_WINDOW_MS = 2 * 60 * 1000;

function clean(v: any) {
  return String(v ?? "").trim();
}

function normalizePair(a: string, b: string) {
  return a < b ? { userA: a, userB: b } : { userA: b, userB: a };
}

function isMissingTable(err: any, table: string) {
  const msg = String(err?.message || "").toLowerCase();
  return (
    msg.includes(table.toLowerCase()) &&
    (msg.includes("could not find the table") || msg.includes("relation") || msg.includes("does not exist"))
  );
}

function extFromMime(mime?: string, fallback = "bin") {
  const map: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
  };
  if (mime && map[mime]) return map[mime];
  return fallback;
}

async function getUserById(userId: string) {
  return supabaseAdmin
    .from("users")
    .select("id, estate_id, home_id, username, full_name, email, role")
    .eq("id", userId)
    .maybeSingle();
}

async function getThreadById(threadId: string) {
  return supabaseAdmin
    .from("dm_threads")
    .select("*")
    .eq("id", threadId)
    .maybeSingle();
}

async function getMember(threadId: string, userId: string) {
  return supabaseAdmin
    .from("dm_thread_members")
    .select("*")
    .eq("thread_id", threadId)
    .eq("user_id", userId)
    .eq("is_active", true)
    .maybeSingle();
}

function requestScope(req: Request, user: any) {
  // A resolved null scope is intentional. Never restore unvalidated request hints.
  const context = req.oisContext;
  if (context) return { estateId: clean(context.estate_id), homeId: clean(context.home_id) };
  return { estateId: clean(user?.estate_id), homeId: clean(user?.home_id) };
}

async function assertActiveHomeMembership(userId: string, estateId: string, homeId: string) {
  if (!homeId) return null;
  const { data: home, error: homeErr } = await supabaseAdmin
    .from("homes")
    .select("id, estate_id")
    .eq("id", homeId)
    .maybeSingle();
  if (homeErr) throw new Error(homeErr.message);
  if (!home?.id || (estateId && String(home.estate_id) !== String(estateId))) {
    const err = Object.assign(new Error("Home is not available in this estate"), { statusCode: 403 });
    throw err;
  }
  const { data, error } = await supabaseAdmin
    .from("home_memberships")
    .select("id, role, status")
    .eq("home_id", homeId)
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data?.id) {
    const err = Object.assign(new Error("You do not have access to this home"), { statusCode: 403 });
    throw err;
  }
  return data;
}

async function userIdsForHome(homeId: string) {
  const { data, error } = await supabaseAdmin
    .from("home_memberships")
    .select("user_id")
    .eq("home_id", homeId)
    .eq("status", "active");
  if (error) throw new Error(error.message);
  return new Set((data || []).map((row: any) => clean(row.user_id)).filter(Boolean));
}

// Both the current account role and an active estate membership must authorize
// Facility contact. A client surface hint or legacy estate_id alone is insufficient.
export async function facilityContactIds(estateId: string, candidates: string[]): Promise<Set<string>> {
  if (!candidates.length) return new Set();
  const [users,memberships] = await Promise.all([
    supabaseAdmin.from("users").select("id,role").eq("estate_id",estateId).in("id",candidates),
    supabaseAdmin.from("estate_memberships").select("user_id,role").eq("estate_id",estateId).eq("status","active").in("user_id",candidates),
  ]);
  if(users.error || memberships.error) throw users.error || memberships.error;
  const allowed = (role:unknown) => ["estate_admin","facility_manager"].includes(canonicalRole(String(role||"")));
  const active = new Set((memberships.data||[]).filter(row=>allowed(row.role)).map(row=>String(row.user_id)));
  return new Set((users.data||[]).filter(row=>allowed(row.role)&&active.has(String(row.id))).map(row=>String(row.id)));
}
async function sharedFacilityThreadAllowed(estateId:string, thread:any, actorId:string, asFacility:boolean) {
  const homeId=clean(thread.home_id);
  const a=clean(thread.user_a_id),b=clean(thread.user_b_id);
  if(!homeId||thread.kind!=="direct"||!a||!b||a===b||![a,b].includes(actorId))return false;
  const peerId=a===actorId?b:a;
  const facilityId=asFacility?actorId:peerId;
  const residentId=asFacility?peerId:actorId;
  const [contacts,homeUsers,home,members]=await Promise.all([
    facilityContactIds(estateId,[facilityId]),userIdsForHome(homeId),
    supabaseAdmin.from("homes").select("id").eq("id",homeId).eq("estate_id",estateId).maybeSingle(),
    supabaseAdmin.from("dm_thread_members").select("user_id").eq("thread_id",thread.id).eq("estate_id",estateId).eq("home_id",homeId).eq("is_active",true),
  ]);
  if(home.error||members.error)throw home.error||members.error;
  const ids=new Set((members.data||[]).map(row=>String(row.user_id)));
  return Boolean(home.data?.id && contacts.has(facilityId)&&homeUsers.has(residentId)&&!homeUsers.has(facilityId)&&ids.size===2&&ids.has(a)&&ids.has(b));
}
async function assertThreadInActiveScope(req: Request, user: any, thread: any, allowMaintenanceRead = false): Promise<MaintenanceInboxContext | void> {
  const { estateId, homeId } = requestScope(req, user);
  if (isSecurityDeskThread(thread)) {
    if (!await securityDeskThreadAuthority(thread,String(user.id),estateId,homeId||null,req.oisContext?.surface))
      throw Object.assign(new Error("Security conversation unavailable"),{statusCode:403});
    return;
  }
  if (req.res?.locals?.securityMessagesOnly===true)
    throw Object.assign(new Error("Security conversation unavailable"),{statusCode:403});
  if (thread?.kind === "maintenance") {
    const context = allowMaintenanceRead && estateId && await readMaintenanceInboxContext({
      thread, actorId:String(user.id), estateId, activeHomeId:homeId || null, surface:req.oisContext?.surface,
    });
    if (!context) throw Object.assign(new Error("Job conversation is not available here"), { statusCode:403 });
    return context;
  }
  if (!estateId || String(thread?.estate_id || "") !== estateId) {
    const err = Object.assign(new Error("Thread is outside the selected estate"), { statusCode: 403 });
    throw err;
  }
  const threadHomeId = clean(thread?.home_id);
  const facilitySurface = req.oisContext?.surface === "facility";
  const shared = facilitySurface && threadHomeId && (!homeId || threadHomeId===homeId)
    ? await sharedFacilityThreadAllowed(estateId,thread,String(user.id),true) : false;
  if (threadHomeId !== homeId && !shared) {
    throw Object.assign(new Error("Thread is outside the selected home"), { statusCode: 403 });
  }
  if (homeId && !shared) await assertActiveHomeMembership(String(user.id), estateId, homeId);
  if (homeId && !shared && thread.kind==="direct") {
    const peerId=clean(thread.user_a_id)===String(user.id)?clean(thread.user_b_id):clean(thread.user_a_id);
    const homeUsers=await userIdsForHome(homeId);
    if(!homeUsers.has(peerId)&&!await sharedFacilityThreadAllowed(estateId,thread,String(user.id),false))
      throw Object.assign(new Error("Conversation participant is no longer authorized"),{statusCode:403});
  }
  const member = await getMember(String(thread.id), String(user.id));
  if (member.error) throw member.error;
  if (!member.data?.id || clean(member.data.estate_id) !== estateId || clean(member.data.home_id) !== threadHomeId) {
    throw Object.assign(new Error("Not an active member of this conversation scope"), { statusCode: 403 });
  }
}

async function ensureMessageTables(res: Response) {
  const { error } = await supabaseAdmin.from("dm_threads").select("id").limit(1);
  if (!error) return true;
  if (isMissingTable(error, "dm_threads")) {
    res.status(503).json({
      error: "Messaging tables are not ready. Run latest DB migration.",
      code: "MESSAGING_TABLES_MISSING",
    });
    return false;
  }
  res.status(500).json({ error: error.message });
  return false;
}

async function touchPresence(user: any, req?: Request) {
  if (!user?.id) return;
  const scope = req ? requestScope(req, user) : { estateId: clean(user.estate_id), homeId: clean(user.home_id) };

  const payload = {
    user_id: String(user.id),
    estate_id: scope.estateId || null,
    home_id: scope.homeId || null,
    last_seen_at: new Date().toISOString(),
    is_online: true,
    updated_at: new Date().toISOString(),
  };

  let error: any = null;
  if (scope.homeId) {
    ({ error } = await supabaseAdmin
      .from("user_presence")
      .upsert(payload as any, { onConflict: scope.homeId ? "user_id,home_id" : "user_id" }));
  } else {
    const existing = await supabaseAdmin
      .from("user_presence")
      .select("id")
      .eq("user_id", String(user.id))
      .is("home_id", null)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existing.error && !isMissingTable(existing.error, "user_presence")) {
      error = existing.error;
    } else if (existing.data?.id) {
      const updateResult = await supabaseAdmin
        .from("user_presence")
        .update(payload as any)
        .eq("id", String((existing.data as any).id));
      error = updateResult.error;
    } else {
      ({ error } = await supabaseAdmin.from("user_presence").insert(payload as any));
    }
  }

  if (error && !isMissingTable(error, "user_presence")) {
    if (!/duplicate key/i.test(String(error.message || ""))) console.warn("touchPresence failed:", error.message);
  }
}

async function getPresenceMap(userIds: string[], homeId?: string | null) {
  const cleanIds = Array.from(new Set(userIds.map((x) => clean(x)).filter(Boolean)));
  if (!cleanIds.length) return {} as Record<string, { last_seen_at: string | null; is_online: boolean }>;

  let query = supabaseAdmin
    .from("user_presence")
    .select("user_id,last_seen_at,is_online")
    .in("user_id", cleanIds);
  const scopedHomeId = clean(homeId);
  query = scopedHomeId ? query.eq("home_id", scopedHomeId) : query.is("home_id", null);
  const { data, error } = await query;

  if (error) {
    if (!isMissingTable(error, "user_presence")) {
      console.warn("getPresenceMap failed:", error.message);
    }
    return {} as Record<string, { last_seen_at: string | null; is_online: boolean }>;
  }

  const now = Date.now();
  return Object.fromEntries(
    (data || []).map((row: any) => {
      const lastSeen = row?.last_seen_at ? String(row.last_seen_at) : null;
      const isFresh = lastSeen ? now - new Date(lastSeen).getTime() <= PRESENCE_ONLINE_WINDOW_MS : false;
      return [
        String(row.user_id),
        {
          last_seen_at: lastSeen,
          is_online: Boolean(row?.is_online) && isFresh,
        },
      ];
    })
  );
}

export async function listResidents(req: Request, res: Response) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });
  const { estateId, homeId } = requestScope(req, user);
  if (!estateId) return res.status(400).json({ error: "No estate linked" });
  try {
    if (homeId) await assertActiveHomeMembership(String(user.id), estateId, homeId);
  } catch (error: any) {
    return res.status(error?.statusCode || 500).json({ error: error?.message || "Unable to resolve message scope" });
  }
  await touchPresence(user, req);

  const q = clean(req.query.q || "").toLowerCase();

  const { data, error } = await supabaseAdmin
    .from("users")
    .select("id, username, full_name, email, role, home_id, avatar_url, profile_image_url")
    .eq("estate_id", estateId)
    .neq("id", user.id)
    .limit(200);

  if (error) return res.status(500).json({ error: error.message });

  let items = (data || []) as any[];
  if (homeId) {
    try {
      const scopedUsers = await userIdsForHome(homeId);
      const contacts = req.oisContext?.surface==="consumer" ? await facilityContactIds(estateId,items.map(u=>String(u.id))) : new Set<string>();
      items = items.filter((u) => scopedUsers.has(String(u.id)) || contacts.has(String(u.id)));
    } catch (e: any) {
      return res.status(500).json({ error: e?.message || "Failed to resolve home residents" });
    }
  }
  const presenceMap = await getPresenceMap(items.map((u) => String(u.id)), homeId);
  if (q) {
    items = items.filter((u) => {
      const src = `${u?.username || ""} ${u?.full_name || ""} ${u?.email || ""}`.toLowerCase();
      return src.includes(q);
    });
  }

  return res.json({
    residents: items.map((u) => ({
      id: String(u.id),
      username: u.username || null,
      full_name: u.full_name || null,
      avatar_url: u.avatar_url || u.profile_image_url || null,
      role: u.role || null,
      home_id: u.home_id || null,
      is_online: Boolean(presenceMap[String(u.id)]?.is_online),
      last_seen_at: presenceMap[String(u.id)]?.last_seen_at || null,
    })),
  });
}

export async function createOrGetDirectThread(req: Request, res: Response) {
  return openDirectThread(req,res);
}
export async function openSecurityDeskThread(req:Request,res:Response,deskId:string,ownerVisitorId?:string) {
  return openDirectThread(req,res,deskId,ownerVisitorId);
}
async function openDirectThread(req: Request, res: Response, verifiedDeskId?:string, ownerVisitorId?:string) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });
  const { estateId, homeId } = requestScope(req, user);
  if (!estateId) return res.status(400).json({ error: "No estate linked" });
  if (!(await ensureMessageTables(res))) return;
  try {
    if (homeId) await assertActiveHomeMembership(String(user.id), estateId, homeId);
  } catch (error: any) {
    return res.status(error?.statusCode || 500).json({ error: error?.message || "Unable to resolve message scope" });
  }
  await touchPresence(user, req);

  const peerUserId = verifiedDeskId || clean(req.body?.peer_user_id);
  if (!peerUserId) return res.status(400).json({ error: "peer_user_id is required" });
  if (peerUserId === user.id) return res.status(400).json({ error: "Cannot chat with yourself" });

  const { data: peer, error: peerErr } = await getUserById(peerUserId);
  if (peerErr) return res.status(500).json({ error: peerErr.message });
  if (!peer?.id) return res.status(404).json({ error: "Resident not found" });
  if (String(peer.estate_id) !== estateId) {
    return res.status(403).json({ error: "Resident is not in your estate" });
  }
  if (verifiedDeskId && (!homeId || req.oisContext?.surface!=="consumer" || !(ownerVisitorId?await activeEstateOwner(estateId,verifiedDeskId):await activeSecurityDesk(estateId,verifiedDeskId))))return res.status(403).json({error:"Security desk unavailable"});
  if (homeId) {
    const scopedUsers = await userIdsForHome(homeId);
    if(verifiedDeskId && scopedUsers.has(peerUserId))return res.status(403).json({error:"Security desk must be separate from household"});
    if (!scopedUsers.has(peerUserId)) {
      try {
        const contacts=req.oisContext?.surface==="consumer"?await facilityContactIds(estateId,[peerUserId]):new Set<string>();
        if(!contacts.has(peerUserId)&&!(verifiedDeskId&&await activeSecurityDesk(estateId,verifiedDeskId)))return res.status(403).json({error:"Recipient is not authorized for this home"});
      }catch{return res.status(503).json({error:"Facility contact authorization unavailable"});}
    }
  }

  const { userA, userB } = normalizePair(String(user.id), String(peerUserId));

  let existingQuery = supabaseAdmin
    .from("dm_threads")
    .select("*")
    .eq("estate_id", estateId)
    .eq("kind", "direct")
    .eq("user_a_id", userA)
    .eq("user_b_id", userB);
  existingQuery = homeId ? existingQuery.eq("home_id", homeId) : existingQuery.is("home_id", null);
  const existing = await existingQuery.maybeSingle();

  if (existing.error && !isMissingTable(existing.error, "dm_threads")) {
    return res.status(500).json({ error: existing.error.message });
  }
  if (existing.data?.id) {
    if(Boolean(verifiedDeskId&&!ownerVisitorId)!==isSecurityDeskThread(existing.data))return res.status(409).json({error:"An existing conversation has a different purpose"});
    try { await assertThreadInActiveScope(req,user,existing.data); }
    catch(error:any){return res.status(error?.statusCode||503).json({error:"Existing conversation is not authorized"});}
    return res.json({ ok: true, thread: existing.data,...(ownerVisitorId?{security_context:{kind:"visitor_security",visitor_id:ownerVisitorId,recipient_id:peerUserId}}:{}) });
  }

  const inserted = await supabaseAdmin
    .from("dm_threads")
    .insert({
      estate_id: estateId,
      home_id: homeId || null,
      scope: homeId ? "home" : "global",
      kind: "direct",
      ...(verifiedDeskId&&!ownerVisitorId?{title:SECURITY_DESK_TITLE}:{}),
      user_a_id: userA,
      user_b_id: userB,
      created_by: user.id,
      last_message_at: null,
    } as any)
    .select("*")
    .single();

  if (inserted.error) return res.status(500).json({ error: inserted.error.message });

  const thread = inserted.data as any;

  const membersUpsert = await supabaseAdmin.from("dm_thread_members").upsert(
    [
      { thread_id: thread.id, estate_id: estateId, home_id: homeId || null, user_id: user.id, role: "member", is_active: true },
      { thread_id: thread.id, estate_id: estateId, home_id: homeId || null, user_id: peerUserId, role: "member", is_active: true },
    ] as any,
    { onConflict: "thread_id,user_id" }
  );
  if (membersUpsert.error) return res.status(500).json({ error: membersUpsert.error.message });

  if(verifiedDeskId)try {await assertThreadInActiveScope(req,user,thread);}catch{return res.status(403).json({error:"Security desk authorization changed"});}
  return res.json({ ok: true, thread,...(ownerVisitorId?{security_context:{kind:"visitor_security",visitor_id:ownerVisitorId,recipient_id:peerUserId}}:{}) });
}

export async function listInbox(req: Request, res: Response) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });
  if (!(await ensureMessageTables(res))) return;
  const { estateId, homeId } = requestScope(req, user);
  if (!estateId) return res.status(403).json({ error: "Select an authorized estate first" });
  try {
    if (homeId) await assertActiveHomeMembership(String(user.id), estateId, homeId);
  } catch (error: any) {
    return res.status(error?.statusCode || 500).json({ error: error?.message || "Unable to resolve message scope" });
  }
  await touchPresence(user, req);

  let membershipQuery = supabaseAdmin
    .from("dm_thread_members")
    .select("thread_id,last_read_at,home_id")
    .eq("user_id", user.id)
    .eq("estate_id", estateId)
    .eq("is_active", true)
    .order("joined_at", { ascending: false })
    .limit(200);
  const facilityInbox=req.oisContext?.surface==="facility"&&!homeId;
  if(!facilityInbox) membershipQuery = homeId ? membershipQuery.eq("home_id", homeId) : membershipQuery.is("home_id", null);
  const { data: memberships, error: memErr } = await membershipQuery;

  if (memErr) return res.status(500).json({ error: memErr.message });
  const threadIds = (memberships || []).map((m: any) => String(m.thread_id));
  if (!threadIds.length) return res.json({ threads: [] });

  let threadQuery = supabaseAdmin
    .from("dm_threads")
    .select("*")
    .in("id", threadIds)
    .eq("estate_id", estateId)
    .eq("is_archived", false)
    .order("last_message_at", { ascending: false, nullsFirst: false });
  if(!facilityInbox) threadQuery = homeId ? threadQuery.eq("home_id", homeId) : threadQuery.is("home_id", null);
  if(res.locals?.maintenanceMessagesOnly===true)threadQuery=threadQuery.eq("kind","maintenance");
  if(res.locals?.securityMessagesOnly===true)threadQuery=threadQuery.eq("kind","direct").eq("title",SECURITY_DESK_TITLE);
  const { data: candidates, error: tErr } = await threadQuery;

  if (tErr) return res.status(500).json({ error: tErr.message });
  const threads:any[]=[];
  const jobContextByThread = new Map<string, MaintenanceInboxContext>();
  try {
    for(const thread of candidates||[]){
      try{const context=await assertThreadInActiveScope(req,user,thread,true);if(context)jobContextByThread.set(String(thread.id),context);threads.push(thread);}
      catch(error:any){if(error?.statusCode!==403)throw error;}
    }
  }catch{return res.status(503).json({error:"Conversation authorization unavailable"});}
  const scopedThreadIds = (threads || []).map((thread: any) => String(thread.id));
  if (!scopedThreadIds.length) return res.json({ threads: [] });

  const { data: latestMsgs, error: msgErr } = await supabaseAdmin
    .from("dm_messages")
    .select("id,thread_id,home_id,body,sender_id,created_at,is_hidden")
    .in("thread_id", scopedThreadIds)
    .eq("estate_id", estateId)
    .eq("is_hidden", false)
    .order("created_at", { ascending: false })
    .limit(1000);
  if (msgErr) return res.status(500).json({ error: msgErr.message });

  const homeByJobThread = new Map(threads.filter(t=>jobContextByThread.has(String(t.id))||isSecurityDeskThread(t)).map(t=>[String(t.id),String(t.home_id)]));
  const latestByThread: Record<string, any> = {};
  for (const m of latestMsgs || []) {
    const key = String((m as any).thread_id);
    if (homeByJobThread.has(key) && homeByJobThread.get(key) !== String(m.home_id)) continue;
    if (!latestByThread[key]) latestByThread[key] = m;
  }

  const peerIds = new Set<string>();
  for (const t of threads || []) {
    const a = clean((t as any).user_a_id);
    const b = clean((t as any).user_b_id);
    if (a && a !== user.id) peerIds.add(a);
    if (b && b !== user.id) peerIds.add(b);
  }

  let usersById: Record<string, any> = {};
  if (peerIds.size) {
    const { data: peers, error: pErr } = await supabaseAdmin
      .from("users")
      .select("id,username,full_name,role,home_id,avatar_url,profile_image_url")
      .in("id", Array.from(peerIds)).eq("estate_id", estateId);
    if (pErr) return res.status(500).json({ error: pErr.message });
    usersById = Object.fromEntries((peers || []).map((u: any) => [String(u.id), u]));
  }
  const presenceMap = await getPresenceMap(Array.from(peerIds));

  const memberByThread = Object.fromEntries(
    (memberships || []).map((m: any) => [String(m.thread_id), m])
  );
  // Resolve the owner once, not once per conversation. Only the owner's exact
  // authorized direct threads can acquire the additional visitor Security tag.
  const mayHaveOwnerThread=threads.some(t=>t.kind==="direct"&&t.home_id&&!isSecurityDeskThread(t)&&(canonicalRole(String(user.role||""))==="estate_admin"||[t.user_a_id,t.user_b_id].some(id=>canonicalRole(String(usersById[String(id)]?.role||""))==="estate_admin")));
  const primaryOwner=mayHaveOwnerThread?await estateOwnerContact(estateId).catch(()=>null):null;


  // Both exact pilot participants may discover this shared thread only in
  // the appropriate surface and verified home/estate context.
  const pair = facilityInbox || (req.oisContext?.surface === "consumer" && homeId) ? getPilotPair(process.env) : null;
  const deadline = pair ? getPilotDeadline(process.env) : null;
  const canOfferPilotCall = Boolean(pair && deadline && (facilityInbox ? pair.facilityActorId === String(user.id) : pair.residentActorId === String(user.id) && pair.homeId === homeId)
    && pair.estateId === estateId && threads.some(thread => matchingPilotThread(thread, pair))
    && await qualifiesInternalCallPair(pair).catch(() => false));

  const pilotTargets = new Set<string>();
  if (canOfferPilotCall && pair) {
    for (const thread of threads) {
      if (matchingPilotThread(thread, pair) && await verifyInternalCallThread(pair, String(thread.id)).catch(() => false)) pilotTargets.add(String(thread.id));
    }
  }
  // Querying the inbox doesn't explore peers' availability. Only the open
  // canonical DM requested with the active context may carry a call option.
  const standardVoiceEnabled = integratedThreadVoiceEnabled(process.env);
  const requestedVoiceThread = standardVoiceEnabled && typeof req.query.voice_thread_id === "string"
    ? clean(req.query.voice_thread_id) : null;
  const threadsOut = await Promise.all(
    (threads || []).map(async (t: any) => {
      const threadId = String(t.id);
      const m = memberByThread[threadId];
      const lastReadAt = exactMessageTimestamp(m?.last_read_at);
      if (m?.last_read_at != null && !lastReadAt) throw new Error("Unread cursor unavailable");
      const peerId = String(t.user_a_id) === String(user.id) ? String(t.user_b_id) : String(t.user_a_id);
      const peer = usersById[peerId] || null;
      const latest = latestByThread[threadId] || null;

      let unread_count = 0;
      let q = supabaseAdmin
        .from("dm_messages")
        .select("id", { count: "exact", head: true })
        .eq("thread_id", threadId)
        .eq("estate_id", estateId)
        .eq("is_hidden", false)
        .neq("sender_id", user.id);
      if (jobContextByThread.has(threadId)||isSecurityDeskThread(t)) q = q.eq("home_id",t.home_id);
      if (lastReadAt) q = q.gt("created_at", lastReadAt);
      const { count, error: countError } = await q;
      if (countError) throw countError;
      unread_count = Number(count || 0);
      // Standard server-authored history rows deliberately have sender_id
      // null. Count the exact opposite caller's timed-out call as a separate
      // read-cursor item, not a duplicate of unread text or notification count.
      const jobContext = jobContextByThread.get(threadId);
      const exactDirectPeer = (t.kind === "direct" || (t.kind === "maintenance" && jobContext)) && t.home_id &&
        ((String(t.user_a_id) === String(user.id) && String(t.user_b_id) === peerId) ||
         (String(t.user_b_id) === String(user.id) && String(t.user_a_id) === peerId)) &&
        peerId && peerId !== String(user.id);
      let missedCallUnreadCount: number | undefined;
      if (standardVoiceEnabled && exactDirectPeer) {
        let missed = supabaseAdmin.from("dm_messages").select("id", { count: "exact", head: true })
          .eq("thread_id", threadId).eq("estate_id", estateId).eq("home_id", t.home_id)
          .eq("is_hidden", false).is("sender_id", null).eq("message_type", "system_call")
          .eq("metadata->call->>kind", "voice").eq("metadata->call->>mode", "standard")
          .eq("metadata->call->>outcome", "missed").eq("metadata->call->>callerId", peerId);
        if(jobContext){
          const binding=await supabaseAdmin.from("maintenance_communication_bindings")
            .select("assignment_id").eq("thread_id",threadId).eq("request_id",jobContext.request_id)
            .eq("estate_id",estateId).eq("home_id",t.home_id).maybeSingle();
          if(binding.error||!binding.data?.assignment_id)throw new Error("Job call history unavailable");
          missed=missed.eq("metadata->call->>maintenanceRequestId",jobContext.request_id)
            .eq("metadata->call->>assignmentId",binding.data.assignment_id);
        }
        if (lastReadAt) missed = missed.gt("created_at", lastReadAt);
        const { count: missedCount, error: missedError } = await missed;
        if (missedError) throw missedError;
        missedCallUnreadCount = Number(missedCount || 0);
      }

      const sharedOwnerSecurity= !isSecurityDeskThread(t)&&t.kind==="direct"&&t.home_id && primaryOwner&&[t.user_a_id,t.user_b_id].includes(primaryOwner.id)
        ? await supabaseAdmin.from("dm_messages").select("id").eq("thread_id",threadId).eq("estate_id",estateId).eq("home_id",t.home_id).eq("is_hidden",false).eq("metadata->>oyi_security_route",OWNER_SECURITY_ROUTE).limit(1) : null;
      if(sharedOwnerSecurity?.error)throw sharedOwnerSecurity.error;
      const ownerSecurityCategory=Boolean(sharedOwnerSecurity?.data?.length);
      const standardCapability = requestedVoiceThread === threadId
        ? await standardThreadVoiceInboxCapability({ actorId:String(user.id), estateId, homeId:homeId || null, surface:req.oisContext?.surface, thread:t }).catch(() => null)
        : null;
      return {
        id: threadId,
        kind: t.kind,
        ...(jobContextByThread.has(threadId) ? {context:jobContextByThread.get(threadId)} : isSecurityDeskThread(t)?{category:"security",context:{kind:"security",label:"Security desk"}}:ownerSecurityCategory?{category:"security",shared_facility_thread:true}:{}),
        estate_id: clean(t.estate_id),
        home_id: clean(t.home_id) || null,
        ...(canOfferPilotCall && pair && deadline && Date.now() < deadline && pilotTargets.has(threadId) ? {
          call_target: { threadId, homeId: pair.homeId, residentId: pair.residentActorId, facilityActorId: pair.facilityActorId },
        } : {}),
        ...(standardCapability ? { call_capability: standardCapability } : {}),
        peer: peer
          ? {
              id: String(peer.id),
              username: peer.username || null,
              full_name: peer.full_name || null,
              avatar_url: peer.avatar_url || peer.profile_image_url || null,
              role: peer.role || null,
              home_id: peer.home_id || null,
              is_online: Boolean(presenceMap[peerId]?.is_online),
              last_seen_at: presenceMap[peerId]?.last_seen_at || null,
            }
          : null,
        last_message: latest
          ? {
              id: latest.id,
              body: latest.body,
              sender_id: latest.sender_id,
              created_at: latest.created_at,
            }
          : null,
        unread_count,
        ...(missedCallUnreadCount !== undefined ? { unread_missed_call_count: missedCallUnreadCount } : {}),
        last_message_at: t.last_message_at || null,
      };
    })
  ).catch(() => null);
  if (!threadsOut) return res.status(503).json({ error: "Unread conversation counts unavailable" });

  return res.json({ threads: threadsOut });
}

export async function listThreadMessages(req: Request, res: Response) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });
  if (!(await ensureMessageTables(res))) return;
  await touchPresence(user, req);

  const threadId = clean(req.params.threadId);
  if (!threadId) return res.status(400).json({ error: "threadId is required" });

  const { data: member, error: mErr } = await getMember(threadId, user.id);
  if (mErr) return res.status(500).json({ error: mErr.message });
  if (!member?.id) return res.status(403).json({ error: "Not a member of this thread" });
  const { data: thread, error: threadErr } = await getThreadById(threadId);
  if (threadErr) return res.status(500).json({ error: threadErr.message });
  if (!thread?.id) return res.status(404).json({ error: "Thread not found" });
  if(res.locals?.maintenanceMessagesOnly===true&&thread.kind!=="maintenance")return res.status(404).json({error:"Thread not found"});
  try {
    await assertThreadInActiveScope(req, user, thread, true);
  } catch (error: any) {
    return res.status(error?.statusCode || 500).json({ error: error?.message || "Thread is outside the selected context" });
  }

  const limit = Math.max(1, Math.min(100, Number.parseInt(clean(req.query.limit), 10) || 50));
  const before = clean(req.query.before || "");

  let q = supabaseAdmin
    .from("dm_messages")
    .select("*")
    .eq("thread_id", threadId)
    .eq("is_hidden", false)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (thread.kind === "maintenance"||isSecurityDeskThread(thread)) q = q.eq("estate_id",thread.estate_id).eq("home_id",thread.home_id);
  if (before) q = q.lt("created_at", before);

  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });

  const { data: members, error: membersErr } = await supabaseAdmin
    .from("dm_thread_members")
    .select("user_id,last_read_at")
    .eq("thread_id", threadId)
    .eq("is_active", true);

  if (membersErr) return res.status(500).json({ error: membersErr.message });

  const peerMember = (members || []).find((item: any) => String(item.user_id) !== String(user.id));
  const rows = (data || []).slice().reverse();
  return res.json({
    messages: rows,
    peer_last_read_at: peerMember?.last_read_at || null,
  });
}

export async function persistAndDeliverDirectMessage(input: {user:any;thread:any;threadId:string;body:string;caption:string;messageType:string;metadata:Record<string,unknown>;messageId?:string}) {
  const {user,thread,threadId,body,caption,messageType,metadata,messageId}=input;
  const { data: msg, error } = await supabaseAdmin
    .from("dm_messages")
    .insert({
      ...(messageId ? {id:messageId} : {}),
      thread_id: threadId,
      estate_id: thread.estate_id,
      home_id: thread.home_id || null,
      sender_id: user.id,
      body: body || caption || null,
      message_type: ["image", "video", "file"].includes(messageType) ? messageType : "text",
      metadata,
    } as any)
    .select("*")
    .single();

  if (error) throw error;

  await supabaseAdmin
    .from("dm_threads")
    .update({
      last_message_at: msg.created_at,
      updated_at: new Date().toISOString(),
    } as any)
    .eq("id", threadId);

  await supabaseAdmin
    .from("dm_thread_members")
    .update({ last_read_at: msg.created_at } as any)
    .eq("thread_id", threadId)
    .eq("user_id", user.id);

  const { data: recipients } = await supabaseAdmin
    .from("dm_thread_members")
    .select("user_id")
    .eq("thread_id", threadId)
    .eq("is_active", true)
    .neq("user_id", user.id);

  const senderName = clean(user.username || "");
  const title = senderName ? `New message from ${senderName}` : "New message";
  const io = getIO();
  if(thread.kind!=="maintenance"&&!isSecurityDeskThread(thread)&&metadata.oyi_security_route!==OWNER_SECURITY_ROUTE)io?.to(`thread:${threadId}`).emit("dm:new", msg);
  io?.to(`user:${user.id}`).emit("dm:new", msg);
  for (const r of recipients || []) {
    const uid = String((r as any).user_id || "");
    if (!uid || ((thread.kind==="maintenance"||isSecurityDeskThread(thread)||metadata.oyi_security_route===OWNER_SECURITY_ROUTE) && ![thread.user_a_id,thread.user_b_id].includes(uid))) continue;
    io?.to(`user:${uid}`).emit("dm:new", msg);
    await NotificationService.sendToUser(uid, {
      title,
      message: `${senderName || "Resident"} sent a message`,
      type: "message",
      payload: {
        threadId,
        thread_id: threadId,
        messageId: msg.id,
        message_id: msg.id,
        kind: "chat.dm",
        ...(isSecurityDeskThread(thread)||metadata.oyi_security_route===OWNER_SECURITY_ROUTE?{category:"security"}:{}),
        estate_id: thread.estate_id || null,
        home_id: thread.home_id || null,
      },
      routing: {
        source_type: "message",
        source_id: String(threadId),
        destination: "page",
        target: { target_type: "message", target_id: String(threadId), open_as: "page", action: "inspect" },
        actionability: "informational",
        attention_eligible: false,
        queue_eligible: false,
        acknowledgement_required: false,
      },
      entityId: String(msg.id),
    });
  }

  return msg;
}

export async function executeGovernedDirectMessage(input:{actorId:string;estateId:string;homeId:string;threadId:string;peerId:string;body:string;messageId:string}) {
  const {actorId,estateId,homeId,threadId,peerId,body,messageId}=input;
  if(!body.trim()||body.length>2000||actorId===peerId)throw Object.assign(new Error("Invalid message"),{statusCode:400});
  await assertActiveHomeMembership(actorId,estateId,homeId);
  const [thread,member,peerMember,user]=await Promise.all([getThreadById(threadId),getMember(threadId,actorId),getMember(threadId,peerId),getUserById(actorId)]);
  if(thread.error||member.error||peerMember.error||user.error)throw new Error("Message authority unavailable");
  const t=thread.data,m=member.data,p=peerMember.data;
  if(!t||t.estate_id!==estateId||t.home_id!==homeId||t.kind!=="direct"||t.is_archived||![t.user_a_id,t.user_b_id].includes(actorId)||![t.user_a_id,t.user_b_id].includes(peerId)||!m?.id||!p?.id||m.estate_id!==estateId||m.home_id!==homeId||p.estate_id!==estateId||p.home_id!==homeId||!user.data|| (m.muted_until&&Date.parse(m.muted_until)>Date.now()))throw Object.assign(new Error("Conversation no longer authorized"),{statusCode:403});
  const homeUsers=await userIdsForHome(homeId);
  if(!homeUsers.has(peerId)&&!await sharedFacilityThreadAllowed(estateId,t,actorId,false))
    throw Object.assign(new Error("Recipient no longer authorized"),{statusCode:403});
  const existing=await supabaseAdmin.from("dm_messages").select("id,thread_id,sender_id,body,estate_id,home_id,is_hidden").eq("id",messageId).maybeSingle();
  if(existing.error)throw existing.error;
  if(existing.data){
    if(existing.data.thread_id!==threadId||existing.data.sender_id!==actorId||existing.data.body!==body||existing.data.estate_id!==estateId||existing.data.home_id!==homeId||existing.data.is_hidden)throw Object.assign(new Error("Message identity mismatch"),{statusCode:409});
    return existing.data;
  }
  return persistAndDeliverDirectMessage({user:user.data,thread:t,threadId,body,caption:body,messageType:"text",metadata:{},messageId});
}

export async function sendMessage(req: Request, res: Response) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });
  if (!(await ensureMessageTables(res))) return;
  await touchPresence(user, req);

  const threadId = clean(req.params.threadId);
  const body = clean(req.body?.body);
  const messageType = clean(req.body?.message_type || "text").toLowerCase();
  let metadata = typeof req.body?.metadata === "object" && req.body?.metadata && !Array.isArray(req.body.metadata) ? req.body.metadata : {};
  if(Object.prototype.hasOwnProperty.call(metadata,"oyi_security_route")||Object.prototype.hasOwnProperty.call(metadata,"oyi_security_visitor_id"))return res.status(400).json({error:"Security message metadata is server managed"});
  if (!threadId) return res.status(400).json({ error: "threadId is required" });
  const mediaUrl = clean(metadata?.media_url);
  const caption = clean(metadata?.caption || body);
  if (!body && !mediaUrl) return res.status(400).json({ error: "Message body or media is required" });
  if (body.length > 2000) return res.status(400).json({ error: "Message too long (max 2000 chars)" });

  const { data: thread, error: tErr } = await getThreadById(threadId);
  if (tErr) return res.status(500).json({ error: tErr.message });
  if (!thread?.id) return res.status(404).json({ error: "Thread not found" });
  if(res.locals?.maintenanceMessagesOnly===true&&thread.kind!=="maintenance")return res.status(404).json({error:"Thread not found"});
  try {
    if(thread.kind==="maintenance"){
      if(req.body?.visitor_security_id!==undefined)return res.status(400).json({error:"Security routing is not available in a maintenance conversation"});
      const context=await assertThreadInActiveScope(req,user,thread,true);
      if(context?.contact_state!=="active")return res.status(409).json({error:"This job conversation is now read-only"});
      if(messageType!=="text"||!body||Object.keys(metadata).length)
        return res.status(400).json({error:"Job conversations currently support text only"});
    }else {
      await assertThreadInActiveScope(req, user, thread);
      if(isSecurityDeskThread(thread)&&(messageType!=="text"||!body||Object.keys(metadata).length))
        return res.status(400).json({error:"Security conversations currently support text only"});
      if(req.body?.visitor_security_id!==undefined){
        if(messageType!=="text"||!body||Object.keys(metadata).length||typeof req.body.visitor_security_id!=="string")return res.status(400).json({error:"Visitor Security communication supports text only"});
        const scope=requestScope(req,user);
        const origin=await verifiedOwnerSecurityOrigin({thread,actor:user,visitorId:req.body.visitor_security_id,estate:scope.estateId,home:scope.homeId,surface:req.oisContext?.surface});
        if(!origin)return res.status(403).json({error:"Visitor Security origin unavailable"});
        metadata=origin;
      }
    }
  } catch (error: any) {
    return res.status(error?.statusCode || 403).json({ error: error?.message || "Unauthorized" });
  }

  const { data: member, error: mErr } = await getMember(threadId, user.id);
  if (mErr) return res.status(500).json({ error: mErr.message });
  if (!member?.id) return res.status(403).json({ error: "Not a member of this thread" });

  if (member.muted_until && new Date(String(member.muted_until)).getTime() > Date.now()) {
    return res.status(403).json({ error: "You are muted in this thread" });
  }

  try {
    const msg=await persistAndDeliverDirectMessage({user,thread,threadId,body,caption,messageType,metadata});
    return res.json({ok:true,message:msg});
  }catch(error:any){if(thread.kind==="maintenance")return res.status(error?.code==="42501"?409:503).json({error:error?.code==="42501"?"Job assignment changed":"Could not send job message"});return res.status(500).json({error:error?.message||"Message send failed"});}
}

export async function uploadMessageMedia(req: Request, res: Response) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });

  const { base64, mime, filename, mediaType } = req.body || {};
  if (!base64 || !mime) return res.status(400).json({ error: "base64 and mime are required" });

  let buffer: Buffer;
  try {
    const raw = String(base64);
    const cleaned = raw.includes(",") ? raw.split(",").pop() || "" : raw;
    buffer = Buffer.from(cleaned, "base64");
  } catch {
    return res.status(400).json({ error: "Invalid base64 payload" });
  }

  const ext = extFromMime(String(mime), mediaType === "video" ? "mp4" : "jpg");
  const key = `messages/${String(user.estate_id || "global")}/${String(user.id)}/${Date.now()}-${clean(filename || "media")}.${ext}`;

  try {
    const url = await uploadToS3(key, buffer, String(mime));
    return res.json({
      ok: true,
      url,
      mime: String(mime),
      mediaType: mediaType === "video" ? "video" : "image",
      key,
    });
  } catch (e: any) {
    return res.status(500).json({ error: e?.message || "Failed to upload media" });
  }
}

export async function markThreadRead(req: Request, res: Response) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });
  if (!(await ensureMessageTables(res))) return;
  await touchPresence(user, req);

  const threadId = clean(req.params.threadId);
  if (!threadId) return res.status(400).json({ error: "threadId is required" });
  const { data: thread, error: threadErr } = await getThreadById(threadId);
  if (threadErr) return res.status(500).json({ error: threadErr.message });
  if (!thread?.id) return res.status(404).json({ error: "Thread not found" });
  if(res.locals?.maintenanceMessagesOnly===true&&thread.kind!=="maintenance")return res.status(404).json({error:"Thread not found"});
  try {
    await assertThreadInActiveScope(req, user, thread, true);
  } catch (error: any) {
    return res.status(error?.statusCode || 403).json({ error: error?.message || "Thread is outside the selected context" });
  }

  const hasCursor = req.body?.through_message_id !== undefined;
  let cutoff = new Date().toISOString();
  if (hasCursor) {
    const id = clean(req.body.through_message_id);
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return res.status(400).json({ error: "Invalid message cursor" });
    let cursorQuery = supabaseAdmin.from("dm_messages").select("created_at").eq("id", id)
      .eq("thread_id", threadId).eq("estate_id", thread.estate_id).eq("is_hidden", false);
    cursorQuery = thread.home_id ? cursorQuery.eq("home_id", thread.home_id) : cursorQuery.is("home_id", null);
    const { data: cursor, error: cursorError } = await cursorQuery.maybeSingle();
    if (cursorError) return res.status(503).json({ error: "Read cursor unavailable" });
    if (!cursor?.created_at) return res.status(404).json({ error: "Message cursor unavailable" });
    const exact = exactMessageTimestamp(cursor.created_at);
    if (!exact) return res.status(503).json({ error: "Read cursor unavailable" });
    cutoff = exact;
  }
  let scope = supabaseAdmin.from("dm_thread_members")
    .update({ last_read_at: cutoff } as any)
    .eq("thread_id", threadId).eq("user_id", user.id).eq("estate_id", thread.estate_id).eq("is_active", true)
    .or(`last_read_at.is.null,last_read_at.lt.${cutoff}`);
  scope = thread.home_id ? scope.eq("home_id", thread.home_id) : scope.is("home_id", null);
  const { error } = await scope;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ ok: true });
}

// Messages workspace consolidation -- dm_threads.is_archived has existed
// since the original messaging migration but was never wired to a route.
// A member-only, self-service toggle -- not a moderation action -- so any
// active thread member may archive/unarchive their own view of it.
export async function setThreadArchived(req: Request, res: Response) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });
  if (!(await ensureMessageTables(res))) return;

  const threadId = clean(req.params.threadId);
  const archived = Boolean(req.body?.archived);
  if (!threadId) return res.status(400).json({ error: "threadId is required" });

  const { data: thread, error: threadErr } = await getThreadById(threadId);
  if (threadErr) return res.status(500).json({ error: threadErr.message });
  if (!thread?.id) return res.status(404).json({ error: "Thread not found" });
  try {
    await assertThreadInActiveScope(req, user, thread);
  } catch (error: any) {
    return res.status(error?.statusCode || 403).json({ error: error?.message || "Thread is outside the selected context" });
  }
  const { data: member, error: mErr } = await getMember(threadId, user.id);
  if (mErr) return res.status(500).json({ error: mErr.message });
  if (!member?.id) return res.status(403).json({ error: "Not a member of this thread" });

  const { data: updated, error } = await supabaseAdmin
    .from("dm_threads")
    .update({ is_archived: archived, updated_at: new Date().toISOString() } as any)
    .eq("id", threadId)
    .select("id,is_archived")
    .single();

  if (error) return res.status(500).json({ error: error.message });
  return res.json({ ok: true, thread: updated });
}

export async function pingPresence(req: Request, res: Response) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });

  await touchPresence(user, req);
  return res.json({ ok: true, last_seen_at: new Date().toISOString() });
}

export async function reportMessage(req: Request, res: Response) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });
  if (!(await ensureMessageTables(res))) return;

  const messageId = clean(req.params.messageId);
  const reason = clean(req.body?.reason);
  const details = clean(req.body?.details);

  if (!messageId) return res.status(400).json({ error: "messageId is required" });
  if (!reason) return res.status(400).json({ error: "reason is required" });

  const { data: msg, error: msgErr } = await supabaseAdmin
    .from("dm_messages")
    .select("id,thread_id,estate_id,sender_id")
    .eq("id", messageId)
    .maybeSingle();
  if (msgErr) return res.status(500).json({ error: msgErr.message });
  if (!msg?.id) return res.status(404).json({ error: "Message not found" });

  const { data: member, error: mErr } = await getMember(String(msg.thread_id), user.id);
  if (mErr) return res.status(500).json({ error: mErr.message });
  if (!member?.id) return res.status(403).json({ error: "Not a member of this thread" });
  const { data: thread, error: threadErr } = await getThreadById(String(msg.thread_id));
  if (threadErr) return res.status(500).json({ error: threadErr.message });
  if (!thread?.id) return res.status(404).json({ error: "Thread not found" });
  try {
    await assertThreadInActiveScope(req, user, thread);
  } catch (error: any) {
    return res.status(error?.statusCode || 403).json({ error: error?.message || "Thread is outside the selected context" });
  }

  const up = await supabaseAdmin
    .from("dm_reports")
    .upsert(
      {
        estate_id: msg.estate_id,
        home_id: thread.home_id || null,
        thread_id: msg.thread_id,
        message_id: msg.id,
        reported_by: user.id,
        reason,
        details: details || null,
        status: "open",
      } as any,
      { onConflict: "message_id,reported_by" }
    )
    .select("*")
    .single();
  if (up.error) return res.status(500).json({ error: up.error.message });

  const estateId = String(msg.estate_id || "");
  if (estateId) {
    for (const role of ["manager", "estate_admin", "owner", "security"]) {
      await NotificationService.sendToRole(estateId, role, {
        title: "Chat report submitted",
        message: "A resident reported a chat message for moderation.",
        type: "system",
        payload: { reportId: up.data?.id, messageId: msg.id, threadId: msg.thread_id, kind: "chat.report" },
        entityId: String(up.data?.id || ""),
      });
    }
  }

  return res.json({ ok: true, report: up.data });
}

export async function listModerationReports(req: Request, res: Response) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });
  if (!MOD_ROLES.has(String(user.role || ""))) return res.status(403).json({ error: "Insufficient permissions" });
  if (!(await ensureMessageTables(res))) return;

  const status = clean(req.query.status || "open");
  const limit = Math.max(1, Math.min(200, Number.parseInt(clean(req.query.limit), 10) || 50));

  let q = supabaseAdmin
    .from("dm_reports")
    .select("*")
    .eq("estate_id", user.estate_id)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (status && status !== "all") q = q.eq("status", status);

  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ reports: data || [] });
}

export async function resolveModerationReport(req: Request, res: Response) {
  const user = req.user as any;
  if (!user?.id) return res.status(401).json({ error: "Not authenticated" });
  if (!MOD_ROLES.has(String(user.role || ""))) return res.status(403).json({ error: "Insufficient permissions" });
  if (!(await ensureMessageTables(res))) return;

  const reportId = clean(req.params.reportId);
  const action = clean(req.body?.action || "resolve");
  const note = clean(req.body?.note);
  const muteHours = Math.max(1, Math.min(24 * 30, Number.parseInt(clean(req.body?.mute_hours), 10) || 24));

  if (!reportId) return res.status(400).json({ error: "reportId is required" });

  const { data: report, error: rErr } = await supabaseAdmin
    .from("dm_reports")
    .select("*")
    .eq("id", reportId)
    .maybeSingle();
  if (rErr) return res.status(500).json({ error: rErr.message });
  if (!report?.id) return res.status(404).json({ error: "Report not found" });
  if (String(report.estate_id) !== String(user.estate_id)) return res.status(403).json({ error: "Unauthorized" });

  const { data: msg, error: mErr } = await supabaseAdmin
    .from("dm_messages")
    .select("id,thread_id,sender_id,is_hidden")
    .eq("id", report.message_id)
    .maybeSingle();
  if (mErr) return res.status(500).json({ error: mErr.message });

  const nowIso = new Date().toISOString();
  const metadata: Record<string, any> = {};

  if (action === "hide_message" && msg?.id) {
    await supabaseAdmin
      .from("dm_messages")
      .update({ is_hidden: true, hidden_reason: note || "policy_violation", updated_at: nowIso } as any)
      .eq("id", msg.id);
    metadata.hidden = true;
  }

  if (action === "mute_sender" && msg?.sender_id && msg?.thread_id) {
    const until = new Date(Date.now() + muteHours * 60 * 60 * 1000).toISOString();
    await supabaseAdmin
      .from("dm_thread_members")
      .update({ muted_until: until } as any)
      .eq("thread_id", msg.thread_id)
      .eq("user_id", msg.sender_id);
    metadata.muted_until = until;
    metadata.mute_hours = muteHours;
  }

  const resolvedStatus = action === "dismiss" ? "dismissed" : "resolved";
  const { data: updated, error: upErr } = await supabaseAdmin
    .from("dm_reports")
    .update({
      status: resolvedStatus,
      resolution_action: action,
      resolved_by: user.id,
      resolved_note: note || null,
      resolved_at: nowIso,
      updated_at: nowIso,
    } as any)
    .eq("id", reportId)
    .select("*")
    .single();
  if (upErr) return res.status(500).json({ error: upErr.message });

  await supabaseAdmin.from("dm_moderation_logs").insert({
    estate_id: report.estate_id,
    thread_id: report.thread_id,
    message_id: report.message_id,
    actor_id: user.id,
    target_user_id: msg?.sender_id || null,
    action,
    note: note || null,
    metadata,
  } as any);

  if (msg?.sender_id) {
    await NotificationService.sendToUser(String(msg.sender_id), {
      title: "Chat moderation update",
      message:
        action === "dismiss"
          ? "A reported message was reviewed."
          : action === "hide_message"
          ? "One of your messages was hidden by moderation."
          : action === "mute_sender"
          ? "You were muted in a chat thread by moderation."
          : "A moderation action was applied.",
      type: "system",
      payload: {
        threadId: report.thread_id,
        thread_id: report.thread_id,
        messageId: report.message_id,
        message_id: report.message_id,
        reportId: report.id,
        action,
        estate_id: report.estate_id || null,
        home_id: report.home_id || null,
      },
      routing: {
        source_type: "message",
        source_id: String(report.thread_id || report.id),
        destination: "page",
        target: { target_type: "message", target_id: String(report.thread_id || ""), open_as: "page", action: "inspect" },
        actionability: "informational",
        attention_eligible: false,
        queue_eligible: false,
        acknowledgement_required: false,
      },
      entityId: String(report.id),
    });
  }

  return res.json({ ok: true, report: updated });
}
