import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {parseVisitorDraftStart,visitorDraftMissing,visitorDraftInput}=require("../dist/oyi-core/interpretation/visitorMutation.js");
let fields=parseVisitorDraftStart("Create a visitor pass");
assert.deepEqual(fields,{});
assert.equal(visitorDraftMissing(fields),"name");
fields={...fields,...visitorDraftInput("name","James Okafor")};
assert.equal(visitorDraftMissing(fields),"phone");
fields={...fields,...visitorDraftInput("phone","Phone: +234 800 123 4567")};
assert.equal(visitorDraftMissing(fields),"hours");
fields={...fields,...visitorDraftInput("hours","2 hours")};
assert.equal(visitorDraftMissing(fields),null);
assert.deepEqual(fields,{name:"James Okafor",phone:"+2348001234567",hours:2});
assert.deepEqual(parseVisitorDraftStart("Create a visitor pass for James with phone 08001234567"),{name:"James",phone:"08001234567"});
assert.deepEqual(parseVisitorDraftStart("Create a visitor pass for James with phone 08001234567 valid for 2 hours"),{name:"James",phone:"08001234567",hours:2});
assert.deepEqual(parseVisitorDraftStart("Create a visitor pass for James"),{name:"James"});
for(const value of ["tomorrow","13 hours","0 hours","2 hours tomorrow","yes"])assert.equal(visitorDraftInput("hours",value),null);
for(const value of ["Show wallet balance","Yes","James tomorrow","Turn off the lights"])assert.equal(visitorDraftInput("name",value),null);
for(const value of ["Create a visitor pass for James tomorrow","Create a visitor pass for James with phone 08001234567 valid for 13 hours"])assert.equal(parseVisitorDraftStart(value),null);
console.log("Visitor clarification parser regression passed");

const {parseVisitorApproval}=require("../dist/oyi-core/interpretation/visitorMutation.js");
const {parseSemanticFrame}=require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
assert.equal(parseVisitorApproval("Approve visitor James Okafor"),"James Okafor");
assert.equal(parseSemanticFrame("Approve visitor James Okafor").operation,"visitor.approve");
assert.equal(parseSemanticFrame("Approve visitor James Okafor").mutationIntent,true);
for(const prompt of ["Approve all visitors","Approve visitor James and open gate","Approve visitor James tomorrow","Is visitor James approved?","Revoke visitor James"])assert.equal(parseVisitorApproval(prompt),null,prompt);
const {governedOutcomeExpression}=require("../dist/oyi-core/presentation/conversationalExpression.js");
assert.match(governedOutcomeExpression("visitor","visitor.approve","James","confirmed"),/access approved and verified/);
assert.doesNotMatch(governedOutcomeExpression("visitor","visitor.approve","James","confirmed"),/pass created/);

const {parseVisitorDecision}=require("../dist/oyi-core/interpretation/visitorMutation.js");
for(const verb of ["approve","deny","revoke"]){
 const prompt=verb+" visitor James Okafor";
 assert.deepEqual(parseVisitorDecision(prompt),{operation:"visitor."+verb,name:"James Okafor"});
 const frame=parseSemanticFrame(prompt);
 assert.equal(frame.operation,"visitor."+verb);
 assert.equal(frame.domain,"visitors");
 assert.equal(frame.mutationIntent,true);
}
for(const prompt of ["Revoke all visitors","Deny visitor James and open gate","Revoke visitor James tomorrow","Revoke visitor James then approve John","Revoke visitor James before entry"])assert.equal(parseVisitorDecision(prompt),null,prompt);
assert.match(governedOutcomeExpression("visitor","visitor.deny","James","confirmed"),/access denied and verified/);
assert.match(governedOutcomeExpression("visitor","visitor.revoke","James","confirmed"),/access revoked and verified/);
for(const operation of ["visitor.deny","visitor.revoke"])assert.doesNotMatch(governedOutcomeExpression("visitor",operation,"James","confirmed"),/pass created/);
console.log("Visitor decision routing and outcome regression passed");

const extensionPrompt="Extend visitor James Okafor by 2 hours";
assert.deepEqual(parseVisitorDecision(extensionPrompt),{operation:"visitor.extend",name:"James Okafor",hours:2});
const extensionFrame=parseSemanticFrame(extensionPrompt);
assert.equal(extensionFrame.operation,"visitor.extend");
assert.equal(extensionFrame.domain,"visitors");
assert.equal(extensionFrame.mutationIntent,true);
for(const prompt of ["Extend visitor James by 0 hours","Extend visitor James by 13 hours","Extend visitor James by 2 hours tomorrow","Extend all visitors by 2 hours","Extend visitor James and John by 2 hours"])assert.equal(parseVisitorDecision(prompt),null,prompt);
assert.match(governedOutcomeExpression("visitor","visitor.extend","James","confirmed"),/validity extended and verified/);
console.log("Visitor extension routing regression passed");
