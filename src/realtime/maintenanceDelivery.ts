/** Identity-based delivery; deliberately independent of the database and socket server. */
export function deliverMaintenanceInvalidation(sockets:Iterable<{data:{user?:{id?:unknown}};emit:(event:string,payload:any)=>unknown}>,audience:ReadonlySet<string>,payload:{estate_id:string;home_id:string|null;request_id:string;updated_at:string|null}){
 for(const socket of sockets){
  const authenticatedId=String(socket.data.user?.id||"");
  if(authenticatedId&&audience.has(authenticatedId))socket.emit("maintenance.updated",payload);
 }
}
