const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function maintenanceCommunicationPilot() {
  const parts=(process.env.OYI_MAINTENANCE_COMMUNICATION_PILOT||"").split(",");
  if(parts.length!==7)return null;
  const [estate,home,request,resident,technician,start,end]=parts;
  if(![estate,home,request,resident,technician].every(v=>uuid.test(v))||
    resident===technician||!iso.test(start)||!iso.test(end))return null;
  const starts=Date.parse(start),expires=Date.parse(end),now=Date.now();
  if(!Number.isFinite(starts)||!Number.isFinite(expires)||new Date(starts).toISOString()!==start||
    new Date(expires).toISOString()!==end||expires-starts>2*60*60*1000||now<starts||now>=expires)return null;
  return {estate,home,request,resident,technician};
}
