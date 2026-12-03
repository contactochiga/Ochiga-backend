// Pure appointment validation shared by the HTTP handler and regression tests.
export function parseAppointmentWindow(start:unknown,end:unknown,now=Date.now()){
 if(typeof start!=="string"||typeof end!=="string"||!/(Z|[+-]\d{2}:\d{2})$/i.test(start)||!/(Z|[+-]\d{2}:\d{2})$/i.test(end))return {ok:false as const,error:"Supply start and end with timezone offsets."};
 const s=Date.parse(start),e=Date.parse(end);
 if(!Number.isFinite(s)||!Number.isFinite(e)||s<=now||e<=s)return {ok:false as const,error:"Choose a future appointment with an end after its start."};
 return {ok:true as const,start:s,end:e};
}
export function appointmentResponseAllowed(state:string,decision:string){
 return state==="proposed"&&(decision==="confirm"||decision==="reschedule")||state==="confirmed"&&decision==="reschedule";
}
