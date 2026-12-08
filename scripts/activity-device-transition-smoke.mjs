import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { deviceTransitionEvent, reconcileHistoricalDeviceEvent } = require("../dist/routes/activity.js");
const device = { id: "device-1", name: "Living room AC", home_id: "home-1", estate_id: "estate-1", category: "air_conditioner" };
const row = { id: "event-1", device_id: device.id, home_id: device.home_id, estate_id: device.estate_id, occurred_at: "2026-12-08T10:00:00Z", previous_state: {online:false}, new_state: {online:true}, source: "provider_reported", confidence_level: "confirmed" };
const online = deviceTransitionEvent({...row,event_type:"device.online"},device);
assert.equal(online.title,"Living room AC is back online");
assert.equal(online.target.name,device.name);
assert.equal(online.metadata.device_name,device.name);
assert.equal(online.action.href,"/devices?deviceId=device-1");
assert.equal(online.id,"device_event:event-1");
assert.equal(deviceTransitionEvent({...row,event_type:"device.online",previous_state:{online:true}},device),null);
for (const type of ["device.provider.sync","device.telemetry.received","device.command.requested","device.command.accepted","device.status.updated"]) assert.equal(deviceTransitionEvent({...row,event_type:type},device),null,type);
assert.equal(deviceTransitionEvent({...row,event_type:"device.offline",previous_state:{online:true},new_state:{online:false}},device).severity,"warning");
assert.equal(deviceTransitionEvent({...row,event_type:"device.command.failed"},device).severity,"critical");
assert.equal(deviceTransitionEvent({...row,event_type:"device.power.on"},device).title,"Living room AC turned on");
assert.equal(deviceTransitionEvent({...row,event_type:"device.online",home_id:"other"},device),null);
assert.equal(deviceTransitionEvent({...row,event_type:"device.online",estate_id:"other"},device),null);
assert.equal(deviceTransitionEvent({...row,event_type:"device.online",device_id:"other"},device),null);
assert.equal(deviceTransitionEvent({...row,event_type:"device.online",occurred_at:"invalid"},device),null);
console.log("Activity device transition regression passed");

const registry = new Map([[device.id,device]]);
const legacy = {...online, source:"notifications",target:{id:device.id},metadata:{payload:{device_id:device.id}},title:"Device online"};
assert.equal(reconcileHistoricalDeviceEvent(legacy,registry,"home-1").title,"Living room AC is back online");
assert.equal(reconcileHistoricalDeviceEvent({...legacy,home_id:"other"},registry,"home-1"),null);
assert.equal(reconcileHistoricalDeviceEvent({...legacy,type:"device.provider.sync"},registry,"home-1"),null);
// A valid, authorized action entity ID is also a supported historical identity source.
assert.equal(reconcileHistoricalDeviceEvent({...legacy,target:null,metadata:{}},registry,"home-1").target.id,device.id);
// Remove every identity source to exercise the unresolved-event path.
assert.equal(reconcileHistoricalDeviceEvent({...legacy,target:null,metadata:{},action:null},registry,"home-1"),null);
assert.equal(reconcileHistoricalDeviceEvent({...legacy,target:null,metadata:{},action:null,severity:"critical"},registry,"home-1").action,null);
console.log("Historical device reconciliation regression passed");
