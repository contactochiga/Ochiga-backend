import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const {deviceApprovalExpression,deviceOutcomeExpression,governedOutcomeExpression}=require("../dist/oyi-core/presentation/conversationalExpression.js");
assert.equal(deviceApprovalExpression("Room 2 AC switch",true),"Shall I turn on Room 2 AC switch?");
assert.equal(deviceApprovalExpression("Living room switch",false,"Channel 2"),"Shall I turn off Channel 2 on Living room switch?");
assert.match(deviceApprovalExpression("AC",null),/No command has been sent/);
assert.match(deviceOutcomeExpression("AC","unobservable"),/accepted, but I couldn't verify/);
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
