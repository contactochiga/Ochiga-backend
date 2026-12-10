import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const {utilityTelemetryIntent,utilityTelemetryUnavailable}=require("../dist/oyi-core/interpretation/utilityTelemetryIntent.js");
const {parseSemanticFrame}=require("../dist/oyi-core/interpretation/SemanticFrameParser.js");
for(const [prompt,operation] of [
 ["How much electricity have I used?","utilities.usage"],
 ["Show my water consumption","utilities.usage"],
 ["How many electricity units do I have left?","utilities.balance"],
 ["What is my meter credit?","utilities.balance"],
 ["Is my meter online?","utilities.meter"],
 ["Check my meter status","utilities.meter"]
]){
 assert.equal(utilityTelemetryIntent(prompt),operation,prompt);
 const frame=parseSemanticFrame(prompt);
 assert.equal(frame.operation,operation,prompt);
 assert.equal(frame.domain,"utilities",prompt);
 assert.equal(frame.mutationIntent,false,prompt);
 assert.ok(/cannot verify|do not have verified/.test(utilityTelemetryUnavailable(operation)));
}
for(const prompt of ["Buy electricity","Show my electricity purchase history","How much did I spend on electricity?","Show wallet balance","Turn off the meter","Check meter status and then buy electricity","Forecast electricity usage"]){
 assert.equal(utilityTelemetryIntent(prompt),null,prompt);
}
console.log("Consumer utility telemetry routing regression passed");
