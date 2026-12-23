import { visitorSecurityContacts } from "../services/securityDeskCommunication";
import { openSecurityDeskThread } from "./messagesController";
import type { VisitorTransitionSnapshot } from "../services/visitorAccessTransition";
// src/controllers/visitorController.ts
import { Request, Response } from "express";
import { supabaseAdmin } from "../supabase/supabaseClient";
import { generateAccessCode } from "../services/codeService";
import { createPublicApiError, sendPublicApiError } from "../services/publicApi";
import { visitorCredentialValid } from "../services/visitorAccessTransition";
import { applyVisitorLifecycle, hasVisitorGateAuthority, hasVisitorHomeAuthority, ownsVisitorPass, readVisitorHomeLabel, readVisitorTimeline, recordVisitorCodeCheck, recordVisitorCreated, visitorResponseRow } from "../services/visitorLifecycle";

const DEFAULT_EXPIRES_HOURS = Number(process.env.VISITOR_DEFAULT_EXPIRES_HOURS || 12);

function readUserContext(req: Request) {
  const user = (req as any).user;
  // Once the membership-checked context resolver runs, a null home/estate
  // is meaningful. Never restore an unverified claim from req.user.
  const context = (req as any).oisContext;
  return {user,userId:String(user?.id||""),estateId:context ? context.estate_id : user?.estate_id||user?.estateId||null,homeId:context ? context.home_id : user?.home_id||user?.homeId||null};
}
function requireUserContext(req:Request){
 const ctx=readUserContext(req);
 if(!ctx.userId)throw createPublicApiError(401,"unauthenticated","Not authenticated");
 if(!ctx.estateId||!ctx.homeId)throw createPublicApiError(403,"missing_home_context","Select your authorised home first.");
 return ctx;
}

async function authorizeVisitorForUser(visitorId:string,ctx:ReturnType<typeof readUserContext>,permission:"visitors.create"|"visitors.manage"="visitors.create",gateOnly=false){
 if(!ctx.userId)throw createPublicApiError(401,"unauthenticated","Not authenticated");
 if(!ctx.estateId)throw createPublicApiError(403,"missing_estate_context","Select the authorised estate first.");
 const gate=await hasVisitorGateAuthority(ctx.user,ctx.estateId);
 if(gateOnly&&!gate)throw createPublicApiError(403,"visitor_gate_authority_required","Current gate authority is required.");
 if(!gate&&!await hasVisitorHomeAuthority(ctx.user,ctx.estateId,ctx.homeId,permission))throw createPublicApiError(403,"visitor_access_denied","Visitor home authority is required.");
 let query=supabaseAdmin.from("visitor_access").select("*").eq("id",visitorId).eq("estate_id",ctx.estateId);
 if(!gate)query=query.eq("home_id",ctx.homeId);
 const {data,error}=await query.maybeSingle();
 if(error)throw createPublicApiError(503,"visitor_lookup_failed","Visitor could not be verified.");
 if(!data||String(data.estate_id)!==String(ctx.estateId)||!data.home_id||(!gate&&(String(data.home_id)!==String(ctx.homeId)||!ownsVisitorPass(data,ctx.userId))))throw createPublicApiError(404,"visitor_not_found","Visitor not found.");
 return {row:data,gate};
}

/**
 * CREATE VISITOR
 * - estate/home context comes from req.user (Option A)
 * - body only carries visitor details
 */
export async function createVisitor(req: Request, res: Response) {
  return createVisitorRecord(req, res);
}

// Server-only entry point. Never accept a governed identifier from the HTTP body.
export async function createGovernedVisitor(req: Request, res: Response, visitorId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(visitorId)) throw new Error("Invalid governed visitor identifier");
  return createVisitorRecord(req, res, visitorId);
}

async function createVisitorRecord(req: Request, res: Response, governedId?: string) {
  const ctx = readUserContext(req);
  try {
    const { userId, estateId, homeId, user } = requireUserContext(req);
    if (!await hasVisitorHomeAuthority(user,estateId,homeId)) throw createPublicApiError(403,"visitor_access_denied","Current visitor creation permission in this home is required.");

    const {
      name,
      phone,
      purpose,
      navigation_mode, // optional
      expires_hours,   // optional
    } = req.body || {};

    const visitorName=typeof name==="string"?name.trim():"";
    const visitorPhone=typeof phone==="string"?phone.trim().replace(/[ ()-]/g,""):"";
    const visitorPurpose=typeof purpose==="string"?purpose.trim():"";
    const hours=expires_hours===undefined||expires_hours===null?DEFAULT_EXPIRES_HOURS:Number(expires_hours);
    if(!visitorName||visitorName.length>80||/[\p{Cc}\p{Cf}]/u.test(visitorName))throw createPublicApiError(400,"visitor_name_invalid","A visitor name of 1–80 characters is required.");
    if(!/^\+?\d{7,15}$/.test(visitorPhone))throw createPublicApiError(400,"visitor_phone_invalid","Enter a valid visitor phone number.");
    if(visitorPurpose.length>240||/[\p{Cc}\p{Cf}]/u.test(visitorPurpose))throw createPublicApiError(400,"visitor_purpose_invalid","Visitor purpose must be 240 characters or less.");
    if(!Number.isInteger(hours)||hours<1||hours>12)throw createPublicApiError(400,"visitor_expiry_invalid","Visitor access validity must be 1–12 whole hours.");
    if(navigation_mode&&navigation_mode!=="code")throw createPublicApiError(400,"visitor_navigation_unavailable","Only code-based visitor access is currently available.");
    const expiresAt=new Date(Date.now()+hours*3600000).toISOString();
    // Match conversational duplicate protection and avoid knowingly issuing
    // another unexpired token to the same owner/phone.
    const existing=await supabaseAdmin.from("visitor_access").select("id").eq("estate_id",estateId).eq("home_id",homeId).eq("created_by",userId).eq("visitor_phone",visitorPhone).in("status",["active","pending","approved"]).gt("expires_at",new Date().toISOString()).limit(1);
    if(existing.error)throw createPublicApiError(503,"visitor_lookup_failed","Existing visitor passes could not be verified.");
    if(existing.data?.length)throw createPublicApiError(409,"visitor_pass_exists","An unexpired pass already exists for this visitor phone.");
    // Application-level collision avoidance; DB uniqueness remains a later
    // migration gate. A duplicate code at verification always fails closed.
    let accessCode="";
    for(let attempt=0;attempt<5;attempt++){
     const candidate=await generateAccessCode();
     const lookup=await supabaseAdmin.from("visitor_access").select("id").eq("estate_id",estateId).eq("access_code",candidate).limit(1);
     if(lookup.error)throw createPublicApiError(503,"visitor_code_unavailable","Visitor code could not be generated safely.");
     if(!lookup.data?.length){accessCode=candidate;break;}
    }
    if(!accessCode)throw createPublicApiError(503,"visitor_code_unavailable","Visitor code could not be generated safely.");
    // Insert matching your actual visitor_access columns
    const { data, error } = await supabaseAdmin
      .from("visitor_access")
      .insert([
        {
          ...(governedId ? { id: governedId } : {}),
          estate_id: estateId,
          home_id: homeId,
          created_by: userId,
          resident_id: userId, // optional in table, but we set it (helps)
          visitor_name: visitorName,
          visitor_phone: visitorPhone,
          purpose: visitorPurpose || null,
          access_code: String(accessCode),
          status: "active",
          expires_at: expiresAt,
          navigation_mode: "code",
        },
      ])
      .select()
      .single();

    if (error) {
      throw createPublicApiError(500, "visitor_create_failed", "Visitor could not be created.");
    }

    // Durable record already exists. Notification delivery cannot turn
    // creation into a failed insert and invite duplicate retries.
    try { await recordVisitorCreated(data,userId); } catch { /* record remains authoritative */ }
    // No public guest-link verifier exists; a record UUID is not a usable
    // public credential. Only the authenticated owner sees the code.
    return res.json({ok:true,visitor:visitorResponseRow(data,true),link:null,code:accessCode,qr:null});
  } catch (err: any) {
    return sendPublicApiError(res, err, { statusCode: 500, code: "create_visitor_failed", message: "Create visitor failed." }, { operation: "visitor.create", actor_id: ctx.userId });
  }
}

/**
 * LIST MY VISITORS
 * - persistent consumer list for resident-created access requests
 */
export async function listMyVisitors(req: Request, res: Response) {
  const ctx = readUserContext(req);
  try {
    const { userId, estateId, homeId, user } = ctx;
    if (!userId) throw createPublicApiError(401, "unauthenticated", "Not authenticated");
    if (!estateId || !homeId) {
      return res.json({ items: [] });
    }

    if(!await hasVisitorHomeAuthority(user,estateId,homeId))throw createPublicApiError(403,"visitor_access_denied","Current visitor home authority is required.");
    const { data, error } = await supabaseAdmin
      .from("visitor_access")
      .select("*")
      .eq("estate_id", estateId)
      .eq("home_id", homeId)
      .or(`created_by.eq.${userId},resident_id.eq.${userId}`)
      .order("created_at", { ascending: false });

    if (error) throw createPublicApiError(500, "visitor_list_failed", "Visitor list could not be loaded.");

    return res.json({ items: (data || []).filter(row=>ownsVisitorPass(row,userId)).map(row=>visitorResponseRow(row,true)) });
  } catch (err: any) {
    return sendPublicApiError(res, err, { statusCode: 500, code: "list_my_visitors_failed", message: "List my visitors failed." }, { operation: "visitor.listMine", actor_id: ctx.userId });
  }
}

/**
 * VERIFY VISITOR BY CODE (estate-scoped)
 * - estateId comes from req.user
 */
export async function verifyVisitor(req:Request,res:Response) {
 const ctx=readUserContext(req);
 try {
   if(!await hasVisitorGateAuthority(ctx.user,ctx.estateId))throw createPublicApiError(403,"visitor_gate_authority_required","Current gate authority is required.");
   const code=typeof req.body?.code==="string"?req.body.code.trim():"";
   if(!/^\d{4,12}$/.test(code))throw createPublicApiError(400,"code_required","Enter a valid access code.");
   const {data,error}=await supabaseAdmin.from("visitor_access").select("*").eq("access_code",code).eq("estate_id",ctx.estateId).maybeSingle();
   if(error||!data?.home_id||!visitorCredentialValid(data))throw createPublicApiError(404,"invalid_access_code","Invalid or expired access code");
   const home=await readVisitorHomeLabel(data);
   if(!home)throw createPublicApiError(404,"invalid_access_code","Visitor destination could not be verified.");
   const check_recorded=await recordVisitorCodeCheck(data,ctx.userId);
   return res.json({valid:true,visitor:{...visitorResponseRow(data),home},check_recorded});
 }catch(err){return sendPublicApiError(res,err,{statusCode:500,code:"verify_visitor_failed",message:"Verify visitor failed."},{operation:"visitor.verify",actor_id:ctx.userId});}
}

async function changeVisitor(req:Request,res:Response,target:string,snapshot?:VisitorTransitionSnapshot) {
 const ctx=readUserContext(req);
 try{
  const id=String(req.params.id||"");
  if(!id)throw createPublicApiError(400,"id_required","id is required");
  const {row,gate}=await authorizeVisitorForUser(id,ctx,"visitors.manage",target==="entered"||target==="exited");
  if(snapshot&&(snapshot.estate_id!==row.estate_id||snapshot.home_id!==row.home_id||snapshot.visitor_name!==row.visitor_name||snapshot.status!==row.status||snapshot.expires_at!==row.expires_at))throw createPublicApiError(409,"visitor_state_conflict","Reviewed visitor pass changed.");
  // Preserve the original dedicated deny decision semantics. Revocation
  // of an already-approved pass requires a reviewed snapshot (or explicit
  // Facility status action); an old unreviewed deny must not undo approval.
  if(target==="denied"&&!snapshot&&!["active","pending","denied"].includes(row.status))throw createPublicApiError(409,"visitor_state_conflict","Review the current visitor status before requesting revocation.");
  const result=await applyVisitorLifecycle(row,target,ctx.userId,gate?"facility":"consumer",snapshot);
  return res.json({ok:true,visitor:visitorResponseRow(result.row,!gate),analytics:result.analytics,durationMinutes:result.durationMinutes,effects_complete:result.effectsComplete});
 }catch(err){return sendPublicApiError(res,err,{statusCode:500,code:"visitor_update_failed",message:"Visitor status could not be updated."},{operation:`visitor.${target}`,actor_id:ctx.userId,visitor_id:String(req.params.id||"")});}
}
export async function approveVisitor(req:Request,res:Response){return changeVisitor(req,res,"approved");}
export async function approveGovernedVisitor(req:Request,res:Response,snapshot:VisitorTransitionSnapshot){return changeVisitor(req,res,"approved",snapshot);}
export async function denyVisitor(req:Request,res:Response){return changeVisitor(req,res,"denied");}
export async function denyGovernedVisitor(req:Request,res:Response,snapshot:VisitorTransitionSnapshot){return changeVisitor(req,res,"denied",snapshot);}
export async function markEntry(req:Request,res:Response){return changeVisitor(req,res,"entered");}
export async function markExit(req:Request,res:Response){return changeVisitor(req,res,"exited");}

/**
 * GET VISITOR INFO
 */
export async function getVisitorInfo(req: Request, res: Response) {
  const ctx = readUserContext(req);
  try {
    const id=String(req.params.id||"");
    if(!id)throw createPublicApiError(400,"id_required","id is required");
    const {row,gate}=await authorizeVisitorForUser(id,ctx);
    const evidence=await readVisitorTimeline(row);
    // Return only an exact authorized pass, and do not expose a credential
    // if state/expiry changed while reading the timeline.
    const owner=ownsVisitorPass(row,ctx.userId)&&row.home_id===ctx.homeId&&await hasVisitorHomeAuthority(ctx.user,ctx.estateId,ctx.homeId);
    const latest=await supabaseAdmin.from("visitor_access").select("*").eq("id",row.id).eq("estate_id",row.estate_id).eq("home_id",row.home_id).maybeSingle();
    if(latest.error||!latest.data||latest.data.status!==row.status||latest.data.expires_at!==row.expires_at||latest.data.created_by!==row.created_by||latest.data.resident_id!==row.resident_id)throw createPublicApiError(409,"visitor_state_conflict","Visitor pass changed; refresh for current details.");
    const desks=owner?await visitorSecurityContacts(ctx.estateId).catch(()=>[]):[];
    const contacts=desks.map(({account,mode})=>({id:account!.id,name:account!.full_name||account!.username||"Security desk",mode,can_message:true,can_call:false}));
    return res.json({visitor:visitorResponseRow(latest.data,owner),timeline:evidence.timeline,timeline_complete:evidence.timeline_complete,link:null,
      security_contact:contacts.length===1?contacts[0]:null,security_contacts:contacts});

  } catch (err: any) {
    return sendPublicApiError(res, err, { statusCode: 500, code: "get_visitor_info_failed", message: "Get visitor info failed." }, { operation: "visitor.getInfo", actor_id: ctx.userId, visitor_id: String(req.params.id || "") });
  }
}

/**
 * ESTATE ANALYTICS (simple)
 */
export async function openVisitorSecurityThread(req:Request,res:Response){
  const ctx=readUserContext(req);
  try{
    const {row}=await authorizeVisitorForUser(String(req.params.id||""),ctx);
    if(req.oisContext?.surface!=="consumer"||row.home_id!==ctx.homeId||!ownsVisitorPass(row,ctx.userId)||!await hasVisitorHomeAuthority(ctx.user,ctx.estateId,ctx.homeId))
      return res.status(403).json({error:"Visitor communication not authorized"});
    const desks=await visitorSecurityContacts(ctx.estateId);
    const desk=desks.find(contact=>contact.account?.id===req.body?.contact_id);
    if(!desk)return res.status(409).json({error:"Selected security desk is not verified"});
    return await openSecurityDeskThread(req,res,desk.account!.id,desk.mode==="facility_owner"?row.id:undefined);
  }catch(err){return sendPublicApiError(res,err,{statusCode:503,code:"security_contact_unavailable",message:"Security communication is unavailable."},{operation:"visitor.security_thread",actor_id:ctx.userId});}
}

export async function getAnalyticsForEstate(req: Request, res: Response) {
  const ctx = readUserContext(req);
  try {
    const { estateId, user } = ctx;
    if(!await hasVisitorGateAuthority(user,estateId))throw createPublicApiError(403,"visitor_gate_authority_required","Current gate authority is required.");

    // only allow current estate
    const requestedEstateId = String(req.params.estateId || "");
    if (requestedEstateId && requestedEstateId !== estateId) {
      throw createPublicApiError(403, "forbidden", "Forbidden");
    }

    const { data: rows, error } = await supabaseAdmin.from("visitor_access").select("id,estate_id,home_id,status,created_at,expires_at").eq("estate_id",estateId).in("status",["entered","exited"]).order("created_at",{ascending:false}).limit(501);
    if(error||!rows||rows.length>500)throw createPublicApiError(503,"analytics_unavailable","Visitor analytics could not be loaded for this estate.");
    const history=await Promise.all(rows.map(row=>readVisitorTimeline(row)));
    return res.json({estateId,totalVisitors:rows.length,records:history.map(e=>e.analytics).filter(Boolean),timeline_complete:history.every(e=>e.timeline_complete)});
  } catch (err: any) {
    return sendPublicApiError(res, err, { statusCode: 500, code: "get_analytics_failed", message: "Get analytics failed." }, { operation: "visitor.analytics", actor_id: ctx.userId, estate_id: String(req.params.estateId || "") });
  }
}

export default {
  createVisitor,
  verifyVisitor,
  approveVisitor,
  denyVisitor,
  markEntry,
  markExit,
  getVisitorInfo,
  getAnalyticsForEstate,
};
