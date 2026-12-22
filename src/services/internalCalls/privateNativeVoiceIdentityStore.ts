import {supabaseAdmin} from "../../supabase/supabaseClient";
import {authorizeThreadVoiceFromStore} from "./threadVoiceAuthorityStore";
import {nativeVoiceCallerDisplay} from "./nativeVoiceCallerDisplay";
import type {NativeCallerIdentityScope} from "./standardVoiceNativeHandshake";

export async function resolvePrivateNativeVoiceIdentity(s:NativeCallerIdentityScope,signal:AbortSignal,authorize=authorizeThreadVoiceFromStore){
  if(signal.aborted)return null;
  const [grant,profile,membership]=await Promise.all([
    authorize({...s,actorId:s.callerId,peerId:s.recipientId,surface:"facility"}),
    supabaseAdmin.from("users").select("id,estate_id,full_name").eq("id",s.callerId).eq("estate_id",s.estateId).abortSignal(signal).maybeSingle(),
    supabaseAdmin.from("estate_memberships").select("user_id,estate_id,status,role").eq("user_id",s.callerId)
      .eq("estate_id",s.estateId).eq("status","active").abortSignal(signal).maybeSingle()
  ]);
  if(!grant||signal.aborted||profile.error||!profile.data||typeof profile.data.full_name!=="string"||profile.data.estate_id!==s.estateId)return null;
  const m=membership.error?null:membership.data;
  return nativeVoiceCallerDisplay(grant,s.callerId,s.recipientId,{
    profile:{actorId:profile.data.id,displayName:profile.data.full_name,allowedForRecipient:true},
    estateMembership:m?{actorId:m.user_id,estateId:m.estate_id,status:m.status,role:m.role}:null
  });
}
