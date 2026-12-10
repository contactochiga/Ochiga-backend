import {supabaseAdmin} from "../supabase/supabaseClient";
import {rankOfMembershipRole} from "./estateMembershipRoles";
import {logger} from "../observability/logger";
import {NotificationService} from "./NotificationService";
let timer:ReturnType<typeof setInterval>|null=null;
let busy=false;
export async function publishDueCommunityPosts(){
 if(busy)return;
 busy=true;
 try{
  const now=new Date().toISOString();
  const {data,error}=await supabaseAdmin.from("community_posts").select("id,estate_id,author_id,title,body,category,scheduled_at,audience_type,audience_ref").eq("status","scheduled").lte("scheduled_at",now).order("scheduled_at",{ascending:true}).limit(100);
  if(error)throw error;
  for(const row of data||[]){
   const {data:member,error:membershipError}=await supabaseAdmin.from("estate_memberships").select("role").eq("estate_id",row.estate_id).eq("user_id",row.author_id).eq("status","active").maybeSingle();
   if(membershipError||!member||rankOfMembershipRole(member.role)<80)continue;
   // Unsupported targeted audiences stay unpublished, not widened to all residents.
   if(row.audience_type!=="all_estate"||row.audience_ref)continue;
   const {data:published,error:writeError}=await supabaseAdmin.from("community_posts").update({status:"active",updated_at:now}).eq("id",row.id).eq("estate_id",row.estate_id).eq("status","scheduled").eq("scheduled_at",row.scheduled_at).eq("author_id",row.author_id).eq("audience_type","all_estate").is("audience_ref",null).select("id,estate_id,title,body,category").maybeSingle();
   if(writeError){logger.warn("community_scheduled_publication_failed",{post_id:row.id});continue;}
   if(!published)continue;
   logger.info("community_scheduled_post_published",{post_id:row.id,estate_id:row.estate_id});
   if(["announcement","notice","maintenance","security","service","event"].includes(published.category)){
    try{await NotificationService.sendToEstate(String(published.estate_id),{title:String(published.title||"Estate announcement"),message:String(published.body||"New estate announcement.").slice(0,220),type:"community",payload:{estate_id:String(published.estate_id),post_id:String(published.id),kind:"community.announcement"},entityId:String(published.id)});}catch{logger.warn("community_scheduled_notification_failed",{post_id:row.id});}
   }
  }
 }catch{logger.warn("community_publication_scheduler_failed");}finally{busy=false;}
}
export function startCommunityPublicationScheduler(){
 if(timer)return;
 timer=setInterval(()=>void publishDueCommunityPosts(),30000);
 timer.unref?.();
 void publishDueCommunityPosts();
}
export function stopCommunityPublicationScheduler(){if(timer)clearInterval(timer);timer=null;}
