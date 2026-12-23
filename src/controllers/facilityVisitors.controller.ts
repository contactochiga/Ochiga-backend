// src/controllers/facilityVisitors.controller.ts
import { Request, Response } from "express";
import { supabaseAdmin } from "../supabase/supabaseClient";
import { normalizeNotificationRouting, routingColumns } from "../services/notifications/notificationRoutingService";
import { visitorCredentialValid } from "../services/visitorAccessTransition";
import { applyVisitorLifecycle, hasVisitorGateAuthority, readVisitorHomeLabel, readVisitorTimeline, recordVisitorCodeCheck, visitorResponseRow } from "../services/visitorLifecycle";
import { sendPublicApiError, createPublicApiError } from "../services/publicApi";

type AuthReq = Request & { user?: { id: string; estate_id?: string; role?: string } };

async function resolveEstateId(req: AuthReq): Promise<string> {
  const userId=req.user?.id;
  if(!userId)throw createPublicApiError(401,"unauthenticated","Not authenticated");
  // A selected facility estate is explicit. Never pick a random first
  // membership for an operator with multiple estates.
  const requested=(req as any).oisContext?.estate_id || req.headers?.["x-oyi-estate-id"];
  const estateId=typeof requested==="string"&&requested.trim()?requested.trim():req.user?.estate_id;
  if(!estateId||!await hasVisitorGateAuthority(req.user,estateId))throw createPublicApiError(403,"visitor_gate_authority_required","Current gate authority in the selected estate is required.");
  return estateId;
}

function parseBool(v: any) {
  if (v === true) return true;
  const s = String(v || "").toLowerCase();
  return s === "1" || s === "true" || s === "yes";
}

function utcDayRange(d = new Date()) {
  const start = new Date(d);
  start.setUTCHours(0, 0, 0, 0);

  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);

  return { startISO: start.toISOString(), endISO: end.toISOString() };
}

/**
 * FACILITY: GET /facility/visitors?today=true&status=active
 * Reads from visitor_access (your real table with data).
 */
export async function listFacilityVisitors(req: AuthReq, res: Response) {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });

    const estateId = await resolveEstateId(req);

    const today = parseBool(req.query.today);
    const status = String(req.query.status || "").trim();

    let q = supabaseAdmin
      .from("visitor_access")
      .select("*")
      .eq("estate_id", estateId)
      .order("created_at", { ascending: false });

    if (status==="pending") q=q.in("status",["active","pending"]).gt("expires_at",new Date().toISOString());
    else if(status) q=q.eq("status", status);

    if (today) {
      const { startISO, endISO } = utcDayRange();
      q = q.gte("created_at", startISO).lt("created_at", endISO);
    }

    const { data, error } = await q;

    if (error) throw createPublicApiError(503,"visitor_lookup_failed","Visitor records could not be retrieved.");

    const items=(data||[]).filter(row=>row.estate_id===estateId&&row.home_id);
    const ids=[...new Set(items.map(row=>row.home_id))];
    const homes=ids.length?await supabaseAdmin.from("homes").select("id,name,block,unit").eq("estate_id",estateId).in("id",ids):{data:[],error:null};
    const byId=new Map((homes.data||[]).map(home=>[home.id,home]));
    return res.json({visitors:items.map(row=>({...visitorResponseRow(row),home:!homes.error?byId.get(row.home_id)||null:null}))});
  } catch (e: any) {
    return sendPublicApiError(res,e,{statusCode:500,code:"facility_visitor_list_failed",message:"Visitor operation could not be completed."},{operation:"facility.visitor.list",actor_id:req.user?.id});
  }
}

/**
 * FACILITY: POST /facility/visitors/verify  { code }
 * Estate-scoped code verification.
 */
export async function verifyVisitorCodeFacility(req: AuthReq, res: Response) {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });
    const estateId = await resolveEstateId(req);

    const code=typeof req.body?.code==="string"?req.body.code.trim():"";
    if(!/^\d{4,12}$/.test(code))throw createPublicApiError(400,"code_required","Enter a valid visitor code.");
    const {data,error}=await supabaseAdmin.from("visitor_access").select("*").eq("estate_id",estateId).eq("access_code",code).maybeSingle();
    if(error||!data||data.estate_id!==estateId||!data.home_id||!visitorCredentialValid(data))throw createPublicApiError(404,"invalid_access_code","Invalid or expired access code");
    const home=await readVisitorHomeLabel(data);
    if(!home)throw createPublicApiError(404,"invalid_access_code","Visitor destination could not be verified.");
    const check_recorded=await recordVisitorCodeCheck(data,req.user.id);
    return res.json({valid:true,visitor:{...visitorResponseRow(data),home},check_recorded});
  } catch (e: any) {
    return sendPublicApiError(res,e,{statusCode:500,code:"facility_visitor_verify_failed",message:"Visitor operation could not be completed."},{operation:"facility.visitor.verify",actor_id:req.user?.id});
  }
}

/**
 * FACILITY: PATCH /facility/visitors/:id  { status }
 */
export async function updateVisitorStatusFacility(req: AuthReq, res: Response) {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });
    const estateId = await resolveEstateId(req);

    const id = String(req.params.id || "");
    const status = String(req.body?.status || "").trim();
    if (!id) return res.status(400).json({ error: "id is required" });
    if (!status) return res.status(400).json({ error: "status is required" });

    const {data,error}=await supabaseAdmin.from("visitor_access").select("*").eq("id",id).eq("estate_id",estateId).maybeSingle();
    if(error)throw createPublicApiError(503,"visitor_lookup_failed","Visitor could not be verified.");
    if(!data||data.estate_id!==estateId||!data.home_id)throw createPublicApiError(404,"visitor_not_found","Visitor not found.");
    const home=await readVisitorHomeLabel(data);
    if(!home)throw createPublicApiError(409,"visitor_home_unavailable","Visitor destination could not be verified.");
    const result=await applyVisitorLifecycle(data,status,req.user.id,"facility");
    return res.json({ok:true,visitor:{...visitorResponseRow(result.row),home},analytics:result.analytics,durationMinutes:result.durationMinutes,effects_complete:result.effectsComplete});
  } catch (e: any) {
    return sendPublicApiError(res,e,{statusCode:500,code:"facility_visitor_update_failed",message:"Visitor operation could not be completed."},{operation:"facility.visitor.update",actor_id:req.user?.id});
  }
}

/**
 * FACILITY: GET /facility/visitors/:id/timeline
 */
export async function getVisitorTimelineFacility(req: AuthReq, res: Response) {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });
    const estateId = await resolveEstateId(req);
    const id = String(req.params.id || "").trim();
    if (!id) return res.status(400).json({ error: "id is required" });

    const { data: row, error } = await supabaseAdmin
      .from("visitor_access")
      .select("*")
      .eq("id", id)
      .eq("estate_id", estateId)
      .maybeSingle();
    if (error) throw createPublicApiError(503,"visitor_lookup_failed","Visitor records could not be retrieved.");
    if (!row?.id) return res.status(404).json({ error: "Visitor not found" });

    const evidence=await readVisitorTimeline(row);
    const home=await readVisitorHomeLabel(row);
    return res.json({ok:true,visitor:{...visitorResponseRow(row),home},timeline:evidence.timeline,timeline_complete:evidence.timeline_complete});
  } catch (e: any) {
    return sendPublicApiError(res,e,{statusCode:500,code:"facility_visitor_timeline_failed",message:"Visitor operation could not be completed."},{operation:"facility.visitor.timeline",actor_id:req.user?.id});
  }
}

/**
 * FACILITY: POST /facility/visitors/actions/lockdown
 * body: { mode?: "partial" | "emergency" }
 */
export async function triggerLockdownFacility(req: AuthReq, res: Response) {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });
    const estateId = await resolveEstateId(req);
    const mode = String(req.body?.mode || "partial").toLowerCase() === "emergency" ? "emergency" : "partial";
    const now = new Date().toISOString();

    const { data: users } = await supabaseAdmin
      .from("estate_memberships")
      .select("user_id,role,status")
      .eq("estate_id", estateId)
      .eq("status", "active");

    const targetRoles = new Set(["owner", "admin", "manager", "security", "estate_admin", "operator"]);
    const recipients = Array.from(
      new Set((users || []).filter((u: any) => targetRoles.has(String(u.role || ""))).map((u: any) => String(u.user_id)))
    );

    if (recipients.length) {
      await supabaseAdmin.from("notifications").insert(
        recipients.map((uid) => {
          const notification = {
          user_id: uid,
          estate_id: estateId,
          type: "security",
          title: mode === "emergency" ? "Emergency Lockdown Activated" : "Lockdown Activated",
          message: "Visitor access controls have been switched to lockdown mode.",
          payload: { mode, source: "facility_visitors", at: now },
          status: "unread",
          created_at: now,
          };
          return { ...notification, ...routingColumns(normalizeNotificationRouting({ ...notification, routing: { source_type: "incident", destination: "attention", actionability: "acknowledge", attention_eligible: true, queue_eligible: false, acknowledgement_required: true } })) };
        }) as any
      );
    }

    return res.json({
      ok: true,
      mode,
      activated_at: now,
      recipients: recipients.length,
    });
  } catch (e: any) {
    return sendPublicApiError(res,e,{statusCode:500,code:"facility_visitor_lockdown_failed",message:"Visitor operation could not be completed."},{operation:"facility.visitor.lockdown",actor_id:req.user?.id});
  }
}

/**
 * FACILITY: GET /facility/visitors/reports/export?today=true&format=json|csv
 */
export async function exportVisitorReportFacility(req: AuthReq, res: Response) {
  try {
    if (!req.user?.id) return res.status(401).json({ error: "Unauthorized" });
    const estateId = await resolveEstateId(req);
    const today = parseBool(req.query.today);
    const format = String(req.query.format || "json").toLowerCase();

    let q = supabaseAdmin
      .from("visitor_access")
      .select("*")
      .eq("estate_id", estateId)
      .order("created_at", { ascending: false })
      .limit(2000);

    if (today) {
      const { startISO, endISO } = utcDayRange();
      q = q.gte("created_at", startISO).lt("created_at", endISO);
    }

    const { data, error } = await q;
    if (error) throw createPublicApiError(503,"visitor_lookup_failed","Visitor records could not be retrieved.");
    const rows = (data || []).filter(row=>row.estate_id===estateId&&row.home_id).map(row=>visitorResponseRow(row));

    const summary = rows.reduce(
      (acc: Record<string, number>, r: any) => {
        const s = String(r?.status || "active").toLowerCase();
        acc[s] = (acc[s] || 0) + 1;
        acc.total = (acc.total || 0) + 1;
        return acc;
      },
      { total: 0 }
    );

    if (format === "csv") {
      const header = ["id", "visitor_name", "visitor_phone", "purpose", "status", "created_at", "expires_at"];
      const lines = [header.join(",")];
      for (const r of rows as any[]) {
        const line = [
          r.id,
          `"${String(r.visitor_name || "").replace(/"/g, '""')}"`,
          `"${String(r.visitor_phone || "").replace(/"/g, '""')}"`,
          `"${String(r.purpose || "").replace(/"/g, '""')}"`,
          r.status || "",
          r.created_at || "",
          r.expires_at || "",
        ];
        lines.push(line.join(","));
      }
      const csv = lines.join("\n");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename=\"visitor-report-${today ? "today" : "all"}.csv\"`);
      return res.status(200).send(csv);
    }

    return res.json({
      ok: true,
      scope: today ? "today" : "all",
      summary,
      visitors: rows,
      generated_at: new Date().toISOString(),
    });
  } catch (e: any) {
    return sendPublicApiError(res,e,{statusCode:500,code:"facility_visitor_report_failed",message:"Visitor operation could not be completed."},{operation:"facility.visitor.report",actor_id:req.user?.id});
  }
}
