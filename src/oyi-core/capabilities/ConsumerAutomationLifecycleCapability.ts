import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiAction } from "../contracts/action";
import type { CanonicalConversationRequestContext } from "../contracts/conversation";
import type { OyiDomainActionAdapter, DomainActionAdapterExecution } from "../actions/ActionService";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { resolveConsumerAutomationAuthority } from "../../services/consumerAutomationAuthority";
import { createResidentAutomationRoute, updateResidentAutomationRoute, testResidentAutomationRoute, deleteResidentAutomationRoute } from "../../routes/scenes";
import { actionService, workflowService } from "../workflows/defaultWorkflowActionServices";
import { resultPresentation } from "./ReadCapabilityModules";
import { randomUUID } from "crypto";
import type { OyiWorkflow } from "../contracts/workflow";
import { findRoomDeviceCandidates, selectRoomDeviceCandidate } from "../runtime/roomDeviceCandidates";
import { resolveExplicitLightingChannels, readLightingChannelChoices } from "../../routes/scenes";
import { nluToAutomation } from "../../utils/ai";
import { isTechnicalDeviceHiddenFromResidents } from "../../services/deviceInventoryVisibility";
import { canonicalizeSceneActions, resolveNamedScheduledRelay, resolveRoomLightingActions } from "../../routes/scenes";
import { buildPausedConsumerAutomationProposal, canonicalConsumerSchedule, implicitRecurringRoomLighting, parseDailyNamedPower, parseDailyRoomLighting, sameConsumerSchedule, sameAutomationRevision, describeScheduledAutomation } from "../../services/consumerAutomationProposal";
export const automationLifecycleCapabilityKey="automations.lifecycle.confirmed";
export function parseAutomationLifecycle(message:string){
 const m=message.trim().match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(pause|disable|resume|enable|activate|test|delete|remove)\s+(?:my\s+|the\s+)?(?:automation\s+(.+?)|(.+?)\s+automation)[.!]?$/i);
 if(!m)return null;
 const name=(m[2]||m[3]||"").trim().replace(/^["']|["']$/g,"");
 if(!name||/^(this|that|it)$/i.test(name))return null;
 const operation=/^test$/i.test(m[1])?"automation.test":/^(delete|remove)$/i.test(m[1])?"automation.delete":/^(pause|disable)$/i.test(m[1])?"automation.pause":"automation.resume";
 return {name,operation,enabled:operation==="automation.resume"};
}
function scope(context:CanonicalConversationRequestContext){
 const actorId=context.actor?.id,homeId=context.oisContext?.home_id,estateId=context.oisContext?.estate_id;
 return context.input.surface==="consumer"&&actorId&&context.oisContext?.actor_id===actorId&&homeId&&estateId?{actorId,homeId,estateId}:null;
}
function result(status:DomainResult["status"],answer:string):DomainResult{return {status,answer,presentation_policy:resultPresentation("text")};}
async function creationDraft(context:CapabilityContext, pending:OyiWorkflow|null=null):Promise<DomainResult>{
 const s=scope(context);
 if(!s)return result("permission_restricted","Select an authorized home first.");
 const message=pending?String(pending.metadata.original_message||""):String(context.input.message||"");
 const roomLighting=parseDailyRoomLighting(message);
 const namedPower=!roomLighting&&!pending?parseDailyNamedPower(message):null;
 if(!roomLighting && !namedPower && implicitRecurringRoomLighting(message))return result("answered","Nothing was saved or switched. For example, say “Switch off the living room lights every night at 10 PM.” If you need a condition or a different repeat pattern, set it up in Automations.");
 let authority;
 try{authority=await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});}catch{return result("permission_restricted","Current device control permission could not be verified.");}
 const {data:rows,error}=await supabaseAdmin.from("devices").select("*").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(501);
 if(error||!rows?.length||rows.length>500)return result("unavailable","Could not verify the complete device inventory for this home.");
 const data=rows.filter(d=>!isTechnicalDeviceHiddenFromResidents(d));
 const suppliedContext=context.input.context as Record<string,unknown>|null|undefined;
 const hint=String(suppliedContext?.timezone||"").trim();
 const explicit=message.match(/\b(?:Africa|Europe|Asia|America|Australia|Pacific|Indian)\/[A-Za-z_]+(?:\/[A-Za-z_]+)?\b/)?.[0];
 const zone=explicit||roomLighting?.timezone||namedPower?.timezone||(pending?String(pending.metadata.timezone||""):hint);
 if(zone){try{Intl.DateTimeFormat("en-US",{timeZone:zone}).format(new Date());}catch{return result("answered","The timezone is invalid. Nothing was saved.");}}
 if(!zone)return result("answered","What timezone should I use for this automation? For example, Africa/Lagos. Include it with the original schedule and device request. Nothing has been saved.");
 let proposal;
 try{
   if(roomLighting){
     const rooms=await supabaseAdmin.from("rooms").select("id,name").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(501);
     if(rooms.error||!rooms.data||rooms.data.length>500)return result("unavailable","Could not verify the room inventory.");
     const normalize=(v:unknown)=>String(v||"").trim().toLowerCase().replace(/\s+/g," ");
     const matched=rooms.data.filter(room=>normalize(room.name)===normalize(roomLighting.room));
     if(matched.length!==1)return result("answered","I need a unique room name in this home. Nothing was saved.");
     const devices=data.filter(d=>String(d.room_id)===String(matched[0].id));
     const trigger=canonicalConsumerSchedule({type:"schedule",schedule_type:"daily",local_time:roomLighting.local_time,timezone:zone},zone);
     if(!trigger)return result("answered","The schedule or timezone is invalid. Nothing was saved.");
     const candidates=findRoomDeviceCandidates(matched[0],data,rooms.data);
     let canonical;
     if(pending){
       const selectedId=String(pending.metadata.selected_device_id||"");
       const selected=selectedId?candidates.find(d=>d.id===selectedId):selectRoomDeviceCandidate(candidates,context.input.message);
       const offered=Array.isArray(pending.metadata.candidate_ids)?pending.metadata.candidate_ids:[];
       if(!selected||!offered.includes(selected.id))return clarification(pending,"Choose the exact device name from the offered switches. Your schedule is retained.",candidates.filter(d=>offered.includes(d.id)).map(d=>d.label));
       const device=data.find(d=>String(d.id)===selected.id);
       if(!device)return result("unavailable","The selected device is no longer available.");
       const choices=await readLightingChannelChoices(device);
       if(!choices.length)return result("answered","No verified power channels are available for this device. Nothing was saved.");
       if(!selectedId){
         const next=await workflowService.update(pending,{unresolved_inputs:["channels"],metadata:{...pending.metadata,selected_device_id:selected.id,channel_codes:choices.map(x=>x.code)}});
         return clarification(next,"Which channels of "+selected.label+" control the lights in "+matched[0].name+"? Choose the exact channel or say All listed channels only if every listed channel controls lighting. Your daily schedule at "+roomLighting.local_time+" ("+zone+") is retained. Available channels: "+choices.map(x=>x.name+" ("+x.code.replace(/^switch_/,"Channel ")+")").join(", ")+".",[...choices.map(x=>x.code+" — "+x.name),"All listed channels"]);
       }
       const answer=String(context.input.message||"").trim();
       const offeredCodes=Array.isArray(pending.metadata.channel_codes)?pending.metadata.channel_codes:[];
       const selectedCodes=/^all listed channels[.!]?$/i.test(answer)?offeredCodes.map(String):answer.replace(/[.!]$/,"").split(/\s*(?:,| and )\s*/i).map(x=>x.trim()).map(x=>{const m=x.match(/^channel\s+(\d+)$/i);return m?"switch_"+m[1]:x;});
       if(!selectedCodes.length||selectedCodes.some(code=>!offeredCodes.includes(code)||!choices.some(x=>x.code===code)))return clarification(pending,"Please specify only the listed channel codes, separated by commas, or All listed channels if every listed channel controls lighting.",choices.map(x=>x.code+" — "+x.name));
       canonical=await resolveExplicitLightingChannels(authority.req,device,[...new Set(selectedCodes)],roomLighting.desired);
     }else{
       try{
         if(candidates.some(d=>d.roomConflict))throw new Error("room_conflict");
         canonical=await resolveRoomLightingActions(authority.req,devices,roomLighting.desired);
       }catch{
         if(!candidates.length)return result("answered","I have your daily schedule at "+roomLighting.local_time+" ("+zone+"), but found no possible lighting switches for "+matched[0].name+". Assign and label the devices in Devices. Nothing was saved.");
         const target={object_type:"automation",canonical_id:randomUUID(),label:matched[0].name+" lights",home_id:s.homeId,estate_id:s.estateId};
         const workflow=await workflowService.create({...context.resolvedTurn,capability_key:automationLifecycleCapabilityKey,target},"awaiting_clarification",{surface:"consumer",target,unresolved_inputs:["device"],expires_at:new Date(Date.now()+600000).toISOString(),metadata:{original_message:message,timezone:zone,candidate_ids:candidates.map(d=>d.id)}});
         return clarification(workflow,"I have your daily schedule at "+roomLighting.local_time+" ("+zone+"). Which switch controls the lights in "+matched[0].name+"? "+candidates.map(d=>d.label+" ("+(d.roomLabel||"unassigned")+")").join("; ")+". No device was operated.",candidates.map(d=>d.label));
       }
     }
     proposal={name:(String(matched[0].name)+" lights "+(roomLighting.desired?"on":"off")+" "+roomLighting.local_time).slice(0,80),surface:"consumer" as const,enabled:false,trigger,condition:{},actions:canonical.map(a=>({device_id:a.device_id,command:a.command}))};
   }else if(namedPower){
     const label=(v:unknown)=>String(v||"").trim().toLowerCase().replace(/\s+/g," ");
     const matches=data.filter(d=>label(d.name)===label(namedPower.device));
     if(matches.length!==1)return result("answered","I couldn't match the exact device name in this home. Nothing was saved or switched.");
     const device=matches[0];
     const trigger=canonicalConsumerSchedule({type:"schedule",schedule_type:"daily",local_time:namedPower.local_time,timezone:zone},zone);
     if(!trigger)return result("answered","The schedule or timezone is invalid. Nothing was saved or switched.");
     let canonical;
     try { canonical=await resolveNamedScheduledRelay(authority.req,String(device.id),namedPower.desired); }
     catch { return result("answered","I couldn't verify a single switch channel for scheduled control of that device. Nothing was saved or switched."); }
     proposal={name:(String(device.name)+" "+(namedPower.desired?"on":"off")+" "+namedPower.local_time).slice(0,80),surface:"consumer" as const,enabled:false,trigger,condition:{},actions:[{device_id:canonical.device_id,command:canonical.command}]};
   }else{
   const parsed=await nluToAutomation(message,{devices:data.map(d=>({id:d.id,name:d.name})),homes:[{id:s.homeId}],estates:[{id:s.estateId}]});
   proposal=buildPausedConsumerAutomationProposal(parsed,data,zone);
   if(!proposal)return result("answered","I need a supported schedule and an exact device power action. Nothing was saved.");
   const device=data.find(d=>d.id===proposal!.actions[0].device_id);
   if(!device||data.filter(d=>String(d.name||"").trim().toLowerCase()===String(device.name||"").trim().toLowerCase()).length!==1)return result("answered","The device name is ambiguous. Choose a unique device in Automation. Nothing was saved.");
   const canonical=await canonicalizeSceneActions(authority.req,proposal.actions);
   if(canonical.length!==proposal.actions.length)return result("unavailable","Could not verify all requested actions.");
   proposal={...proposal,actions:canonical.map(a=>({device_id:a.device_id,command:a.command}))};
   }
 }catch{return result("unavailable","Could not prepare a validated automation proposal. Check the device and schedule. Nothing was saved.");}
 const approvedProposal={...proposal,enabled:true};
 const target={object_type:"automation",canonical_id:pending?.target?.canonical_id||randomUUID(),label:proposal.name,estate_id:s.estateId,home_id:s.homeId};
 const workflow=pending?await workflowService.transition(await workflowService.transition(pending,"ready_for_review",{target,unresolved_inputs:[]}),"awaiting_approval"):await workflowService.create({...context.resolvedTurn,capability_key:automationLifecycleCapabilityKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+10*60_000).toISOString()});
 const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:"automation.create",requestedState:approvedProposal});
 if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent creation is already pending.");
 await workflowService.attachAction(workflow,action.action_id);
 const summary=describeScheduledAutomation(proposal.trigger,proposal.actions,data);
 const review={kind:"scheduled_automation",schedule:summary.split(". ")[0],actions:proposal.actions.map(a=>{const [code,value]=Object.entries(a.command)[0];return {device:String(data.find(d=>d.id===a.device_id)?.name||"Selected device"),channel:/^switch_\d+$/.test(code)?"Channel "+code.slice(7):"Power",action:value===true?"Turn on":"Turn off"};}),note:"No immediate device command will be sent."};
 return {status:"awaiting_confirmation",answer:"Create and activate "+proposal.name+"? "+summary,actions:[{action_type:"approval",label:"Create & activate",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:automationLifecycleCapabilityKey,target_id:target.canonical_id,target_type:"automation",label:target.label,title:"Create & activate",summary,review,command:"automation.create",confirm_label:"Create & activate",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
function clarification(workflow:OyiWorkflow,answer:string,choices:string[]):DomainResult{return {status:"draft",answer,actions:choices.map(label=>({action_type:"clarification_choice",label:label.replace(/^switch_(\d+) — /,"Channel $1 · "),value:label.split(" — ")[0],selection_mode:workflow.unresolved_inputs[0]==="channels"?"multiple":"single",select_all:label==="All listed channels",workflow_id:workflow.workflow_id,expires_at:workflow.expires_at})),presentation_policy:{...resultPresentation("text"),primary:"clarification",allowed_supporting_blocks:["clarification"],allowed_action_types:["clarification_choice"]},metadata:{workflow_id:workflow.workflow_id,missing_input:workflow.unresolved_inputs[0]}};}
export async function continueAutomationClarification(context:CapabilityContext,workflow:OyiWorkflow):Promise<DomainResult|null>{
 if(workflow.capability_key!==automationLifecycleCapabilityKey||workflow.status!=="awaiting_clarification")return null;
 const s=scope(context);
 if(!s||workflow.actor_id!==s.actorId||workflow.surface!=="consumer"||workflow.target?.home_id!==s.homeId||workflow.target?.estate_id!==s.estateId||!workflow.expires_at||Date.parse(workflow.expires_at)<=Date.now())return result("permission_restricted","This automation clarification is no longer valid in your active home.");
 if(/^(?:create|set up|make|add|turn|switch|show|list|move|delete|pause|resume)\b/i.test(context.input.message.trim()))return null;
 return creationDraft(context,workflow);
}
async function editDeviceActionDraft(context:CapabilityContext):Promise<DomainResult>{
 const s=scope(context);
 if(!s)return result("permission_restricted","Select an authorized home first.");
 const match=String(context.input.message||"").trim().match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:edit|change)\s+(?:my\s+|the\s+)?(?:automation\s+(.+?)|(.+?)\s+automation)\s+to\s+turn\s+(on|off)\s+(?:my\s+|the\s+)?(.+?)[.!]?$/i);
 if(!match)return result("answered","Specify the automation and exact device name, for example Change my Evening Lights automation to turn off Living Room Light.");
 let authority;try{authority=await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});}catch{return result("permission_restricted","Current permission could not be verified.");}
 const [rules,devices]=await Promise.all([supabaseAdmin.from("consumer_automations").select("id,name,enabled,updated_at,trigger,actions").eq("surface","consumer").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(200),supabaseAdmin.from("devices").select("id,name").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(500)]);
 if(rules.error||devices.error)return result("unavailable","Could not verify the automation and device.");
 const normalized=(v:unknown)=>String(v||"").trim().toLowerCase();
 const selected=(rules.data||[]).filter(row=>normalized(row.name)===normalized(match[1]||match[2]));
 const targets=(devices.data||[]).filter(row=>normalized(row.name)===normalized(match[4]));
 if(selected.length!==1||targets.length!==1)return result("answered","Specify a unique automation and device in this home.");
 const row=selected[0],device=targets[0];
 if(row.enabled!==false||!row.updated_at)return result("answered","Pause the automation before editing its device actions.");
 if(!Array.isArray(row.actions)||row.actions.length!==1||row.actions[0].device_id!==device.id)return result("answered","For safety, this conversational edit only changes the power state of a single existing device action. Use the editor for other changes.");
 const entries=Object.entries(row.actions[0].command||{});
 if(entries.length!==1||typeof entries[0][1]!=="boolean"||! /^(switch|switch_[1-9][0-9]*|power)$/.test(entries[0][0]))return result("answered","The current action is not an unambiguous boolean power command. Use the editor.");
 const desired=match[3].toLowerCase()==="on";
 if(entries[0][1]===desired)return result("answered","This automation already has the requested action.");
 const actions=[{device_id:device.id,command:{[entries[0][0]]:desired}}];
 const target={object_type:"automation",canonical_id:String(row.id),label:String(row.name),home_id:s.homeId,estate_id:s.estateId};
 const workflow=await workflowService.create({...context.resolvedTurn,capability_key:automationLifecycleCapabilityKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+600000).toISOString()});
 const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:"automation.edit",requestedState:{enabled:false,expected_updated_at:row.updated_at,actions}});
 if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent edit is already pending.");
 await workflowService.attachAction(workflow,action.action_id);
 const summary="Change "+row.name+" to turn "+match[3].toLowerCase()+" "+device.name+" ("+entries[0][0]+")? The schedule and conditions stay unchanged, and the rule remains paused.";
 return {status:"awaiting_confirmation",answer:summary,actions:[{action_type:"approval",label:"Save action",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:automationLifecycleCapabilityKey,target_id:target.canonical_id,target_type:"automation",label:target.label,title:"Change device action",summary,command:"automation.edit",confirm_label:"Save action",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
async function editDraft(context:CapabilityContext):Promise<DomainResult>{
 if(/\bto\s+turn\s+(?:on|off)\b/i.test(String(context.input.message||"")))return editDeviceActionDraft(context);
 const s=scope(context);
 if(!s)return result("permission_restricted","Select an authorized home first.");
 const match=String(context.input.message||"").trim().match(/^(?:oyi[,:]?\s*)?(?:please\s+)?(?:edit|change|reschedule)\s+(?:my\s+|the\s+)?(?:automation\s+(.+?)|(.+?)\s+automation)\s+to\s+(daily|every day|weekdays)\s+at\s+([01]\d|2[0-3]):([0-5]\d)[.!]?$/i);
 if(!match)return result("answered","Specify the exact automation and new schedule, for example Change my Evening Lights automation to daily at 22:30.");
 try{await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});}catch{return result("permission_restricted","Current permission could not be verified.");}
 const {data,error}=await supabaseAdmin.from("consumer_automations").select("id,name,enabled,updated_at,trigger").eq("surface","consumer").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(200);
 if(error)return result("unavailable","Could not retrieve automations.");
 const matches=(data||[]).filter(row=>String(row.name).trim().toLowerCase()===(match[1]||match[2]).trim().toLowerCase());
 if(matches.length!==1)return result("answered","Select a unique automation by its exact name.");
 const row=matches[0];
 if(row.enabled!==false)return result("answered","Pause this automation before changing its schedule.");
 if(!row.updated_at||row.trigger?.type!=="schedule"||typeof row.trigger?.timezone!=="string")return result("answered","This rule does not have a verified scheduled trigger.");
 const trigger=canonicalConsumerSchedule({type:"schedule",schedule_type:/weekdays/i.test(match[3])?"weekdays":"daily",local_time:match[4]+":"+match[5],weekdays:[1,2,3,4,5]},row.trigger.timezone);
 if(!trigger)return result("answered","The requested schedule is invalid.");
 const target={object_type:"automation",canonical_id:String(row.id),label:String(row.name),home_id:s.homeId,estate_id:s.estateId};
 const workflow=await workflowService.create({...context.resolvedTurn,capability_key:automationLifecycleCapabilityKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+600000).toISOString()});
 const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:"automation.edit",requestedState:{enabled:false,expected_updated_at:row.updated_at,trigger}});
 if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent edit is already pending.");
 await workflowService.attachAction(workflow,action.action_id);
 const summary="Change "+row.name+" to "+match[3]+" at "+match[4]+":"+match[5]+" ("+row.trigger.timezone+")? The rule stays paused; existing actions and conditions remain unchanged.";
 return {status:"awaiting_confirmation",answer:summary,actions:[{action_type:"approval",label:"Save schedule",workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:automationLifecycleCapabilityKey,target_id:target.canonical_id,target_type:"automation",label:target.label,title:"Change schedule",summary,command:"automation.edit",confirm_label:"Save schedule",cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
async function draft(context:CapabilityContext):Promise<DomainResult>{
 if(context.resolvedTurn.semantic_frame.operation==="automation.edit")return editDraft(context);
 if(context.resolvedTurn.semantic_frame.operation==="automation.create")return creationDraft(context);
 const s=scope(context),parsed=parseAutomationLifecycle(String(context.input.message||""));
 if(!s)return result("permission_restricted","Select an authorized home first.");
 if(!parsed)return result("answered","Specify the exact automation name and whether to pause, resume, test or delete it.");
 try{await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});}catch{return result("permission_restricted","Current device control permission could not be verified.");}
 const {data,error}=await supabaseAdmin.from("consumer_automations").select("id,name,enabled,updated_at,trigger,actions").eq("surface","consumer").eq("home_id",s.homeId).eq("estate_id",s.estateId).limit(200);
 if(error)return result("unavailable","Could not load automations for this home.");
 const matches=(data||[]).filter(row=>String(row.name).trim().toLowerCase()===parsed.name.toLowerCase());
 if(matches.length!==1)return result("answered",matches.length?"Multiple rules have that name. Select the intended rule in Automation.":"No matching automation in this home.");
 const row=matches[0];if(parsed.operation==="automation.delete"&&row.enabled!==false)return result("answered","Pause this automation before requesting deletion.");
 if(["automation.pause","automation.resume"].includes(parsed.operation)&&row.enabled===parsed.enabled)return result("answered",row.name+" is already "+(parsed.enabled?"active":"paused")+".");
 if(!row.updated_at)return result("unavailable","Cannot verify the rule revision.");
 const operation=parsed.operation;
 const target={object_type:"automation",canonical_id:String(row.id),label:String(row.name),estate_id:s.estateId,home_id:s.homeId};
 const workflow=await workflowService.create({...context.resolvedTurn,capability_key:automationLifecycleCapabilityKey,target},"awaiting_approval",{surface:"consumer",target,expires_at:new Date(Date.now()+10*60_000).toISOString()});
 const action=await actionService.create({workflow,actorId:s.actorId,target,requestedOperation:operation,requestedState:{enabled:parsed.enabled,expected_updated_at:row.updated_at}});
 if(action.workflow_id!==workflow.workflow_id)return result("unavailable","An equivalent change is already pending.");
 await workflowService.attachAction(workflow,action.action_id);
 const title=operation==="automation.test"?"Test automation":operation==="automation.delete"?"Delete automation":parsed.enabled?"Resume automation":"Pause automation";
 const summary=title+" "+row.name+"? "+(operation==="automation.test"?"This test may operate real devices.":operation==="automation.delete"?"This permanently removes the paused rule.":parsed.enabled?"Future scheduled runs will operate real devices.":"Future scheduled runs will stop; actions already dispatched may continue.");
 return {status:"awaiting_confirmation",answer:summary,actions:[{action_type:"approval",label:title,workflow_id:workflow.workflow_id,action_id:action.action_id},{action_type:"cancel",label:"Cancel",workflow_id:workflow.workflow_id,action_id:action.action_id}],presentation_policy:{...resultPresentation("text"),primary:"approval",allowed_supporting_blocks:["text","approval"],allowed_action_types:["approval","cancel"]},metadata:{workflow_id:workflow.workflow_id,action_id:action.action_id,confirmations:[{type:"governed_action_confirmation",workflow_id:workflow.workflow_id,action_id:action.action_id,capability_key:automationLifecycleCapabilityKey,target_id:target.canonical_id,target_type:"automation",label:target.label,title,summary,command:operation,confirm_label:title,cancel_label:"Cancel",expires_at:workflow.expires_at}]}};
}
export class ConsumerAutomationLifecycleAdapter implements OyiDomainActionAdapter{
 domain="automations";
 constructor(private context:CanonicalConversationRequestContext){}
 async execute(action:OyiAction):Promise<DomainActionAdapterExecution>{
  const s=scope(this.context),state=action.requested_state as Record<string,any>;
  if(action.requested_operation==="automation.create"){
   if(!s||action.actor_id!==s.actorId||action.target.home_id!==s.homeId||action.target.estate_id!==s.estateId||action.target.object_type!=="automation"||!action.approved_at||action.status!=="sent"||state?.name!==action.target.label||state?.enabled!==true||state?.trigger?.type!=="schedule"||state?.surface!=="consumer")return {status:"provider_rejected",safe_error:{message:"Creation approval mismatch."}};
   try{const authority=await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});let code=200;let body:any=null;const response={status(n:number){code=n;return this;},json(p:any){body=p;return this;}};await createResidentAutomationRoute({...authority.req,governedAutomationId:action.target.canonical_id,governedScheduleActivation:true,body:{name:state.name,surface:"consumer",enabled:true,trigger:state.trigger,condition:state.condition,actions:state.actions}},response);if(code>=400||!body)return {status:"provider_rejected",safe_error:{message:"Creation rejected; review Automation before retrying."}};return {status:"provider_accepted",result:{automation_id:body.id,updated_at:body.updated_at}};}catch{return {status:"unobservable",safe_error:{message:"Creation outcome uncertain; check Automation before retrying."}};}
  }
  if(!s||action.actor_id!==s.actorId||action.target.home_id!==s.homeId||action.target.estate_id!==s.estateId||action.target.object_type!=="automation"||!action.approved_at||action.status!=="sent"||typeof state?.expected_updated_at!=="string"||typeof state.enabled!=="boolean"||(!["automation.test","automation.delete","automation.edit"].includes(action.requested_operation)&&action.requested_operation!==(state.enabled?"automation.resume":"automation.pause")))return {status:"provider_rejected",safe_error:{message:"Automation approval or scope mismatch."}};
  let authority;try{authority=await resolveConsumerAutomationAuthority({created_by:s.actorId,home_id:s.homeId,estate_id:s.estateId});}catch{return {status:"provider_rejected",safe_error:{message:"Current permission could not be verified."}};}
  let httpStatus=200;let body:any=null;const response={status(code:number){httpStatus=code;return this;},json(payload:any){body=payload;return this;}};
  try{const req={...authority.req,params:{id:action.target.canonical_id},headers:{"idempotency-key":action.action_id},body:action.requested_operation==="automation.edit"?{enabled:false,...(state.trigger?{trigger:state.trigger}:{}),...(state.actions?{actions:state.actions}:{})}:{enabled:state.enabled},expectedAutomationRevision:state.expected_updated_at};
   const operation=action.requested_operation;
   if(operation==="automation.test")await testResidentAutomationRoute(req,response);else if(operation==="automation.delete")await deleteResidentAutomationRoute(req,response);else await updateResidentAutomationRoute(req,response);
   if(httpStatus>=400||!body)return {status:"provider_rejected",safe_error:{message:"Rule update rejected. Review the current automation before retrying."}};
   if(operation==="automation.test"){const rows=Array.isArray(body.actions)?body.actions:[];const verified=body.status==="succeeded"&&rows.length>0&&rows.every((row:any)=>row.status==="completed");return {status:verified?"confirmed":rows.some((row:any)=>["accepted","pending_confirmation"].includes(row.status))?"unobservable":"failed",result:{automation_run_id:body.automation_run_id,status:body.status,counts:body.counts},safe_error:verified?null:{message:"Not all test actions were verified. Review the run history before retrying."}};}
   return {status:"provider_accepted",result:{automation_id:body.id,updated_at:body.updated_at,deleted:operation==="automation.delete"}};
  }catch{return {status:"unobservable",safe_error:{message:"Update outcome uncertain. Check the automation before retrying."}};}
 }
 async verify(action:OyiAction,execution:DomainActionAdapterExecution):Promise<DomainActionAdapterExecution>{
  const s=scope(this.context),state=action.requested_state as Record<string,any>;
  if(!s||action.actor_id!==s.actorId||action.target.home_id!==s.homeId||action.target.estate_id!==s.estateId)return {status:"unobservable"};
  const {data,error}=await supabaseAdmin.from("consumer_automations").select("id,name,enabled,next_run_at,updated_at,trigger,actions,condition").eq("id",action.target.canonical_id).eq("surface","consumer").eq("home_id",s.homeId).eq("estate_id",s.estateId).maybeSingle();
  if(action.requested_operation==="automation.delete"){if(error||data||execution.result?.deleted!==true||execution.result?.automation_id!==action.target.canonical_id)return {status:"unobservable",result:execution.result};return {status:"confirmed",result:{automation_id:action.target.canonical_id,deleted:true}};}
  if(action.requested_operation==="automation.edit" && state.trigger && (error||!data||!sameConsumerSchedule(data.trigger,state.trigger)))return {status:"unobservable",result:execution.result};
  if(action.requested_operation==="automation.edit"&&state.actions){const expected=state.actions[0],actual=data?.actions?.[0];const key=Object.keys(expected?.command||{})[0];if(error||!data||data.actions?.length!==1||!key||actual?.device_id!==expected?.device_id||actual?.command?.[key]!==expected.command[key])return {status:"unobservable",result:execution.result};}
  if(action.requested_operation==="automation.create"){
    const expected=Array.isArray(state.actions)?state.actions:[];
    const actual=Array.isArray(data?.actions)?data.actions:[];
    if(error||!data||data.name!==state.name||execution.result?.automation_id!==action.target.canonical_id||!sameConsumerSchedule(data.trigger,state.trigger)||Object.keys(data.condition||{}).length!==0||!expected.length||expected.length!==actual.length||expected.some((a:any,i:number)=>a.device_id!==actual[i]?.device_id||Object.keys(a.command||{}).length!==Object.keys(actual[i]?.command||{}).length||Object.entries(a.command||{}).some(([key,value])=>actual[i]?.command?.[key]!==value)))return {status:"unobservable",result:execution.result};
  }
  if(action.requested_operation==="automation.test")return execution;
  if(error||!data||data.enabled!==state.enabled||!execution.result?.updated_at||!sameAutomationRevision(data.updated_at,execution.result.updated_at)||(state.enabled&&data.trigger?.type==="schedule"?!data.next_run_at:!!data.next_run_at))return {status:"unobservable",result:execution.result};
  return {status:"confirmed",result:{automation_id:data.id,enabled:data.enabled,next_run_at:data.next_run_at},evidence:[{type:"automation_lifecycle_verified",enabled:data.enabled}]};
 }
}
export function buildConsumerAutomationLifecycleCapability():CapabilityModule{
 return {key:automationLifecycleCapabilityKey,domain:"automations",rolloutStatus:"enabled",operations:["automation.pause","automation.resume","automation.test","automation.delete","automation.create","automation.edit"],supported_surfaces:["consumer"],scope_requirements:[{scope:"home",required:true},{scope:"estate",required:true}],permission_requirements:["devices.control"],risk_class:"consequential_action",confirmation_policy:"explicit_confirmation",presentation_policy:{primary:"approval",expose_evidence:"summary",allow_internal_ids:false},supports:frame=>frame.domain==="automations"&&["automation.pause","automation.resume","automation.test","automation.delete","automation.create","automation.edit"].includes(frame.operation),resolve:async()=>({supported:true,reason:null}),collectEvidence:async()=>[],createDraft:draft};
}
