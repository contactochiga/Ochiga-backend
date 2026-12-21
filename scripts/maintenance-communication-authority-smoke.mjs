import assert from "node:assert/strict";
import authority from "../dist/services/maintenanceCommunicationAuthority.js";
const authorize = authority.authorizeMaintenanceCommunication;
const scope = {requestId:"job", estateId:"estate", homeId:"unit"};
const binding = {...scope, assignmentId:"assign-v1", residentId:"principal", technicianId:"tech", threadId:"job-thread"};
const base = {
  scope,
  participant:{surface:"consumer", actorId:"principal", peerId:"tech", canCommunicate:true},
  assignment:{...scope, assignmentId:"assign-v1", residentId:"principal", technicianId:"tech", status:"in_progress"},
  acceptance:{...scope, assignmentId:"assign-v1", technicianId:"tech", accepted:true},
  resident:{estateId:"estate",homeId:"unit",actorId:"principal",active:true,messagesAllowed:true},
  technician:{estateId:"estate",actorId:"tech",active:true,mayHandleJob:true},
  operation:"start_chat"
};
assert.deepEqual(authorize(base),{category:"maintenance",...scope,assignmentId:"assign-v1",residentId:"principal",technicianId:"tech",threadId:null});
const seated={...base,threadBinding:binding};
for(const operation of ["send","start_call","answer_call","return_call"]){
  assert.equal(authorize({...seated,operation}).threadId,"job-thread");
  assert.equal(authorize({...base,operation}),null,"generic inbox is not a job thread");
  assert.equal(authorize({...seated,operation,threadBinding:{...binding,requestId:"other-job"}}),null);
  assert.equal(authorize({...seated,operation,threadBinding:{...binding,assignmentId:"old"}}),null);
}
assert.equal(authorize({...seated,operation:"send",participant:{surface:"facility",actorId:"tech",peerId:"principal",canCommunicate:true}}).threadId,"job-thread");
for(const status of ["new","assigned","completed","resolved","verified","closed","cancelled"]){
  assert.equal(authorize({...seated,assignment:{...base.assignment,status}}),null);
}
for(const side of [
  {acceptance:null},{acceptance:{...base.acceptance,assignmentId:"old"}},
  {assignment:{...base.assignment,technicianId:"replacement",assignmentId:"assign-v2"}},
  {scope:{...scope,homeId:"different-unit"}},{scope:{...scope,estateId:"different-estate"}},
  {resident:{...base.resident,active:false}},{resident:{...base.resident,messagesAllowed:false}},
  {technician:{...base.technician,active:false}},{technician:{...base.technician,mayHandleJob:false}},
  {participant:{...base.participant,actorId:"another-occupant"}},
  {participant:{...base.participant,canCommunicate:false}},
  {participant:{surface:"facility",actorId:"manager",peerId:"principal",canCommunicate:true}}
]) assert.equal(authorize({...seated,operation:"return_call",...side}),null);
console.log("Maintenance communication: exact home, resident, assignment, accept, callback and revocation fixtures passed.");
