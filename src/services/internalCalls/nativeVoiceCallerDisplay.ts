import type {VerifiedThreadVoice} from "./threadVoiceAuthority";
const roleLabels:ReadonlyMap<string,string>=new Map([
  ["facility_manager","Facility Manager"],["estate_admin","Estate Admin"],
  ["security_operator","Security"],["maintenance_operator","Maintenance"],["finance_operator","Finance"]
]);
type Evidence={profile:{actorId:string;displayName:string;allowedForRecipient:boolean}|null;
  estateMembership:{actorId:string;estateId:string;status:string;role:string}|null};
/** Only for a freshly verified call and exact authorized receiver, after bind,
 * never push/lockscreen payload. Evidence is read by the trusted store. */
export function nativeVoiceCallerDisplay(grant:VerifiedThreadVoice,caller:string,recipient:string,evidence:Evidence) {
  const {pair}=grant;
  if(!((caller===pair.facilityActorId&&recipient===pair.residentActorId)||
       (caller===pair.residentActorId&&recipient===pair.facilityActorId))||caller===recipient)return null;
  const profile=evidence.profile;
  if(!profile||profile.actorId!==caller||profile.allowedForRecipient!==true)return null;
  const displayName=profile.displayName.trim();
  if(!displayName||displayName.length>100||/[\p{Cc}\p{Cf}@]|(?:\+?\d[().\s-]*){7,}/u.test(displayName))return null;
  const m=evidence.estateMembership;
  const role= m&&m.actorId===caller&&m.estateId===pair.estateId&&m.status==="active"&&caller===pair.facilityActorId
    ?roleLabels.get(m.role):undefined;
  return {displayName,...(role?{estateRoleLabel:role}:{})};
}
