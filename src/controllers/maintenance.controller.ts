import { projectMaintenanceCommunication } from "../services/maintenanceCommunicationActions";
// src/controllers/maintenance.controller.ts
import { Request, Response } from "express";
import { supabaseAdmin } from "../supabase/supabaseClient";
import { publishSourceIntelligenceEvent } from "../intelligence-core";
import { NotificationService, type NotificationType } from "../services/NotificationService";
import { detectDuplicateMaintenanceRequest } from "../services/facilityAutomationService";
import { randomUUID } from "crypto";
import {hasActiveMaintenanceAuthority} from "../services/maintenanceAuthority";
import {parseAppointmentWindow,appointmentResponseAllowed} from "../services/maintenanceAppointment";

type AuthReq = Request & {
  user?: { id: string; estate_id?: string; home_id?: string; role?: string };
  oisContext?: { estate_id?: string | null; home_id?: string | null; membership_id?: string | null };
};

function extractMissingColumnName(msg: string): string | null {
  if (!msg) return null;
  let m = msg.match(/Could not find the ['"]([^'"]+)['"] column/i);
  if (m?.[1]) return m[1];
  m = msg.match(/column\s+"([^"]+)"\s+of\s+relation/i);
  if (m?.[1]) return m[1];
  m = msg.match(/(?:unknown|missing)\s+column[:\s]+([a-zA-Z0-9_]+)/i);
  if (m?.[1]) return m[1];
  return null;
}

function compact<T extends Record<string, any>>(obj: T): Partial<T> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out as Partial<T>;
}

async function insertWithSchemaFallback<T>(
  table: string,
  row: Record<string, any>,
  maxAttempts = 8
): Promise<T> {
  let payload: Record<string, any> = { ...(compact(row) as any) };
  let lastErrorMsg = "";

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { data, error } = await supabaseAdmin
      .from(table)
      .insert(payload)
      .select()
      .single();

    if (!error) return data as T;

    const msg = String((error as any)?.message || "");
    lastErrorMsg = msg;

    const missingCol = extractMissingColumnName(msg);
    if (missingCol && ["id","estate_id","home_id","room_id","resident_id","membership_id","status","title"].includes(missingCol)) throw new Error("Required maintenance schema unavailable");
    if (missingCol && Object.prototype.hasOwnProperty.call(payload, missingCol)) {
      delete payload[missingCol];
      continue;
    }

    if (/schema cache/i.test(msg)) {
      const col = extractMissingColumnName(msg);
      if (col && Object.prototype.hasOwnProperty.call(payload, col)) {
        delete payload[col];
        continue;
      }
    }

    throw new Error(msg || "Insert failed");
  }

  throw new Error(lastErrorMsg || "Insert failed after removing missing columns.");
}

// --- helpers: resolve estate + home ---
async function resolveEstateAndHome(req: AuthReq, homeId?: string | null) {
  const requestedHomeId = String(homeId || req.query.home_id || req.query.homeId || req.oisContext?.home_id || req.user?.home_id || "").trim() || null;
  let estateId = String(req.oisContext?.estate_id || req.user?.estate_id || "").trim() || undefined;
  let membershipId = req.oisContext?.membership_id || null;

  // If home_id is supplied, it is the “plot/house” inside the estate.
  if (requestedHomeId) {
    const { data: home, error } = await supabaseAdmin
      .from("homes")
      .select("id, estate_id")
      .eq("id", requestedHomeId)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!home?.id) {
      const err = Object.assign(new Error("Home is not available"), { statusCode: 404 });
      throw err;
    }
    if (estateId && home.estate_id && String(estateId) !== String(home.estate_id)) throw Object.assign(new Error("Home is not available in the active estate"), {statusCode:403});
    if (home?.estate_id) estateId = home.estate_id;
    if (req.user?.id) {
      const { data: membership, error: membershipError } = await supabaseAdmin
        .from("home_memberships")
        .select("id, status")
        .eq("home_id", requestedHomeId)
        .eq("user_id", req.user.id)
        .eq("status", "active")
        .maybeSingle();
      if (membershipError) throw new Error(membershipError.message);
      if (!membership?.id && !["admin", "super_admin", "estate_admin", "manager", "operator"].includes(String(req.user?.role || ""))) {
        const err = Object.assign(new Error("You do not have access to this home"), { statusCode: 403 });
        throw err;
      }
      membershipId = membership?.id || null;
    }
  }

  // fallback: membership estate
  if (!estateId && req.user?.id) {
    const { data: mem, error: memErr } = await supabaseAdmin
      .from("estate_memberships")
      .select("estate_id, status")
      .eq("user_id", req.user.id)
      .eq("status", "active")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (memErr) throw new Error(memErr.message);
    estateId = mem?.estate_id || undefined;
  }

  return { estateId, homeId: requestedHomeId, membershipId };
}

async function listEstateOpsUserIds(estateId: string) {
  const { data, error } = await supabaseAdmin
    .from("estate_memberships")
    .select("user_id, role, status")
    .eq("estate_id", estateId)
    .eq("status", "active");

  if (error) throw new Error(error.message);

  const opsRoles = new Set(["owner", "admin", "manager", "estate_admin", "facility_manager", "maintenance_operator"]);
  return (data || [])
    .filter((m: any) => opsRoles.has(String(m.role || "").toLowerCase()))
    .map((m: any) => m.user_id)
    .filter(Boolean);
}

async function notifyUsers(userIds: string[], payload: Record<string, any>) {
  const sends = userIds.map((uid) =>
    NotificationService.sendToUser(uid, {
      title: String(payload.title || "Maintenance update"),
      message: String(payload.message || "Maintenance request updated"),
      type: "maintenance" as NotificationType,
      payload: {
        ...payload,
        request_id: payload.entity_id || payload.request_id || null,
        source_type: "maintenance",
        ...(payload.completion_change_id && payload.entity_id ? {
          // Scope a completion to the accepted transition, not to the
          // submission notice for the same request. Retries keep the same key.
          notification_key: `maintenance:${uid}:${payload.entity_id}:completed:${payload.completion_change_id}`,
        } : {}),
      },
      entityId: payload.entity_id ? String(payload.entity_id) : undefined,
      routing: {
        source_type: "maintenance",
        source_id: payload.entity_id ? String(payload.entity_id) : null,
        destination: "page",
        target: payload.entity_id ? { target_type: "maintenance", target_id: String(payload.entity_id), open_as: "page", action: "inspect" } : null,
        actionability: "review",
        attention_eligible: true,
        queue_eligible: false,
        acknowledgement_required: false,
      },
    })
  );
  await Promise.allSettled(sends);
}

async function notifyEstate(estateId: string, payload: Record<string, any>) {
  for (const role of ["owner", "admin", "manager", "security"]) {
    await NotificationService.sendToRole(estateId, role, {
      title: String(payload.title || "Maintenance update"),
      message: String(payload.message || "Maintenance request updated"),
      type: "maintenance",
      payload: {
        ...payload,
        estate_id: estateId,
        request_id: payload.entity_id || payload.request_id || null,
        source_type: "maintenance",
      },
      entityId: payload.entity_id ? String(payload.entity_id) : undefined,
      routing: {
        source_type: "maintenance",
        source_id: payload.entity_id ? String(payload.entity_id) : null,
        destination: "page",
        target: payload.entity_id ? { target_type: "maintenance", target_id: String(payload.entity_id), open_as: "page", action: "inspect" } : null,
        actionability: "review",
        attention_eligible: true,
        queue_eligible: true,
        acknowledgement_required: false,
      },
    });
  }
}

/**
 * CONSUMER: GET /maintenance
 * List my maintenance tickets (optionally filter by status)
 */
export async function listMyMaintenance(req: AuthReq, res: Response) {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const status = String(req.query.status || "").trim();
    const { estateId, homeId } = await resolveEstateAndHome(req, null);

    if (!estateId || !homeId) return res.status(400).json({error:"Select a home first."});
    const {data:membership,error:membershipError}=await supabaseAdmin.from("home_memberships").select("id").eq("home_id",homeId).eq("user_id",userId).eq("status","active").maybeSingle();
    if(membershipError)return res.status(503).json({error:"Unable to verify home access"});
    if(!membership)return res.status(404).json({error:"Home not found"});
    let q = supabaseAdmin
      .from("maintenance_requests")
      .select("id,title,description,category,priority,status,created_at,updated_at,home_id,estate_id,room_id,scheduled_at,scheduled_end_at,appointment_status")
      .eq("resident_id", userId)
      .order("created_at", { ascending: false });

    if (estateId) q = q.eq("estate_id", estateId);
    if (homeId) q = q.eq("home_id", homeId);

    if (status) {
      q = q.eq("status", status);
    }

    const { data, error } = await q;
    if (error) return res.status(500).json({ error: error.message });

    return res.json({ requests: data || [] });
  } catch (e: any) {
    console.error("listMyMaintenance error:", e?.message || e);
    return res.status(e?.statusCode===403||e?.statusCode===404?404:500).json({error:"Failed to load maintenance"});
  }
}

// Facility Automation -- Cross-Domain Fabric Closure. The facility-staff/
// automation-scoped counterpart to createMaintenance below -- that
// function derives "the complainant" from req.user, which has no meaning
// for a system/staff-initiated work order (e.g. a security-signal- or
// weather-triggered automation opening a proactive WO with no resident
// complaint behind it). Deliberately does NOT set resident_id -- the
// initiating actor is recorded on the maintenance_request_timeline row
// instead, so a facility-initiated order is never misrepresented as a
// resident complaint.
export async function createFacilityMaintenanceOrder(input: {
  estateId: string;
  homeId?: string | null;
  title: string;
  description?: string | null;
  priority?: string;
  category?: string | null;
  actorId: string;
  automationOrigin?: boolean;
}) {
  const request = await insertWithSchemaFallback<any>("maintenance_requests", {
    estate_id: input.estateId,
    home_id: input.homeId || null,
    title: input.title || "Maintenance request",
    description: input.description || null,
    category: input.category || null,
    priority: input.priority || "medium",
    status: "open",
    created_at: new Date().toISOString(),
  });

  await supabaseAdmin.from("maintenance_request_timeline").insert({
    maintenance_request_id: request.id,
    estate_id: input.estateId,
    actor_id: input.actorId,
    action: "maintenance_created_by_facility",
    from_status: null,
    to_status: "open",
    note: "Created by Facility automation, not a resident complaint.",
    metadata: {},
  } as any);

  void publishSourceIntelligenceEvent(
    {
      source: "facility",
      surface: "facility",
      event_type: "maintenance.created",
      category: "maintenance",
      estate_id: input.estateId,
      home_id: input.homeId || null,
      actor_id: input.actorId,
      entity_type: "maintenance_request",
      entity_id: request.id,
      entity_label: request.title || "Maintenance request",
      severity: String(request.priority || input.priority || "").toLowerCase() === "critical" ? "critical" : "attention",
      title: request.title || "Maintenance request created",
      summary: request.description || "A facility-initiated maintenance request was created.",
      payload: { status: request.status || "open", priority: request.priority || input.priority || "medium", category: request.category || input.category || null },
      occurred_at: request.created_at,
      automation_origin: Boolean(input.automationOrigin),
    },
    { source_table: "maintenance_requests", source_event_id: `${request.id}:maintenance.created` }
  );

  void detectDuplicateMaintenanceRequest({ id: request.id, estate_id: input.estateId, home_id: input.homeId || null, category: request.category || input.category || null, title: request.title || input.title || null, created_at: request.created_at });

  const opsUserIds = await listEstateOpsUserIds(input.estateId);
  if (opsUserIds.length) {
    await notifyUsers(opsUserIds, {
      estate_id: input.estateId,
      home_id: input.homeId || null,
      type: "maintenance_request",
      title: "New maintenance request",
      message: `${request.title || "Maintenance request"} raised by Facility automation`,
      entity_type: "maintenance",
      entity_id: request.id,
    });
  } else {
    await notifyEstate(input.estateId, {
      home_id: input.homeId || null,
      type: "maintenance_request",
      title: "New maintenance request",
      message: `${request.title || "Maintenance request"} raised by Facility automation`,
      entity_type: "maintenance",
      entity_id: request.id,
    });
  }

  return request;
}

/**
 * CONSUMER: POST /maintenance
 * Creates maintenance request and notifies facility ops + requester
 */
export async function executeResidentMaintenanceCreate(input:{userId:string;estateId:string;homeId:string;title:unknown;description?:unknown;priority?:unknown;category?:unknown;room_id?:unknown;requestId?:string}) {
    const {userId,estateId,homeId,title,description,priority,category,room_id,requestId}=input;
    const {data:home,error:homeError}=await supabaseAdmin.from("homes").select("id").eq("id",homeId).eq("estate_id",estateId).maybeSingle();
    const {data:membership,error:membershipError}=await supabaseAdmin.from("home_memberships").select("id").eq("home_id",homeId).eq("user_id",userId).eq("status","active").maybeSingle();
    if(homeError||membershipError)return {httpStatus:503,body:{error:"Unable to verify home access"}};
    if(!home||!membership)return {httpStatus:403,body:{error:"Select an authorized home"}};
    const membershipId=membership.id;
    if (typeof title !== "string" || title.trim().length < 3 || title.length > 200 || (description != null && (typeof description !== "string" || description.length > 10000))) return {httpStatus:400,body:{error:"Invalid request details"}};

    if (room_id != null) {
      if (typeof room_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(room_id)) return {httpStatus:400,body:{error:"Invalid room"}};
      const {data:room,error:roomError}=await supabaseAdmin.from("rooms").select("id").eq("id",room_id).eq("estate_id",estateId).eq("home_id",homeId).maybeSingle();
      if(roomError)return {httpStatus:503,body:{error:"Unable to verify room"}};
      if(!room)return {httpStatus:404,body:{error:"Room not found in selected home"}};
    }
    // Stable timeline identity makes request replay safe, including a retry after a missing audit write.
    const recordCreation=async(request:any)=>{
      const {error}=await supabaseAdmin.from("maintenance_request_timeline").upsert({
        id:request.id,maintenance_request_id:request.id,estate_id:estateId,actor_id:userId,
        action:"maintenance_created",from_status:null,to_status:"open",note:null,
        metadata:{origin:"resident",category:request.category||null,priority:request.priority||null,room_id:request.room_id||null},
        created_at:request.created_at
      } as any,{onConflict:"id",ignoreDuplicates:true});
      if(error)console.error("Maintenance creation timeline write failed",request.id);
      return !error;
    };
    const findExisting = async () => requestId ? await supabaseAdmin.from("maintenance_requests").select("*").eq("id",requestId).eq("estate_id",estateId).eq("home_id",homeId).eq("resident_id",userId).maybeSingle() : {data:null,error:null};
    const existing=await findExisting();
    if(existing.error)return {httpStatus:503,body:{error:"Unable to check request identity"}};
    if(existing.data)return {httpStatus:200,body:{ok:true,request:existing.data,replayed:true,timeline_recorded:await recordCreation(existing.data)}};
    let request:any;
    try { request = await insertWithSchemaFallback<any>("maintenance_requests", {
      id:requestId,
      estate_id: estateId,
      home_id: homeId,
      room_id: room_id || undefined,
      membership_id: membershipId || undefined,
      resident_id: userId, // ✅ FIX
      title: title || "Maintenance request",
      description: description || null,
      category: category || null, // optional
      priority: priority || "medium", // keep consistent with UI defaults
      status: "open",
      created_at: new Date().toISOString(),
    }); } catch(error) { const recovered=await findExisting(); if(!recovered.error&&recovered.data)return {httpStatus:200,body:{ok:true,request:recovered.data,replayed:true,timeline_recorded:await recordCreation(recovered.data)}}; throw error; }

    const timelineRecorded=await recordCreation(request);
    void publishSourceIntelligenceEvent({
      source: "consumer",
      surface: "consumer",
      event_type: "maintenance.created",
      category: "maintenance",
      estate_id: estateId,
      home_id: homeId || null,
      actor_id: userId,
      entity_type: "maintenance_request",
      entity_id: request.id,
      entity_label: request.title || "Maintenance request",
      severity: String(request.priority || priority || "").toLowerCase() === "critical" ? "critical" : "attention",
      title: request.title || "Maintenance request created",
      summary: request.description || "A maintenance request was submitted.",
      payload: { status: request.status || "open", priority: request.priority || priority || "medium", category: request.category || category || null, membership_id: membershipId || null },
      occurred_at: request.created_at,
    }, { source_table: "maintenance_requests", source_event_id: `${request.id}:maintenance.created` });

    // PHASE 3 (Milestone 1) -- event-driven duplicate-work-order detector,
    // fired right after creation rather than on a schedule (spec Section
    // 19 prefers event triggers over polling where a canonical event
    // exists, and one already does: this insert). Best-effort, never
    // blocks the response.
    void detectDuplicateMaintenanceRequest({ id: request.id, estate_id: estateId, home_id: homeId || null, category: request.category || category || null, title: request.title || title || null, created_at: request.created_at });

    try {
    const opsUserIds = await listEstateOpsUserIds(estateId);

    if (opsUserIds.length) {
      await notifyUsers(opsUserIds, {
        estate_id: estateId,
        home_id: homeId || null,
        membership_id: membershipId || null,
        type: "maintenance_request",
        title: "New maintenance request",
        message: `${request.title || "Maintenance request"} received`,
        entity_type: "maintenance",
        entity_id: request.id,
      });
    } else {
      await notifyEstate(estateId, {
        home_id: homeId || null,
        membership_id: membershipId || null,
        type: "maintenance_request",
        title: "New maintenance request",
        message: `${request.title || "Maintenance request"} received`,
        entity_type: "maintenance",
        entity_id: request.id,
      });
    }

    await notifyUsers([userId], {
      estate_id: estateId,
      home_id: homeId || null,
      membership_id: membershipId || null,
      type: "maintenance_submitted",
      title: "Maintenance submitted",
      message: "Your request has been logged and sent to facility.",
      entity_type: "maintenance",
      entity_id: request.id,
    });

    } catch { console.error("maintenance creation notification failed",request.id); }
    return {httpStatus:200,body:{ok:true,message:"Maintenance request created",request,timeline_recorded:timelineRecorded}};
}

export async function createMaintenance(req: AuthReq, res: Response) {
  try {
    const userId=req.user?.id;
    if(!userId)return res.status(401).json({error:"Unauthorized"});
    const {home_id,room_id,title,description,priority,category}=req.body||{};
    const {estateId,homeId,membershipId}=await resolveEstateAndHome(req,home_id);
    if(!estateId||!homeId||!membershipId)return res.status(400).json({error:"Select an authorized home"});
    const result=await executeResidentMaintenanceCreate({userId,estateId,homeId,room_id,title,description,priority,category});
    return res.status(result.httpStatus).json(result.body);
  }catch(e:any){console.error("createMaintenance error:",e?.message||e);return res.status(400).json({error:"Failed to create maintenance"});}
}

/**
 * FACILITY: GET /facility/maintenance
 * Lists requests for estate
 */
export async function listFacilityMaintenance(req: AuthReq, res: Response) {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const { estateId } = await resolveEstateAndHome(req, null);
    if (!estateId) return res.status(400).json({ error: "No estate linked" });

    const { data, error } = await supabaseAdmin
      .from("maintenance_requests")
      .select("*")
      .eq("estate_id", estateId)
      .order("created_at", { ascending: false });

    if (error) return res.status(500).json({ error: error.message });

    const jobs=data||[];
    const communication=await projectMaintenanceCommunication(jobs,String(userId),estateId,req.oisContext?.surface);
    return res.json({requests:jobs.map(job=>communication.has(job.id)?{...job,communication:communication.get(job.id)}:job)});
  } catch (e: any) {
    console.error("listFacilityMaintenance error:", e?.message || e);
    return res.status(500).json({ error: e.message || "Server error" });
  }
}

/**
 * FACILITY: PATCH /facility/maintenance/:id
 * Updates status/assignment and notifies requester + ops
 */
export async function updateMaintenance(req: AuthReq, res: Response) {
  try {
    const userId=req.user?.id;
    if(!userId)return res.status(401).json({error:"Unauthorized"});
    const {estateId}=await resolveEstateAndHome(req,null);
    if(!estateId)return res.status(404).json({error:"Not found"});
    const id=req.params.id;
    const body=req.body||{};
    const {status,assigned_to,note,completion_summary,completion_proof,blocking_reason,scheduled_at,scheduled_end_at,expected_updated_at}=body;
    if(["resident_rating","resident_feedback","verified_by_resident","verified_at","appointment_status"].some(k=>Object.prototype.hasOwnProperty.call(body,k)))return res.status(400).json({error:"Resident confirmation and review require the resident workflow."});
    const {data:existing,error:exErr}=await supabaseAdmin.from("maintenance_requests").select("*").eq("id",id).eq("estate_id",estateId).maybeSingle();
    if(exErr)return res.status(503).json({error:"Unable to load maintenance request"});
    if(!existing)return res.status(404).json({error:"Not found"});
    if(expected_updated_at!==undefined&&(expected_updated_at===null?existing.updated_at!=null:typeof expected_updated_at!=="string"||!existing.updated_at||Date.parse(expected_updated_at)!==Date.parse(existing.updated_at)))return res.status(409).json({error:"Request changed. Refresh before retrying."});
    if(status!==undefined&&status!==existing.status&&!["new","open","assigned","accepted","in_progress","blocked","overdue","completed","resolved","closed","cancelled"].includes(status))return res.status(400).json({error:"Invalid Facility maintenance status"});
    if(status==="closed"&&existing.resident_id&&existing.verified_by_resident!==true)return res.status(409).json({error:"Resident verification is required before closure."});
    if(["verified","closed","cancelled","canceled"].includes(existing.status)&&status!==existing.status&&!(existing.status==="verified"&&status==="closed"))return res.status(409).json({error:"Request is closed or verified."});
    const assignee=assigned_to===undefined?existing.assigned_to:assigned_to;
    const assignmentChanged=assigned_to!==undefined&&assigned_to!==existing.assigned_to;
    if(assignmentChanged&&assignee!==null&&!await verifiedMaintenanceAssignee(estateId,assignee))return res.status(400).json({error:"Select an active authorized Facility maintenance assignee."});
    const now=new Date().toISOString();
    const patch:Record<string,any>=compact({status,assigned_to,completion_summary,completion_proof:Array.isArray(completion_proof)?completion_proof:undefined,blocking_reason});
    const statusChanged=status!==undefined&&status!==existing.status;
    const directCompletion=statusChanged&&["completed","resolved"].includes(status)&&!["in_progress","completed","resolved"].includes(existing.status);
    if(directCompletion){
      if(!await hasActiveMaintenanceAuthority(estateId,userId))return res.status(403).json({error:"Active Facility Maintenance authority required"});
      if(!String(completion_summary||note||"").trim())return res.status(400).json({error:"Provide a completion summary or activity note for direct completion."});
    }
    if(statusChanged){
      if(status==="accepted")patch.accepted_at=now;
      if(["completed","resolved"].includes(status))patch.completed_at=now;
      if(status==="closed")patch.closed_at=now;
      if(status==="cancelled")patch.cancelled_at=now;
    }
    const scheduleRequested=scheduled_at!==undefined||scheduled_end_at!==undefined;
    if(scheduleRequested){
      if(scheduled_at===null&&scheduled_end_at===null){
        patch.scheduled_at=null;patch.scheduled_end_at=null;patch.appointment_status="cancelled";
      }else{
        const window=parseAppointmentWindow(scheduled_at,scheduled_end_at);
        if(!window.ok)return res.status(400).json({error:window.error});
        const {start,end}=window;
        if(["completed","resolved","verified","closed","cancelled","canceled"].includes(status||existing.status))return res.status(409).json({error:"Cannot schedule a completed or closed request."});
        if(!await verifiedMaintenanceAssignee(estateId,assignee))return res.status(400).json({error:"Assign a verified professional before scheduling."});
        patch.scheduled_at=new Date(start).toISOString();patch.scheduled_end_at=new Date(end).toISOString();
        if(Date.parse(existing.scheduled_at||"")!==start||Date.parse(existing.scheduled_end_at||"")!==end||assignmentChanged||!["proposed","confirmed"].includes(existing.appointment_status))patch.appointment_status="proposed";
      }
    }else if(assignmentChanged&&existing.scheduled_at){
      patch.scheduled_at=null;patch.scheduled_end_at=null;patch.appointment_status="cancelled";
    }
    if(status==="cancelled"&&statusChanged&&existing.scheduled_at){patch.scheduled_at=null;patch.scheduled_end_at=null;patch.appointment_status="cancelled";}
    const retiringVisit = statusChanged && ["completed","resolved","closed","cancelled"].includes(status) && !!(existing.scheduled_at||existing.scheduled_end_at);
    if(retiringVisit){patch.scheduled_at=null;patch.scheduled_end_at=null;patch.appointment_status="cancelled";}
    for(const key of Object.keys(patch)){if(JSON.stringify(patch[key])===JSON.stringify(existing[key])||(["scheduled_at","scheduled_end_at"].includes(key)&&patch[key]!=null&&Date.parse(patch[key])===Date.parse(existing[key]||"")))delete patch[key];}
    if(!Object.keys(patch).length)return res.json({message:"Already updated",request:existing,applied:false});
    if(["verified","closed","cancelled","canceled"].includes(existing.status)&&!(status==="closed"&&Object.keys(patch).every(k=>["status","closed_at"].includes(k))))return res.status(409).json({error:"Request is closed or verified."});
    const appointmentChanged=["scheduled_at","scheduled_end_at","appointment_status"].some(k=>k in patch);
    const query=supabaseAdmin.from("maintenance_requests").update({...patch,updated_at:now}).eq("id",id).eq("estate_id",estateId).eq("status",existing.status);
    const {data:updated,error}=await (existing.updated_at?query.eq("updated_at",existing.updated_at):query.is("updated_at",null)).select("*").maybeSingle();
    if(error)return res.status(error.code==="23P01"?409:503).json({error:error.code==="23P01"?"Professional already has an overlapping appointment.":"Unable to update maintenance request"});
    if(!updated)return res.status(409).json({error:"Request changed. Refresh before retrying."});
    const eventType=retiringVisit?"maintenance."+status:appointmentChanged?"maintenance.appointment_"+updated.appointment_status:statusChanged?"maintenance."+status:assignmentChanged?"maintenance.assigned":"maintenance.updated";
    const changeId=randomUUID();
    const {error:timelineError}=await supabaseAdmin.from("maintenance_request_timeline").insert({maintenance_request_id:id,estate_id:estateId,actor_id:userId,action:eventType.replace(".","_"),from_status:existing.status,to_status:updated.status,note:note||null,metadata:{assigned_to:updated.assigned_to||null,scheduled_at:updated.scheduled_at||null,scheduled_end_at:updated.scheduled_end_at||null,appointment_status:updated.appointment_status||null,retired_visit:retiringVisit?{scheduled_at:existing.scheduled_at,scheduled_end_at:existing.scheduled_end_at,appointment_status:existing.appointment_status,reason:status==="cancelled"?"request_cancelled":"work_completed"}:null,direct_completion:directCompletion,change_id:changeId}} as any);
    const summary=retiringVisit?(status==="cancelled"?"Maintenance cancelled. The outstanding visit is no longer required.":"Maintenance work completed. The outstanding visit is no longer required."):appointmentChanged?"Maintenance appointment "+String(updated.appointment_status).replaceAll("_"," ")+".":assignmentChanged?"Maintenance professional updated.":"Maintenance request is now "+String(updated.status).replaceAll("_"," ")+".";
    void publishSourceIntelligenceEvent({source:"facility",surface:"facility",event_type:eventType,category:"maintenance",estate_id:estateId,home_id:updated.home_id,actor_id:userId,entity_type:"maintenance_request",entity_id:id,entity_label:updated.title||"Maintenance request",severity:"info",title:"Maintenance updated",summary,payload:{status:updated.status,assigned_to:updated.assigned_to||null,scheduled_at:updated.scheduled_at||null,scheduled_end_at:updated.scheduled_end_at||null,appointment_status:updated.appointment_status||null},occurred_at:now},{source_table:"maintenance_requests",source_event_id:id+":"+changeId});
    try{
      if(existing.resident_id)await notifyUsers([existing.resident_id],{estate_id:estateId,home_id: existing.home_id,title:"Maintenance updated",message:summary,entity_type:"maintenance",entity_id:id,membership_id:existing.membership_id||null,completion_change_id:statusChanged&&updated.status==="completed"?changeId:null});
      await notifyUsers(await listEstateOpsUserIds(estateId),{estate_id:estateId,home_id: existing.home_id,title:"Maintenance updated",message:summary,entity_type:"maintenance",entity_id:id});
    }catch{console.error("Maintenance notification delivery failed",id);}
    return res.json({message:"Updated",request:updated,applied:true,timeline_recorded:!timelineError});
  }catch(e:any){return res.status(e?.statusCode===403||e?.statusCode===404?404:500).json({error:"Unable to update maintenance request"});}
}

/** Only the actual requester may respond to a specific current proposal. */
export async function respondMaintenanceAppointment(req:AuthReq,res:Response){
  try{
    const userId=req.user?.id;if(!userId)return res.status(401).json({error:"Unauthorized"});
    const {estateId,homeId}=await resolveEstateAndHome(req,null);if(!estateId||!homeId)return res.status(400).json({error:"Select a home first."});
    const result=await applyResidentMaintenanceAppointment({userId,estateId,homeId,requestId:req.params.id,body:req.body||{}});
    return res.status(result.status).json(result.body);
  }catch(e:any){return res.status(e?.statusCode===403||e?.statusCode===404?404:500).json({error:"Unable to respond to appointment"});}
}

/** Shared canonical transaction; caller must authenticate and authorize support.read. */
export async function applyResidentMaintenanceAppointment(input:{userId:string;estateId:string;homeId:string;requestId:string;body:Record<string,any>}):Promise<{status:number;body:Record<string,any>}>{
  const {userId,estateId,homeId}=input;
  if(!userId||!estateId||!homeId)return {status:403,body:{error:"Verified resident scope required"}};
  try{
    const {decision,scheduled_at,scheduled_end_at,expected_updated_at,reason}=input.body||{};
    if(!["confirm","reschedule"].includes(decision)||typeof scheduled_at!=="string"||typeof scheduled_end_at!=="string"||typeof expected_updated_at!=="string"||(reason!=null&&(typeof reason!=="string"||reason.length>1000)))return { status:400, body:{error:"Provide a decision and the current appointment window."} };
    const membership=await supabaseAdmin.from("home_memberships").select("id").eq("home_id",homeId).eq("user_id",userId).eq("status","active").maybeSingle();
    if(membership.error)return { status:503, body:{error:"Unable to verify home access"} };if(!membership.data)return { status:404, body:{error:"Request not found"} };
    const {data:row,error}=await supabaseAdmin.from("maintenance_requests").select("*").eq("id",input.requestId).eq("estate_id",estateId).eq("home_id",homeId).eq("resident_id",userId).maybeSingle();
    if(error)return { status:503, body:{error:"Unable to load appointment"} };if(!row)return { status:404, body:{error:"Request not found"} };
    if(!row.scheduled_at||Date.parse(row.scheduled_at)!==Date.parse(scheduled_at)||Date.parse(row.scheduled_end_at)!==Date.parse(scheduled_end_at)||Date.parse(row.scheduled_end_at)<=Date.now()||["completed","resolved","verified","closed","cancelled","canceled"].includes(row.status))return { status:409, body:{error:"Appointment changed or expired. Refresh before responding."} };
    const target=decision==="confirm"?"confirmed":"rescheduling_requested";
    if(row.appointment_status===target)return { status:200, body:{ok:true,applied:false,appointment_status:target} };
    if(!row.updated_at||Date.parse(row.updated_at)!==Date.parse(expected_updated_at))return { status:409, body:{error:"Appointment changed. Refresh before responding."} };
    if(decision==="confirm"&&!await verifiedMaintenanceAssignee(estateId,row.assigned_to))return { status:409, body:{error:"Professional is no longer available. Contact Facility."} };
    if(!appointmentResponseAllowed(row.appointment_status,decision))return { status:409, body:{error:"Appointment is not awaiting this response."} };
    const now=new Date().toISOString();
    const query=supabaseAdmin.from("maintenance_requests").update({appointment_status:target,updated_at:now}).eq("id",row.id).eq("estate_id",estateId).eq("home_id",homeId).eq("resident_id",userId).eq("appointment_status",row.appointment_status);
    const result=await (row.updated_at?query.eq("updated_at",row.updated_at):query.is("updated_at",null)).eq("status",row.status).select("id").maybeSingle();
    if(result.error)return { status:503, body:{error:"Unable to save appointment response"} };if(!result.data)return { status:409, body:{error:"Appointment changed. Refresh before responding."} };
    const eventType="maintenance.appointment_"+target;
    const {error:timelineError}=await supabaseAdmin.from("maintenance_request_timeline").insert({maintenance_request_id:row.id,estate_id:estateId,actor_id:userId,action:eventType.replace(".","_"),from_status:row.status,to_status:row.status,note:typeof reason==="string"?reason.trim()||null:null,metadata:{appointment_status:target,scheduled_at:row.scheduled_at,scheduled_end_at:row.scheduled_end_at}} as any);
    const summary=decision==="confirm"?"Resident confirmed maintenance appointment.":"Resident requested rescheduling.";
    void publishSourceIntelligenceEvent({source:"consumer",surface:"consumer",event_type:eventType,category:"maintenance",estate_id:estateId,home_id:homeId,actor_id:userId,entity_type:"maintenance_request",entity_id:row.id,entity_label:row.title||"Maintenance request",severity:"info",title:"Maintenance appointment response",summary,payload:{appointment_status:target,scheduled_at:row.scheduled_at,scheduled_end_at:row.scheduled_end_at},occurred_at:now},{source_table:"maintenance_requests",source_event_id:row.id+":"+randomUUID()});
    try{await notifyUsers(await listEstateOpsUserIds(estateId),{estate_id:estateId,home_id:homeId,title:"Maintenance appointment",message:summary,entity_id:row.id,entity_type:"maintenance"});}catch{console.error("Appointment notification failed",row.id);}
    return { status:200, body:{ok:true,applied:true,appointment_status:target,timeline_recorded:!timelineError} };
  }catch{return {status:503,body:{error:"Unable to respond to appointment"}};}
}

export async function getMaintenanceTimeline(req: AuthReq, res: Response) {
  try {
    const { estateId } = await resolveEstateAndHome(req, null);
    if (!estateId) return res.status(400).json({ error: "No estate linked" });
    const { data: request } = await supabaseAdmin.from("maintenance_requests").select("id").eq("id", req.params.id).eq("estate_id", estateId).maybeSingle();
    if (!request) return res.status(404).json({ error: "Not found" });
    const { data, error } = await supabaseAdmin.from("maintenance_request_timeline").select("*").eq("maintenance_request_id", request.id).order("created_at", { ascending: true }).limit(200);
    if (error) return res.status(500).json({ error: "Unable to load maintenance history" });
    return res.json({ ok: true, items: data || [] });
  } catch {
    return res.status(500).json({ error: "Unable to load maintenance history" });
  }
}


const MAINTENANCE_WORKFORCE_ROLES = new Set(["owner","admin","manager","estate_admin","facility_manager","maintenance_operator"]);
export async function verifiedMaintenanceAssignee(estateId:string,assignee:unknown){
  if(typeof assignee!=="string"||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(assignee))return null;
  const {data:members,error:memberError}=await supabaseAdmin.from("estate_memberships").select("role,maintenance_specialization").eq("estate_id",estateId).eq("user_id",assignee).eq("status","active");
  if(memberError)throw new Error("Unable to verify Facility assignment");
  const membership=(members||[]).find((m:any)=>MAINTENANCE_WORKFORCE_ROLES.has(String(m.role)));
  if(!membership)return null;
  const {data:user,error:userError}=await supabaseAdmin.from("users").select("id,full_name,avatar_url,profile_image_url,account_status").eq("id",assignee).eq("account_status","active").maybeSingle();
  if(userError)throw new Error("Unable to verify Facility identity");
  if(!user)return null;
  const name=String(user.full_name||"").trim();
  const rawAvatar=String(user.avatar_url||user.profile_image_url||"");
  let avatar:string|null=null;
  try{const url=new URL(rawAvatar);const origin=new URL(process.env.SUPABASE_URL||"").origin;if(url.origin===origin&&url.pathname.startsWith("/storage/v1/object/public/profile-avatars/"))avatar=url.href;}catch{}
  return {id:user.id,display_name:name||null,avatar_url:avatar,role:String(membership.role),specialization:membership.maintenance_specialization||null,verified:true};
}
/** Resident-only projection. Never expose internal timeline notes, actor IDs or raw evidence metadata. */
export async function getResidentMaintenanceDetail(req: AuthReq, res: Response) {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    const { estateId, homeId } = await resolveEstateAndHome(req, null);
    if (!estateId || !homeId) return res.status(400).json({ error: "Select a home first." });
    const { data: membership, error: membershipError } = await supabaseAdmin.from("home_memberships").select("id").eq("home_id", homeId).eq("user_id", userId).eq("status", "active").maybeSingle();
    if (membershipError) return res.status(503).json({error:"Unable to verify home access"});
    if (!membership) return res.status(404).json({error:"Request not found"});
    const { data: row, error } = await supabaseAdmin.from("maintenance_requests").select("*").eq("id", req.params.id).eq("estate_id", estateId).eq("home_id", homeId).eq("resident_id", userId).maybeSingle();
    if (error) return res.status(503).json({error:"Unable to load request"});
    if (!row) return res.status(404).json({error:"Request not found"});
    const { data: timeline, error: timelineError } = await supabaseAdmin.from("maintenance_request_timeline").select("id,action,from_status,to_status,created_at").eq("maintenance_request_id", row.id).eq("estate_id", estateId).order("created_at", {ascending:true}).limit(200);
    if (timelineError) return res.status(503).json({error:"Unable to load request history"});
    const safeStatus = (value: unknown) => typeof value === "string" && /^[a-z_ ]{1,40}$/i.test(value) ? value : null;
    const items = (timeline || []).map((event: any) => ({ id:event.id, from_status:safeStatus(event.from_status), to_status:safeStatus(event.to_status), action:String(event.action||"").startsWith("maintenance_appointment_")?String(event.action).slice("maintenance_".length):event.action === "maintenance_created" ? "created" : event.action === "maintenance_assigned" ? "assigned" : event.action === "maintenance_updated" ? "updated" : ["resident_verified","resident_reported_unresolved"].includes(event.action) ? event.action : "status_changed", created_at:event.created_at }));
    let room: {id:string;name:string}|null=null;
    if(row.room_id){const result=await supabaseAdmin.from("rooms").select("id,name").eq("id",row.room_id).eq("estate_id",estateId).eq("home_id",homeId).maybeSingle();if(result.error)return res.status(503).json({error:"Unable to load request room"});room=result.data||null;}
    const technician=await verifiedMaintenanceAssignee(estateId,row.assigned_to);
    const communication=(await projectMaintenanceCommunication([row],String(userId),estateId,req.oisContext?.surface)).get(row.id);
    return res.json({ request: {
      ...(communication ? {communication} : {}),
      room,technician,scheduled_at:row.scheduled_at||null,scheduled_end_at:row.scheduled_end_at||null,appointment_status:row.appointment_status||null,
      id:row.id, title:row.title, description:row.description, category:row.category, priority:row.priority, status:row.status, created_at:row.created_at, updated_at:row.updated_at,
      assigned: Boolean(row.assigned_to), accepted_at:row.accepted_at || null, completed_at:row.completed_at || null, verified_at:row.verified_at || null, closed_at:row.closed_at || null, cancelled_at:row.cancelled_at || null,
      completion_summary:row.completion_summary || null, evidence_count:Array.isArray(row.completion_proof)?row.completion_proof.length:0, verified_by_resident:row.verified_by_resident === true, resident_rating:row.resident_rating ?? null, resident_feedback:row.resident_feedback ?? null
    }, items });
  } catch (e: any) {
    const status = e?.statusCode === 403 || e?.statusCode === 404 ? 404 : 500;
    return res.status(status).json({error:status===404?"Request not found":"Unable to load maintenance request"});
  }
}


/** A resident may confirm their own completed request, or report that it remains unresolved. */
export async function executeResidentMaintenanceReview(input:{userId:string;estateId:string;homeId:string;requestId:string;decision:unknown;rating?:unknown;feedback?:unknown;expectedUpdatedAt?:string}) {
    const {userId,estateId,homeId,requestId,decision,feedback}=input;
    const rating=input.rating as number|null|undefined;
    if(!userId||!estateId||!homeId||!requestId)return {httpStatus:400,body:{error:"Maintenance context required."}};
    const {data:membership,error:membershipError}=await supabaseAdmin.from("home_memberships").select("id").eq("home_id",homeId).eq("user_id",userId).eq("status","active").maybeSingle();
    if(membershipError)return {httpStatus:503,body:{error:"Unable to verify home access"}};
    if(!membership)return {httpStatus:404,body:{error:"Request not found"}};
    if((decision!=="resolved"&&decision!=="unresolved")|| (rating!=null&&(!Number.isInteger(rating)||rating<1||rating>5)) || (feedback!=null&&(typeof feedback!=="string"||feedback.length>2000)) || (decision==="unresolved"&&!String(feedback||"").trim()))return {httpStatus:400,body:{error:"Provide a valid decision, optional rating from 1 to 5, and a description if unresolved."}};
    const {data:row,error}=await supabaseAdmin.from("maintenance_requests").select("*").eq("id",requestId).eq("estate_id",estateId).eq("home_id",homeId).eq("resident_id",userId).maybeSingle();
    if(error)return {httpStatus:503,body:{error:"Unable to load request"}};
    if(!row)return {httpStatus:404,body:{error:"Request not found"}};
    if(input.expectedUpdatedAt!==undefined&&row.updated_at!==input.expectedUpdatedAt)return {httpStatus:409,body:{error:"Request changed. Refresh before reviewing."}};
    if(row.status==="verified"&&decision==="resolved"&&row.verified_by_resident===true)return {httpStatus:200,body:{ok:true,applied:false,status:"verified"}};
    if(!["completed","resolved"].includes(String(row.status)))return {httpStatus:409,body:{error:"Only completed requests can be reviewed. Refresh the request."}};
    const now=new Date().toISOString();
    const target=decision==="resolved"?"verified":"open";
    const patch={status:target,verified_by_resident:decision==="resolved",verified_at:decision==="resolved"?now:null,resident_rating:rating??null,resident_feedback:String(feedback||"").trim()||null,updated_at:now,...(decision==="unresolved"?{completed_at:null,closed_at:null,completion_summary:null,completion_proof:[],accepted_at:null,assigned_to:null,scheduled_at:null,scheduled_end_at:null,appointment_status:null}: {scheduled_at:null,scheduled_end_at:null,appointment_status:row.scheduled_at||row.scheduled_end_at?"cancelled":row.appointment_status||null})};
    const updateQuery=supabaseAdmin.from("maintenance_requests").update(patch).eq("id",row.id).eq("estate_id",estateId).eq("home_id",homeId).eq("resident_id",userId).eq("status",row.status);
    const {data:updated,error:updateError}=await (row.updated_at ? updateQuery.eq("updated_at",row.updated_at) : updateQuery.is("updated_at",null)).select("id,status").maybeSingle();
    if(updateError)return {httpStatus:503,body:{error:"Unable to save review"}};
    if(!updated)return {httpStatus:409,body:{error:"Request changed. Refresh before reviewing."}};
    const action=decision==="resolved"?"resident_verified":"resident_reported_unresolved";
    const {error:timelineError}=await supabaseAdmin.from("maintenance_request_timeline").insert({maintenance_request_id:row.id,estate_id:estateId,actor_id:userId,action,from_status:row.status,to_status:target,note:String(feedback||"").trim()||null,metadata:{rating:rating??null,retired_visit:row.scheduled_at||row.scheduled_end_at?{scheduled_at:row.scheduled_at,scheduled_end_at:row.scheduled_end_at,appointment_status:row.appointment_status,reason:"resident_review"}:null}} as any);
    if(timelineError)console.error("resident maintenance review timeline write failed",row.id);
    void publishSourceIntelligenceEvent({source:"consumer",surface:"consumer",event_type:`maintenance.${action}`,category:"maintenance",estate_id:estateId,home_id:homeId,actor_id:userId,entity_type:"maintenance_request",entity_id:row.id,entity_label:row.title||"Maintenance request",severity:decision==="resolved"?"info":"attention",title:decision==="resolved"?"Resident confirmed resolution":"Resident reported unresolved work",summary:"Resident reviewed completed maintenance.",payload:{status:target},occurred_at:now},{source_table:"maintenance_requests",source_event_id:`${row.id}:${action}:${now}`});
    try { const ops=await listEstateOpsUserIds(estateId); await notifyUsers(ops,{estate_id:estateId,home_id:homeId,title:"Maintenance review",message:decision==="resolved"?"Resident confirmed resolution.":"Resident reported that work remains unresolved.",entity_id:row.id,entity_type:"maintenance"}); } catch { console.error("resident maintenance review notification failed",row.id); }
    return {httpStatus:200,body:{ok:true,applied:true,status:target,timeline_recorded:!timelineError}};

}

export async function reviewResidentMaintenance(req: AuthReq, res: Response) {
  try {
    const userId=req.user?.id;
    if(!userId)return res.status(401).json({error:"Unauthorized"});
    const {estateId,homeId}=await resolveEstateAndHome(req,null);
    if(!estateId||!homeId)return res.status(400).json({error:"Select a home first."});
    const {decision,rating,feedback}=req.body||{};
    const result=await executeResidentMaintenanceReview({userId,estateId,homeId,requestId:req.params.id,decision,rating,feedback});
    return res.status(result.httpStatus).json(result.body);
  }catch(e:any){return res.status(e?.statusCode===403||e?.statusCode===404?404:500).json({error:"Unable to review maintenance request"});}
}

// Resident media is stored in a private bucket, never as a client-supplied URL.
const MAINTENANCE_MEDIA_BUCKET = "maintenance-private";
const MEDIA_TYPES: Record<string,string> = {"image/jpeg":"jpg","image/png":"png","image/webp":"webp","application/pdf":"pdf"};
async function residentMediaScope(req: AuthReq) {
  const {estateId,homeId,membershipId}=await resolveEstateAndHome(req,null);
  if(!req.user?.id||!estateId||!homeId||!membershipId)return null;
  const {data,error}=await supabaseAdmin.from("maintenance_requests").select("id,status").eq("id",req.params.id).eq("estate_id",estateId).eq("home_id",homeId).eq("resident_id",req.user.id).maybeSingle();
  if(error)throw new Error("Request lookup failed");
  return data?{estateId,homeId,id:data.id,status:data.status}:null;
}
async function facilityMediaScope(req:AuthReq) {
  const userId=req.user?.id;
  const estateId=req.oisContext?.estate_id||req.user?.estate_id;
  if(!userId||!estateId)return null;
  const {data:members,error:memberError}=await supabaseAdmin.from("estate_memberships").select("role").eq("estate_id",estateId).eq("user_id",userId).eq("status","active");
  if(memberError)throw new Error("Staff access lookup failed");
  if(!(members||[]).some((member:any)=>MAINTENANCE_WORKFORCE_ROLES.has(String(member.role).toLowerCase())))return null;
  const {data,error}=await supabaseAdmin.from("maintenance_requests").select("id,status,home_id,assigned_to").eq("id",req.params.id).eq("estate_id",estateId).maybeSingle();
  if(error)throw new Error("Request lookup failed");
  if(!data?.home_id)return null;
  const manages=(members||[]).some((member:any)=>["owner","admin","manager","estate_admin","facility_manager"].includes(String(member.role).toLowerCase()));
  if(!manages&&String(data.assigned_to)!==String(userId))return null;
  return {estateId,homeId:data.home_id,id:data.id,status:data.status};
}
export async function uploadResidentMaintenanceMedia(req:AuthReq,res:Response) {
  return uploadMaintenanceMedia(req,res,"resident");
}
export async function uploadFacilityMaintenanceMedia(req:AuthReq,res:Response) {
  return uploadMaintenanceMedia(req,res,"completion");
}
async function uploadMaintenanceMedia(req:AuthReq,res:Response,kind:"resident"|"completion") {
  try {
    const scope=kind==="resident"?await residentMediaScope(req):await facilityMediaScope(req);
    if(!scope)return res.status(404).json({error:"Request not found"});
    if(["verified","closed","cancelled","canceled"].includes(String(scope.status)))return res.status(409).json({error:"Request is closed"});
    const {mime_type,content_base64}=req.body||{};
    if(typeof mime_type!=="string"||!Object.prototype.hasOwnProperty.call(MEDIA_TYPES,mime_type)||typeof content_base64!=="string"||content_base64.length>7000000||! /^[A-Za-z0-9+/]+={0,2}$/.test(content_base64))return res.status(400).json({error:"Provide a JPEG, PNG, WebP or PDF up to 5 MB"});
    const bytes=Buffer.from(content_base64,"base64");
    if(!bytes.length||bytes.length>5*1024*1024)return res.status(400).json({error:"Invalid file size"});
    const valid=mime_type==="image/jpeg"?bytes.subarray(0,3).equals(Buffer.from([255,216,255])):mime_type==="image/png"?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):mime_type==="image/webp"?bytes.subarray(0,4).toString()==="RIFF"&&bytes.subarray(8,12).toString()==="WEBP":bytes.subarray(0,5).toString()==="%PDF-";
    if(!valid)return res.status(400).json({error:"File content does not match its type"});
    const prefix=scope.estateId+"/"+scope.homeId+"/"+scope.id+"/"+kind+"/";
    const name=require("crypto").randomUUID()+"."+MEDIA_TYPES[mime_type];
    const {data:existing,error:listError}=await supabaseAdmin.storage.from(MAINTENANCE_MEDIA_BUCKET).list(prefix.slice(0,-1),{limit:21});
    if(listError)return res.status(503).json({error:"Media storage unavailable"});
    if((existing||[]).length>=20)return res.status(409).json({error:"Request attachment limit reached"});
    const {error}=await supabaseAdmin.storage.from(MAINTENANCE_MEDIA_BUCKET).upload(prefix+name,bytes,{contentType:mime_type,upsert:false});
    if(error)return res.status(503).json({error:"Unable to upload evidence"});
    return res.status(201).json({id:name,mime_type});
  }catch(e:any){return res.status(e?.statusCode===403||e?.statusCode===404?404:503).json({error:"Unable to upload maintenance evidence"});}
}
export async function listResidentMaintenanceMedia(req:AuthReq,res:Response) {
  try {
    const scope=await residentMediaScope(req);
    if(!scope)return res.status(404).json({error:"Request not found"});
    const prefix=scope.estateId+"/"+scope.homeId+"/"+scope.id+"/";
    const items:any[]=[];
    for(const kind of ["resident","completion"]){
      const {data,error}=await supabaseAdmin.storage.from(MAINTENANCE_MEDIA_BUCKET).list(prefix+kind,{limit:100});
      if(error)return res.status(503).json({error:"Media storage unavailable"});
      for(const object of data||[]){
        if(!/^[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/i.test(object.name))continue;
        const signed=await supabaseAdmin.storage.from(MAINTENANCE_MEDIA_BUCKET).createSignedUrl(prefix+kind+"/"+object.name,60);
        if(signed.error||!signed.data?.signedUrl)return res.status(503).json({error:"Unable to retrieve evidence"});
        items.push({id:object.name,kind,url:signed.data.signedUrl,expires_in:60});
      }
    }
    res.set("Cache-Control","private, no-store");
    return res.json({items});
  }catch(e:any){return res.status(e?.statusCode===403||e?.statusCode===404?404:503).json({error:"Unable to retrieve maintenance evidence"});}
}
