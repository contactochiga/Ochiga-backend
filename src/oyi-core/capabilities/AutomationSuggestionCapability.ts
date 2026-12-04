import { nluToAutomation, type NLUContext } from "../../utils/ai";
import type { CapabilityContext, CapabilityModule } from "../contracts/capability";
import type { DomainResult } from "../contracts/domainResult";
import type { OyiEvidence } from "../contracts/evidence";
import { resultPresentation } from "./ReadCapabilityModules";
import { supabaseAdmin } from "../../supabase/supabaseClient";
import { resolveConsumerAutomationAuthority } from "../../services/consumerAutomationAuthority";
import { buildPausedConsumerAutomationProposal } from "../../services/consumerAutomationProposal";

export const AUTOMATION_SUGGESTION_CAPABILITY = "automations.suggest";

function suggestionContext(context: CapabilityContext): NLUContext | null {
  const raw = (context.input.context as Record<string, unknown> | null | undefined)?.automation_suggestion_context;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Partial<NLUContext>;
  return {
    devices: Array.isArray(value.devices) ? value.devices.slice(0, 500) : [],
    homes: Array.isArray(value.homes) ? value.homes.slice(0, 100) : [],
    estates: Array.isArray(value.estates) ? value.estates.slice(0, 20) : [],
  };
}

/**
 * The model is a bounded structure parser beneath Core. It receives only
 * server-loaded, actor-scoped device context and returns a draft; it cannot
 * grant permissions, persist an automation, or execute one.
 */
export function buildAutomationSuggestionCapability(): CapabilityModule {
  return {
    key: AUTOMATION_SUGGESTION_CAPABILITY,
    domain: "automations",
    rolloutStatus: "enabled",
    operations: ["automation.suggest"],
    supported_surfaces: ["consumer", "facility"],
    scope_requirements: [{ scope: "estate", required: true }],
    permission_requirements: ["devices.control"],
    // This capability only prepares a draft. It has no execution adapter;
    // saving/activation remains a separate governed action path.
    risk_class: "read",
    confirmation_policy: "none",
    evidence_requirements: [],
    presentation_policy: { primary: "review", expose_evidence: "hidden", allow_internal_ids: false },
    supports: (frame) => frame.domain === "automations" && String(frame.operation) === "automation.suggest",
    async resolve(context) {
      if(context.input.surface==="consumer")return context.actor?.id&&context.oisContext?.actor_id===context.actor.id&&context.oisContext?.home_id&&context.oisContext?.estate_id?{supported:true,reason:null}:{supported:false,reason:"active_home_required"};
      return suggestionContext(context) ? { supported: true, reason: null } : { supported: false, reason: "missing_server_loaded_automation_context" };
    },
    async collectEvidence(): Promise<OyiEvidence[]> { return []; },
    async buildReadResponse(context): Promise<DomainResult> {
      if(context.input.surface==="consumer"){
        const actorId=context.actor?.id,homeId=context.oisContext?.home_id,estateId=context.oisContext?.estate_id;
        if(!actorId||context.oisContext?.actor_id!==actorId||!homeId||!estateId)return {status:"permission_restricted",answer:"Select an authorized home first.",presentation_policy:resultPresentation("text")};
        try{await resolveConsumerAutomationAuthority({created_by:actorId,home_id:homeId,estate_id:estateId});}catch{return {status:"permission_restricted",answer:"Current household permission could not be verified.",presentation_policy:resultPresentation("text")};}
        const [devices,rules]=await Promise.all([supabaseAdmin.from("devices").select("id,name").eq("home_id",homeId).eq("estate_id",estateId).limit(500),supabaseAdmin.from("consumer_automations").select("id,name,trigger,actions").eq("surface","consumer").eq("home_id",homeId).eq("estate_id",estateId).limit(200)]);
        if(devices.error||rules.error)return {status:"unavailable",answer:"I cannot verify this home’s devices and existing routines.",presentation_policy:resultPresentation("text")};
        if(!devices.data?.length)return {status:"answered",answer:"No verified devices are available for an automation suggestion in this home.",presentation_policy:resultPresentation("text")};
        const zone=String(context.input.message||"").match(/\b(?:Africa|Europe|Asia|America|Australia|Pacific|Indian)\/[A-Za-z_]+(?:\/[A-Za-z_]+)?\b/)?.[0];
        if(!zone)return {status:"answered",answer:"Tell me the intended schedule, device and timezone, for example Africa/Lagos. I will prepare a suggestion without saving it.",presentation_policy:resultPresentation("text")};
        try{
          const proposal=buildPausedConsumerAutomationProposal(await nluToAutomation(context.input.message,{devices:devices.data,homes:[{id:homeId}],estates:[{id:estateId}]}),devices.data,zone);
          if(!proposal)return {status:"answered",answer:"I need a supported schedule and an exact device power action. Nothing was saved.",presentation_policy:resultPresentation("text")};
          const device=devices.data.find(d=>d.id===proposal.actions[0].device_id);
          if((devices.data||[]).filter(d=>String(d.name||"").trim().toLowerCase()===String(device?.name||"").trim().toLowerCase()).length!==1)return {status:"answered",answer:"The device name is ambiguous. Select the intended device in Automation.",presentation_policy:resultPresentation("text")};
          if((rules.data||[]).some(r=>String(r.name).trim().toLowerCase()===proposal.name.toLowerCase()||JSON.stringify(r.trigger)===JSON.stringify(proposal.trigger)&&JSON.stringify(r.actions)===JSON.stringify(proposal.actions)))return {status:"answered",answer:"A matching routine already exists in this home. Review it in Automation instead.",presentation_policy:resultPresentation("text")};
          const command=Object.entries(proposal.actions[0].command)[0];
          const schedule=proposal.trigger.schedule_type==="once"?String((proposal.trigger as any).local_datetime||""):String((proposal.trigger as any).local_time||"");
          return {status:"draft",answer:proposal.name+": "+String(device?.name||"Selected device")+" "+(command[1]?"on":"off")+" ("+command[0]+"), "+proposal.trigger.schedule_type+" "+schedule+" ("+zone+"). Review in Automation. Nothing has been saved or activated.",presentation_policy:resultPresentation("text"),metadata:{proposal,requires_review:true,persistence_authority:"manual_or_governed_workflow",provider_role:"bounded_domain_parser",home_id:homeId,estate_id:estateId}};
        }catch{return {status:"unavailable",answer:"I could not safely prepare this suggestion. Nothing was saved or executed.",presentation_policy:resultPresentation("text")};}
      }
      const boundedContext = suggestionContext(context);
      if (!boundedContext) {
        return { status: "unavailable", answer: "I cannot safely prepare an automation without authorised device context.", presentation_policy: resultPresentation("text") };
      }
      try {
        const proposal = await nluToAutomation(context.input.message, boundedContext);
        const needsClarification = Boolean((proposal as any)?.trigger?.needs_clarification || (proposal as any)?.action?.needs_clarification);
        return {
          status: "draft",
          answer: needsClarification
            ? String((proposal as any)?.trigger?.clarification_question || (proposal as any)?.action?.clarification_question || "What detail should I use for this automation?")
            : "I prepared an automation proposal for your review. It has not been saved or activated.",
          presentation_policy: resultPresentation("text"),
          metadata: { proposal, requires_review: true, persistence_authority: "manual_or_governed_workflow", provider_role: "bounded_domain_parser" },
        };
      } catch {
        return { status: "unavailable", answer: "Oyi could not safely prepare an automation proposal. Nothing was saved or executed.", presentation_policy: resultPresentation("text") };
      }
    },
  };
}
