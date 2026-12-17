import { reviewExpression } from "../../presentation/conversationalExpression";
import type {
  IntelligenceFact,
  OperationalObject,
  OperationalObjectType,
} from "../../contracts/canonicalConversation";

function text(value: unknown) {
  return String(value ?? "").trim();
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// Facts arrive official-first (see loadCommunityPostFacts) — this only
// presents that ordering, it does not re-rank.
export function buildCommunityLatestAnswer(facts: IntelligenceFact[]) {
  if (facts.some((fact) => fact.truth_state === "unavailable")) {
    return "Community updates are unavailable right now. I did not treat that as no announcements.";
  }
  if (!facts.length) return "I do not see any community updates for this estate.";
  const official = facts.filter((fact) => Boolean(recordOf(fact.value).is_official));
  if (!official.length) return `I see ${facts.length} community post${facts.length === 1 ? "" : "s"}, but nothing from management or an official category recently.`;
  const lines = official.slice(0, 3).map((fact) => { const value=recordOf(fact.value); const title=text(value.title); const body=communityBody(value.body); return body ? `${title}: ${body}` : `${title} (no further details provided)`; }).filter(Boolean);
  return `${official.length} official update${official.length === 1 ? "" : "s"} recently: ${lines.join("; ")}.`;
}

function naturalizeUserCopy(value: string) {
  return value
    .replace(/\bentity\b/gi, "record")
    .replace(/\btool\b/gi, "action")
    .replace(/\bworkflow\b/gi, "request")
    .replace(/\s+/g, " ")
    .trim();
}

export function communityObjectProfile(objectType: OperationalObjectType): { role: string; diagnostics: string[]; actions: string[] } {
  if (objectType === "message_thread") {
    return {
      role: "I track this community or direct message thread as an operational communication target, separate from Oyi conversation history.",
      diagnostics: ["participants", "latest message", "read state", "linked records"],
      actions: ["summarize", "draft reply", "open thread"],
    };
  }
  return {
    role: "I track this community item, audience, responses, and follow-up state.",
    diagnostics: ["audience", "responses", "status"],
    actions: ["summarize", "draft reply", "review activity"],
  };
}

export function communityObjectVoice(objectType: OperationalObjectType) {
  if (objectType === "message_thread") {
    return {
      healthy: "The message thread record is available.",
      unavailable: "I can't verify this message thread right now.",
      next: "Would you like a summary, unread status, or a drafted reply?",
    };
  }
  return {
    healthy: "The community item is available.",
    unavailable: "I can't verify this community item right now.",
    next: "Would you like a summary, recent replies, or to open Community?",
  };
}

export function communityRecommendation(object: OperationalObject) {
  if (object.object_type === "message_thread") return "I recommend summarizing the latest message before drafting a reply.";
  return "I recommend reviewing the latest replies before drafting a community response.";
}

export function communityConfirmationReply(object: OperationalObject, response: Record<string, unknown>) {
  const execution = recordOf(response.execution);
  const confirmations = Array.isArray(response.confirmations) ? response.confirmations.map(recordOf) : [];
  const pending = confirmations[0] || recordOf((Array.isArray(execution.results) ? execution.results : []).map(recordOf).find((row) => row.status === "pending_confirmation"));
  const summary = text(pending.summary || pending.title || execution.summary || response.understood);
  return reviewExpression("community", object.label, naturalizeUserCopy(summary));
}

export function communityContextualActions(object: OperationalObject) {
  const action = (label: string, prompt: string, risk = "read") => ({
    label,
    prompt,
    risk,
    operational_object: {
      object_type: object.object_type as OperationalObjectType,
      canonical_id: object.canonical_id,
    },
  });
  if (object.object_type === "message_thread") {
    return [
      action("Summarize", "Summarize this thread"),
      action("Unread", "Do I have unread messages here?"),
      action("Draft Reply", "Draft a reply", "approval"),
      action("Open", "Open this message thread"),
    ];
  }
  return [
    action("Summarize", "Summarize this community post"),
    action("Replies", "Show recent replies"),
    action("Draft Reply", "Draft a reply", "approval"),
    action("Open", "Open Community"),
  ];
}

export function buildCommunityReadAnswer(records: Array<Record<string, unknown>>, options: { domain: "community" | "messages"; broad: boolean }) {
  const label = options.domain === "messages" ? "messages" : "community updates";
  if (!records.length) {
    return options.domain === "messages"
      ? "I do not see any authorized message threads in the current context."
      : "I do not see any authorized community updates in the current context.";
  }
  const unread = records.filter((record) => Boolean(record.unread)).length;
  const lines = records
    .slice(0, 3)
    .map((record) => {
      const title = text(record.title || record.sender || record.id) || (options.domain === "messages" ? "Message thread" : "Community update");
      const preview = text(record.preview);
      return preview ? `${title}: ${preview}` : title;
    });
  const prefix = unread
    ? `I found ${records.length} authorized ${label}, including ${unread} unread.`
    : `I found ${records.length} authorized ${label}.`;
  return `${prefix} ${lines.join(" ")}`.trim();
}

/** Decode the existing structured-post envelope without exposing attachment URLs. */
export function communityBody(value: unknown): string {
 const raw=text(value);
 if(raw.startsWith("__OYI_POST_V1__:")){
  try {return text(JSON.parse(raw.slice("__OYI_POST_V1__:".length)).text).slice(0,1200);} catch{return "";}
 }
 return raw.slice(0,1200);
}
export function buildCommunitySelectedAnswer(facts: IntelligenceFact[], prompt: string): string {
 if(facts.some(f=>f.truth_state==="unavailable"))return "I cannot verify this community post right now.";
 if(!facts.length)return "I cannot find an authorized community post matching your request.";
 if(facts.length!==1)return "Which community post would you like me to summarize? "+facts.slice(0,5).map(f=>text(recordOf(f.value).title)).join("; ")+".";
 const v=recordOf(facts[0].value),title=text(v.title),body=communityBody(v.body);
 if(/\b(repl(?:y|ies)|comments?|responses?)\b/i.test(prompt)){
  if(v.replies_available!==true)return "I cannot verify replies to "+title+" right now.";
  const replies=Array.isArray(v.replies)?v.replies.map(r=>text(recordOf(r).content)).filter(Boolean):[];
  return replies.length?"Recent replies to "+title+": "+replies.join("; "):"There are no replies to "+title+".";
 }
 return (v.is_official?"Management update":"Community post")+" — "+title+": "+(body||"No further written details were provided.")+" I can only confirm what the post states.";
}

// A resident post can use an automatically cut prefix of the body as its
// stored title. Use an original sentence or a whole-word excerpt in speech;
// retain the original title and body in the rich card.
function spokenCommunityTitle(title: string, body: string, useExcerpt: boolean): string {
  const cleanedTitle = title.replace(/\s+/g, " ").trim();
  const source = communityBody(body).replace(/\s+/g, " ").trim();
  if (!useExcerpt || !source || (cleanedTitle !== "Community update" && cleanedTitle && !source.startsWith(cleanedTitle))) {
    return cleanedTitle || "Community update";
  }
  const sentence = source.match(/^.{1,140}?[.!?](?=\s|$)/)?.[0];
  if (sentence && !/https?:/i.test(sentence)) return sentence;
  const excerpt = source.slice(0, 140).replace(/https?:\/\/\S*/gi, "").trim();
  if (source.length <= 140) return excerpt || "Community update";
  return (excerpt.replace(/\s+\S*$/, "").trim() || "Community update") + "…";
}

/** A bounded, original-content presentation. References, not media URLs. */
export function buildCommunityPostPresentation(facts: IntelligenceFact[], prompt: string, options: { naturalExcerpt?: boolean } = {}) {
  const confirmed=facts.filter(f=>f.truth_state==="confirmed"&&f.fact_type==="community_post");
  const officialOnly=/\b(?:announcements?|notices?|official (?:updates?|posts?)|management (?:updates?|posts?)|facility (?:updates?|posts?))\b/i.test(prompt);
  const mediaOnly=/\b(?:photos?|pictures?|images?|videos?|media)\b/i.test(prompt);
  const wantsVideo=/\bvideos?\b/i.test(prompt), wantsImage=/\b(?:photos?|pictures?|images?)\b/i.test(prompt);
  const comments=/\b(?:comments?|replies|responses)\b/i.test(prompt);
  const summary=/\b(?:summari[sz]e|summary)\b/i.test(prompt);
  let eligible=confirmed.filter(f=>!officialOnly||recordOf(f.value).is_official===true);
  if(mediaOnly)eligible=eligible.filter(f=>{const v=recordOf(f.value);return Array.isArray(v.media)&&v.media.some(item=>{const m=recordOf(item);return wantsVideo&&!wantsImage?m.type==="video":wantsImage&&!wantsVideo?m.type==="image":["image","video"].includes(text(m.type));});});
  if(/\b(?:latest|newest|most recent)\b/i.test(prompt)&&/\b(?:post|announcement|notice|update)\b/i.test(prompt)&&! /\b(?:posts|announcements|notices|updates)\b/i.test(prompt))eligible=eligible.slice().sort((a,b)=>String(b.occurred_at||"").localeCompare(String(a.occurred_at||""))).slice(0,1);
  if(summary || comments) return {facts:eligible,blocks:[],answer:null};
  const shown=eligible.slice(0,3);
  const blocks=shown.map(f=>{
    const v=recordOf(f.value);
    const media=Array.isArray(v.media)?v.media.map(recordOf).filter(m=>Number.isInteger(m.index)&&Number(m.index)>=0&&["image","video"].includes(text(m.type))).map(m=>({index:m.index,type:m.type,available:m.available===true})):[];
    return {type:"community_post",version:1,post_id:f.object?.canonical_id,estate_id:f.scope.estate_id,title:text(v.title),body:text(v.body).slice(0,12000),category:text(v.category),official:v.is_official===true,pinned:v.is_pinned===true,urgent:v.is_official===true&&/^(urgent|critical)$/i.test(text(v.priority)),created_at:f.occurred_at,media,media_count:Number(v.media_count)||0,comments_requested:comments};
  });
  // Keep the spoken/text fallback meaningful even when rich cards are not rendered.
  // Only name the displayed records; do not duplicate their body or media.
  const titles=blocks.map(block=>spokenCommunityTitle(block.title,block.body,options.naturalExcerpt===true)).join("; ");
  const stop = options.naturalExcerpt && /[.!?…]$/.test(titles) ? "" : ".";
  const answer=blocks.length===1
    ? (blocks[0].official?"Official update: ":"Community post: ")+titles+stop
    : blocks.length>1
      ? "Here are "+blocks.length+" "+(officialOnly?"official updates":"community posts")+(eligible.length>blocks.length?" from "+eligible.length+" matching records":"")+": "+titles+stop
      : null;
  return {facts:shown,blocks,answer};
}
