/** Read-only candidates from an already authorized, resident-visible inventory.
 * Name/alias evidence is a suggestion, never a room assignment or control grant. */
export function normalizeRoomDeviceLabel(value:unknown):string {
 return String(value??"").normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g,"").replace(/(\d)gang\b/g,"$1 gang").replace(/[^a-z0-9]+/g," ").trim().replace(/\s+/g," ");
}
export type RoomDeviceCandidate={id:string;label:string;roomLabel:string|null;roomConflict:boolean};
export function findRoomDeviceCandidates(room:{id:string;name:string},devices:ReadonlyArray<any>,rooms:ReadonlyArray<{id:string;name:string}>):RoomDeviceCandidate[]{
 const phrase=normalizeRoomDeviceLabel(room.name);
 if(!phrase)return [];
 const roomLabels=new Map(rooms.map(r=>[String(r.id),r.name]));
 return devices.filter(d=>{
  const family=normalizeRoomDeviceLabel(d.device_family||d.category||d.type);
  const name=normalizeRoomDeviceLabel(d.name);
  const aliases=Array.isArray(d.metadata?.aliases)?d.metadata.aliases.map(normalizeRoomDeviceLabel):[];
  const labels=[name,...aliases];
  const possibleSwitch=/\b(switch|lights?|lighting|gang|lamp|bulb)\b/.test([family,...labels].join(" "));
  const excluded=/\b(lock|doorlock|camera|heater|television|tv|air conditioner|ac|socket|plug|curtain)\b/.test([family,name].join(" "));
  return d.id&&d.name&&possibleSwitch&&!excluded&&(String(d.room_id)===String(room.id)||labels.some(label=>(" "+label+" ").includes(" "+phrase+" ")));
 }).map(d=>({id:String(d.id),label:String(d.name),roomLabel:roomLabels.get(String(d.room_id))||null,roomConflict:String(d.room_id)!==String(room.id)})).sort((a,b)=>Number(a.roomConflict)-Number(b.roomConflict)||a.label.localeCompare(b.label));
}
export function selectRoomDeviceCandidate(candidates:ReadonlyArray<RoomDeviceCandidate>,message:string):RoomDeviceCandidate|null {
 const input=normalizeRoomDeviceLabel(message.replace(/^(?:use|select|choose)\s+/i,""));
 const matches=candidates.filter(c=>normalizeRoomDeviceLabel(c.label)===input);
 return matches.length===1?matches[0]:null;
}
