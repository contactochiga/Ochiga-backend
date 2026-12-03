// Shared read/action matching; only operates on already authorized candidates.
const stop=new Set("my the a an i is to of for and what when who request maintenance status problem fix coming assigned technician appointment visit current has been about this with confirm proposed reschedule oyi on please accept can could you have don t".split(" "));
function tokens(value:unknown){return [...new Set((String(value||"").toLowerCase().match(/[a-z0-9]+/g)||[]).filter(w=>!stop.has(w)))];}
function matches(a:string,b:string){
  if(a===b)return true;
  // Adjacent transposition only, for substantive words (e.g. toliet).
  if(a.length!==b.length||a.length<5)return false;
  const diff=[...a].map((c,i)=>c===b[i]?-1:i).filter(i=>i>=0);
  return diff.length===2&&diff[1]===diff[0]+1&&a[diff[0]]===b[diff[1]]&&a[diff[1]]===b[diff[0]];
}
export function resolveMaintenanceCandidate<T>(rows:T[],message:string,identity:(row:T)=>{id:unknown;title:unknown},targetId?:string|null,allowSingleRead=false):T|null{
  if(targetId)return rows.find(row=>identity(row).id===targetId)||null;
  const query=tokens(message);
  const ranked=rows.map(row=>({row,score:tokens(identity(row).title).filter(w=>query.some(q=>matches(w,q))).length})).sort((a,b)=>b.score-a.score);
  if(ranked[0]?.score>0&&ranked[0].score>(ranked[1]?.score||0))return ranked[0].row;
  if(rows.length===1&&(allowSingleRead||query.length===0))return rows[0];
  return null;
}
