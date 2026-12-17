import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const {deviceApprovalExpression,deviceOutcomeExpression,governedOutcomeExpression}=require("../dist/oyi-core/presentation/conversationalExpression.js");
assert.equal(deviceApprovalExpression("Room 2 AC switch",true),"Shall I turn on Room 2 AC switch?");
assert.equal(deviceApprovalExpression("Living room switch",false,"Channel 2"),"Shall I turn off Channel 2 on Living room switch?");
assert.match(deviceApprovalExpression("AC",null),/No command has been sent/);
assert.match(deviceOutcomeExpression("AC","unobservable",undefined,true),/accepted, but I couldn't verify/);
assert.match(deviceOutcomeExpression("AC","confirmed"),/device state.*confirmed/);
assert.match(deviceOutcomeExpression("AC","provider_accepted"),/not yet confirmed/);
assert.match(deviceOutcomeExpression("AC","failed"),/couldn't complete/);
assert.match(deviceOutcomeExpression("AC","unknown"),/haven't confirmed/);
console.log("Conversational expression regression passed");

assert.match(deviceApprovalExpression("AC",{}),/No command has been sent/);
assert.match(deviceOutcomeExpression("AC","failed",{}),/couldn't complete/);
assert.match(governedOutcomeExpression("automation","automation.create","Morning routine","confirmed"),/future scheduled runs have not happened yet/);
assert.match(governedOutcomeExpression("automation","automation.create","Morning routine","partial"),/Only part/);
assert.match(governedOutcomeExpression("message","message.send","Alex","confirmed"),/Delivery and reading are not yet verified/);
assert.match(governedOutcomeExpression("maintenance","maintenance.appointment.confirm","Kitchen repair","confirmed"),/Appointment confirmed/);
assert.match(governedOutcomeExpression("notification","notification.ack","Notice","unobservable"),/Check Notifications before retrying/);
for(const domain of ["automation","message","maintenance","notification"]) {
 assert.match(governedOutcomeExpression(domain,"unknown","Record","unknown"),/haven't confirmed/);
 assert.match(governedOutcomeExpression(domain,"unknown","Record","failed"),/couldn't complete/);
}
console.log("Governed domain expression regression passed");

const {buildUtilityPurchasesAnswer,utilitySpendingRows}=require("../dist/oyi-core/domains/utilities/utilityConversationAnswers.js");
const purchase=(value,truth_state="confirmed")=>({fact_type:"utility_purchase",domain:"utilities",truth_state,value});
assert.match(buildUtilityPurchasesAnswer([purchase({service_key:"electricity",amount:50000,status:"pending_provider",settlement_status:"settled"})]),/Payment is settled.*Utility fulfilment is not confirmed/);
assert.match(buildUtilityPurchasesAnswer([purchase({service_key:"electricity",status:"completed",settlement_status:"settled",token_reference:"fixture-reference"})]),/A token reference is recorded/);
assert.doesNotMatch(buildUtilityPurchasesAnswer([purchase({service_key:"electricity",status:"completed",token_reference:"fixture-reference"})]),/fixture-reference/);
assert.match(buildUtilityPurchasesAnswer([purchase({},"unavailable")]),/couldn’t retrieve/);
const debit=(status,truth_state="confirmed")=>({domain:"utilities",truth_state,value:{category:"electricity",direction:"debit",amount:1000,status}});
assert.equal(utilitySpendingRows([debit("completed"),debit("pending"),debit("failed"),debit("completed","unavailable")])[0].amount,"₦1,000");
console.log("Utility settlement and spending evidence regression passed");

const {createConversationProgressPublisher}=require("../dist/oyi-core/presentation/conversationProgress.js");
const stagesA=[],stagesB=[];
const publishA=createConversationProgressPublisher(event=>stagesA.push(event));
const publishB=createConversationProgressPublisher(event=>stagesB.push(event));
publishA("request_received");publishA("request_received");publishA("legacy_fallback_used");publishB("authority_decided");publishA("evidence_planned");publishA("response_composed");
assert.deepEqual(stagesA,[{stage:"understanding_request",sequence:1},{stage:"checking_evidence",sequence:2},{stage:"response_prepared",sequence:3}]);
assert.deepEqual(stagesB,[{stage:"authority_checked",sequence:1}]);
assert.doesNotThrow(()=>createConversationProgressPublisher(()=>{throw Error("disconnected")})("execution_started"));
console.log("Canonical progress isolation regression passed");

assert.match(deviceOutcomeExpression("AC","unobservable"),/Check its state before retrying/);
assert.doesNotMatch(deviceOutcomeExpression("AC","unobservable"),/was accepted/);
assert.match(deviceOutcomeExpression("AC","timed_out"),/Verification timed out/);
const {commandOutcomeTruth,commandOutcomeLabel}=require("../dist/oyi-core/presentation/commandOutcomeTruth.js");
const cases=[
 [{status:"failed",physical_effect_status:"unknown",provider_status:"accepted"},"failed"],
 [{status:"provider_rejected",confirmation_status:"not_observable"},"failed"],
 [{status:"state_mismatch",verified:true},"contradicted"],
 [{status:"confirmation_timed_out",provider_status:"accepted"},"timed_out"],
 [{status:"cancelled"},"cancelled"],
 [{final_status:"cancelled",execution_status:"failed"},"cancelled"],
 [{final_status:"confirmation_timed_out",execution_status:"failed"},"timed_out"],
 [{status:"failed",verified:true},"failed"],
 [{status:"executed"},"recorded"],
 [{status:"dispatching",physical_effect_status:"unknown"},"dispatching"],
 [{status:"accepted_for_processing"},"dispatching"],
 [{status:"provider_ack_only"},"accepted"],
 [{provider_status:"accepted"},"accepted"],
 [{status:"state_confirmed",physical_effect_status:"unknown"},"state_confirmed"],
 [{status:"executed",verified:true},"state_confirmed"],
 [{status:"unconfirmed"},"recorded"],
 [{status:"unknown",confirmation_status:"not_observable"},"recorded"],
];
for(const [evidence,expected] of cases) assert.equal(commandOutcomeTruth(evidence),expected,JSON.stringify(evidence));
assert.equal(commandOutcomeLabel({status:"failed",physical_effect_status:"unknown"}),"Failed");
const {buildCommandOutcomeAnswer}=require("../dist/oyi-core/presentation/conversationAnswerPresentation.js");
assert.match(buildCommandOutcomeAnswer({status:"failed",physical_effect_status:"unknown"}),/did not complete successfully/);
assert.match(buildCommandOutcomeAnswer({status:"dispatching"}),/Provider acceptance.*not confirmed/);
assert.match(buildCommandOutcomeAnswer({status:"state_confirmed",physical_effect_status:"unknown"}),/appliance itself was not independently verified/);
assert.match(buildCommandOutcomeAnswer({status:"provider_accepted"}),/controller accepted/);
assert.match(buildCommandOutcomeAnswer({status:"executed"}),/have not confirmed its outcome/);
console.log("Verification evidence precedence and expression regression passed");

const {isConfirmationText}=require("../dist/oyi-core/interpretation/confirmationText.js");
for(const phrase of ["Yes, proceed.","Yes, please proceed.","Yeah, go ahead.","Yep, do it.","Confirm.","Yes proceed"]) assert.equal(isConfirmationText(phrase),true,phrase);
for(const phrase of ["Yes, but don't proceed","Yes, proceed with another device","Yes or no?","Don't proceed","Is it on now?","Yes, cancel"]) { assert.equal(isConfirmationText(phrase),false,phrase); }
console.log("Bounded conversational approval regression passed");

const {parseFollowUpIntent,prioritizeResultSet,hasFailedRun}=require("../dist/oyi-core/interpretation/followUpResolver.js");
assert.deepEqual(parseFollowUpIntent("Which of those needs my attention?"),{type:"prioritize"});
assert.deepEqual(parseFollowUpIntent("Which of them need attention?"),{type:"prioritize"});
assert.deepEqual(parseFollowUpIntent("Is it on now?"),{type:"status_check"});
const refs=[{canonical_id:"ok",attributes:{last_run_status:"success"}},{canonical_id:"failed",attributes:{last_run_status:"failed"}}];
assert.equal(hasFailedRun(refs[0]),false);
assert.equal(hasFailedRun(refs[1]),true);
assert.equal(prioritizeResultSet({object_refs:refs})[0].canonical_id,"failed");
const {observedSwitchState,conversationScope}=require("../dist/oyi-core/domains/devices/deviceEvidence.js");
assert.equal(observedSwitchState({online:true},"fresh",false),null);
assert.equal(observedSwitchState({switch:true},"fresh",false),true);
assert.equal(observedSwitchState({normalized_state:{switch_1:false}},"fresh",false),false);
assert.equal(observedSwitchState({switch:true},"stale",false),null);
assert.equal(observedSwitchState({switch:true},"fresh",true),null);
assert.equal(observedSwitchState({switch_1:true,switch_2:false},"fresh",false),null);
assert.equal(observedSwitchState({switch:true,normalized_state:{switch:false}},"fresh",false),null);
assert.equal(conversationScope({home_id:"untrusted"},{home_id:"verified"}).home_id,"verified");
const {requestedSwitchState,buildDeviceAvailabilityInventoryAnswer,buildHomeOperationalSummaryAnswer}=require("../dist/oyi-core/presentation/conversationAnswerPresentation.js");
assert.equal(requestedSwitchState("Which devices are currently on?"),true);
assert.equal(requestedSwitchState("Which devices are off?"),false);
assert.equal(requestedSwitchState("Which devices are online?"),null);
const device=(label,operating_state)=>({fact_type:"device_availability",object:{label},value:{availability:"online",operating_state}});
const answer=buildDeviceAvailabilityInventoryAnswer([device("Room 2 AC switch",true),device("Other switch",false),device("Unknown switch",null)],undefined,"Which devices are currently on?");
assert.match(answer,/Room 2 AC switch/);
assert.doesNotMatch(answer,/Other switch/);
assert.match(answer,/1 device\(s\)/);
assert.match(buildDeviceAvailabilityInventoryAnswer([{fact_type:"device_inventory_unavailable"}]),/could not retrieve/);
assert.match(buildDeviceAvailabilityInventoryAnswer([]),/No devices were returned/);
const failure={fact_type:"automation_event",domain:"automations",object:{canonical_id:"a",label:"Living room lighting"},statement:"Run failed.",value:{}};
const summary=buildHomeOperationalSummaryAnswer([failure,failure,failure]);
assert.match(summary,/Living room lighting: Run failed \(3 observations\)/);
assert.doesNotMatch(buildHomeOperationalSummaryAnswer([]),/looks stable/);
const {buildUtilitySpendingAnswer,buildUtilitySpendingComparisonAnswer}=require("../dist/oyi-core/domains/utilities/utilityConversationAnswers.js");
assert.match(buildUtilitySpendingAnswer([debit("completed"),debit("completed","unavailable")]),/could not retrieve/);
assert.match(buildUtilitySpendingComparisonAnswer([debit("completed")],[debit("completed","unavailable")]),/cannot compare/);
assert.match(buildUtilitySpendingComparisonAnswer([debit("completed")],[]),/do not have confirmed/);
console.log("Consumer live acceptance regression cases passed");

const {buildDeviceFollowUpAnswer}=require("../dist/oyi-core/presentation/deviceFollowUpAnswer.js");
const followup={label:"Room 2 AC switch",objectType:"device_channel",truth:"confirmed",freshness:"fresh",virtual:false,facts:{selected_channel:{state:true}}};
assert.match(buildDeviceFollowUpAnswer(followup),/currently switched on/);
assert.match(buildDeviceFollowUpAnswer({...followup,facts:{selected_channel:{state:false}}}),/currently switched off/);
for (const patch of [{freshness:"stale"},{truth:"observed"},{truth:"unavailable"},{virtual:true},{facts:{selected_channel:{state:null}}},{facts:{selected_channel:{state:"on"}}}]) {
  assert.match(buildDeviceFollowUpAnswer({...followup,...patch}),/cannot confirm/);
}
assert.match(buildDeviceFollowUpAnswer({...followup,objectType:"device",facts:{state:{normalized_state:{switch_1:true}},channels:{channel_keys:["switch_1"]}}}),/currently switched on/);
assert.match(buildDeviceFollowUpAnswer({...followup,objectType:"device",facts:{state:{normalized_state:{switch_1:true,switch_2:false}}}}),/cannot confirm/);
assert.match(buildDeviceFollowUpAnswer({...followup,objectType:"device",facts:{state:{normalized_state:{online:true}}}}),/cannot confirm/);
const maintenanceRef=(id,status,priority)=>({canonical_id:id,object_type:"maintenance_request",status,attributes:{priority}});
const unresolved=maintenanceRef("open-1","open","medium");
assert.deepEqual(prioritizeResultSet({domain:"maintenance",object_refs:[maintenanceRef("closed-1","completed","critical"),unresolved,unresolved,maintenanceRef("unknown-1",null,"high")]}),[unresolved]);
assert.deepEqual(prioritizeResultSet({domain:"maintenance",object_refs:[maintenanceRef("resolved-1","resolved","high")]}),[]);
console.log("Device follow-up truth and maintenance lifecycle regressions passed");

const electric={...debit("completed"),fact_type:"wallet_transaction",source_id:"electric-1",value:{direction:"debit",status:"completed",amount:5000,utility_category:"utility_token"}};
assert.deepEqual(utilitySpendingRows([electric,electric,{...electric,fact_type:"utility_purchase",source_id:"purchase-1"}]),[{category:"Electricity",amount:"₦5,000",status:"confirmed"}]);
assert.match(buildUtilitySpendingAnswer([electric]),/electricity wallet debits/);
const run=(id,automation_id,name)=>({fact_type:"automation_run",domain:"automations",scope:{home_id:"home-1"},object:{canonical_id:id,label:"Automation run"},statement:"Run failed.",value:{automation_id,automation_name:name}});
const grouped=buildHomeOperationalSummaryAnswer([run("r1","a1","Lighting"),run("r2","a1","Lighting"),run("r3","a2","Lighting")]);
assert.match(grouped,/Lighting: Run failed \(2 observations\)/);
assert.equal((grouped.match(/Lighting: Run failed/g)||[]).length,2);
console.log("Financial debit deduplication and scoped awareness grouping regressions passed");

// Final consumer intelligence closure: distinct incident counts, lifecycle consistency and funding exclusion.
assert.match(grouped,/Needs attention: 2 items in the authorised evidence window \(3 observations\)/);
assert.deepEqual(prioritizeResultSet({domain:"maintenance",object_refs:[maintenanceRef("verified-1","verified","critical"),maintenanceRef("unknown-2","unknown","high"),unresolved]}),[unresolved]);
const {buildMaintenanceRequestsAnswer}=require("../dist/oyi-core/presentation/conversationAnswerPresentation.js");
const maintenanceFact=(id,status)=>({fact_type:"maintenance_request",truth_state:"confirmed",object:{canonical_id:id,label:id},value:{status}});
assert.match(buildMaintenanceRequestsAnswer([maintenanceFact("a","verified"),maintenanceFact("b","open"),maintenanceFact("b","open"),maintenanceFact("c","unknown")]),/3 maintenance requests are on record, 1 still unresolved/);
assert.match(buildMaintenanceRequestsAnswer([{fact_type:"maintenance_request",truth_state:"unavailable"}]),/could not retrieve/);
assert.deepEqual(utilitySpendingRows([{...electric,value:{...electric.value,type:"wallet_funding"}},{...electric,value:{...electric.value,direction:"credit"}},{...electric,value:{...electric.value,type:"refund"}}]),[]);
assert.match(buildUtilitySpendingAnswer([electric]),/does not confirm electricity token delivery or consumption/);
console.log("Consumer intelligence closure regressions passed");

const {parseSceneMutation}=require("../dist/oyi-core/interpretation/sceneMutation.js");
const {parseSemanticFrame:sceneFrame}=require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
for(const [prompt,op] of [["Create a scene called Test Evening that turns off the Room 2 AC switch.","scene.create"],["Rename that scene to Test Night.","scene.edit"],["Run that scene.","scene.run"],["Delete the test scene.","scene.delete"]]){
 const frame=sceneFrame(prompt);assert.equal(frame.domain,"scenes");assert.equal(frame.operation,op);assert.equal(frame.mutationIntent,true);
}
assert.equal(parseSceneMutation("Create a scene called Test Evening that turns off the Room 2 AC switch.").device,"Room 2 AC switch");
assert.equal(parseSceneMutation("Run that scene.").name,"that");
assert.equal(parseSceneMutation("Create a scene called Night that turns on Hall switch channel 2.").channel,"switch_2");
assert.equal(parseSceneMutation("Show me all my scenes."),null);
assert.match(governedOutcomeExpression("scene","scene.create","Evening","confirmed"),/No device command was sent/);
assert.match(governedOutcomeExpression("scene","scene.run","Evening","unobservable"),/couldn't verify/);
console.log("Scene mutation routing and expression regressions passed");

for(const prompt of ["Is the Room 2 AC switch off now?","What is the current state of the Room 2 AC switch?"]){
 const frame=sceneFrame(prompt);assert.equal(frame.operation,"device.status");assert.equal(frame.domain,"devices");assert.equal(frame.mutationIntent,false);assert.equal(frame.primaryEntity.text,"Room 2 AC switch");
}
assert.equal(sceneFrame("Turn off the Room 2 AC switch.").operation,"device.power.off");
assert.equal(sceneFrame("Turn off the Room 2 AC switch.").mutationIntent,true);
assert.equal(parseSceneMutation("Delete the scene named Test Night.").name,"Test Night");
assert.deepEqual(parseFollowUpIntent("Which of those should I prioritize?"),{type:"prioritize"});
const namedStatus={...device("Room 2 AC switch",false),truth_state:"confirmed"};
assert.match(buildDeviceAvailabilityInventoryAnswer([namedStatus],undefined,"Is the Room 2 AC switch off now?"),/currently switched off/);
assert.match(buildDeviceAvailabilityInventoryAnswer([{...namedStatus,value:{operating_state:null}}],undefined,"What is the current state of the Room 2 AC switch?"),/cannot confirm/);
console.log("Consumer live read versus execute and scene naming regressions passed");

const {parseVisitorCreate,visitorCreateIntent}=require("../dist/oyi-core/interpretation/visitorMutation.js");
const visitorPrompt="Create a visitor pass for Test Visitor with phone 00000000000 valid for 2 hours.";
assert.deepEqual(parseVisitorCreate(visitorPrompt),{name:"Test Visitor",phone:"00000000000",hours:2});
assert.equal(sceneFrame(visitorPrompt).operation,"visitor.create");
assert.equal(sceneFrame(visitorPrompt).domain,"visitors");
assert.equal(sceneFrame(visitorPrompt).mutationIntent,true);
assert.equal(visitorCreateIntent("Show me my visitors."),false);
for(const prompt of ["Create a visitor pass for James.","Create a visitor pass for James tomorrow with phone 00000000000.","Create a visitor pass for James with phone 00000000000 valid for 24 hours.","Create a visitor pass for James with phone 00000000000 and open the gate."]) {
 assert.equal(parseVisitorCreate(prompt),null);
 assert.equal(visitorCreateIntent(prompt),true);
}
assert.match(governedOutcomeExpression("visitor","visitor.create","James","confirmed"),/No physical entry or invitation delivery has been verified/);
assert.match(governedOutcomeExpression("visitor","visitor.create","James","unobservable"),/Check Visitors before retrying/);
console.log("Visitor governed creation routing and outcome regressions passed");

const {visitorCredentialValid}=require("../dist/services/visitorAccessTransition.js");
const visitorNow=Date.parse("2026-12-09T10:00:00Z");
for(const status of ["active","pending","approved"]) assert.equal(visitorCredentialValid({status,expires_at:"2026-12-09T11:00:00Z"},visitorNow),true);
for(const status of ["denied","expired","entered","exited","revoked","cancelled","unknown"]) assert.equal(visitorCredentialValid({status,expires_at:"2026-12-09T11:00:00Z"},visitorNow),false);
for(const expires_at of [null,"","invalid","2026-12-09T09:59:59Z","2026-12-09T10:00:00Z"]) assert.equal(visitorCredentialValid({status:"active",expires_at},visitorNow),false);
assert.equal(visitorCredentialValid(null,visitorNow),false);
console.log("Visitor credential status and expiry regressions passed");

const {visitorTransitionAllowed}=require("../dist/services/visitorAccessTransition.js");
for(const [from,to] of [["active","approved"],["pending","approved"],["approved","entered"],["entered","exited"],["approved","denied"],["active","expired"]])assert.equal(visitorTransitionAllowed(from,to),true);
for(const [from,to] of [["denied","active"],["expired","approved"],["entered","approved"],["exited","active"],["active","entered"],["approved","exited"],["active","arbitrary"],["unknown","approved"]])assert.equal(visitorTransitionAllowed(from,to),false);
console.log("Facility visitor lifecycle guard regressions passed");

const {isMaintenanceNamedRead,isMaintenanceLifecycleFollowUp,resolveMaintenanceCandidate}=require("../dist/oyi-core/domains/maintenance/maintenanceTargetResolver.js");
const {selectMaintenanceDetailFact,buildMaintenanceDetailAnswer}=require("../dist/oyi-core/presentation/conversationAnswerPresentation.js");
const lightFact={...maintenanceFact("light","assigned"),object:{canonical_id:"light",label:"a faulty bathroom light"},value:{title:"a faulty bathroom light",description:"Integration test",status:"assigned",assigned_to:true,assigned_professional:{display_name:"Green smart estate",role:"owner"}}};
const fanFact={...maintenanceFact("fan","open"),value:{title:"The bathroom extractor fan has stopped working",status:"open"}};
const sinkFact={...maintenanceFact("sink","open"),value:{title:"The kitchen sink is leaking underneath and requires a plumber",status:"open"}};
const maintenanceFacts=[lightFact,fanFact,sinkFact];
for(const question of ["Who has been assigned to fix my bathroom light?","When is the technician coming to fix my bathroom light?","What is the current status of my faulty bathroom light maintenance request?"]){
 assert.equal(isMaintenanceNamedRead(question),true);
 assert.equal(selectMaintenanceDetailFact(maintenanceFacts,question).object.canonical_id,"light");
 if(!question.startsWith("When")) assert.match(buildMaintenanceDetailAnswer(maintenanceFacts,question),/Responsible Facility contact: Green smart estate/);
 assert.match(buildMaintenanceDetailAnswer(maintenanceFacts,question),/No verified visit window/);
}
assert.equal(isMaintenanceLifecycleFollowUp("What happens next?"),true);
assert.equal(isMaintenanceLifecycleFollowUp("When is the technician coming?"),true);
assert.equal(isMaintenanceLifecycleFollowUp("When is the technician coming to fix the bathroom fan?"),false);
assert.equal(isMaintenanceNamedRead("Confirm the maintenance appointment"),false);
assert.equal(selectMaintenanceDetailFact(maintenanceFacts,"What happens next?","light"),lightFact);
assert.equal(selectMaintenanceDetailFact(maintenanceFacts,"What happens next?","another-home"),null);
assert.match(buildMaintenanceDetailAnswer(maintenanceFacts,"What happens next?","light"),/confirm the attending technician and arrange a visit/);
assert.match(buildMaintenanceDetailAnswer([{...lightFact,value:{...lightFact.value,status:"verified"}}],"What happens next?","light"),/work cycle is closed/);
assert.equal(selectMaintenanceDetailFact(maintenanceFacts,"What is the status of my garage roof maintenance request?"),null);
console.log("Maintenance named read and lifecycle continuity regressions passed");

for(const q of ["What about the maintenance issue?","Tell me about the maintenance request.","Explain that maintenance issue.","Go back to the maintenance issue."]){
 assert.equal(isMaintenanceNamedRead(q),false,"generic domain reference must retain cross-domain continuity");
}
assert.equal(isMaintenanceNamedRead("Tell me about the faulty bathroom light maintenance request."),true);

const {maintenanceContextSubject,resolveMaintenanceContextSubject}=require("../dist/oyi-core/domains/maintenance/maintenanceTargetResolver.js");
const identity=f=>({id:f.object.canonical_id,title:f.value.title,description:f.value.description});
const subject=maintenanceContextSubject("What about the bathroom extractor fan?");
assert.equal(subject,"bathroom extractor fan");
assert.equal(resolveMaintenanceContextSubject(maintenanceFacts,subject,identity),fanFact);
assert.equal(resolveMaintenanceContextSubject(maintenanceFacts,"bathroom roof",identity),null);
assert.equal(resolveMaintenanceContextSubject(maintenanceFacts,"bathroom",identity),null);
for(const q of ["What about the maintenance issue?","What about it?","What about the first one?","What about the appointment?","What about cancelling the appointment?","What about cancel the appointment?"]){
 assert.equal(maintenanceContextSubject(q),null);
}
const concise=buildMaintenanceDetailAnswer(maintenanceFacts,"When is the technician coming?","light");
assert.match(concise,/No verified visit window/);
assert.doesNotMatch(concise,/Responsible Facility contact/);
console.log("Maintenance contextual subject switching regressions passed");

for(const q of ["What about my bathroom light again?","How about the bathroom light once more?","Tell me about the bathroom light from earlier."]){
 const returnSubject=maintenanceContextSubject(q);
 assert.equal(returnSubject,"bathroom light");
 assert.equal(resolveMaintenanceContextSubject(maintenanceFacts,returnSubject,identity),lightFact);
}
for(const q of ["Is my bathroom light on?","Turn on my bathroom light.","What about my bathroom light switched on?","What about the bathroom light device status?"]){
 assert.equal(maintenanceContextSubject(q),null);
}
assert.equal(sceneFrame("Turn on my bathroom light.").mutationIntent,true);
assert.equal(sceneFrame("Is my bathroom light on?").domain,"devices");

const {buildCommunityPostPresentation}=require("../dist/oyi-core/domains/community/communityConversationAnswers.js");
const post=(id,official,media=[])=>({fact_type:"community_post",truth_state:"confirmed",object:{canonical_id:id},scope:{estate_id:"estate-1"},value:{title:id,body:"Original post",is_official:official,media,media_count:media.length}});
const posts=[post("notice",true,[{index:0,type:"image",available:true,url:"https://private.example/secret"},{index:1,type:"video",available:true}]),post("resident",false)];
const presentation=buildCommunityPostPresentation(posts,"Show community posts");
assert.equal(presentation.blocks.length,2);
assert.equal(presentation.blocks[0].media[1].type,"video");
assert.doesNotMatch(JSON.stringify(presentation.blocks),/private.example|https:/);
assert.equal(buildCommunityPostPresentation(posts,"Show announcements").blocks.length,1);
assert.equal(buildCommunityPostPresentation(posts,"Show photos").blocks.length,1);
assert.equal(buildCommunityPostPresentation(posts,"Summarize community posts").blocks.length,0);
assert.equal(buildCommunityPostPresentation([{...posts[0],truth_state:"unavailable"}],"Show community posts").blocks.length,0);
console.log("Community multimedia response contract regressions passed");

const namedNotice=post("Water shutdown notice",true,[{index:0,type:"image",available:true}]);
const officialPresentation=buildCommunityPostPresentation([namedNotice,posts[1]],"Any important community announcements?");
assert.match(officialPresentation.answer,/Water shutdown notice/);
assert.doesNotMatch(officialPresentation.answer,/Original post|resident/);
assert.equal(officialPresentation.blocks.length,1);
assert.equal(officialPresentation.facts.length,1);
assert.match(presentation.answer,/notice; resident/);
assert.doesNotMatch(presentation.answer,/Original post/);
assert.equal(buildCommunityPostPresentation([],"Show community posts").answer,null);

const imageOnly=post("Photo only",false,[{index:0,type:"image",available:true}]);
const videoOnly=post("Video only",false,[{index:0,type:"video",available:true}]);
assert.deepEqual(buildCommunityPostPresentation([imageOnly,videoOnly],"Show community posts with videos").blocks.map(b=>b.post_id),["Video only"]);
assert.deepEqual(buildCommunityPostPresentation([imageOnly,videoOnly],"Show community posts with photos").blocks.map(b=>b.post_id),["Photo only"]);
const datedNotices=[{...namedNotice,occurred_at:"2026-06-01T00:00:00Z"},{...post("New official notice",true),occurred_at:"2026-12-01T00:00:00Z"},{...posts[1],occurred_at:"2026-12-02T00:00:00Z"}];
assert.equal(buildCommunityPostPresentation(datedNotices,"Summarize the latest community announcement").facts[0].object.canonical_id,"New official notice");
assert.equal(buildCommunityPostPresentation(datedNotices,"Summarize the latest community announcement").facts.length,1);
const welcomeBody = "Welcome to the Oyi Community! This is a space to meet your neighbours, share updates, and get involved.";
const clipped = {...post("welcome",false), value:{...post("welcome",false).value,title:welcomeBody.slice(0,75),body:welcomeBody}};
const welcome = buildCommunityPostPresentation([clipped], "Show the latest community post", {naturalExcerpt:true});
assert.equal(welcome.answer, "Community post: Welcome to the Oyi Community!");
assert.equal(welcome.blocks[0].title,clipped.value.title);
assert.equal(welcome.blocks[0].body,welcomeBody);
assert.equal(buildCommunityPostPresentation([namedNotice],"Show announcements",{naturalExcerpt:true}).answer,"Official update: Water shutdown notice.");
console.log("Community media and latest official summary regressions passed");
