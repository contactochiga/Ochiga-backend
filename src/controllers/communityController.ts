import { isOfficialCommunityPublication, loadCommunityEstateRoles } from "../services/communityPublicationAuthority";
// src/controllers/communityController.ts
import { Request, Response } from "express";
import { randomBytes } from "crypto";
import { logger } from "../observability/logger";
import { supabaseAdmin } from "../supabase/supabaseClient";
import { UserRole } from "../types/user";
import { uploadPrivateCommunityMedia, signedCommunityMediaUrl, communityMediaKey } from "../services/s3Service";
import { hasPermission } from "../core/foundation/permissions";
import { rankOfMembershipRole } from "../services/estateMembershipRoles";
import { NotificationService } from "../services/NotificationService";
import { publishSourceIntelligenceEvent } from "../intelligence-core";
import { CommunityLiveService } from "../services/communityLiveService";
// import { handleSignal } from "../core/control-plane"; // enable later

/* ------------------------------------------------
 * Helpers
 * ------------------------------------------------ */
function canModerate(role?: UserRole) {
  return (
    role === "manager" ||
    role === "estate_admin" ||
    role === "admin" ||
    role === "owner" ||
    role === "operator"
  );
}

function isMissingColumn(err: any, column: string) {
  const msg = String(err?.message || "").toLowerCase();
  return msg.includes("column") && msg.includes(column.toLowerCase()) && msg.includes("does not exist");
}

function isMissingTable(err: any, table: string) {
  const msg = String(err?.message || "").toLowerCase();
  return (
    (msg.includes("could not find the table") || msg.includes("relation") || msg.includes("does not exist")) &&
    msg.includes(String(table).toLowerCase())
  );
}

const OPTIONAL_POST_COLUMNS = [] as readonly string[];

function stripMissingOptionalColumn(error: any, row: Record<string, any>) {
  for (const column of OPTIONAL_POST_COLUMNS) {
    if (isMissingColumn(error, column) && Object.prototype.hasOwnProperty.call(row, column)) {
      const next = { ...row };
      delete next[column];
      return next;
    }
  }
  return null;
}

function residentCategory(value: unknown) {
  const category=String(value||"resident").toLowerCase();
  return ["resident","question","media"].includes(category)?category:"resident";
}

function visibleCommunityPost(row:any) {
  const audience=String(row?.audience_type||"all_estate");
  const scheduled=row?.scheduled_at?Date.parse(row.scheduled_at):0;
  return audience==="all_estate"&&!row?.audience_ref&&["active","pinned","announcement_pinned"].includes(String(row?.status||""))&&(!row?.scheduled_at||(Number.isFinite(scheduled)&&scheduled<=Date.now()));
}

function normalizeCategory(value: any, title?: string | null, role?: string | null) {
  const raw = String(value || "").trim().toLowerCase();
  const allowed = new Set(["announcement", "notice", "amenity", "resident", "maintenance", "security", "event", "service", "live", "question", "media"]);
  if (allowed.has(raw)) return raw;
  const text = `${title || ""} ${role || ""}`.toLowerCase();
  if (/security|gate|access|incident|alert/.test(text)) return "security";
  if (/maintenance|repair|water|power|utility|service/.test(text)) return "maintenance";
  if (/amenity|booking|pool|gym|club|parking/.test(text)) return "amenity";
  if (/announcement|notice|update|policy|admin|manager/.test(text)) return "notice";
  return "resident";
}

function normalizeAudience(value: any) {
  const raw = value && typeof value === "object" ? value : {};
  const type = String(raw.type || raw.audience_type || "all_estate").trim().toLowerCase();
  const allowed = new Set(["all_estate", "building", "block", "home", "unit", "residents", "staff", "group"]);
  return {
    type: allowed.has(type) ? type : "all_estate",
    ref: raw.ref ?? raw.audience_ref ?? null,
  };
}

function looksLikeAnnouncement(title?: string | null, role?: string | null) {
  const t = String(title || "").toLowerCase();
  const r = String(role || "").toLowerCase();
  return (
    r.includes("admin") ||
    r.includes("manager") ||
    t.includes("announcement") ||
    t.includes("notice") ||
    t.includes("maintenance") ||
    t.includes("update") ||
    t.includes("policy")
  );
}

function communitySourceFor(row: any, extra: Record<string, any> = {}) {
  const category = normalizeCategory(row?.category, row?.title, row?.author_role || extra.author_role);
  const priority = String(row?.priority || "").toLowerCase();
  const role = String(extra.author_role ?? row?.author_role ?? "").toLowerCase();
  const status = String(row?.status || "").toLowerCase();
  const isOfficial = isOfficialCommunityPublication(row?.category, role);
  const isUrgent = isOfficial && (priority === "urgent" || priority === "critical");

  let sourceLabel = "Resident";
  if (isOfficial && (/security/.test(role) || category === "security")) sourceLabel = "Security Desk";
  else if (isOfficial && (/maintenance/.test(role) || category === "maintenance")) sourceLabel = "Maintenance Team";
  else if (/moderator/.test(role)) sourceLabel = "Community Moderator";
  else if (/admin|owner/.test(role)) sourceLabel = "Administration";
  else if (/manager|operator|staff/.test(role) || isOfficial) sourceLabel = "Estate Operations";

  return {
    author_role: role || null,
    source_type: isOfficial ? "facility" : "resident",
    source_label: sourceLabel,
    is_official: isOfficial,
    is_urgent: isUrgent,
  };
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
    "video/ogg": "ogg",
    "video/quicktime": "mov",
  };
  if (mime && map[mime]) return map[mime];
  return fallback;
}

function sanitizePart(v: string) {
  return String(v || "")
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function parseStructuredBody(body?: string | null) {
  const raw = String(body || "").trim();
  if (!raw.startsWith("__OYI_POST_V1__:")) return null;
  try {
    return JSON.parse(raw.slice("__OYI_POST_V1__:".length));
  } catch {
    return null;
  }
}

function normalizeMediaItems(value: any) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item: any, idx: number) => ({
      id: String(item?.id || idx),
      type: item?.type === "video" || item?.mediaType === "video" ? "video" : "image",
      url: String(item?.url || ""),
      name: item?.name ? String(item.name) : null,
    }))
    .filter((item: any) => item.url);
}

async function validateCommunityAttachments(value:any,estateId:string):Promise<boolean>{
 if(value==null)return true;
 if(!Array.isArray(value)||value.length>12)return false;
 const normalized=normalizeMediaItems(value);
 if(normalized.length!==value.length)return false;
 for(const item of normalized){
   if(!communityMediaKey(item.url,estateId))return false;
   try{if(!await signedCommunityMediaUrl(item.url,estateId))return false;}catch{return false;}
 }
 return true;
}

function normalizePostOutput(row: any, extra: Record<string, any> = {}) {
  const structured = parseStructuredBody(row?.body);
  const media = normalizeMediaItems(row?.media ?? structured?.attachments ?? []);
  const content =
    row?.content != null
      ? String(row.content)
      : structured?.text != null
      ? String(structured.text)
      : String(row?.body || row?.title || "");
  const liveLink =
    row?.live_link != null
      ? String(row.live_link || "")
      : structured?.liveLink != null
      ? String(structured.liveLink || "")
      : null;

  const source = communitySourceFor(row, extra);

  return {
    ...row,
    content,
    media,
    live_link: liveLink || null,
    live_session:
      typeof liveLink === "string" && liveLink.startsWith("oyi-live://")
        ? CommunityLiveService.get(String(row?.id || "")) || {
            post_id: String(row?.id || ""),
            status: "ended",
            viewer_count: 0,
            is_live: false,
          }
        : null,
    category: row?.category || normalizeCategory(null, row?.title, row?.author_role),
    is_pinned: Boolean((row?.is_pinned || row?.status === "pinned" || row?.status === "announcement_pinned")&&(!row?.pinned_until||Date.parse(row.pinned_until)>Date.now())),
    pinned_until: row?.pinned_until || null,
    audience_type: row?.audience_type || "all_estate",
    audience_ref: row?.audience_ref || null,
    scheduled_at: row?.scheduled_at || null,
    priority: row?.priority || null,
    ...source,
    ...extra,
  };
}

async function loadPostViewSummary(postIds: string[], userId?: string | null) {
  const ids = Array.from(new Set(postIds.map(id => String(id || "")).filter(Boolean)));
  const counts: Record<string, number> = {};
  const viewedByMe = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 8) {
    await Promise.all(ids.slice(offset, offset + 8).map(async postId => {
      const result = await supabaseAdmin.from("community_post_views").select("post_id", { count: "exact", head: true }).eq("post_id", postId);
      if (result.error || result.count == null) throw new Error(result.error?.message || "Post view count unavailable");
      counts[postId] = result.count;
      if (userId) {
        const mine = await supabaseAdmin.from("community_post_views").select("post_id").eq("post_id", postId).eq("user_id", userId).maybeSingle();
        if (mine.error) throw new Error(mine.error.message);
        if (mine.data) viewedByMe.add(postId);
      }
    }));
  }
  return { counts, viewedByMe };
}

async function insertCommunityPostWithFallback(payload: Record<string, any>) {
  let next = { ...payload };
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const { data, error } = await supabaseAdmin
      .from("community_posts")
      .insert(next)
      .select("*")
      .single();
    if (!error) return data;
    const stripped = stripMissingOptionalColumn(error, next);
    if (stripped) {
      next = stripped;
      continue;
    }
    throw new Error(error.message);
  }
  throw new Error("Failed to create community post");
}

async function updateCommunityPostWithFallback(postId: string, patch: Record<string, any>) {
  let next = { ...patch };
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const { data, error } = await supabaseAdmin
      .from("community_posts")
      .update(next)
      .eq("id", postId)
      .select("*")
      .single();
    if (!error) return data;
    const stripped = stripMissingOptionalColumn(error, next);
    if (stripped) {
      next = stripped;
      continue;
    }
    throw new Error(error.message);
  }
  throw new Error("Failed to update community post");
}

async function hasEstateAccess(user: any, estateId: string) {
  if (!user?.id) return false;

  const { data, error } = await supabaseAdmin
    .from("estate_memberships")
    .select("id,status")
    .eq("estate_id", estateId)
    .eq("user_id", user.id)
    .eq("status", "active")
    .maybeSingle();

  if (error) return false;
  return !!data?.id;
}

/* =================================================
 * POSTS
 * ================================================= */

// Facility Automation -- Cross-Domain Fabric Closure. The facility-staff/
// automation-scoped counterpart to createPost's resident/staff web-form
// path below -- extracted so EXECUTION_REGISTRY's community.
// post_announcement action has a real, non-req-coupled function to call,
// per the registry's own previously-disclosed reason for excluding it.
// notifyEstate is an explicit parameter here instead of createPost's
// looksLikeAnnouncement title-text heuristic -- an automation-authored
// announcement always notifies, it is never inferred from wording.
export async function postCommunityAnnouncement(input: {
  estateId: string;
  actorId: string;
  title: string;
  body: string;
  notifyEstate: boolean;
  automationOrigin?: boolean;
}) {
  const normalizedTitle = String(input.title || "").trim() || "Facility announcement";
  const normalizedBody = String(input.body || "").trim();

  const payload: any = {
    estate_id: input.estateId,
    author_id: input.actorId,
    title: normalizedTitle,
    body: normalizedBody || null,
    status: "active",
    category: "announcement",
    is_pinned: false,
    audience_type: "all_estate",
  };

  const data = await insertCommunityPostWithFallback(payload);

  if (input.notifyEstate) {
    try {
      await NotificationService.sendToEstate(input.estateId, {
        title: normalizedTitle,
        message: normalizedBody ? normalizedBody.slice(0, 220) : "New estate announcement.",
        type: "community",
        payload: { estate_id: input.estateId, post_id: String((data as any)?.id || ""), kind: "community.announcement" },
        entityId: String((data as any)?.id || ""),
      });
    } catch (notifyErr) {
      console.warn("community announcement notify failed:", notifyErr);
    }
  }

  void publishSourceIntelligenceEvent(
    {
      source: "facility",
      surface: "facility",
      event_type: "community.post.created",
      category: "community",
      estate_id: input.estateId,
      actor_id: input.actorId,
      entity_type: "community_post",
      entity_id: String(data?.id || ""),
      entity_label: normalizedTitle,
      severity: "info",
      title: normalizedTitle,
      summary: normalizedBody || "Facility announcement posted.",
      payload: { category: "announcement", status: "active", audience_type: "all_estate" },
      occurred_at: data?.created_at,
      automation_origin: Boolean(input.automationOrigin),
    },
    { source_table: "community_posts", source_event_id: String(data?.id || "") }
  );

  return data;
}

export function governedCommunityTextMatches(row:any,expected:{postId:string;actorId:string;estateId:string;title:string;body:string}):boolean{
  return !!row&&row.id===expected.postId&&row.author_id===expected.actorId&&row.estate_id===expected.estateId&&row.title===expected.title&&row.body===expected.body&&row.category==="resident"&&row.status==="active"&&row.audience_type==="all_estate"&&!row.audience_ref&&!row.scheduled_at&&!row.is_pinned;
}
export async function createPost(req: Request, res: Response) {
  return createCommunityPostRecord(req,res);
}
// Server-only entry point. The supplied identity belongs to a reviewed action,
// never to an HTTP request body. Ordinary REST publishing remains unchanged.
export async function createGovernedCommunityPost(req:Request,res:Response,postId:string){
  const user=req.user as any;
  const estateId=String(req.oisContext?.estate_id||"");
  const body=typeof req.body?.body==="string"?req.body.body.trim():"";
  if(!user?.id||!estateId||!hasPermission(user,"community.write")||!await hasEstateAccess(user,estateId))return res.status(403).json({error:"Community publication authority denied"});
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(postId)||!body||body.length>2000||body.startsWith("__OYI_POST_V1__:"))return res.status(400).json({error:"Invalid reviewed text publication"});
  const title=body.slice(0,80).trim();
  const expected={postId,actorId:String(user.id),estateId,title,body};
  const prior=await supabaseAdmin.from("community_posts").select("*").eq("id",postId).maybeSingle();
  if(prior.error)return res.status(503).json({error:"Publication persistence unavailable"});
  if(prior.data){
    if(!governedCommunityTextMatches(prior.data,expected))return res.status(409).json({error:"Reviewed publication identity changed"});
    return res.json(normalizePostOutput(prior.data));
  }
  const constrained={user,oisContext:req.oisContext,body:{estate_id:estateId,title,body,category:"resident",status:"active",audience_type:"all_estate",is_pinned:false}} as Request;
  return createCommunityPostRecord(constrained,res,postId);
}
async function createCommunityPostRecord(req: Request, res: Response, governedId?:string) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { title, content, body, status, estateId, estate_id, media, liveLink, live_link, category, is_pinned, pinned_until, audience, audience_type, audience_ref, scheduled_at, priority } = req.body || {};

  const resolvedEstateId = estate_id || estateId || user?.estate_id;
  const resolvedBody = body ?? content ?? null;

  if (!resolvedEstateId) {
    return res.status(400).json({ error: "estateId is required" });
  }
  if (!(await hasEstateAccess(user, String(resolvedEstateId)))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }
  const normalizedBody = resolvedBody ? String(resolvedBody).trim() : "";
  const normalizedTitle = String(title || "").trim();
  const derivedTitle =
    normalizedTitle ||
    (normalizedBody ? normalizedBody.slice(0, 80).trim() : "") ||
    (normalizeMediaItems(media).length ? "Media update" : "") ||
    (String(live_link || liveLink || "").trim() ? "Live update" : "") ||
    "Community update";

  if (!normalizedBody && !normalizeMediaItems(media).length && !String(live_link || liveLink || "").trim()) {
    return res.status(400).json({ error: "content, media, or live link is required" });
  }

  // ✅ Match your real schema exactly: author_id + body
  const payload: any = {
    ...(governedId?{id:governedId}:{}),
    estate_id: resolvedEstateId,
    author_id: user.id,
    title: derivedTitle,
    body: normalizedBody || null,
    status: "active",
  };

  if(!await validateCommunityAttachments(media,String(resolvedEstateId)))return res.status(400).json({error:"One or more attachments could not be verified in this estate. Retry the upload before publishing."});
  const normalizedMedia = normalizeMediaItems(media);
  if (normalizedMedia.length) payload.media = normalizedMedia;
  payload.category = canModerate(user.role) ? normalizeCategory(category, derivedTitle, String(user?.role || "")) : residentCategory(category);
  payload.is_pinned = Boolean(is_pinned) && canModerate(user.role);
  if (pinned_until && canModerate(user.role)) payload.pinned_until = new Date(pinned_until).toISOString();
  const audienceValue = canModerate(user.role)
    ? normalizeAudience(audience || { type: audience_type, ref: audience_ref })
    : { type: "all_estate", ref: null };
  payload.audience_type = audienceValue.type;
  if (audienceValue.ref) payload.audience_ref = audienceValue.ref;
  if(canModerate(user.role)){
    const requestedStatus=String(status||"active");
    if(!["active","draft","scheduled","archived"].includes(requestedStatus))return res.status(400).json({error:"Invalid publication status"});
    payload.status=requestedStatus;
    if(scheduled_at){
      const scheduled=Date.parse(String(scheduled_at));
      if(!Number.isFinite(scheduled)||scheduled<=Date.now())return res.status(400).json({error:"Publication time must be in the future"});
      payload.scheduled_at=new Date(scheduled).toISOString();
      if(requestedStatus!=="draft"&&requestedStatus!=="archived")payload.status="scheduled";
    }else if(requestedStatus==="scheduled")return res.status(400).json({error:"Scheduled publication requires a date"});
  }
  if (priority && canModerate(user.role)) payload.priority = String(priority);
  const nextLiveLink = String(live_link || liveLink || "").trim();
  if (nextLiveLink) payload.live_link = nextLiveLink;

  let data: any;
  try {
    data = await insertCommunityPostWithFallback(payload);
  } catch (error: any) {
    return res.status(500).json({ error: error?.message || "Failed to create post" });
  }

  if (canModerate(user.role) && ["announcement","notice","maintenance","security","service","event"].includes(payload.category) && visibleCommunityPost(payload)) {
    try {
      await NotificationService.sendToEstate(String(resolvedEstateId), {
        title: String(title).trim(),
        message: resolvedBody ? String(resolvedBody).trim().slice(0, 220) : "New estate announcement.",
        type: "community",
        payload: {
          estate_id: String(resolvedEstateId),
          post_id: String((data as any)?.id || ""),
          kind: "community.announcement",
        },
        entityId: String((data as any)?.id || ""),
      });
    } catch (notifyErr) {
      console.warn("community announcement notify failed:", notifyErr);
    }
  }

  void publishSourceIntelligenceEvent({
    source: governedId?"consumer":"facility",
    surface: governedId?"consumer":"facility",
    event_type: "community.post.created",
    category: "community",
    estate_id: String(resolvedEstateId),
    actor_id: String(user.id),
    entity_type: "community_post",
    entity_id: String(data?.id || ""),
    entity_label: derivedTitle,
    severity: payload.priority === "critical" ? "attention" : "info",
    title: derivedTitle,
    summary: normalizedBody || "Community update created.",
    payload: { category: payload.category || null, status: payload.status || "active", audience_type: payload.audience_type || null },
    occurred_at: data?.created_at,
  }, { source_table: "community_posts", source_event_id: String(data?.id || "") });

  return res.json(normalizePostOutput(data));
}

export async function startLiveSession(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { title, content, body, estateId, estate_id } = req.body || {};
  const resolvedEstateId = estate_id || estateId || user?.estate_id;
  if (!resolvedEstateId) return res.status(400).json({ error: "estateId is required" });
  if (!(await hasEstateAccess(user, String(resolvedEstateId)))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  const normalizedBody = String(body ?? content ?? "").trim();
  const normalizedTitle = String(title || "").trim();
  const derivedTitle =
    normalizedTitle || (normalizedBody ? normalizedBody.slice(0, 80).trim() : "") || "Live now";

  const payload: any = {
    estate_id: resolvedEstateId,
    author_id: user.id,
    title: derivedTitle,
    body: normalizedBody || null,
    status: "active",
    category: "live",
    live_link: "oyi-live://pending",
  };

  let data: any;
  try {
    data = await insertCommunityPostWithFallback(payload);
  } catch (error: any) {
    return res.status(500).json({ error: error?.message || "Failed to start live session" });
  }

  const postId = String((data as any)?.id || "");
  if (!postId) return res.status(500).json({ error: "Live post id missing" });

  const liveLink = `oyi-live://${postId}`;
  let updated = data;
  try {
    updated = await updateCommunityPostWithFallback(postId, {
      live_link: liveLink,
      updated_at: new Date().toISOString(),
    });
  } catch {
    updated = { ...data, live_link: liveLink };
  }

  const liveSession = await CommunityLiveService.start({
    postId,
    estateId: String(resolvedEstateId),
    hostUserId: String(user.id),
  });

  try {
    await NotificationService.sendToEstate(String(resolvedEstateId), {
      title: `${derivedTitle}`,
      message: `${String(user?.username || user?.full_name || "A resident")} just started a live session.`,
      type: "community",
      payload: {
        estate_id: String(resolvedEstateId),
        post_id: postId,
        kind: "community.live.started",
      },
      entityId: postId,
    });
  } catch {
    // fail-soft
  }

  return res.json(normalizePostOutput(updated, {
    live_session: liveSession,
    rtc_config: await CommunityLiveService.rtcConfig(),
  }));
}

export async function stopLiveSession(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { postId } = req.params;
  const { data: post, error } = await supabaseAdmin
    .from("community_posts")
    .select("*")
    .eq("id", postId)
    .maybeSingle();

  if (error) return res.status(500).json({ error: error.message });
  if (!post?.id) return res.status(404).json({ error: "Post not found" });
  if (String(post.author_id || "") !== String(user.id || "") && !canModerate(user.role)) {
    return res.status(403).json({ error: "Unauthorized" });
  }

  const liveSession = await CommunityLiveService.stop(String(postId));
  let updated = post;
  try {
    updated = await updateCommunityPostWithFallback(String(postId), {
      updated_at: new Date().toISOString(),
    });
  } catch {
    // fail-soft
  }

  return res.json(normalizePostOutput(updated, { live_session: liveSession }));
}

export async function getLiveSession(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { postId } = req.params;
  const { data: post, error } = await supabaseAdmin
    .from("community_posts")
    .select("id,estate_id,live_link,status,audience_type,audience_ref,scheduled_at")
    .eq("id", postId)
    .maybeSingle();

  if (error) return res.status(500).json({ error: error.message });
  if (!post?.id) return res.status(404).json({ error: "Post not found" });
  if (!visibleCommunityPost(post) || !(await hasEstateAccess(user, String(post.estate_id || "")))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  const liveSession = CommunityLiveService.get(String(postId));
  return res.json({
    ok: true,
    post_id: String(postId),
    live_link: String((post as any)?.live_link || ""),
    rtc_config: await CommunityLiveService.rtcConfig(),
    requests: CommunityLiveService.getPendingRequests(String(postId)),
    chat: CommunityLiveService.listChatMessages(String(postId)),
    live_session: liveSession || {
      post_id: String(postId),
      status: "ended",
      viewer_count: 0,
      is_live: false,
    },
  });
}

export async function getLiveRequests(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });
  const { postId } = req.params;
  const { data: post, error } = await supabaseAdmin
    .from("community_posts")
    .select("id,estate_id,status,audience_type,audience_ref,scheduled_at")
    .eq("id", postId)
    .maybeSingle();

  if (error) return res.status(500).json({ error: error.message });
  if (!post?.id) return res.status(404).json({ error: "Post not found" });
  if (!visibleCommunityPost(post) || !(await hasEstateAccess(user, String(post.estate_id || "")))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  return res.json({
    ok: true,
    post_id: String(postId),
    requests: CommunityLiveService.getPendingRequests(String(postId)),
    live_session: CommunityLiveService.get(String(postId)),
  });
}

export async function getLiveChat(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });
  const { postId } = req.params;
  const { data: post, error } = await supabaseAdmin
    .from("community_posts")
    .select("id,estate_id,status,audience_type,audience_ref,scheduled_at")
    .eq("id", postId)
    .maybeSingle();

  if (error) return res.status(500).json({ error: error.message });
  if (!post?.id) return res.status(404).json({ error: "Post not found" });
  if (!visibleCommunityPost(post) || !(await hasEstateAccess(user, String(post.estate_id || "")))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  return res.json({
    ok: true,
    post_id: String(postId),
    chat: CommunityLiveService.listChatMessages(String(postId)),
    live_session: CommunityLiveService.get(String(postId)),
  });
}

export async function getLiveRtcConfig(_req: Request, res: Response) {
  return res.json({
    ok: true,
    rtc_config: await CommunityLiveService.rtcConfig(),
  });
}

async function canManageEstateCommunity(user:any,estateId:string):Promise<boolean>{
 if(!user?.id||!hasPermission(user,"community.manage_announcements"))return false;
 const {data,error}=await supabaseAdmin.from("estate_memberships").select("role").eq("estate_id",estateId).eq("user_id",user.id).eq("status","active").maybeSingle();
 return !error&&!!data&&rankOfMembershipRole(data.role)>=80;
}
export async function getManagedCommunityPosts(req:Request,res:Response){
 const estateId=String(req.params.estateId||"");
 if(!await canManageEstateCommunity(req.user,estateId))return res.status(403).json({error:"Estate community management restricted"});
 const {data,error}=await supabaseAdmin.from("community_posts").select("*").eq("estate_id",estateId).neq("status","deleted").order("created_at",{ascending:false}).limit(200);
 if(error)return res.status(503).json({error:"Community management unavailable"});
 const posts = data || [];
 // Authorization and the registry remain mandatory. Individual projections are
 // independently nullable: an unavailable metric must never become a zero.
 let authors = new Map<string, { name: string; avatar_url: string | null; role: string }>();
 let authorsVerified = true;
 try {
   authors = await loadCommunityAuthors(estateId, Array.from(new Set(posts.map(row => String(row.author_id || "")).filter(Boolean))));
 } catch (err) {
   authorsVerified = false;
   console.warn("[community.reporting] author authority unavailable", { estateId, error: err instanceof Error ? err.message : "unknown" });
 }
 const metric = async (postId: string, name: string, query: PromiseLike<{count: number | null; error: any}>): Promise<number | null> => {
   try {
     const result = await query;
     if (!result.error && typeof result.count === "number") return result.count;
     console.warn("[community.reporting] metric unavailable", { estateId, postId, metric: name, code: result.error?.code, message: result.error?.message });
   } catch (err) {
     console.warn("[community.reporting] metric request failed", { estateId, postId, metric: name, error: err instanceof Error ? err.message : "unknown" });
   }
   return null;
 };
 const enriched: any[] = [];
 for (let offset = 0; offset < posts.length; offset += 4) {
   const batch = await Promise.all(posts.slice(offset, offset + 4).map(async row => {
     const postId = String(row.id);
     const [likes, comments, views] = await Promise.all([
       metric(postId, "likes", supabaseAdmin.from("community_reactions").select("post_id", { count: "exact", head: true }).eq("post_id", postId).eq("type", "like")),
       metric(postId, "comments", supabaseAdmin.from("community_comments").select("id", { count: "exact", head: true }).eq("post_id", postId)),
       metric(postId, "views", supabaseAdmin.from("community_post_views").select("post_id", { count: "exact", head: true }).eq("post_id", postId)),
     ]);
     const author = authors.get(String(row.author_id || ""));
     const projected = normalizePostOutput(row, {
       author_name: author?.name || null, author_avatar_url: author?.avatar_url || null, author_role: authorsVerified ? author?.role || "resident" : null,
       like_count: likes, likes, reactions_count: likes,
       comment_count: comments, comments, reply_count: comments, replies_count: comments,
       view_count: views, views,
       reporting_status: likes === null || comments === null || views === null || !authorsVerified ? "partial" : "verified",
     });
     if (!authorsVerified) {
       projected.is_official = false;
       projected.source_type = null;
       projected.source_label = null;
     }
     return projected;
   }));
   enriched.push(...batch);
 }
 return res.json(enriched);
}

export async function getPostsForEstate(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });
  const { estateId } = req.params;
  if (!(await hasEstateAccess(user, String(estateId)))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  const { data, error } = await supabaseAdmin
    .from("community_posts")
    .select("*")
    .eq("estate_id", estateId)
    .neq("status", "deleted")
    .order("created_at", { ascending: false });

  if (error) {
    // If status column ever missing, fail soft
    if (isMissingColumn(error, "status")) {
      const { data: fallback, error: e2 } = await supabaseAdmin
        .from("community_posts")
        .select("*")
        .eq("estate_id", estateId)
        .order("created_at", { ascending: false });

      if (e2) return res.status(500).json({ error: e2.message });
      return res.status(503).json({error:"Community visibility could not be verified"});
    }

    return res.status(500).json({ error: error.message });
  }

  const posts = ((data || []) as any[]).filter(visibleCommunityPost).sort((a,b)=>Date.parse(b.scheduled_at||b.created_at||"")-Date.parse(a.scheduled_at||a.created_at||""));
  if (!posts.length) return res.json([]);

  const postIds = posts.map((p) => String(p.id)).filter(Boolean);
  const myUserId = String(user.id || "");

  const likeCounts: Record<string, number> = {};
  const commentCounts: Record<string, number> = {};
  const reactedByMe = new Set<string>();
  let viewCounts: Record<string, number> = {};
  let viewedByMe = new Set<string>();

  try {
    const { data: reactionRows, error: reactErr } = await supabaseAdmin
      .from("community_reactions")
      .select("post_id,user_id,type")
      .in("post_id", postIds);

    if (reactErr && !isMissingTable(reactErr, "community_reactions")) {
      return res.status(500).json({ error: reactErr.message });
    }

    for (const r of reactionRows || []) {
      const pid = String((r as any)?.post_id || "");
      if (!pid) continue;
      const type = String((r as any)?.type || "").toLowerCase();
      if (type === "like") {
        likeCounts[pid] = (likeCounts[pid] || 0) + 1;
        if (String((r as any)?.user_id || "") === myUserId) reactedByMe.add(pid);
      }
    }
  } catch {
    // fail-soft
  }

  try {
    const { data: commentRows, error: commentErr } = await supabaseAdmin
      .from("community_comments")
      .select("post_id")
      .in("post_id", postIds);

    if (commentErr && !isMissingTable(commentErr, "community_comments")) {
      return res.status(500).json({ error: commentErr.message });
    }

    for (const c of commentRows || []) {
      const pid = String((c as any)?.post_id || "");
      if (!pid) continue;
      commentCounts[pid] = (commentCounts[pid] || 0) + 1;
    }
  } catch {
    // fail-soft
  }

  try {
    const viewSummary = await loadPostViewSummary(postIds, myUserId);
    viewCounts = viewSummary.counts;
    viewedByMe = viewSummary.viewedByMe;
  } catch {
    // fail-soft
  }

  const authorIds = Array.from(new Set(posts.map((p) => String(p.author_id || "")).filter(Boolean)));
  let authorMap: Awaited<ReturnType<typeof loadCommunityAuthors>>;
  try { authorMap = await loadCommunityAuthors(String(estateId), authorIds); }
  catch { return res.status(503).json({ error: "Community author authority could not be verified" }); }

  const enriched = posts.map((p) => {
    const pid = String(p.id || "");
    const likeCount = Number(likeCounts[pid] || 0);
    const commentCount = Number(commentCounts[pid] || 0);
    const author = authorMap.get(String(p.author_id || ""));
    return normalizePostOutput(p, {
      author_name: author?.name || null,
      author_avatar_url: author?.avatar_url || null,
      author_role: author?.role || null,
      like_count: likeCount,
      likes: likeCount,
      reactions_count: likeCount,
      comment_count: commentCount,
      comments: commentCount,
      reply_count: commentCount,
      replies_count: commentCount,
      view_count: Number(viewCounts[pid] || 0),
      views: Number(viewCounts[pid] || 0),
      viewed_by_me: viewedByMe.has(pid),
      reacted_by_me: reactedByMe.has(pid),
      liked_by_me: reactedByMe.has(pid),
    });
  });

  return res.json(enriched);
}

async function loadCommunityAuthors(estateId: string, authorIds: string[]) {
  const roles = await loadCommunityEstateRoles(estateId, authorIds);
  const authors = new Map<string, { name: string; avatar_url: string | null; role: string }>();
  if (!authorIds.length) return authors;
  const primary = await supabaseAdmin.from("users").select("id,username,full_name,avatar_url,profile_image_url").in("id", authorIds);
  const result = primary.error
    ? await supabaseAdmin.from("users").select("id,username,full_name,avatar_url").in("id", authorIds)
    : primary;
  for (const id of authorIds) {
    const profile: any = (result.data || []).find((row: any) => String(row.id) === id);
    authors.set(id, { name: String(profile?.username || profile?.full_name || "").trim(), avatar_url: String(profile?.profile_image_url || profile?.avatar_url || "").trim() || null, role: roles.get(id) || "resident" });
  }
  return authors;
}

export async function getPostById(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });
  const { postId } = req.params;

  const { data, error } = await supabaseAdmin
    .from("community_posts")
    .select("*")
    .eq("id", postId)
    .single();

  if (error || !data) return res.status(404).json({ error: "Post not found" });
  if (!visibleCommunityPost(data) || !(await hasEstateAccess(user, String((data as any).estate_id || "")))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  let viewCount = Number((data as any)?.view_count ?? (data as any)?.views ?? 0);
  let viewedByMe = false;
  try {
    const summary = await loadPostViewSummary([String(postId)], String(user.id || ""));
    viewCount = summary.counts[String(postId)] ?? viewCount;
    viewedByMe = summary.viewedByMe.has(String(postId));
  } catch {
    // fail-soft
  }

  const authorId = String((data as any).author_id || "");
  let author: { name: string; avatar_url: string | null; role: string } | undefined;
  try { author = (await loadCommunityAuthors(String((data as any).estate_id), [authorId].filter(Boolean))).get(authorId); }
  catch { return res.status(503).json({ error: "Community author authority could not be verified" }); }
  const [reactions, comments, myReaction] = await Promise.all([
    supabaseAdmin.from("community_reactions").select("post_id", { count: "exact", head: true }).eq("post_id", postId).eq("type", "like"),
    supabaseAdmin.from("community_comments").select("id", { count: "exact", head: true }).eq("post_id", postId),
    supabaseAdmin.from("community_reactions").select("post_id", { count: "exact", head: true }).eq("post_id", postId).eq("type", "like").eq("user_id", String(user.id)),
  ]);
  if (reactions.error || comments.error || myReaction.error || reactions.count == null || comments.count == null || myReaction.count == null) return res.status(503).json({ error: "Community interactions could not be verified" });
  const likeCount = reactions.count;
  const commentCount = comments.count;
  const liked = myReaction.count > 0;
  return res.json(
    normalizePostOutput(data, {
      author_name: author?.name || null,
      author_avatar_url: author?.avatar_url || null,
      author_role: author?.role || "resident",
      like_count: likeCount, likes: likeCount, reactions_count: likeCount,
      comment_count: commentCount, comments: commentCount, reply_count: commentCount, replies_count: commentCount,
      reacted_by_me: liked, liked_by_me: liked,
      view_count: viewCount,
      views: viewCount,
      viewed_by_me: viewedByMe,
    })
  );
}

export async function trackPostView(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { postId } = req.params;
  const { data: post, error: postErr } = await supabaseAdmin
    .from("community_posts")
    .select("id,estate_id,status,audience_type,audience_ref,scheduled_at")
    .eq("id", postId)
    .maybeSingle();
  if (postErr) return res.status(500).json({ error: postErr.message });
  if (!post?.id) return res.status(404).json({ error: "Post not found" });
  if (!visibleCommunityPost(post) || !(await hasEstateAccess(user, String(post.estate_id || "")))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  try {
    const { error } = await supabaseAdmin.from("community_post_views").upsert({
      post_id: postId, user_id: String(user.id), estate_id: String(post.estate_id), viewed_at: new Date().toISOString(),
    }, { onConflict: "post_id,user_id", ignoreDuplicates: true });
    if (error) return res.status(503).json({ error: "Post view could not be recorded" });
    const summary = await loadPostViewSummary([String(postId)], String(user.id));
    const count = summary.counts[String(postId)];
    return res.json({ ok: true, post_id: postId, view_count: count, views: count, viewed_by_me: summary.viewedByMe.has(String(postId)) });
  } catch (err) {
    console.warn("[community.views] verification failed", { postId, message: err instanceof Error ? err.message : "unknown" });
    return res.status(503).json({ error: "Post view could not be verified" });
  }
}

export async function updatePost(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { postId } = req.params;
  const { title, content, body, status, media, liveLink, live_link, category, is_pinned, pinned_until, audience, audience_type, audience_ref, scheduled_at, priority } = req.body || {};

  const { data: post, error: pErr } = await supabaseAdmin
    .from("community_posts")
    .select("*")
    .eq("id", postId)
    .single();

  if (pErr || !post) return res.status(404).json({ error: "Post not found" });

  if (!(await hasEstateAccess(user,String(post.estate_id||"")))) return res.status(403).json({error:"Unauthorized estate access"});
  // ✅ Your schema uses author_id
  if (post.author_id !== user.id && !canModerate(user.role)) {
    return res.status(403).json({ error: "Unauthorized" });
  }

  const patch: any = {
    updated_at: new Date().toISOString(),
  };

  if (title !== undefined) patch.title = title ? String(title).trim() : null;
  const resolvedBody = body ?? content;
  if (resolvedBody !== undefined) patch.body = resolvedBody ? String(resolvedBody).trim() : null;
  if (status !== undefined && canModerate(user.role)) patch.status = String(status);
  if (category !== undefined) patch.category = canModerate(user.role)?normalizeCategory(category,title||post?.title,String(user?.role||"")):residentCategory(category);
  if (is_pinned !== undefined && canModerate(user.role)) patch.is_pinned = Boolean(is_pinned);
  if (pinned_until !== undefined && canModerate(user.role)) patch.pinned_until = pinned_until ? new Date(pinned_until).toISOString() : null;
  if ((audience !== undefined || audience_type !== undefined || audience_ref !== undefined) && canModerate(user.role)) {
    const audienceValue = normalizeAudience(audience || { type: audience_type, ref: audience_ref });
    patch.audience_type = audienceValue.type;
    patch.audience_ref = audienceValue.ref;
  }
  if (scheduled_at !== undefined && canModerate(user.role)) {
    const scheduled=scheduled_at?Date.parse(String(scheduled_at)):null;
    if(scheduled!==null&&(!Number.isFinite(scheduled)||scheduled<=Date.now()))return res.status(400).json({error:"Publication time must be in the future"});
    patch.scheduled_at=scheduled===null?null:new Date(scheduled).toISOString();
    if(scheduled!==null&&!["draft","archived","flagged","deleted"].includes(String(patch.status||post.status)))patch.status="scheduled";
  }
  if((patch.status||post.status)==="scheduled"&&!(patch.scheduled_at===undefined?post.scheduled_at:patch.scheduled_at))return res.status(400).json({error:"Scheduled publication requires a date"});
  if (priority !== undefined && canModerate(user.role)) patch.priority = priority ? String(priority) : null;
  if (media !== undefined) {
    if(!await validateCommunityAttachments(media,String(post.estate_id)))return res.status(400).json({error:"One or more attachments could not be verified in this estate."});
    patch.media = normalizeMediaItems(media);
  }
  if (live_link !== undefined || liveLink !== undefined) {
    const nextLiveLink = String(live_link ?? liveLink ?? "").trim();
    patch.live_link = nextLiveLink || null;
  }

  try {
    const data = await updateCommunityPostWithFallback(postId, patch);
    void publishSourceIntelligenceEvent({
      source: "facility", surface: "facility", event_type: "community.post.moderated", category: "community",
      estate_id: String(data?.estate_id || post.estate_id || ""), actor_id: String(user.id), entity_type: "community_post",
      entity_id: String(data?.id || postId), entity_label: data?.title || post.title || "Community post", severity: "info",
      title: "Community post updated", summary: "A community post was updated through the moderation workflow.",
      payload: { status: data?.status || patch.status || null, priority: data?.priority || patch.priority || null }, occurred_at: data?.updated_at,
    }, { source_table: "community_posts", source_event_id: `${data?.id || postId}:community.post.moderated:${data?.updated_at || patch.updated_at}` });
    return res.json(normalizePostOutput(data));
  } catch (error: any) {
    return res.status(500).json({ error: error?.message || "Failed to update post" });
  }
}

export async function deletePost(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { postId } = req.params;

  const { data: post } = await supabaseAdmin
    .from("community_posts")
    .select("*")
    .eq("id", postId)
    .single();

  if (!post) return res.status(404).json({ error: "Post not found" });

  if (!canModerate(user.role)) {
    return res.status(403).json({ error: "Unauthorized" });
  }

  if (!(await hasEstateAccess(user,String(post.estate_id||"")))) return res.status(403).json({error:"Unauthorized estate access"});
  // ✅ soft delete using status column (exists)
  const { data, error } = await supabaseAdmin
    .from("community_posts")
    .update({
      status: "deleted",
      updated_at: new Date().toISOString(),
    })
    .eq("id", postId)
    .select("*")
    .single();

  if (error) return res.status(500).json({ error: error.message });
  void publishSourceIntelligenceEvent({
    source: "facility", surface: "facility", event_type: "community.post.moderated", category: "community",
    estate_id: String(data?.estate_id || post.estate_id || ""), actor_id: String(user.id), entity_type: "community_post",
    entity_id: String(data?.id || postId), entity_label: data?.title || post.title || "Community post", severity: "info",
    title: "Community post removed", summary: "A community post was removed through the moderation workflow.",
    payload: { status: "deleted" }, occurred_at: data?.updated_at,
  }, { source_table: "community_posts", source_event_id: `${data?.id || postId}:community.post.deleted` });
  return res.json(data);
}

/* =================================================
 * COMMENTS / REACTIONS
 * =================================================
 * NOTE: These assume your tables exist as named.
 * If your schema differs, we’ll align the columns same way.
 */

export async function loadGovernedCommunityTarget(estateId:string,postId:string){
 const {data,error}=await supabaseAdmin.from("community_posts").select("*").eq("id",postId).eq("estate_id",estateId).maybeSingle();
 if(error)throw new Error("Community target unavailable");
 return data&&visibleCommunityPost(data)?data:null;
}
export function communityTargetSnapshot(row:any){
 return JSON.stringify([row.id,row.estate_id,row.title,row.body,row.status,row.audience_type,row.audience_ref??null,row.scheduled_at??null,row.updated_at??null]);
}
export async function createGovernedCommunityComment(req:Request,res:Response,commentId:string,snapshot:string){
 const user=req.user as any,estateId=String(req.oisContext?.estate_id||""),postId=String(req.params.postId||""),content=req.body?.content;
 if(!user?.id||!estateId||!hasPermission(user,"community.write")||!await hasEstateAccess(user,estateId))return res.status(403).json({error:"Community permission denied"});
 if(typeof content!=="string"||!content.trim()||content.length>2000||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(commentId))return res.status(400).json({error:"Invalid reviewed reply"});
 const post=await loadGovernedCommunityTarget(estateId,postId);
 if(!post||communityTargetSnapshot(post)!==snapshot)return res.status(409).json({error:"Reviewed post changed"});
 const prior=await supabaseAdmin.from("community_comments").select("*").eq("id",commentId).maybeSingle();
 if(prior.error)return res.status(503).json({error:"Comment verification unavailable"});
 if(prior.data)return prior.data.post_id===postId&&prior.data.user_id===user.id&&prior.data.content===content&&!prior.data.parent_comment_id?res.json(prior.data):res.status(409).json({error:"Reviewed comment identity changed"});
 return createCommunityCommentRecord(req,res,commentId,estateId);
}
export async function createComment(req: Request, res: Response) {
 return createCommunityCommentRecord(req,res);
}
async function createCommunityCommentRecord(req:Request,res:Response,governedId?:string,governedEstate?:string){
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { postId } = req.params;
  const { content, parent_comment_id } = req.body;

  if (!content) return res.status(400).json({ error: "Content required" });

  const { data: post, error: postErr } = await supabaseAdmin
    .from("community_posts")
    .select("id,estate_id,status,audience_type,audience_ref,scheduled_at")
    .eq("id", postId)
    .maybeSingle();
  if (postErr) return res.status(500).json({ error: postErr.message });
  if (!post?.id) return res.status(404).json({ error: "Post not found" });
  if ((governedEstate&&post.estate_id!==governedEstate)||!visibleCommunityPost(post) || !(await hasEstateAccess(user, String(post.estate_id || "")))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  const { data, error } = await supabaseAdmin
    .from("community_comments")
    .insert({
      ...(governedId?{id:governedId}:{}),
      post_id: postId,
      content,
      parent_comment_id: parent_comment_id ?? null,
      user_id: user.id,
    })
    .select()
    .single();

  if (error) {
    if (isMissingTable(error, "community_comments")) {
      return res.status(503).json({
        error: "Comments are not configured yet (community_comments table missing).",
        code: "COMMUNITY_COMMENTS_TABLE_MISSING",
      });
    }
    return res.status(500).json({ error: error.message });
  }

  try {
    const { data: post } = await supabaseAdmin
      .from("community_posts")
      .select("id,author_id,title")
      .eq("id", postId)
      .maybeSingle();

    const ownerId = String(post?.author_id || "");
    if (ownerId && ownerId !== user.id) {
      await NotificationService.sendToUser(ownerId, {
        title: "New Comment",
        message: "Someone commented on your post",
        type: "community",
        payload: {
          postId,
          commentId: data?.id,
          authorId: user.id,
        },
        entityId: postId,
      });
    }
  } catch {
    // fail-soft: comment still succeeds
  }

  let commentCount = 0;
  try {
    const { data: countRows } = await supabaseAdmin
      .from("community_comments")
      .select("id", { count: "exact" })
      .eq("post_id", postId);
    commentCount = Number(countRows?.length || 0);
  } catch {
    // fail-soft
  }

  return res.json({
    ...data,
    author_name: String(user?.username || user?.full_name || user?.email || "Resident"),
    comment_count: commentCount,
    replies_count: commentCount,
    reply_count: commentCount,
  });
}

export async function getCommentsForPost(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });
  const { postId } = req.params;

  const { data: post, error: postErr } = await supabaseAdmin
    .from("community_posts")
    .select("id,estate_id,status,audience_type,audience_ref,scheduled_at")
    .eq("id", postId)
    .maybeSingle();
  if (postErr) return res.status(500).json({ error: postErr.message });
  if (!post?.id) return res.status(404).json({ error: "Post not found" });
  if (!visibleCommunityPost(post) || !(await hasEstateAccess(user, String(post.estate_id || "")))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  const { data, error } = await supabaseAdmin
    .from("community_comments")
    .select("*")
    .eq("post_id", postId)
    .order("created_at", { ascending: true });

  if (error) return res.status(500).json({ error: error.message });
  const authorIds = Array.from(
    new Set((data || []).map((row: any) => String(row?.user_id || "")).filter(Boolean))
  );
  let authorMap = new Map<string, string>();
  if (authorIds.length) {
    const { data: users } = await supabaseAdmin
      .from("users")
      .select("id,username,full_name,email")
      .in("id", authorIds);
    authorMap = new Map(
      (users || []).map((u: any) => [
        String(u?.id || ""),
        String(u?.username || u?.full_name || "Resident"),
      ])
    );
  }
  return res.json(
    (data || []).map((row: any) => ({
      ...row,
      author_name: authorMap.get(String(row?.user_id || "")) || "Resident",
    }))
  );
}

export async function updateComment(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { commentId } = req.params;
  const { content } = req.body;

  const { data: comment } = await supabaseAdmin
    .from("community_comments")
    .select("*")
    .eq("id", commentId)
    .single();

  if (!comment) return res.status(404).json({ error: "Comment not found" });
  const {data: parentPost,error:parentError}=await supabaseAdmin.from("community_posts").select("*").eq("id",comment.post_id).maybeSingle();
  if(parentError||!parentPost||!visibleCommunityPost(parentPost)||!(await hasEstateAccess(user,String(parentPost.estate_id||""))))return res.status(403).json({error:"Unauthorized community access"});

  if (comment.user_id !== user.id && !canModerate(user.role)) {
    return res.status(403).json({ error: "Unauthorized" });
  }

  const { data, error } = await supabaseAdmin
    .from("community_comments")
    .update({
      content,
      updated_at: new Date().toISOString(),
    })
    .eq("id", commentId)
    .select()
    .single();

  if (error) return res.status(500).json({ error: error.message });
  return res.json(data);
}

export async function deleteComment(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { commentId } = req.params;

  const { data: comment } = await supabaseAdmin
    .from("community_comments")
    .select("*")
    .eq("id", commentId)
    .single();

  if (!comment) return res.status(404).json({ error: "Comment not found" });
  const {data: parentPost,error:parentError}=await supabaseAdmin.from("community_posts").select("*").eq("id",comment.post_id).maybeSingle();
  if(parentError||!parentPost||!visibleCommunityPost(parentPost)||!(await hasEstateAccess(user,String(parentPost.estate_id||""))))return res.status(403).json({error:"Unauthorized community access"});

  if (!canModerate(user.role)) {
    return res.status(403).json({ error: "Unauthorized" });
  }

  const { error } = await supabaseAdmin
    .from("community_comments")
    .delete()
    .eq("id", commentId);

  if (error) return res.status(500).json({ error: error.message });
  return res.json({ ok: true });
}

export async function reactToPost(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { postId } = req.params;
  const { type } = req.body;

  if (!type) return res.status(400).json({ error: "Reaction type required" });

  const { data: post, error: postErr } = await supabaseAdmin
    .from("community_posts")
    .select("id,estate_id,author_id,title,status,audience_type,audience_ref,scheduled_at")
    .eq("id", postId)
    .maybeSingle();
  if (postErr) return res.status(500).json({ error: postErr.message });
  if (!post?.id) return res.status(404).json({ error: "Post not found" });
  if (!visibleCommunityPost(post) || !(await hasEstateAccess(user, String(post.estate_id || "")))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  const previous = await supabaseAdmin.from("community_reactions").select("type").eq("post_id", postId).eq("user_id", user.id).maybeSingle();
  if (previous.error) return res.status(503).json({error:"Existing reaction could not be verified"});
  const { data, error } = await supabaseAdmin
    .from("community_reactions")
    .upsert(
      {
        post_id: postId,
        user_id: user.id,
        type,
      },
      { onConflict: "post_id,user_id" }
    )
    .select()
    .single();

  if (error) {
    if (isMissingTable(error, "community_reactions")) {
      // fail-soft so UI can keep working until migration is applied
      return res.json({
        ok: true,
        fallback: true,
        post_id: postId,
        user_id: user.id,
        type,
      });
    }
    return res.status(500).json({ error: error.message });
  }

  try {
    if (String(type).toLowerCase() === "like" && String(previous.data?.type || "").toLowerCase() !== "like") {
      const ownerId = String(post?.author_id || "");
      if (ownerId && ownerId !== user.id) {
        await NotificationService.sendToUser(ownerId, {
          title: "New Like",
          message: "Someone liked your post",
          type: "community",
          payload: {
            postId,
            authorId: user.id,
          },
          entityId: postId,
        });
      }
    }
  } catch {
    // fail-soft
  }

  let likeCount = 0;
  try {
    const { data: rows } = await supabaseAdmin
      .from("community_reactions")
      .select("id,type")
      .eq("post_id", postId);
    likeCount = (rows || []).filter((x: any) => String(x?.type || "").toLowerCase() === "like").length;
  } catch {
    // fail-soft
  }

  return res.json({
    ...data,
    like_count: likeCount,
    likes: likeCount,
    reactions_count: likeCount,
    reacted_by_me: true,
    liked_by_me: true,
  });
}

export async function reactToComment(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { commentId } = req.params;
  const { type } = req.body;

  if (!type) return res.status(400).json({ error: "Reaction type required" });

  const { data: comment, error: commentErr } = await supabaseAdmin
    .from("community_comments")
    .select("id,post_id")
    .eq("id", commentId)
    .maybeSingle();
  if (commentErr) return res.status(500).json({ error: commentErr.message });
  if (!comment?.id) return res.status(404).json({ error: "Comment not found" });

  const { data: post, error: postErr } = await supabaseAdmin
    .from("community_posts")
    .select("id,estate_id,status,audience_type,audience_ref,scheduled_at")
    .eq("id", String(comment.post_id))
    .maybeSingle();
  if (postErr) return res.status(500).json({ error: postErr.message });
  if (!post?.id) return res.status(404).json({ error: "Post not found" });
  if (!visibleCommunityPost(post) || !(await hasEstateAccess(user, String(post.estate_id || "")))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  const { data, error } = await supabaseAdmin
    .from("community_reactions")
    .upsert(
      {
        comment_id: commentId,
        user_id: user.id,
        type,
      },
      { onConflict: "comment_id,user_id" }
    )
    .select()
    .single();

  if (error) {
    if (isMissingTable(error, "community_reactions")) {
      return res.json({
        ok: true,
        fallback: true,
        comment_id: commentId,
        user_id: user.id,
        type,
      });
    }
    return res.status(500).json({ error: error.message });
  }
  return res.json(data);
}

export async function markPostRead(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });
  const { postId } = req.params;

  const { data: post, error: postErr } = await supabaseAdmin
    .from("community_posts")
    .select("id,estate_id,status,audience_type,audience_ref,scheduled_at")
    .eq("id", postId)
    .maybeSingle();
  if (postErr) return res.status(500).json({ error: postErr.message });
  if (!post?.id) return res.status(404).json({ error: "Post not found" });
  if (!visibleCommunityPost(post) || !(await hasEstateAccess(user, String(post.estate_id || "")))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  const row = {
    post_id: String(postId),
    user_id: String(user.id),
    estate_id: String(post.estate_id || user.estate_id || ""),
    read_at: new Date().toISOString(),
  };
  const { error } = await supabaseAdmin
    .from("community_read_receipts")
    .upsert(row as any, { onConflict: "post_id,user_id" });
  if (error) {
    if (isMissingTable(error, "community_read_receipts")) {
      return res.json({ ok: true, fallback: true, reason: "community_read_receipts_missing" });
    }
    return res.status(500).json({ error: error.message });
  }
  return res.json({ ok: true, post_id: postId, read_at: row.read_at });
}

export async function reportPost(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });
  const { postId } = req.params;
  const reason = String(req.body?.reason || "reported").trim().slice(0, 120);
  const details = String(req.body?.details || "").trim().slice(0, 1000) || null;

  const { data: post, error: postErr } = await supabaseAdmin
    .from("community_posts")
    .select("id,estate_id,status,audience_type,audience_ref,scheduled_at")
    .eq("id", postId)
    .maybeSingle();
  if (postErr) return res.status(500).json({ error: postErr.message });
  if (!post?.id) return res.status(404).json({ error: "Post not found" });
  if (!visibleCommunityPost(post) || !(await hasEstateAccess(user, String(post.estate_id || "")))) {
    return res.status(403).json({ error: "Unauthorized estate access" });
  }

  const { data, error } = await supabaseAdmin
    .from("community_post_reports")
    .insert({
      post_id: String(postId),
      reporter_user_id: String(user.id),
      estate_id: String(post.estate_id || user.estate_id || ""),
      reason,
      details,
      status: "open",
    } as any)
    .select("*")
    .single();
  if (error) {
    if (isMissingTable(error, "community_post_reports")) {
      return res.status(503).json({ error: "Community reporting is not configured yet.", code: "COMMUNITY_REPORTS_TABLE_MISSING" });
    }
    return res.status(500).json({ error: error.message });
  }

  void publishSourceIntelligenceEvent({
    source: "facility",
    surface: "facility",
    event_type: "community.report.created",
    category: "community",
    estate_id: String(post.estate_id || user.estate_id || ""),
    actor_id: String(user.id),
    entity_type: "community_post_report",
    entity_id: String(data?.id || ""),
    entity_label: "Community report",
    severity: "attention",
    title: "Community report submitted",
    summary: details || `A community post was reported: ${reason}.`,
    payload: { post_id: String(postId), reason, status: data?.status || "open" },
    occurred_at: data?.created_at,
  }, { source_table: "community_post_reports", source_event_id: String(data?.id || "") });

  return res.json({ ok: true, report: data });
}

export async function uploadMedia(req: Request, res: Response) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ error: "Not authenticated" });

  const { base64, mime, filename, mediaType } = req.body || {};
  if (!base64 || !mime) {
    return res.status(400).json({ error: "base64 and mime are required" });
  }

  const allowedImage = ["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"];
  const allowedVideo = ["video/mp4", "video/webm", "video/ogg", "video/quicktime"];
  const isImage = allowedImage.includes(String(mime));
  const isVideo = allowedVideo.includes(String(mime));
  if (!isImage && !isVideo) {
    return res.status(400).json({ error: "Unsupported media type" });
  }

  const raw = String(base64);
  const cleaned = raw.includes(",") ? raw.split(",")[1] : raw;
  let buffer: Buffer;
  try {
    buffer = Buffer.from(cleaned, "base64");
  } catch {
    return res.status(400).json({ error: "Invalid base64 payload" });
  }

  if (!buffer || !buffer.length) {
    return res.status(400).json({ error: "Empty media payload" });
  }

  // hard caps at API layer
  if (isImage && buffer.length > 6 * 1024 * 1024) {
    return res.status(400).json({ error: "Image too large (max 6MB)" });
  }
  if (isVideo && buffer.length > 15 * 1024 * 1024) {
    return res.status(400).json({ error: "Video too large (max 15MB)" });
  }

  const requestedEstate=String(req.body?.estateId||user?.estate_id||"");
  if(!requestedEstate||!(await hasEstateAccess(user,requestedEstate)))return res.status(403).json({error:"Community upload scope denied"});
  const estate = sanitizePart(requestedEstate);
  const uid = sanitizePart(String(user?.id || "anon"));
  const kind = mediaType === "video" || isVideo ? "videos" : "images";
  const ext = extFromMime(String(mime), String(filename || "").split(".").pop() || "bin");
  const key = `community/${estate}/${uid}/${kind}/${Date.now()}-${randomBytes(4).toString("hex")}.${ext}`;

  let storageStage="upload";
  try {
    const url = await uploadPrivateCommunityMedia(key, buffer, String(mime));
    storageStage="verification";
    const preview_url=await signedCommunityMediaUrl(url,requestedEstate);
    if(!preview_url)throw Object.assign(new Error("Storage reference could not be verified"),{code:"InvalidStorageReference"});
    return res.json({
      ok: true,
      url,
      preview_url,
      mime,
      mediaType: kind === "videos" ? "video" : "image",
      key,
    });
  } catch (e: any) {
    const rawCode=String(e?.code||e?.name||"UnknownError");
    const code=/^[a-zA-Z0-9_-]{1,64}$/.test(rawCode)?rawCode:"UnknownError";
    logger.warn("community_media_upload_failed",{stage:e?.storageStage||storageStage,code,estate_id:requestedEstate,media_type:kind,bytes:buffer.length});
    return res.status(503).json({error:storageStage==="upload"?"Community media storage could not accept the attachment. Contact support or retry.":"Attachment uploaded but storage verification failed. Contact support or retry.",code:"COMMUNITY_MEDIA_UNAVAILABLE"});
  }
}

export async function getCommunityMediaAccess(req:Request,res:Response){
 const user=req.user;
 if(!user?.id||!hasPermission(user,"community.read"))return res.status(403).json({error:"Community read restricted"});
 const {data:post,error}=await supabaseAdmin.from("community_posts").select("*").eq("id",req.params.postId).maybeSingle();
 if(error||!post||!(await hasEstateAccess(user,String(post.estate_id||""))))return res.status(404).json({error:"Attachment unavailable"});
 if(!visibleCommunityPost(post)&&!(["draft","scheduled","archived","flagged"].includes(String(post.status))&&await canManageEstateCommunity(user,String(post.estate_id))))return res.status(404).json({error:"Attachment unavailable"});
 const normalized=normalizePostOutput(post);
 const index=Number(req.params.index);
 if(!Number.isInteger(index)||index<0||index>=normalized.media.length)return res.status(404).json({error:"Attachment unavailable"});
 const item=normalized.media[index];
 const diagnostic={estate_id:post.estate_id,post_id:post.id,index};
 if(!communityMediaKey(item.url,String(post.estate_id))){
  logger.warn("community_media_retrieval_failed",{...diagnostic,stage:"reference_validation",code:"InvalidStorageReference"});
  return res.status(404).json({error:"Attachment storage reference unavailable"});
 }
 try{
  const url=await signedCommunityMediaUrl(item.url,String(post.estate_id));
  if(!url){logger.warn("community_media_retrieval_failed",{...diagnostic,stage:"reference_validation",code:"InvalidStorageReference"});return res.status(404).json({error:"Attachment unavailable"});}
  res.setHeader("Cache-Control","no-store");return res.json({url,expires_in:300,post_id:post.id,index});
 }catch(e:any){
  const rawCode=String(e?.code||e?.name||"UnknownError");
  const code=/^[a-zA-Z0-9_-]{1,64}$/.test(rawCode)?rawCode:"UnknownError";
  logger.warn("community_media_retrieval_failed",{...diagnostic,stage:e?.storageStage||"storage_access",code});
  return res.status(404).json({error:"Attachment missing or unavailable"});
 }
}
