import { Request, Response } from "express";
import { supabaseAdmin } from "../supabase/supabaseClient";
import { hasPermission } from "../core/foundation/permissions";
import { rankOfMembershipRole } from "../services/estateMembershipRoles";

const clean=(v:unknown,max:number)=>typeof v==="string"?v.trim().slice(0,max):"";
async function scope(req:Request,res:Response,permission:string){
 const actor=req.user;
 const estateId=String(req.params.estateId||"");
 if(!actor?.id||!estateId||!hasPermission(actor,permission)||!hasPermission(actor,"community.read")){res.status(403).json({error:"Community access restricted"});return null;}
 const {data,error}=await supabaseAdmin.from("estate_memberships").select("role,status").eq("estate_id",estateId).eq("user_id",actor.id).eq("status","active").maybeSingle();
 if(error||!data){res.status(403).json({error:"Community membership unavailable"});return null;}
 return {estateId,userId:actor.id,manager:rankOfMembershipRole(data.role)>=80&&hasPermission(actor,"community.manage_announcements"),resident:rankOfMembershipRole(data.role)===10};
}
export async function listEvents(req:Request,res:Response){
 const s=await scope(req,res,"community.read");if(!s)return;
 const {data,error}=await supabaseAdmin.from("community_events").select("id,title,description,location,starts_at,ends_at,status").eq("estate_id",s.estateId).order("starts_at").limit(100);
 if(error)return res.status(503).json({error:"Events unavailable"});
 const ids=(data||[]).map(x=>x.id);
 const receipts=ids.length?await supabaseAdmin.from("community_event_rsvps").select("event_id,response").eq("user_id",s.userId).in("event_id",ids):{data:[],error:null};
 if(receipts.error)return res.status(503).json({error:"Attendance unavailable"});
 return res.json({estate_id:s.estateId,can_manage:s.manager,can_rsvp:hasPermission(req.user,"community.write"),events:(data||[]).map(x=>({...x,my_response:receipts.data?.find(r=>r.event_id===x.id)?.response||null}))});
}
export async function createEvent(req:Request,res:Response){
 const s=await scope(req,res,"community.manage_announcements");if(!s)return;
 if(!s.manager)return res.status(403).json({error:"Event management restricted"});
 const title=clean(req.body?.title,160),location=clean(req.body?.location,240),description=clean(req.body?.description,4000);
 const starts=Date.parse(String(req.body?.starts_at||"")),ends=Date.parse(String(req.body?.ends_at||""));
 if(!title||!location||!Number.isFinite(starts)||!Number.isFinite(ends)||starts<=Date.now()||ends<=starts)return res.status(400).json({error:"Enter valid future event dates, title and location"});
 const {data,error}=await supabaseAdmin.from("community_events").insert({estate_id:s.estateId,created_by:s.userId,title,description,location,starts_at:new Date(starts).toISOString(),ends_at:new Date(ends).toISOString()}).select("id,title,description,location,starts_at,ends_at,status").single();
 if(error)return res.status(503).json({error:"Event creation unavailable"});return res.status(201).json(data);
}
export async function cancelEvent(req:Request,res:Response){
 const s=await scope(req,res,"community.manage_announcements");if(!s)return;
 if(!s.manager)return res.status(403).json({error:"Event management restricted"});
 const {data,error}=await supabaseAdmin.from("community_events").update({status:"cancelled"}).eq("estate_id",s.estateId).eq("id",req.params.eventId).select("id,status").maybeSingle();
 if(error||!data)return res.status(404).json({error:"Event unavailable"});return res.json(data);
}
export async function rsvp(req:Request,res:Response){
 const s=await scope(req,res,"community.write");if(!s)return;
 const response=req.body?.response;
 if(!["going","not_going"].includes(response))return res.status(400).json({error:"Invalid RSVP"});
 const {data:event,error}=await supabaseAdmin.from("community_events").select("id,status,starts_at").eq("id",req.params.eventId).eq("estate_id",s.estateId).maybeSingle();
 if(error||!event||event.status!=="published"||Date.parse(event.starts_at)<=Date.now())return res.status(409).json({error:"Event no longer accepting responses"});
 const result=await supabaseAdmin.from("community_event_rsvps").upsert({event_id:event.id,user_id:s.userId,response,updated_at:new Date().toISOString()},{onConflict:"event_id,user_id"}).select("event_id,response").single();
 if(result.error)return res.status(503).json({error:"RSVP unavailable"});return res.json(result.data);
}
export async function listNeighbours(req:Request,res:Response){
 const s=await scope(req,res,"community.read");if(!s)return;
 const {data,error}=await supabaseAdmin.from("community_directory_profiles").select("user_id,display_name,share_avatar").eq("estate_id",s.estateId).eq("visible",true).limit(200);
 if(error)return res.status(503).json({error:"Directory unavailable"});
 const ids=(data||[]).map(x=>x.user_id);
 const active=ids.length?await supabaseAdmin.from("estate_memberships").select("user_id,role").eq("estate_id",s.estateId).eq("status","active").in("user_id",ids):{data:[],error:null};
 const mine=await supabaseAdmin.from("community_directory_profiles").select("display_name,visible,share_avatar").eq("estate_id",s.estateId).eq("user_id",s.userId).maybeSingle();
 if(active.error||mine.error)return res.status(503).json({error:"Directory unavailable"});
 const authorized=new Set((active.data||[]).filter(x=>rankOfMembershipRole(x.role)===10).map(x=>x.user_id));
 const photoIds=(data||[]).filter(x=>authorized.has(x.user_id)&&x.share_avatar===true).map(x=>x.user_id);
 const photos=photoIds.length?await supabaseAdmin.from("users").select("id,avatar_url,profile_image_url").in("id",photoIds):{data:[],error:null};
 const photoMap=new Map((photos.error?[]:photos.data||[]).map(x=>[x.id,x.avatar_url||x.profile_image_url||null]));
 return res.json({estate_id:s.estateId,can_opt_in:s.resident&&hasPermission(req.user,"community.write"),profile:mine.data||null,neighbours:(data||[]).filter(x=>authorized.has(x.user_id)).map(x=>({id:x.user_id,display_name:x.display_name,avatar_url:x.share_avatar===true?photoMap.get(x.user_id)||null:null}))});
}
export async function updateDirectoryProfile(req:Request,res:Response){
 const s=await scope(req,res,"community.read");if(!s)return;
 const visible=req.body?.visible;
 if(typeof visible!=="boolean")return res.status(400).json({error:"Visibility required"});
 if(!visible){
 const {error}=await supabaseAdmin.from("community_directory_profiles").delete().eq("estate_id",s.estateId).eq("user_id",s.userId);
 if(error)return res.status(503).json({error:"Opt-out unavailable"});return res.json({visible:false});
 }
 if(!s.resident||!hasPermission(req.user,"community.write"))return res.status(403).json({error:"Directory participation restricted"});
 const display_name=clean(req.body?.display_name,80);if(!display_name)return res.status(400).json({error:"Display name required"});
 const share_avatar=req.body?.share_avatar;
 if(share_avatar!==undefined&&typeof share_avatar!=="boolean")return res.status(400).json({error:"Invalid photo-sharing preference"});
 const {data,error}=await supabaseAdmin.from("community_directory_profiles").upsert({estate_id:s.estateId,user_id:s.userId,display_name,visible:true,...(typeof share_avatar==="boolean"?{share_avatar}:{}),updated_at:new Date().toISOString()},{onConflict:"estate_id,user_id"}).select("display_name,visible,share_avatar").single();
 if(error)return res.status(503).json({error:"Profile update unavailable"});return res.json(data);
}
