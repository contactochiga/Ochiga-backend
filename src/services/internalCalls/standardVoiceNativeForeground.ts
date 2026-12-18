import jwt from "jsonwebtoken";

/** Only a recent interactive password login for the exact canary actor can
 * request a one-use permit. None of these ordinary JWTs enter cold routes. */
export function createNativeForegroundVerifier(options:{
  appJwtKey:string;
  residentActorId:string;
  deadline:number;
  accountIsCurrent(actorId:string,signal:AbortSignal):Promise<boolean>;
  now?:()=>number;
}){
  const now=options.now??Date.now;
  return async(token:string,signal:AbortSignal)=>{
    if(signal.aborted||!options.appJwtKey)return null;
    try{
      const payload=jwt.verify(token,options.appJwtKey,{algorithms:["HS256"],maxAge:"5m",clockTimestamp:Math.floor(now()/1_000)});
      if(typeof payload==="string"||payload.id!==options.residentActorId||
        payload.oyiSessionPurpose!=="interactive_password_login"||payload.typ!==undefined||
        !Number.isSafeInteger(payload.exp)||!Number.isSafeInteger(payload.iat))return null;
      const end=Math.min((payload.exp as number)*1_000,(payload.iat as number)*1_000+300_000,options.deadline);
      if(end<=now()||(payload.iat as number)*1_000>now()||
        !await options.accountIsCurrent(options.residentActorId,signal)||signal.aborted||end<=now())return null;
      return {actorId:options.residentActorId,active:()=>now()<end};
    }catch{return null;}
  };
}
