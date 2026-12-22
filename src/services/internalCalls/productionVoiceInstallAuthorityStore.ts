import {supabaseAdmin} from "../../supabase/supabaseClient";
import {ProductionVoiceInstallAuthority,type ProductionVoiceInstallPorts} from "./productionVoiceInstallAuthority";
/** Future trusted auth/attestation integration only. This factory deliberately
 * has no default login/session or App Attest verifier and mounts no route. */
export function createProductionVoiceInstallAuthorityFromStore(ports:Omit<ProductionVoiceInstallPorts,"rpc">){
 return new ProductionVoiceInstallAuthority(process.env,{...ports,async rpc(name,args){
   const {data,error}=await supabaseAdmin.rpc(name,args);
   return {data,error};
 }});
}
