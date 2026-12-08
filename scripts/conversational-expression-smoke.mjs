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

const {isConfirmationText}=require("../dist/oyi-core/orchestration/ConversationOrchestrator.js");
for(const phrase of ["Yes, proceed.","Yes, please proceed.","Yeah, go ahead.","Yep, do it.","Confirm.","Yes proceed"]) assert.equal(isConfirmationText(phrase),true,phrase);
for(const phrase of ["Yes, but don't proceed","Yes, proceed with another device","Yes or no?","Don't proceed","Is it on now?","Yes, cancel"]) { assert.equal(isConfirmationText(phrase),false,phrase); }
console.log("Bounded conversational approval regression passed");
