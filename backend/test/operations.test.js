import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createApp } from "../src/server.js";

const userId="4f1e2d4c-5b6a-4789-8abc-1234567890ab";
const token="ops-session-token", csrf="ops-csrf-token";
const cookie=`sauti_yetu_session=${token}`;
const csrfHash=createHash("sha256").update(csrf).digest();

function poolFor(role,direct=async()=>({rows:[]})){
 return {
  async query(sql,params=[]){
   if(sql.includes("FROM auth_sessions s"))return {rows:[{session_id:"s1",user_id:userId,csrf_token_hash:csrfHash,expires_at:new Date(Date.now()+60000),role,status:"active",full_name:"Test user"}]};
   if(sql.includes("UPDATE auth_sessions SET last_seen_at"))return {rows:[]};
   return direct(sql,params);
  },
  async connect(){return {query:async(sql,params=[])=>direct(sql,params),release(){}};}
 };
}
async function serve(app,fn){const s=createServer(app);await new Promise(r=>s.listen(0,"127.0.0.1",r));try{await fn("http://127.0.0.1:"+s.address().port);}finally{await new Promise((r,j)=>s.close(e=>e?j(e):r()));}}
const secret="a-test-fingerprint-secret-that-is-long-enough";

test("public child can submit a private contribution and the submission is audited",async()=>{
 let inserted=false,audited=false;
 const pool=poolFor("public_child",async(sql,params)=>{
  if(sql.includes("INSERT INTO concerns")){inserted=true;assert.equal(params[0],userId);assert.equal(params[1],"education");return {rows:[{id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab",theme:"education",title:"Safer school crossings",status:"submitted"}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/voices",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({theme:"education",title:"Safer school crossings",description:"Children need safer crossings outside our school."})});
  assert.equal(res.status,201);assert.equal((await res.json()).voice.status,"submitted");
  assert.equal(inserted,true);assert.equal(audited,true);
 });
});


test("Clerk can see motions linked to draft sittings while other readers cannot",async()=>{
 const motion={id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab",sitting_id:"7f1e2d4c-5b6a-4789-8abc-1234567890ab",title:"Improve Access to Learning Materials",description:"This Assembly calls for improved access to learning materials.",committee:"Education",status:"submitted",sitting_title:"KCA System Testing Sitting",votes_cast:0,yes_count:0,no_count:0,abstain_count:0};
 let clerkParams=[],speakerParams=[];
 const direct=async(sql,params=[])=>{if(sql.includes("FROM motions m JOIN sittings s")){if(params.length)clerkParams=params;return {rows:params[0]==="clerk"?[motion]:[]};}throw Error("Unexpected query "+sql);};
 await serve(createApp({pool:poolFor("clerk",direct),fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions",{headers:{cookie}});
  assert.equal(res.status,200);assert.equal((await res.json()).motions[0].title,motion.title);
  assert.deepEqual(clerkParams,["clerk",userId]);
 });
 await serve(createApp({pool:poolFor("speaker",async(sql,params=[])=>{if(sql.includes("FROM motions m JOIN sittings s")){speakerParams=params;return {rows:[]};}throw Error("Unexpected query "+sql);}),fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions",{headers:{cookie}});
  assert.equal(res.status,200);assert.deepEqual((await res.json()).motions,[]);
  assert.deepEqual(speakerParams,["speaker",userId]);
 });
});

test("public child cannot read the coordinator triage queue",async()=>{
 const pool=poolFor("public_child");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/review/voices",{headers:{cookie}});
  assert.equal(res.status,403);assert.deepEqual(await res.json(),{error:"permission_denied"});
 });
});

test("coordinator review queue omits the submitting child's identity",async()=>{
 let sqlSeen="";
 const pool=poolFor("coordinator",async sql=>{if(sql.includes("FROM concerns")){sqlSeen=sql;return {rows:[{id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab",title:"Safer school crossings",description:"Children need safer crossings."}]};}return {rows:[]};});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/review/voices",{headers:{cookie}});
  assert.equal(res.status,200);assert.equal((await res.json()).voices.length,1);
  assert.match(sqlSeen,/description/);assert.doesNotMatch(sqlSeen,/submitted_by|full_name|email_normalized/);
 });
});


test("coordinator queue only contains unrecorded submissions and the review register contains saved decisions",async()=>{
 const seen=[];
 const pool=poolFor("coordinator",async(sql)=>{if(sql.includes("FROM concerns")){seen.push(sql);return {rows:[{id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab",theme:"environment",title:"Environmental awareness in schools",status:"consolidated",is_public:false,created_at:new Date(),updated_at:new Date()}]};}return {rows:[]};});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const queue=await fetch(base+"/auth/operations/review/voices",{headers:{cookie}});
  assert.equal(queue.status,200);
  const register=await fetch(base+"/auth/operations/review/voices/register",{headers:{cookie}});
  assert.equal(register.status,200);
  const data=await register.json();
  assert.equal(data.voices[0].title,"Environmental awareness in schools");
  assert.match(seen[0],/assigned_coordinator IS NULL/);
  assert.match(seen[1],/assigned_coordinator IS NOT NULL/);
  assert.doesNotMatch(seen[1],/submitted_by|full_name|email_normalized/);
 });
});

test("coordinator follow-up is read-only and returns no stakeholder identity or private notes",async()=>{
 let sqlSeen="";
 const pool=poolFor("coordinator",async(sql)=>{
  if(sql.includes("FROM stakeholder_assignments sa")){sqlSeen=sql;return {rows:[{resolution_number:"KCA/RES/001",motion_title:"Improve school sanitation",organisation:"County Education Office",due_at:new Date().toISOString(),progress_status:"in_progress",public_summary:null,is_overdue:false}]};}
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/coordinator/implementation/assignments",{headers:{cookie}});
  assert.equal(res.status,200);const data=await res.json();
  assert.equal(data.assignments[0].organisation,"County Education Office");
  assert.equal(data.assignments[0].progress_status,"in_progress");
  assert.doesNotMatch(sqlSeen,/stakeholder_name|full_name|latest\.comment/);
  assert.match(sqlSeen,/publication_status='published'/);
 });
});

test("coordinator follow-up permission does not grant assignment creation",async()=>{
 const pool=poolFor("coordinator");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/resolutions/6f1e2d4c-5b6a-4789-8abc-1234567890ab/assignments",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({stakeholderId:userId,organisation:"County Education Office",dueAt:new Date().toISOString()})});
  assert.equal(res.status,403);
 });
});

test("public child cannot access the coordinator review register",async()=>{
 const pool=poolFor("public_child");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/review/voices/register",{headers:{cookie}});
  assert.equal(res.status,403);
  assert.deepEqual(await res.json(),{error:"permission_denied"});
 });
});

test("stakeholder assignment creation requires an implementation deadline",async()=>{
 const pool=poolFor("clerk");
 const resolutionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/resolutions/"+resolutionId+"/assignments",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({stakeholderId:userId,organisation:"County Education Office"})});
  assert.equal(res.status,400);
 });
});

test("stakeholder assignment query is scoped to the signed-in stakeholder",async()=>{
 let paramsSeen=[];
 const pool=poolFor("stakeholder",async(sql,params)=>{if(sql.includes("CASE\n            WHEN sa.due_at"))return {rows:[]};if(sql.includes("FROM stakeholder_assignments sa")){paramsSeen=params;return {rows:[]};}throw Error("Unexpected query "+sql);});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/stakeholder/assignments",{headers:{cookie}});
  assert.equal(res.status,200);assert.deepEqual(paramsSeen,[userId]);
 });
});

test("accountability report exposes voting totals and published summaries without private notes",async()=>{
 const queries=[];
 const pool=poolFor("coordinator",async(sql)=>{
  queries.push(sql);
  if(sql.includes("FROM resolutions r"))return {rows:[{resolution_number:"KCA-01",result:"passed",motion_title:"Safer school routes",sitting_title:"First sitting",votes_cast:12,votes_in_favour:9,votes_against:2,abstentions:1}]};
  if(sql.includes("FROM stakeholder_assignments sa"))return {rows:[{resolution_number:"KCA-01",organisation:"County Education Office",public_summary:"Road safety assessment completed.",published_status:"in_progress"}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/impact/accountability-report?from=2026-01-01&to=2026-12-31",{headers:{cookie}});
  assert.equal(res.status,200);
  const body=await res.json();
  assert.equal(body.resolutions[0].votes_in_favour,9);
  assert.equal(body.implementation[0].public_summary,"Road safety assessment completed.");
  assert.equal(queries.length,2);
  assert.ok(queries.every(sql=>!sql.includes("latest_update_comment")&&!sql.includes("stakeholder_id")));
 });
});


test("only the Clerk can save and retrieve immutable accountability report snapshots",async()=>{
 const archiveId="7f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql.includes("FROM resolutions r"))return {rows:[{resolution_number:"KCA-02",result:"passed",votes_cast:8,votes_in_favour:6,votes_against:1,abstentions:1}]};
  if(sql.includes("FROM stakeholder_assignments sa"))return {rows:[{resolution_number:"KCA-02",organisation:"County Office",public_summary:"Action update published."}]};
  if(sql.includes("INSERT INTO accountability_report_archive"))return {rows:[{id:archiveId,title:params[0],period_from:params[1],period_to:params[2],created_at:new Date().toISOString()}]};
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  if(sql.includes("FROM accountability_report_archive ORDER BY created_at DESC"))return {rows:[{id:archiveId,title:"2026 Annual Report",period_from:"2026-01-01",period_to:"2026-12-31",created_at:new Date().toISOString()}]};
  if(sql.includes("FROM accountability_report_archive WHERE id=$1"))return {rows:[{id:archiveId,title:"2026 Annual Report",period_from:"2026-01-01",period_to:"2026-12-31",created_at:new Date().toISOString(),report_snapshot:{resolutions:[{resolution_number:"KCA-02"}],implementation:[]}}]};
  throw Error("Unexpected archive query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const saved=await fetch(base+"/auth/operations/impact/accountability-archive",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:"2026 Annual Report",from:"2026-01-01",to:"2026-12-31"})});
  assert.equal(saved.status,201);
  const listed=await fetch(base+"/auth/operations/impact/accountability-archive",{headers:{cookie}});
  assert.equal(listed.status,200);assert.equal((await listed.json()).reports.length,1);
  const opened=await fetch(base+"/auth/operations/impact/accountability-archive/"+archiveId,{headers:{cookie}});
  assert.equal(opened.status,200);assert.equal((await opened.json()).report.report_snapshot.resolutions[0].resolution_number,"KCA-02");
 });
});

test("Clerk submits report for Secretariat review and Secretariat separately signs off publication",async()=>{
 const archiveId="8f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const state={review_status:"draft",publication_status:"draft",foreword:"",review_note:""};
 const direct=async(sql,params=[])=>{
  if(sql.includes("SELECT id,publication_status,review_status FROM accountability_report_archive"))return {rows:[{id:archiveId,...state}]};
  if(sql.includes("UPDATE accountability_report_archive SET")){
   const [id,action,foreword,reviewStatus,actor,note,pubStatus]=params;
   state.review_status=reviewStatus;state.publication_status=pubStatus;
   if(["save_draft","submit_for_review"].includes(action))state.foreword=foreword;
   if(["approve_review","request_changes"].includes(action))state.review_note=note;
   return {rows:[{id,title:"2026 Annual Report",foreword:state.foreword,review_status:state.review_status,publication_status:state.publication_status,review_note:state.review_note}]};
  }
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  if(sql.includes("publication_status='published'"))return {rows:[{id:archiveId,title:"2026 Annual Report",foreword:state.foreword,report_snapshot:{resolutions:[],implementation:[]}}]};
  throw Error("Unexpected publication query "+sql);
 };
 const clerkPool=poolFor("clerk",direct),secretariatPool=poolFor("secretariat",direct);
 await serve(createApp({pool:clerkPool,fingerprintSecret:secret}),async base=>{
  const denied=await fetch(base+"/auth/operations/impact/accountability-archive/"+archiveId+"/publication",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({action:"publish",foreword:"The Secretariat presents this annual account of the Assembly's work and progress."})});
  assert.equal(denied.status,403);
  const submitted=await fetch(base+"/auth/operations/impact/accountability-archive/"+archiveId+"/publication",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({action:"submit_for_review",foreword:"The Secretariat presents this annual account of the Assembly's work and progress."})});
  assert.equal(submitted.status,200);assert.equal(state.review_status,"submitted");
 });
 await serve(createApp({pool:secretariatPool,fingerprintSecret:secret}),async base=>{
  const early=await fetch(base+"/auth/operations/impact/accountability-archive/"+archiveId+"/publication",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({action:"publish",foreword:state.foreword})});
  assert.equal(early.status,409);
  const approved=await fetch(base+"/auth/operations/impact/accountability-archive/"+archiveId+"/publication",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({action:"approve_review"})});
  assert.equal(approved.status,200);assert.equal(state.review_status,"approved");
  const published=await fetch(base+"/auth/operations/impact/accountability-archive/"+archiveId+"/publication",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({action:"publish",foreword:state.foreword})});
  assert.equal(published.status,200);assert.equal(state.publication_status,"published");
  const publicReports=await fetch(base+"/public/accountability-reports");
  assert.equal(publicReports.status,200);assert.deepEqual((await publicReports.json()).reports.map(report=>report.id),[archiveId]);
 });
});
test("coordinators cannot create or access the Clerk accountability archive",async()=>{
 const pool=poolFor("coordinator");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const saved=await fetch(base+"/auth/operations/impact/accountability-archive",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:"2026 Annual Report",from:"2026-01-01",to:"2026-12-31"})});
  assert.equal(saved.status,403);
  const listed=await fetch(base+"/auth/operations/impact/accountability-archive",{headers:{cookie}});
  assert.equal(listed.status,403);
 });
});

test("public child cannot create formal Assembly sittings",async()=>{
 const pool=poolFor("public_child");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:"Plenary sitting",scheduledAt:"2026-12-20T09:00:00.000Z"})});
  assert.equal(res.status,403);
 });
});

test("protection-related contributions are separated from routine coordinator review",async()=>{
 const seen=[];
 const pool=poolFor("coordinator",async sql=>{seen.push(sql);return {rows:[]};});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const normal=await fetch(base+"/auth/operations/review/voices",{headers:{cookie}});
  assert.equal(normal.status,200);
  const restricted=await fetch(base+"/auth/operations/review/safeguarding",{headers:{cookie}});
  assert.equal(restricted.status,200);
  assert.equal(seen.length,4);
  assert.match(seen[0],/theme <> 'protection'/);
  assert.match(seen[1],/INSERT INTO audit_logs/);
  assert.match(seen[2],/theme='protection'/);
  assert.match(seen[3],/INSERT INTO audit_logs/);
 });
});


test("Speaker floor status exposes seat-level vote participation but never individual choices",async()=>{
 const sittingId="5f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("speaker",async(sql,params)=>{
  if(sql.startsWith("UPDATE debate_requests dr SET speaking_ended_at"))return {rowCount:0,rows:[]};
  if(sql.includes("FROM motions m")&&sql.includes("vote_opened_at IS NOT NULL"))return {rows:[{id:motionId,title:"School safety motion",vote_opened_at:new Date(),eligible_count:3,votes_cast:2,yes_count:1,no_count:1,abstain_count:0}]};
  if(sql.includes("FROM sitting_attendance sa")&&sql.includes("has_voted"))return {rows:[{seat_number:4,has_voted:true},{seat_number:8,has_voted:false}]};
  if(sql.includes("SELECT 1 FROM votes WHERE motion_id=$1 AND user_id=$2"))return {rowCount:0,rows:[]};
  throw Error("Unexpected floor-status query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/floor-status",{headers:{cookie}});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.division.votesCast,2);
  assert.deepEqual(data.seatStatuses,[{seatNumber:4,hasVoted:true},{seatNumber:8,hasVoted:false}]);
  assert.equal(JSON.stringify(data).includes('"choice"'),false);
 });
});

test("delegate floor status reveals only whether their own vote was recorded",async()=>{
 const sittingId="5f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("delegate",async(sql)=>{
  if(sql.startsWith("UPDATE debate_requests dr SET speaking_ended_at"))return {rowCount:0,rows:[]};
  if(sql.includes("FROM motions m")&&sql.includes("vote_opened_at IS NOT NULL"))return {rows:[{id:motionId,title:"School safety motion",vote_opened_at:new Date(),eligible_count:3,votes_cast:2,yes_count:1,no_count:1,abstain_count:0}]};
  if(sql.includes("SELECT 1 FROM votes WHERE motion_id=$1 AND user_id=$2"))return {rowCount:1,rows:[{exists:true}]};
  throw Error("Unexpected floor-status query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/floor-status",{headers:{cookie}});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.division.ownHasVoted,true);
  assert.deepEqual(data.seatStatuses,[]);
  assert.equal(JSON.stringify(data).includes('"choice"'),false);
 });
});

test("verified delegate receives a stable chamber seat during active-sitting check-in",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 let inserted=false,seatAssigned=false,committed=false;
 const pool=poolFor("delegate",async(sql,params)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="COMMIT"){committed=true;return {rows:[]};}
  if(sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("SELECT id,status FROM sittings"))return {rowCount:1,rows:[{id:sittingId,status:"in_progress"}]};
  if(sql.includes("SELECT seat_number FROM assembly_delegate_seats"))return {rowCount:0,rows:[]};
  if(sql.includes("LOCK TABLE assembly_delegate_seats"))return {rows:[]};
  if(sql.includes("SELECT count(*)::int AS assigned FROM assembly_delegate_seats"))return {rows:[{assigned:0}]};
  if(sql.includes("INSERT INTO assembly_delegate_seats")){seatAssigned=true;assert.deepEqual(params,[userId]);return {rows:[]};}
  if(sql.includes("INSERT INTO sitting_attendance")){inserted=true;assert.deepEqual(params,[sittingId,userId]);return {rowCount:1,rows:[{sitting_id:sittingId,user_id:userId,joined_at:new Date(),left_at:null}]};}
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/attendance",{method:"POST",headers:{cookie,"x-csrf-token":csrf}});
  assert.equal(res.status,201);assert.equal(inserted,true);assert.equal(seatAssigned,true);assert.equal(committed,true);
 });
});

test("delegate check-in is blocked when all 100 chamber seats are assigned",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let rolledBack=false,attendanceInserted=false;
 const pool=poolFor("delegate",async(sql)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("SELECT id,status FROM sittings"))return {rowCount:1,rows:[{id:sittingId,status:"in_progress"}]};
  if(sql.includes("SELECT seat_number FROM assembly_delegate_seats"))return {rowCount:0,rows:[]};
  if(sql.includes("LOCK TABLE assembly_delegate_seats"))return {rows:[]};
  if(sql.includes("SELECT count(*)::int AS assigned FROM assembly_delegate_seats"))return {rows:[{assigned:100}]};
  if(sql.includes("INSERT INTO sitting_attendance")){attendanceInserted=true;return {rowCount:1,rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/attendance",{method:"POST",headers:{cookie,"x-csrf-token":csrf}});
  assert.equal(res.status,409);assert.deepEqual(await res.json(),{error:"assembly_chamber_full"});
  assert.equal(rolledBack,true);assert.equal(attendanceInserted,false);
 });
});

test("public child cannot request formal debate or submit an amendment",async()=>{
 const pool=poolFor("public_child");
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const debate=await fetch(base+"/auth/operations/motions/"+motionId+"/debate-requests",{method:"POST",headers:{cookie,"x-csrf-token":csrf}});
  assert.equal(debate.status,403);
  const amendment=await fetch(base+"/auth/operations/motions/"+motionId+"/amendments",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({body:"Add a clear implementation timeline."})});
  assert.equal(amendment.status,403);
 });
});


test("Speaker can approve a pending debate request with an allocated speaking time",async()=>{
 const requestId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let updated=false,audited=false;
 const pool=poolFor("speaker",async(sql,params)=>{
  if(sql.includes("UPDATE debate_requests SET status=$1")){updated=true;assert.deepEqual(params,["approved",userId,180,requestId]);return {rowCount:1,rows:[{id:requestId,status:"approved",allocated_seconds:180,queue_position:1}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/debate-requests/"+requestId+"/decision",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({decision:"approved",allocatedSeconds:180})});
  assert.equal(res.status,200);assert.equal((await res.json()).request.allocated_seconds,180);assert.equal(updated,true);assert.equal(audited,true);
 });
});

test("Clerk attendance register returns the full sitting roster",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let paramsSeen;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql.includes("UPDATE debate_requests dr SET speaking_ended_at"))return {rowCount:0,rows:[]};
  if(sql.includes("FROM sitting_attendance sa")){paramsSeen=params;return {rows:[{user_id:userId,full_name:"Test delegate",role:"delegate",joined_at:new Date(),left_at:null}]};}
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/attendance",{headers:{cookie}});
  assert.equal(res.status,200);assert.equal((await res.json()).attendance.length,1);assert.equal(paramsSeen[1],true);
 });
});


test("live chamber attendance refresh returns current seat state without generating audit noise",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let audited=false,paramsSeen;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql.includes("UPDATE debate_requests dr SET speaking_ended_at"))return {rowCount:0,rows:[]};
  if(sql.includes("FROM sitting_attendance sa")){paramsSeen=params;return {rows:[{user_id:userId,full_name:"Test delegate",role:"delegate",seat_number:5,is_speaking:true,seconds_remaining:42,microphone_status:"active"}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/attendance?live=1",{headers:{cookie}});
  assert.equal(res.status,200);
  const body=await res.json();
  assert.equal(body.attendance[0].seconds_remaining,42);
  assert.equal(body.attendance[0].microphone_status,"active");
  assert.equal(paramsSeen[1],true);
  assert.equal(audited,false);
 });
});

test("expired speaking turns are closed automatically when attendance is refreshed",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 let closed=false,recorded=false;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql.includes("UPDATE debate_requests dr SET speaking_ended_at")){
   assert.deepEqual(params,[sittingId]);closed=true;
   return {rowCount:1,rows:[{id:"7f1e2d4c-5b6a-4789-8abc-1234567890ab",motion_id:"8f1e2d4c-5b6a-4789-8abc-1234567890ab",speaker_id:userId,allocated_seconds:60}]};
  }
  if(sql.includes("INSERT INTO assembly_proceedings")&&sql.includes("debate_turn_ended")){
   recorded=true;assert.equal(params[0],sittingId);assert.equal(params[2],userId);return {rows:[]};
  }
  if(sql.includes("FROM sitting_attendance sa"))return {rows:[]};
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/attendance",{headers:{cookie}});
  assert.equal(res.status,200);assert.equal(closed,true);assert.equal(recorded,true);
 });
});


test("delegate can read only the published agenda for a formal sitting",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("delegate",async sql=>{
  if(sql.includes("FROM agenda_items ai"))return {rows:[{id:"7f1e2d4c-5b6a-4789-8abc-1234567890ab",item_number:1,title:"Opening remarks",status:"published"}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/agenda",{headers:{cookie}});
  assert.equal(res.status,200);const data=await res.json();assert.equal(data.agenda.length,1);assert.equal(data.agenda[0].status,"published");
 });
});

test("public child cannot access formal sitting agenda",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab",pool=poolFor("public_child");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/agenda",{headers:{cookie}});
  assert.equal(res.status,403);
 });
});

test("Clerk can add an agenda item to a sitting and the action is audited",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab",itemId="8f1e2d4c-5b6a-4789-8abc-1234567890ab";let inserted=false,audited=false;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("SELECT id,status FROM sittings WHERE id=$1 FOR UPDATE"))return {rowCount:1,rows:[{id:sittingId,status:"draft"}]};
  if(sql.includes("INSERT INTO agenda_items")){inserted=true;assert.equal(params[2],"Opening and adoption of agenda");return {rowCount:1,rows:[{id:itemId,sitting_id:sittingId,item_number:1,title:params[2],status:"draft"}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/agenda",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:"Opening and adoption of agenda"})});
  assert.equal(res.status,201);assert.equal((await res.json()).agendaItem.item_number,1);assert.equal(inserted,true);assert.equal(audited,true);
 });
});


test("public child can access published official documents but not internal documents",async()=>{
 let visibilityFilter;
 const pool=poolFor("public_child",async(sql,params)=>{
  if(sql.includes("FROM official_documents d")){visibilityFilter=params[0];return {rows:[{id:"9f1e2d4c-5b6a-4789-8abc-1234567890ab",title:"Published notice",visibility:"published"}]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/documents",{headers:{cookie}});
  assert.equal(res.status,200);assert.equal((await res.json()).documents[0].visibility,"published");assert.equal(visibilityFilter,false);
 });
});

test("document upload intent rejects non-PDF files and files over the size limit",async()=>{
 const pool=poolFor("clerk");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const headers={cookie,"x-csrf-token":csrf,"content-type":"application/json"};
  const invalidType=await fetch(base+"/auth/operations/documents/upload-intent",{method:"POST",headers,body:JSON.stringify({title:"Meeting minutes",documentType:"minutes",fileName:"minutes.docx",contentType:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",byteSize:1024,sittingId:"6f1e2d4c-5b6a-4789-8abc-1234567890ab"})});
  assert.equal(invalidType.status,400);
  const tooLarge=await fetch(base+"/auth/operations/documents/upload-intent",{method:"POST",headers,body:JSON.stringify({title:"Meeting minutes",documentType:"minutes",fileName:"minutes.pdf",contentType:"application/pdf",byteSize:15728641,sittingId:"6f1e2d4c-5b6a-4789-8abc-1234567890ab"})});
  assert.equal(tooLarge.status,400);
  for (const documentType of ["petition","committee_report"]) {
   const response=await fetch(base+"/auth/operations/documents/upload-intent",{method:"POST",headers,body:JSON.stringify({title:"Assembly record",documentType,fileName:"record.pdf",contentType:"application/pdf",byteSize:1024,sittingId:"6f1e2d4c-5b6a-4789-8abc-1234567890ab"})});
   assert.notEqual(response.status,400,documentType+" must be accepted as an official document category");
  }
 });
});


test("Clerk can create a private PDF upload intent with a short-lived signed URL",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab",documentId="af1e2d4c-5b6a-4789-8abc-1234567890ab";
 const keys=["AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_ENDPOINT_URL_S3","AWS_REGION","AWS_S3_BUCKET"];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 for(const [k,v] of Object.entries({AWS_ACCESS_KEY_ID:"test-access",AWS_SECRET_ACCESS_KEY:"test-secret",AWS_ENDPOINT_URL_S3:"https://storage.example.test",AWS_REGION:"eu-central-1",AWS_S3_BUCKET:"mcceas-official-records"}))process.env[k]=v;
 let inserted=false;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql.includes("SELECT id FROM sittings WHERE id=$1"))return {rowCount:1,rows:[{id:sittingId}]};
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("INSERT INTO official_documents")){inserted=true;assert.equal(params[3],"Sitting minutes");return {rowCount:1,rows:[{id:documentId,title:params[3],status:"pending_upload"}]};}
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 try {
  await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
   const res=await fetch(base+"/auth/operations/documents/upload-intent",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:"Sitting minutes",documentType:"minutes",fileName:"minutes.pdf",contentType:"application/pdf",byteSize:2048,sittingId})});
   assert.equal(res.status,201);const data=await res.json();assert.equal(data.document.id,documentId);assert.equal(data.upload.method,"PUT");assert.match(data.upload.url,/X-Amz-Signature=/);assert.equal(inserted,true);
  });
 } finally {
  for(const k of keys){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}
 }
});


test("Coordinator can access aggregate impact indicators without receiving child identities or narratives",async()=>{
 const pool=poolFor("coordinator",async sql=>{
  if(sql.includes("GROUP BY theme"))return {rows:[{theme:"education",count:4},{theme:"health",count:2}]};
  if(sql.includes("date_trunc('month'"))return {rows:[{month:"2026-12",count:3}]};
  if(sql.includes("FROM sittings"))return {rows:[{published_sittings:2,concluded_sittings:1,attendance_checkins:8,motions:3,motions_under_debate:1,resolutions:2}]};
  if(sql.includes("FROM assembly_committees"))return {rows:[{active_committees:2,meetings:4,published_reports:1}]};
  if(sql.includes("FROM stakeholder_assignments"))return {rows:[{active_assignments:2,updates:3,completed_updates:1,published_summaries:1}]};
  if(sql.includes("FROM concerns"))return {rows:[{total:6,awaiting_review:2,responded:2,closed:1,published:2}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/impact/summary",{headers:{cookie}});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.voices.total,6);assert.equal(data.voices.byTheme.length,2);
  assert.equal(data.assembly.attendance_checkins,8);assert.equal(data.committees.active_committees,2);
  assert.equal(data.stakeholders.completed_updates,1);
  assert.equal(JSON.stringify(data).includes(userId),false);
  assert.equal(JSON.stringify(data).includes("description"),false);
 });
});

test("Coordinator report totals are filtered to the selected date range",async()=>{
 const pool=poolFor("coordinator",async(sql,params)=>{
  assert.deepEqual(params,["2026-12-01","2026-12-21"]);
  if(sql.includes("FROM concerns"))return {rows:[{total:5,awaiting_review:2,responded:1,published:2}]};
  if(sql.includes("FROM resolutions"))return {rows:[{resolutions:3}]};
  if(sql.includes("FROM stakeholder_assignments"))return {rows:[{overdue_assignments:1}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/impact/accountability-summary?from=2026-12-01&to=2026-12-21",{headers:{cookie}});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.deepEqual(data.period,{from:"2026-12-01",to:"2026-12-21"});
  assert.equal(data.voices.total,5);
  assert.equal(data.voices.awaiting_review,2);
  assert.equal(data.voices.responded,1);
  assert.equal(data.voices.published,2);
  assert.equal(data.assembly.resolutions,3);
  assert.equal(data.stakeholders.overdue_assignments,1);
 });
});

test("public child cannot access aggregate impact monitoring",async()=>{
 const pool=poolFor("public_child");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/impact/summary",{headers:{cookie}});
  assert.equal(response.status,403);
 });
});

test("coordinator cannot publish a voice without a de-identified public summary",async()=>{
 const voiceId="ac1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("coordinator");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/review/voices/"+voiceId,{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"responded",publish:true,note:"Reviewed for publication."})});
  assert.equal(response.status,400);
  assert.equal((await response.json()).error,"invalid_voice_triage");
 });
});

test("coordinator publication stores only the approved summary in the public projection",async()=>{
 const voiceId="ad1e2d4c-5b6a-4789-8abc-1234567890ab";
 const summary="Children identified safer crossings as a priority.";
 let updated=false,audited=false;
 const pool=poolFor("coordinator",async(sql,params)=>{
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("UPDATE concerns SET status=$1")){
   updated=true;
   assert.match(sql,/public_summary=CASE WHEN \$2 THEN \$6::text ELSE NULL::text END/);
   assert.match(sql,/status=\$1::concern_status/);
   assert.match(sql,/moderation_note=NULLIF\(\$3::text,''\)/);
   assert.equal(params[5],summary);
   return {rowCount:1,rows:[{id:voiceId,status:"responded",is_public:true,public_summary:summary}]};
  }
  if(sql.includes("INSERT INTO audit_logs")){
   audited=true;const metadata=JSON.parse(params[4]);
   assert.equal(metadata.published,true);
   assert.equal(metadata.public_summary_length,summary.length);
   assert.equal("public_summary" in metadata,false);
   return {rows:[]};
  }
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/review/voices/"+voiceId,{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"responded",publish:true,publicSummary:summary,note:"Reviewed for publication."})});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.voice.public_summary,summary);
  assert.equal(updated,true);assert.equal(audited,true);
 });
});

test("routine voice triage cannot publish or alter a protection concern",async()=>{
 const voiceId="ac1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("coordinator",async(sql)=>{
  if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("UPDATE concerns SET status=$1")&&sql.includes("theme <> 'protection'"))return {rowCount:0,rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/review/voices/"+voiceId,{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"escalated",publish:true,publicSummary:"Protection-related content must remain private.",note:"Do not publish protection-related content."})});
  assert.equal(response.status,404);
 });
});

test("safeguarding officer can record an external referral without publishing the concern",async()=>{
 const voiceId="ac1e2d4c-5b6a-4789-8abc-1234567890ab",referralId="bc1e2d4c-5b6a-4789-8abc-1234567890ab";let concernPrivate=false,referralSaved=false,audited=false;
 const pool=poolFor("coordinator",async(sql,params)=>{
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("SELECT id,theme,status FROM concerns"))return {rowCount:1,rows:[{id:voiceId,theme:"protection",status:"submitted"}]};
  if(sql.includes("UPDATE concerns SET status='referred_to_safeguarding'")){concernPrivate=true;assert.equal(params[0],"Referral made under approved safeguarding protocol.");return {rowCount:1,rows:[]};}
  if(sql.includes("INSERT INTO safeguarding_referrals")){referralSaved=true;assert.equal(params[0],voiceId);assert.equal(params[2],"County safeguarding office");return {rowCount:1,rows:[{id:referralId,concern_id:voiceId,referral_status:"recorded"}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/review/safeguarding/"+voiceId,{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({decision:"record_referral",referralNotes:"Referral made under approved safeguarding protocol.",destinationOrganisation:"County safeguarding office",externalReference:"REF-2026-001"})});
  assert.equal(response.status,201);assert.equal((await response.json()).referral.id,referralId);assert.equal(concernPrivate,true);assert.equal(referralSaved,true);assert.equal(audited,true);
 });
});


test("Clerk can appoint only an active verified delegate to a committee",async()=>{
 const committeeId="cc1e2d4c-5b6a-4789-8abc-1234567890ab",membershipId="dc1e2d4c-5b6a-4789-8abc-1234567890ab";let inserted=false,audited=false;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("SELECT id,role,status FROM users"))return {rowCount:1,rows:[{id:userId,role:"delegate",status:"active"}]};
  if(sql.includes("SELECT id,status FROM assembly_committees"))return {rowCount:1,rows:[{id:committeeId,status:"active"}]};
  if(sql.includes("INSERT INTO committee_memberships")){inserted=true;assert.equal(params[1],userId);assert.equal(params[2],"member");return {rowCount:1,rows:[{id:membershipId,committee_id:committeeId,user_id:userId,membership_role:"member",status:"active"}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/committees/"+committeeId+"/members",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({userId,membershipRole:"member",appointmentReference:"COMMITTEE-APPT-2026-03"})});
  assert.equal(response.status,201);assert.equal((await response.json()).membership.id,membershipId);assert.equal(inserted,true);assert.equal(audited,true);
 });
});

test("committee member can submit a report only for their assigned committee",async()=>{
 const committeeId="cc1e2d4c-5b6a-4789-8abc-1234567890ab",reportId="ec1e2d4c-5b6a-4789-8abc-1234567890ab";let inserted=false,audited=false;
 const pool=poolFor("delegate",async(sql,params)=>{
  if(sql.includes("SELECT id FROM assembly_committees"))return {rowCount:1,rows:[{id:committeeId}]};
  if(sql.includes("SELECT id FROM committee_memberships"))return {rowCount:1,rows:[{id:"fc1e2d4c-5b6a-4789-8abc-1234567890ab"}]};
  if(sql.includes("INSERT INTO committee_reports")){inserted=true;assert.equal(params[0],committeeId);assert.equal(params[4],userId);return {rowCount:1,rows:[{id:reportId,committee_id:committeeId,status:"submitted"}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/committees/"+committeeId+"/reports",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:"Education committee recommendations",summary:"The committee recommends prioritising classroom repairs and learning resources."})});
  assert.equal(response.status,201);assert.equal((await response.json()).report.id,reportId);assert.equal(inserted,true);assert.equal(audited,true);
 });
});


test("committee meeting cannot be concluded without a minutes summary",async()=>{
 const meetingId="fc1e2d4c-5b6a-4789-8abc-1234567890ab",pool=poolFor("clerk");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/committee-meetings/"+meetingId+"/status",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"concluded"})});
  assert.equal(response.status,400);
 });
});


test("committee member cannot submit new reports to an inactive committee",async()=>{
 const committeeId="cc1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("delegate",async(sql)=>{
  if(sql.includes("SELECT id FROM assembly_committees WHERE id=$1 AND status='active'"))return {rowCount:0,rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/committees/"+committeeId+"/reports",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:"Committee recommendations",summary:"Recommendations recorded for this committee."})});
  assert.equal(response.status,409);assert.equal((await response.json()).error,"active_committee_required");
 });
});


test("stakeholder can submit an internal update with a proposed public summary awaiting review",async()=>{
 const assignmentId="a11e2d4c-5b6a-4789-8abc-1234567890ab",updateId="a21e2d4c-5b6a-4789-8abc-1234567890ab";let inserted=false;
 const pool=poolFor("stakeholder",async(sql,params)=>{
  if(sql.includes("SELECT id FROM stakeholder_assignments"))return {rowCount:1,rows:[{id:assignmentId}]};
  if(sql.includes("INSERT INTO stakeholder_updates")){inserted=true;assert.equal(params[0],assignmentId);assert.equal(params[4],"County water assessment completed.");return {rowCount:1,rows:[{id:updateId,status:"in_progress",publication_status:"pending"}]};}
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/stakeholder/assignments/"+assignmentId+"/updates",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"in_progress",comment:"The county team completed a site assessment and shared the findings.",publicSummary:"County water assessment completed."})});
  assert.equal(response.status,201);assert.equal((await response.json()).update.publication_status,"pending");assert.equal(inserted,true);
 });
});

test("Clerk can approve a de-identified stakeholder summary for public release",async()=>{
 const updateId="a31e2d4c-5b6a-4789-8abc-1234567890ab";let updated=false,audited=false;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql.includes("UPDATE stakeholder_updates SET publication_status")){updated=true;assert.equal(params[0],"published");assert.equal(params[1],"County water assessment completed.");assert.equal(params[3],userId);assert.equal(params[4],updateId);return {rowCount:1,rows:[{id:updateId,publication_status:"published",public_summary:params[1]}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/stakeholder-updates/"+updateId+"/publication",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({decision:"publish",publicSummary:"County water assessment completed."})});
  assert.equal(response.status,200);assert.equal((await response.json()).update.publication_status,"published");assert.equal(updated,true);assert.equal(audited,true);
 });
});

test("public child cannot review stakeholder update publication",async()=>{
 const pool=poolFor("public_child");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/stakeholder-updates/review",{headers:{cookie}});
  assert.equal(response.status,403);
 });
});


test("Clerk can assign an approved resolution to an active stakeholder",async()=>{
 const resolutionId="b11e2d4c-5b6a-4789-8abc-1234567890ab",stakeholderId="b21e2d4c-5b6a-4789-8abc-1234567890ab",assignmentId="b31e2d4c-5b6a-4789-8abc-1234567890ab";let inserted=false,audited=false;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql.includes("SELECT id,role,status,organisation FROM users"))return {rowCount:1,rows:[{id:stakeholderId,role:"stakeholder",status:"active",organisation:"County Department"}]};
  if(sql.includes("INSERT INTO stakeholder_assignments")){assert.match(sql,/r.status IN \('approved','sent'\)/);inserted=true;return {rowCount:1,rows:[{id:assignmentId,resolution_id:resolutionId,stakeholder_id:stakeholderId,organisation:"County Department"}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/resolutions/"+resolutionId+"/assignments",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({stakeholderId,organisation:"County Department",dueAt:"2030-01-15T12:00:00.000Z"})});
  assert.equal(response.status,201);assert.equal(inserted,true);assert.equal(audited,true);
 });
});

test("Clerk cannot assign a draft resolution to a stakeholder",async()=>{
 const resolutionId="b41e2d4c-5b6a-4789-8abc-1234567890ab",stakeholderId="b51e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id,role,status,organisation FROM users"))return {rowCount:1,rows:[{id:stakeholderId,role:"stakeholder",status:"active"}]};
  if(sql.includes("INSERT INTO stakeholder_assignments"))return {rowCount:0,rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/resolutions/"+resolutionId+"/assignments",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({stakeholderId,organisation:"County Department",dueAt:"2030-01-15T12:00:00.000Z"})});
  assert.equal(response.status,409);assert.equal((await response.json()).error,"approved_resolution_required");
 });
});


test("notification inbox is scoped to the signed-in account and returns unread count",async()=>{
 let selectParams=[],countParams=[];
 const pool=poolFor("public_child",async(sql,params)=>{
  if(sql.includes("FROM user_notifications WHERE user_id=$1 ORDER BY")){selectParams=params;return {rows:[{id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab",category:"participation",title:"Contribution received",message:"Your contribution is being reviewed.",href:"Voices & Feedback",read_at:null}]};}
  if(sql.includes("count(*)::int AS count FROM user_notifications")){countParams=params;return {rows:[{count:1}]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/notifications",{headers:{cookie}});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.notifications.length,1);assert.equal(data.unreadCount,1);
  assert.deepEqual(selectParams,[userId]);assert.deepEqual(countParams,[userId]);
 });
});

test("notification read action cannot update another user's notification",async()=>{
 let paramsSeen=[];
 const pool=poolFor("public_child",async(sql,params)=>{
  if(sql.includes("UPDATE user_notifications")){paramsSeen=params;return {rowCount:0,rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/notifications/6f1e2d4c-5b6a-4789-8abc-1234567890ab/read",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:"{}"});
  assert.equal(response.status,404);assert.deepEqual(paramsSeen,["6f1e2d4c-5b6a-4789-8abc-1234567890ab",userId]);
 });
});

test("clerk cannot read restricted safeguarding referral history",async()=>{
 const pool=poolFor("clerk",async()=>{throw Error("restricted safeguarding query must not run");});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/review/safeguarding/history",{headers:{cookie}});
  assert.equal(response.status,403);
  assert.deepEqual(await response.json(),{error:"permission_denied"});
 });
});

test("coordinator cannot approve stakeholder public-summary publication",async()=>{
 const updateId="a31e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("coordinator",async()=>{throw Error("publication update must not run");});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/stakeholder-updates/"+updateId+"/publication",{
   method:"PATCH",
   headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},
   body:JSON.stringify({decision:"publish",publicSummary:"County water assessment completed."})
  });
  assert.equal(response.status,403);
  assert.deepEqual(await response.json(),{error:"permission_denied"});
 });
});


test("clerk can link only an approved public voice summary to a motion",async()=>{
 const seen=[];
 const pool=poolFor("clerk",async(sql,params)=>{
  seen.push({sql,params});
  if(sql.includes("SELECT id FROM motions"))return {rows:[{id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab"}],rowCount:1};
  if(sql.includes("SELECT id, public_summary FROM concerns"))return {rows:[{id:"7f1e2d4c-5b6a-4789-8abc-1234567890ab",public_summary:"Children need safer crossings."}],rowCount:1};
  if(sql.includes("INSERT INTO motion_voice_links"))return {rows:[{id:"8f1e2d4c-5b6a-4789-8abc-1234567890ab",motion_id:params[0],concern_id:params[1],created_at:new Date()}],rowCount:1};
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[],rowCount:1};
  return {rows:[],rowCount:1};
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/6f1e2d4c-5b6a-4789-8abc-1234567890ab/voices",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({voiceId:"7f1e2d4c-5b6a-4789-8abc-1234567890ab"})});
  assert.equal(res.status,201);
  const body=await res.json();
  assert.equal(body.link.public_summary,"Children need safer crossings.");
  assert.ok(seen.some(x=>x.sql.includes("is_public=true")&&x.sql.includes("public_summary IS NOT NULL")&&x.sql.includes("theme <> 'protection'")));
  assert.ok(seen.some(x=>x.params?.includes("public_voice_linked_to_motion")));
 });
});

test("clerk cannot link an unpublished or safeguarding-restricted voice",async()=>{
 const pool=poolFor("clerk",async sql=>{
  if(sql.includes("SELECT id FROM motions"))return {rows:[{id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab"}],rowCount:1};
  if(sql.includes("SELECT id, public_summary FROM concerns"))return {rows:[],rowCount:0};
  return {rows:[],rowCount:1};
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/6f1e2d4c-5b6a-4789-8abc-1234567890ab/voices",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({voiceId:"7f1e2d4c-5b6a-4789-8abc-1234567890ab"})});
  assert.equal(res.status,409);
  assert.deepEqual(await res.json(),{error:"approved_public_voice_required"});
 });
});


test("sitting lifecycle rejects skipping from draft directly to concluded",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 let rolledBack=false,updated=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("SELECT id,status FROM sittings WHERE id=$1 FOR UPDATE"))return {rowCount:1,rows:[{id:sittingId,status:"draft"}]};
  if(sql.includes("UPDATE sittings SET status")){updated=true;return {rowCount:1,rows:[{id:sittingId,status:"concluded"}]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/status",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"concluded"})});
  assert.equal(res.status,409);
  assert.equal((await res.json()).error,"invalid_sitting_transition");
  assert.equal(rolledBack,true);
  assert.equal(updated,false);
 });
});

test("Clerk cannot bypass the Speaker to open a sitting",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 let rolledBack=false,updated=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("SELECT id,status FROM sittings WHERE id=$1 FOR UPDATE"))return {rowCount:1,rows:[{id:sittingId,status:"published"}]};
  if(sql.includes("SELECT count(*)::int AS count FROM agenda_items"))return {rows:[{count:0}]};
  if(sql.includes("UPDATE sittings SET status")){updated=true;return {rowCount:1,rows:[{id:sittingId,status:"in_progress"}]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/status",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"in_progress"})});
  assert.equal(res.status,409);
  assert.equal((await res.json()).error,"invalid_sitting_transition");
  assert.equal(rolledBack,true);
  assert.equal(updated,false);
 });
});



test("only the Clerk can classify a motion before division and the classification is audited",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let updated=false,audited=false,committed=false;
 const pool=poolFor("clerk",async(sql,params=[])=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="COMMIT"){committed=true;return {rows:[]};}
  if(sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("FROM motions WHERE id=$1 FOR UPDATE"))return {rowCount:1,rows:[{id:motionId,status:"under_debate",vote_opened_at:null,vote_closed_at:null,decision_category:null}]};
  if(sql.includes("UPDATE motions SET decision_category")){updated=true;assert.deepEqual(params,["important",motionId]);return {rows:[{id:motionId,decision_category:"important"}],rowCount:1};}
  if(sql.includes("INSERT INTO assembly_proceedings"))return {rows:[]};
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/classification",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({category:"important"})});
  assert.equal(res.status,200);assert.deepEqual((await res.json()).motion,{id:motionId,decision_category:"important"});
  assert.equal(updated,true);assert.equal(audited,true);assert.equal(committed,true);
 });
});

test("motion can enter debate before classification but division still requires a category",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let updated=false,rolledBack=false;
 const pool=poolFor("speaker",async(sql)=>{
  if(sql==="BEGIN"||sql==="COMMIT")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"submitted",sitting_status:"in_progress",decision_category:null}]};
  if(sql.includes("UPDATE motions SET status")){updated=true;return {rows:[{id:motionId,status:"under_debate"}]};}
  if(sql.includes("INSERT INTO assembly_proceedings")||sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/status",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"under_debate"})});
  assert.equal(res.status,200);assert.equal((await res.json()).motion.status,"under_debate");
  assert.equal(rolledBack,false);assert.equal(updated,true);
 });
});

test("motion cannot enter debate until its sitting is in progress",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let rolledBack=false,updated=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"submitted",sitting_status:"published",decision_category:"ordinary"}]};
  if(sql.includes("UPDATE motions SET status")){updated=true;return {rowCount:1,rows:[{id:motionId,status:"under_debate"}]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/status",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"under_debate"})});
  assert.equal(res.status,409);assert.equal((await res.json()).error,"invalid_motion_transition");
  assert.equal(rolledBack,true);assert.equal(updated,false);
 });
});

test("Speaker can open debate and the motion update is recorded atomically",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 let updated=false,proceedingsRecorded=false,audited=false,committed=false;
 const pool=poolFor("speaker",async(sql,params=[])=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="COMMIT"){committed=true;return {rows:[]};}
  if(sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"submitted",sitting_status:"in_progress",decision_category:"ordinary"}]};
  if(sql.includes("UPDATE motions SET status")){
   updated=true;assert.deepEqual(params,["under_debate",motionId,false]);
   return {rowCount:1,rows:[{id:motionId,status:"under_debate"}]};
  }
  if(sql.includes("INSERT INTO assembly_proceedings")){proceedingsRecorded=true;return {rows:[]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/status",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"under_debate"})});
  assert.equal(res.status,200);assert.deepEqual((await res.json()).motion,{id:motionId,status:"under_debate"});
  assert.equal(updated,true);assert.equal(proceedingsRecorded,true);assert.equal(audited,true);assert.equal(committed,true);
 });
});

test("motion can close debate only from under debate during an active sitting",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let updated=false,audited=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"under_debate",sitting_status:"in_progress",vote_opened_at:new Date(Date.now()-60000).toISOString(),vote_closed_at:new Date().toISOString()}]};
  if(sql.includes("FROM motion_amendments"))return {rows:[{pending_count:0}]};
  if(sql.includes("SELECT count(*)::int AS votes_cast FROM votes"))return {rows:[{votes_cast:3}]};
  if(sql.includes("UPDATE motions SET status")){updated=true;return {rowCount:1,rows:[{id:motionId,status:"committee_review"}]};}
  if(sql.includes("INSERT INTO assembly_proceedings"))return {rows:[]};
  if(sql.includes("SELECT count(*) FILTER"))return {rows:[{yes_count:2,no_count:1,abstain_count:0}]};
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/status",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"committee_review"})});
  assert.equal(res.status,200);assert.equal((await res.json()).motion.status,"committee_review");
  assert.equal(updated,true);assert.equal(audited,true);
 });
});

test("motion cannot close debate before the Speaker closes the House division",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let updated=false,rolledBack=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"under_debate",sitting_status:"in_progress",vote_opened_at:new Date().toISOString(),vote_closed_at:null}]};
  if(sql.includes("FROM motion_amendments"))return {rows:[{pending_count:0}]};
  if(sql.includes("UPDATE motions SET status")){updated=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/status",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"committee_review"})});
  assert.equal(res.status,409);assert.equal((await res.json()).error,"division_must_be_closed");
  assert.equal(rolledBack,true);assert.equal(updated,false);
 });
});

test("resolution cannot be recorded before the motion reaches committee review",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let tallyRead=false,inserted=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"under_debate",sitting_status:"in_progress",vote_opened_at:new Date().toISOString(),vote_closed_at:null}]};
  if(sql.includes("FROM votes WHERE motion_id")){tallyRead=true;return {rows:[{votes_cast:3,yes_count:2,no_count:1,abstain_count:0}]};}
  if(sql.includes("INSERT INTO resolutions")){inserted=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/resolution",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({resolutionNumber:"RES-2026-001",result:"passed"})});
  assert.equal(res.status,409);assert.equal((await res.json()).error,"motion_not_ready_for_resolution");
  assert.equal(tallyRead,false);assert.equal(inserted,false);
 });
});

test("resolution cannot be recorded while the House division remains open",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let tallyRead=false,inserted=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"committee_review",sitting_status:"in_progress",vote_opened_at:new Date().toISOString(),vote_closed_at:null}]};
  if(sql.includes("FROM votes WHERE motion_id")){tallyRead=true;return {rows:[{votes_cast:4,yes_count:3,no_count:1,abstain_count:0}]};}
  if(sql.includes("INSERT INTO resolutions")){inserted=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/resolution",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({resolutionNumber:"RES-2026-004",result:"passed"})});
  assert.equal(res.status,409);assert.equal((await res.json()).error,"division_must_be_closed");
  assert.equal(tallyRead,false);assert.equal(inserted,false);
 });
});



test("Speaker cannot open a House division until the Clerk has classified the motion",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let quorumChecked=false,rolledBack=false;
 const pool=poolFor("speaker",async(sql)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("SELECT m.id,m.sitting_id,m.status,m.vote_opened_at"))return {rowCount:1,rows:[{id:motionId,sitting_id:"5f1e2d4c-5b6a-4789-8abc-1234567890ab",status:"under_debate",vote_opened_at:null,vote_closed_at:null,decision_category:null,sitting_status:"in_progress"}]};
  if(sql.includes("AS eligible_count")){quorumChecked=true;return {rows:[{eligible_count:30,present_count:20}]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/vote",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({action:"open"})});
  assert.equal(res.status,409);assert.equal((await res.json()).error,"decision_classification_required");
  assert.equal(rolledBack,true);assert.equal(quorumChecked,false);
 });
});

for (const scenario of [
 {category:"ordinary",yes:3,no:2,required:3,passed:true},
 {category:"important",yes:2,no:2,required:3,passed:false},
 {category:"charter_amendment",yes:3,no:1,required:3,passed:true}
]) {
 test("division close enforces "+scenario.category+" majority",async()=>{
  const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let snapshot=null,proceedings=false,audited=false;
  const pool=poolFor("speaker",async(sql,params=[])=>{
   if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
   if(sql.includes("SELECT m.id,m.sitting_id,m.status,m.vote_opened_at"))return {rowCount:1,rows:[{id:motionId,sitting_id:"5f1e2d4c-5b6a-4789-8abc-1234567890ab",status:"under_debate",vote_opened_at:new Date(Date.now()-60000).toISOString(),vote_closed_at:null,decision_category:scenario.category,sitting_status:"in_progress",quorum_rule_type:null,quorum_rule_value:null}]};
   if(sql.includes("SELECT count(*) FILTER (WHERE choice='yes')"))return {rows:[{yes_count:scenario.yes,no_count:scenario.no,abstain_count:1,votes_cast:scenario.yes+scenario.no+1}]};
   if(sql.includes("UPDATE motions SET vote_closed_at")){snapshot=params;return {rows:[{id:motionId,vote_closed_at:new Date(),decision_category:scenario.category,decision_yes_required:scenario.required,decision_valid_votes:scenario.yes+scenario.no,decision_passed:scenario.passed}]};}
   if(sql.includes("INSERT INTO assembly_proceedings")){proceedings=true;assert.match(params[3],/Abstentions are excluded/);return {rows:[]};}
   if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
   throw Error("Unexpected query "+sql);
  });
  await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
   const res=await fetch(base+"/auth/operations/motions/"+motionId+"/vote",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({action:"close"})});
   assert.equal(res.status,200);
   const body=await res.json();
   assert.equal(body.decision.requiredYes,scenario.required);
   assert.equal(body.decision.passed,scenario.passed);
   assert.equal(snapshot[2],scenario.required);
   assert.equal(snapshot[3],scenario.yes+scenario.no);
   assert.equal(snapshot[4],scenario.passed);
   assert.equal(proceedings,true);assert.equal(audited,true);
  });
 });
}

test("resolution outcome must match the recorded vote majority",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let inserted=false,rolledBack=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"committee_review",sitting_status:"in_progress",vote_opened_at:new Date(Date.now()-60000).toISOString(),vote_closed_at:new Date().toISOString(),decision_category:"ordinary",decision_yes_required:3,decision_valid_votes:5,decision_passed:false}]};
  if(sql.includes("FROM votes WHERE motion_id"))return {rows:[{votes_cast:5,yes_count:2,no_count:3,abstain_count:0}]};
  if(sql.includes("INSERT INTO resolutions")){inserted=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/resolution",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({resolutionNumber:"RES-2026-002",result:"passed"})});
  assert.equal(res.status,409);assert.equal((await res.json()).error,"resolution_result_must_match_vote_tally");
  assert.equal(rolledBack,true);assert.equal(inserted,false);
 });
});

test("resolution requires at least one recorded vote",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let inserted=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"committee_review",sitting_status:"in_progress",vote_opened_at:new Date(Date.now()-60000).toISOString(),vote_closed_at:new Date().toISOString()}]};
  if(sql.includes("FROM votes WHERE motion_id"))return {rows:[{votes_cast:0,yes_count:0,no_count:0,abstain_count:0}]};
  if(sql.includes("INSERT INTO resolutions")){inserted=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/resolution",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({resolutionNumber:"RES-2026-003",result:"not_passed"})});
  assert.equal(res.status,409);assert.equal((await res.json()).error,"recorded_vote_required");
  assert.equal(inserted,false);
 });
});


test("delegate cannot vote without checking in to the active sitting",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let voteInserted=false;
 const pool=poolFor("delegate",async(sql)=>{
  if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"under_debate",sitting_status:"in_progress",vote_opened_at:new Date().toISOString(),vote_closed_at:null}]};
  if(sql.includes("FROM sitting_attendance"))return {rowCount:0,rows:[]};
  if(sql.includes("INSERT INTO votes")){voteInserted=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/votes",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({choice:"yes"})});
  assert.equal(res.status,409);assert.deepEqual(await res.json(),{error:"sitting_check_in_required"});
  assert.equal(voteInserted,false);
 });
});

test("checked-in delegate can cast one vote on an active motion",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let inserted=false,audited=false;
 const pool=poolFor("delegate",async(sql,params)=>{
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"under_debate",sitting_status:"in_progress",vote_opened_at:new Date().toISOString(),vote_closed_at:null}]};
  if(sql.includes("SELECT 1 FROM sitting_attendance")){assert.deepEqual(params,[motionId,userId]);return {rowCount:1,rows:[{ "?column?":1 }]};}
  if(sql.includes("FROM assembly_delegate_seats WHERE user_id"))return {rowCount:1,rows:[{"?column?":1}]};
  if(sql.includes("AS eligible_count"))return {rowCount:1,rows:[{eligible_count:3,present_count:1}]};
  if(sql.includes("FROM votes WHERE motion_id"))return {rowCount:0,rows:[]};
  if(sql.includes("INSERT INTO votes")){inserted=true;assert.deepEqual(params,[motionId,userId,"yes"]);return {rowCount:1,rows:[]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/votes",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({choice:"yes"})});
  assert.equal(res.status,201);assert.deepEqual((await res.json()).vote,{motionId,choice:"yes"});
  assert.equal(inserted,true);assert.equal(audited,true);
 });
});

test("concurrent duplicate vote is reported as already cast",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("delegate",async(sql)=>{
  if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"under_debate",sitting_status:"in_progress",vote_opened_at:new Date().toISOString(),vote_closed_at:null}]};
  if(sql.includes("SELECT 1 FROM sitting_attendance"))return {rowCount:1,rows:[{ "?column?":1 }]};
  if(sql.includes("FROM assembly_delegate_seats WHERE user_id"))return {rowCount:1,rows:[{"?column?":1}]};
  if(sql.includes("AS eligible_count"))return {rowCount:1,rows:[{eligible_count:3,present_count:1}]};
  if(sql.includes("FROM votes WHERE motion_id"))return {rowCount:0,rows:[]};
  if(sql.includes("INSERT INTO votes")){const error=new Error("duplicate vote");error.code="23505";throw error;}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/votes",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({choice:"no"})});
  assert.equal(res.status,409);assert.deepEqual(await res.json(),{error:"vote_already_cast"});
 });
});


test("agenda items cannot be added after a sitting opens",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let inserted=false,rolledBack=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("SELECT id,status FROM sittings WHERE id=$1 FOR UPDATE"))return {rowCount:1,rows:[{id:sittingId,status:"in_progress"}]};
  if(sql.includes("INSERT INTO agenda_items")){inserted=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/agenda",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:"New business after opening"})});
  assert.equal(res.status,409);assert.deepEqual(await res.json(),{error:"sitting_agenda_locked"});
  assert.equal(rolledBack,true);assert.equal(inserted,false);
 });
});

test("agenda items cannot be edited after a sitting opens",async()=>{
 const itemId="7f1e2d4c-5b6a-4789-8abc-1234567890ab";let updated=false,rolledBack=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("FROM agenda_items ai JOIN sittings s"))return {rowCount:1,rows:[{id:itemId,sitting_id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab",sitting_status:"in_progress"}]};
  if(sql.includes("UPDATE agenda_items")){updated=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/agenda/"+itemId,{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:"Changed order paper"})});
  assert.equal(res.status,409);assert.deepEqual(await res.json(),{error:"sitting_agenda_locked"});
  assert.equal(rolledBack,true);assert.equal(updated,false);
 });
});


test("sitting cannot be concluded with unresolved motions, active speaker requests or no verified minutes",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let updated=false,rolledBack=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("SELECT id,status FROM sittings WHERE id=$1 FOR UPDATE"))return {rowCount:1,rows:[{id:sittingId,status:"in_progress"}]};
  if(sql.includes("AS unresolved_motions"))return {rowCount:1,rows:[{unresolved_motions:1,active_speaker_requests:1,open_divisions:1,verified_minutes:0,attendance_count:3,agenda_item_count:2,motion_count:1,votes_cast:0,resolutions_count:0}]};
  if(sql.includes("UPDATE sittings SET status=$1")){updated=true;return {rows:[{id:sittingId,status:"concluded"}]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/status",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"concluded"})});
  const body=await res.json();
  assert.equal(res.status,409);assert.equal(body.error,"sitting_closeout_incomplete");
  assert.deepEqual(body.blockers,["unresolved_motions","active_speaker_requests","open_divisions","verified_minutes_required"]);
  assert.equal(rolledBack,true);assert.equal(updated,false);
 });
});

test("sitting concludes only after motions and speaker queue are cleared and verified minutes exist",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let updated=false,audited=false,committed=false;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
  if(sql==="COMMIT"){committed=true;return {rows:[]};}
  if(sql.includes("SELECT id,status FROM sittings WHERE id=$1 FOR UPDATE"))return {rowCount:1,rows:[{id:sittingId,status:"in_progress"}]};
  if(sql.includes("AS unresolved_motions"))return {rowCount:1,rows:[{unresolved_motions:0,active_speaker_requests:0,verified_minutes:1,attendance_count:5,agenda_item_count:4,motion_count:2,votes_cast:7,resolutions_count:2}]};
  if(sql.includes("UPDATE assembly_broadcast_sources SET live_published=false"))return {rowCount:0,rows:[]};
  if(sql.includes("UPDATE sittings SET status=$1")){updated=true;return {rows:[{id:sittingId,status:"concluded"}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;assert.match(params[4],/closeout_snapshot/);return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/status",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"concluded"})});
  assert.equal(res.status,200);assert.deepEqual((await res.json()).sitting,{id:sittingId,status:"concluded"});
  assert.equal(updated,true);assert.equal(audited,true);assert.equal(committed,true);
 });
});


test("delegate can raise a point of order only during active debate and after check-in",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 let inserted=false;
 const pool=poolFor("delegate",async(sql,params)=>{
  if(sql.includes("SELECT m.id,m.sitting_id,m.status,s.status AS sitting_status"))return {rowCount:1,rows:[{id:motionId,sitting_id:"7f1e2d4c-5b6a-4789-8abc-1234567890ab",status:"under_debate",sitting_status:"in_progress",vote_opened_at:new Date().toISOString(),vote_closed_at:null}]};
  if(sql.includes("FROM sitting_attendance"))return {rowCount:1,rows:[{present:1}]};
  if(sql.includes("INSERT INTO assembly_proceedings")&&sql.includes("point_of_order")){inserted=true;return {rows:[{id:"8f1e2d4c-5b6a-4789-8abc-1234567890ab",entry_type:"point_of_order",status:"pending"}]};}
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/points-of-order",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({content:"The motion is outside the published order paper."})});
  assert.equal(res.status,201);assert.equal(inserted,true);
 });
});

test("only the Speaker can issue a ruling on a pending point of order",async()=>{
 const pointId="8f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("delegate");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/proceedings/"+pointId+"/ruling",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({decision:"upheld",content:"The point is upheld because the agenda procedure was not followed."})});
  assert.equal(res.status,403);assert.deepEqual(await res.json(),{error:"permission_denied"});
 });
});

test("Speaker timed-turn start rejects a second simultaneous speaker",async()=>{
 const requestId="9f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("speaker",async sql=>{
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("UPDATE debate_requests dr SET speaking_ended_at"))return {rowCount:0,rows:[]};
  if(sql.includes("SELECT dr.id,dr.motion_id,dr.status,dr.speaking_started_at"))return {rowCount:1,rows:[{id:requestId,motion_id:"7f1e2d4c-5b6a-4789-8abc-1234567890ab",status:"approved",speaking_started_at:null,speaking_ended_at:null,sitting_id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab",sitting_status:"in_progress",full_name:"Test delegate"}]};
  if(sql.includes("FROM debate_requests active_request"))return {rowCount:1,rows:[{active:1}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/debate-requests/"+requestId+"/start",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:"{}"});
  assert.equal(res.status,409);assert.deepEqual(await res.json(),{error:"another_member_is_speaking"});
 });
});


const amendmentId="7f1e2d4c-5b6a-4789-8abc-1234567890ab";
const motionId="8f1e2d4c-5b6a-4789-8abc-1234567890ab";
const sittingId="9f1e2d4c-5b6a-4789-8abc-1234567890ab";

test("only the Speaker can rule on amendment admissibility",async()=>{
 const pool=poolFor("delegate");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/amendments/"+amendmentId+"/admissibility",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({decision:"admit",reason:"The proposed text is relevant to the motion."})});
  assert.equal(res.status,403);assert.deepEqual(await res.json(),{error:"permission_denied"});
 });
});

test("Speaker admissibility ruling is reasoned and entered in proceedings",async()=>{
 const writes=[];
 const pool=poolFor("speaker",async(sql,params)=>{
  writes.push(sql);
  if(sql.includes("SELECT ma.id,ma.motion_id,ma.body,ma.status,ma.admissibility_status"))return {rows:[{id:amendmentId,motion_id:motionId,body:"Add an annual progress report.",status:"proposed",admissibility_status:"pending",sitting_id:sittingId,motion_status:"under_debate",sitting_status:"in_progress",vote_opened_at:new Date().toISOString(),vote_closed_at:null}]};
  if(sql.includes("UPDATE motion_amendments SET admissibility_status"))return {rows:[{id:amendmentId,motion_id:motionId,body:"Add an annual progress report.",status:"proposed",admissibility_status:"admitted",admissibility_reason:"The text is relevant to the motion.",ruled_at:new Date().toISOString()}]};
  return {rows:[]};
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/amendments/"+amendmentId+"/admissibility",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({decision:"admit",reason:"The text is relevant to the motion."})});
  assert.equal(res.status,200);const data=await res.json();assert.equal(data.amendment.admissibility_status,"admitted");
  assert.ok(writes.some(q=>q.includes("INSERT INTO assembly_proceedings")));
  assert.ok(writes.some(q=>q.includes("INSERT INTO audit_logs")));
 });
});

test("admitted amendment vote requires check-in and records one ballot",async()=>{
 const writes=[];
 const pool=poolFor("delegate",async(sql,params)=>{
  writes.push(sql);
  if(sql.includes("SELECT ma.id,ma.motion_id,ma.status,ma.admissibility_status"))return {rows:[{id:amendmentId,motion_id:motionId,status:"proposed",admissibility_status:"admitted",vote_opened_at:new Date().toISOString(),vote_closed_at:null,sitting_id:sittingId,motion_status:"under_debate",sitting_status:"in_progress",vote_opened_at:new Date().toISOString(),vote_closed_at:null}]};
  if(sql.includes("SELECT 1 FROM sitting_attendance"))return {rows:[{ok:1}],rowCount:1};
  if(sql.includes("INSERT INTO amendment_votes"))return {rows:[]};
  return {rows:[]};
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/amendments/"+amendmentId+"/votes",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({choice:"yes"})});
  assert.equal(res.status,201);assert.equal((await res.json()).vote.choice,"yes");
  assert.ok(writes.some(q=>q.includes("INSERT INTO amendment_votes")));
  assert.ok(writes.some(q=>q.includes("INSERT INTO audit_logs")));
 });
});

test("duplicate amendment ballot is rejected by the database uniqueness constraint",async()=>{
 const pool=poolFor("delegate",async sql=>{
  if(sql.includes("SELECT ma.id,ma.motion_id,ma.status,ma.admissibility_status"))return {rows:[{id:amendmentId,motion_id:motionId,status:"proposed",admissibility_status:"admitted",vote_opened_at:new Date().toISOString(),vote_closed_at:null,sitting_id:sittingId,motion_status:"under_debate",sitting_status:"in_progress",vote_opened_at:new Date().toISOString(),vote_closed_at:null}]};
  if(sql.includes("SELECT 1 FROM sitting_attendance"))return {rows:[{ok:1}],rowCount:1};
  if(sql.includes("INSERT INTO amendment_votes"))throw Object.assign(new Error("duplicate"),{code:"23505"});
  return {rows:[]};
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/amendments/"+amendmentId+"/votes",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({choice:"yes"})});
  assert.equal(res.status,409);assert.deepEqual(await res.json(),{error:"amendment_vote_already_cast"});
 });
});


test("motion cannot close debate while amendments still need a ruling or House vote",async()=>{
 const motionId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let updated=false,rolledBack=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql==="BEGIN")return {rows:[]};
  if(sql==="ROLLBACK"){rolledBack=true;return {rows:[]};}
  if(sql.includes("FROM motions m JOIN sittings s"))return {rowCount:1,rows:[{id:motionId,status:"under_debate",sitting_status:"in_progress",vote_opened_at:new Date().toISOString(),vote_closed_at:null}]};
  if(sql.includes("FROM motion_amendments"))return {rows:[{pending_count:1}]};
  if(sql.includes("UPDATE motions SET status")){updated=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/motions/"+motionId+"/status",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({status:"committee_review"})});
  assert.equal(res.status,409);assert.deepEqual(await res.json(),{error:"amendments_require_disposition",pendingAmendments:1});
  assert.equal(rolledBack,true);assert.equal(updated,false);
 });
});


test("document confirmation commits availability and audit in one transaction",async()=>{
 const documentId="af1e2d4c-5b6a-4789-8abc-1234567890ab";
 const keys=["AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_ENDPOINT_URL_S3","AWS_REGION","AWS_S3_BUCKET"];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 for(const [k,v] of Object.entries({AWS_ACCESS_KEY_ID:"test-access",AWS_SECRET_ACCESS_KEY:"test-secret",AWS_ENDPOINT_URL_S3:"https://storage.example.test",AWS_REGION:"eu-central-1",AWS_S3_BUCKET:"mcceas-official-records"}))process.env[k]=v;
 const originalFetch=globalThis.fetch;
 const statements=[];
 let available=false;
 const pool=poolFor("clerk",async sql=>{
  if(sql.includes("FROM official_documents WHERE id=$1"))return {rowCount:1,rows:[{id:documentId,object_key:"official/test/document.pdf",content_type:"application/pdf",byte_size:12,status:"pending_upload"}]};
  throw Error("Unexpected pool query "+sql);
 });
 pool.connect=async()=>({
  async query(sql,params=[]){
   statements.push(sql);
   if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
   if(sql.includes("SELECT id,status FROM official_documents"))return {rowCount:1,rows:[{id:documentId,status:"pending_upload"}]};
   if(sql.includes("UPDATE official_documents SET status='available'")){available=true;return {rowCount:1,rows:[{id:documentId,status:"available",byte_size:12}]};}
   if(sql.includes("INSERT INTO audit_logs"))return {rowCount:1,rows:[]};
   throw Error("Unexpected transaction query "+sql);
  },
  release(){}
 });
 globalThis.fetch=async(url,options={})=>{
  if(String(url).startsWith("https://storage.example.test")){
   if(options.method==="HEAD")return new Response(null,{status:200,headers:{"content-type":"application/pdf","content-length":"12"}});
   return new Response("%PDF-1234567",{status:206,headers:{"content-type":"application/pdf"}});
  }
  return originalFetch(url,options);
 };
 try{
  await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
   const response=await fetch(base+"/auth/operations/documents/"+documentId+"/confirm",{method:"POST",headers:{cookie,"x-csrf-token":csrf}});
   assert.equal(response.status,200);
   assert.equal((await response.json()).document.status,"available");
   assert.equal(available,true);
   assert.deepEqual(statements.filter(x=>["BEGIN","COMMIT","ROLLBACK"].includes(x)),["BEGIN","COMMIT"]);
   assert.ok(statements.findIndex(x=>x.includes("UPDATE official_documents"))<statements.findIndex(x=>x.includes("INSERT INTO audit_logs")));
  });
 }finally{
  globalThis.fetch=originalFetch;
  for(const k of keys){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}
 }
});

test("document remains unavailable when its audit insert fails",async()=>{
 const documentId="af1e2d4c-5b6a-4789-8abc-1234567890ab";
 const keys=["AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_ENDPOINT_URL_S3","AWS_REGION","AWS_S3_BUCKET"];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 for(const [k,v] of Object.entries({AWS_ACCESS_KEY_ID:"test-access",AWS_SECRET_ACCESS_KEY:"test-secret",AWS_ENDPOINT_URL_S3:"https://storage.example.test",AWS_REGION:"eu-central-1",AWS_S3_BUCKET:"mcceas-official-records"}))process.env[k]=v;
 const originalFetch=globalThis.fetch;
 const statements=[];
 const pool=poolFor("clerk",async sql=>{
  if(sql.includes("FROM official_documents WHERE id=$1"))return {rowCount:1,rows:[{id:documentId,object_key:"official/test/document.pdf",content_type:"application/pdf",byte_size:12,status:"pending_upload"}]};
  throw Error("Unexpected pool query "+sql);
 });
 pool.connect=async()=>({
  async query(sql){
   statements.push(sql);
   if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
   if(sql.includes("SELECT id,status FROM official_documents"))return {rowCount:1,rows:[{id:documentId,status:"pending_upload"}]};
   if(sql.includes("UPDATE official_documents SET status='available'"))return {rowCount:1,rows:[{id:documentId,status:"available",byte_size:12}]};
   if(sql.includes("INSERT INTO audit_logs"))throw Error("audit unavailable");
   throw Error("Unexpected transaction query "+sql);
  },
  release(){}
 });
 globalThis.fetch=async(url,options={})=>{
  if(String(url).startsWith("https://storage.example.test")){
   if(options.method==="HEAD")return new Response(null,{status:200,headers:{"content-type":"application/pdf","content-length":"12"}});
   return new Response("%PDF-1234567",{status:206});
  }
  return originalFetch(url,options);
 };
 try{
  await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
   const response=await fetch(base+"/auth/operations/documents/"+documentId+"/confirm",{method:"POST",headers:{cookie,"x-csrf-token":csrf}});
   assert.equal(response.status,503);
   assert.deepEqual(statements.filter(x=>["BEGIN","COMMIT","ROLLBACK"].includes(x)),["BEGIN","ROLLBACK"]);
  });
 }finally{
  globalThis.fetch=originalFetch;
  for(const k of keys){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}
 }
});

test("document publication commits visibility and audit in one transaction",async()=>{
 const documentId="bf1e2d4c-5b6a-4789-8abc-1234567890ab";
 const statements=[];
 const pool=poolFor("clerk",async()=>{throw Error("Unexpected pool query");});
 pool.connect=async()=>({
  async query(sql){
   statements.push(sql);
   if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
   if(sql.includes("SELECT id,status,visibility,petition_id FROM official_documents"))return {rowCount:1,rows:[{id:documentId,status:"available",visibility:"internal",petition_id:null}]};
   if(sql.includes("UPDATE official_documents SET visibility='published'"))return {rowCount:1,rows:[{id:documentId,visibility:"published"}]};
   if(sql.includes("INSERT INTO audit_logs"))return {rowCount:1,rows:[]};
   throw Error("Unexpected transaction query "+sql);
  },
  release(){}
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/documents/"+documentId+"/publish",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf}});
  assert.equal(response.status,200);
  assert.equal((await response.json()).document.visibility,"published");
  assert.deepEqual(statements.filter(x=>["BEGIN","COMMIT","ROLLBACK"].includes(x)),["BEGIN","COMMIT"]);
  assert.ok(statements.findIndex(x=>x.includes("UPDATE official_documents"))<statements.findIndex(x=>x.includes("INSERT INTO audit_logs")));
 });
});

test("document publication rolls back when its audit insert fails",async()=>{
 const documentId="bf1e2d4c-5b6a-4789-8abc-1234567890ab";
 const statements=[];
 const pool=poolFor("clerk",async()=>{throw Error("Unexpected pool query");});
 pool.connect=async()=>({
  async query(sql){
   statements.push(sql);
   if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
   if(sql.includes("SELECT id,status,visibility,petition_id FROM official_documents"))return {rowCount:1,rows:[{id:documentId,status:"available",visibility:"internal",petition_id:null}]};
   if(sql.includes("UPDATE official_documents SET visibility='published'"))return {rowCount:1,rows:[{id:documentId,visibility:"published"}]};
   if(sql.includes("INSERT INTO audit_logs"))throw Error("audit unavailable");
   throw Error("Unexpected transaction query "+sql);
  },
  release(){}
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/documents/"+documentId+"/publish",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf}});
  assert.equal(response.status,503);
  assert.deepEqual(statements.filter(x=>["BEGIN","COMMIT","ROLLBACK"].includes(x)),["BEGIN","ROLLBACK"]);
 });
});


test("coordinator can create a consultation as a draft",async()=>{
 const consultationId="9f1e2d4c-5b6a-4789-8abc-1234567890ab";
 let created=false,audited=false;
 const pool=poolFor("coordinator",async(sql,params)=>{
  if(sql.includes("INSERT INTO consultations")){created=true;assert.equal(params[0],"Children's school transport priorities");return {rows:[{id:consultationId,title:params[0],status:"draft"}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected consultation query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/consultations",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:"Children's school transport priorities",theme:"education",description:"We want to hear children's views on safe and reliable transport to school.",opensAt:"2026-12-15T08:00:00.000Z",closesAt:"2026-12-30T17:00:00.000Z",questions:[{prompt:"What is the biggest transport challenge?",type:"text",required:true,options:[]}]})});
  assert.equal(res.status,201);assert.equal((await res.json()).consultation.status,"draft");
  assert.equal(created,true);assert.equal(audited,true);
 });
});

test("child participants cannot manage consultations",async()=>{
 const pool=poolFor("public_child");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/consultations/manage",{headers:{cookie}});
  assert.equal(res.status,403);assert.deepEqual(await res.json(),{error:"permission_denied"});
 });
});

test("child consultation response is stored privately and only once",async()=>{
 const consultationId="af1e2d4c-5b6a-4789-8abc-1234567890ab";
 let saved=false;
 const direct=async(sql,params=[])=>{
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("SELECT id,questions FROM consultations"))return {rowCount:1,rows:[{id:consultationId,questions:[{prompt:"What should change?",type:"text",required:true,options:[]}]}]};
  if(sql.includes("INSERT INTO consultation_submissions")){saved=true;assert.equal(params[1],userId);return {rows:[{id:"bf1e2d4c-5b6a-4789-8abc-1234567890ab",submitted_at:new Date().toISOString()}]};}
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected response query "+sql);
 };
 const pool=poolFor("public_child",direct);
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/consultations/"+consultationId+"/responses",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({answers:[{questionIndex:0,answer:"Safer walking routes are needed."}]})});
  assert.equal(res.status,201);assert.equal(saved,true);
 });
});


const minutesSittingId="cf1e2d4c-5b6a-4789-8abc-1234567890ab";
const minutesId="df1e2d4c-5b6a-4789-8abc-1234567890ab";

test("delegate cannot access official sitting minutes workflow",async()=>{
 const pool=poolFor("delegate");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+minutesSittingId+"/minutes",{headers:{cookie}});
  assert.equal(res.status,403);
 });
});

test("Clerk saves a revision-controlled minutes draft with an audit entry",async()=>{
 const statements=[];
 const pool=poolFor("clerk");
 pool.connect=async()=>({async query(sql,params=[]){
  statements.push(sql);
  if(["BEGIN","COMMIT","ROLLBACK"].includes(sql))return {rows:[]};
  if(sql.includes("SELECT id,status FROM sittings"))return {rowCount:1,rows:[{id:minutesSittingId,status:"concluded"}]};
  if(sql.includes("INSERT INTO sitting_minutes"))return {rowCount:1,rows:[{id:minutesId,sitting_id:minutesSittingId,revision:1,status:"draft",minutes_text:params[1]}]};
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected minutes query "+sql);
 },release(){}});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+minutesSittingId+"/minutes",{method:"PUT",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({minutesText:"Official draft minutes. ".repeat(8)})});
  assert.equal(res.status,200);const data=await res.json();assert.equal(data.minutes.status,"draft");assert.equal(data.minutes.revision,1);
  assert.deepEqual(statements.filter(x=>["BEGIN","COMMIT","ROLLBACK"].includes(x)),["BEGIN","COMMIT"]);
  assert.ok(statements.some(x=>x.includes("INSERT INTO audit_logs")));
 });
});

test("Speaker approval digitally signs submitted minutes and records the signer",async()=>{
 const statements=[];
 const pool=poolFor("speaker");
 pool.connect=async()=>({async query(sql,params=[]){
  statements.push(sql);
  if(["BEGIN","COMMIT","ROLLBACK"].includes(sql))return {rows:[]};
  if(sql.includes("SELECT id,revision,status FROM sitting_minutes"))return {rowCount:1,rows:[{id:minutesId,revision:2,status:"submitted"}]};
  if(sql.includes("SELECT full_name FROM users"))return {rowCount:1,rows:[{full_name:"Test Speaker"}]};
  if(sql.includes("UPDATE sitting_minutes SET status='approved'"))return {rowCount:1,rows:[{id:minutesId,revision:2,status:"approved",signer_name:"Test Speaker",signed_at:new Date().toISOString()}]};
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected minutes review query "+sql);
 },release(){}});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+minutesSittingId+"/minutes/review",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({decision:"approve"})});
  assert.equal(res.status,200);const data=await res.json();assert.equal(data.minutes.status,"approved");assert.equal(data.minutes.signer_name,"Test Speaker");
  assert.deepEqual(statements.filter(x=>["BEGIN","COMMIT","ROLLBACK"].includes(x)),["BEGIN","COMMIT"]);
  assert.ok(statements.some(x=>x.includes("signed_by=$3")));
 });
});

test("Speaker must provide a reason when returning minutes for correction",async()=>{
 const statements=[];
 const pool=poolFor("speaker");
 pool.connect=async()=>({async query(sql){
  statements.push(sql);
  if(["BEGIN","COMMIT","ROLLBACK"].includes(sql))return {rows:[]};
  if(sql.includes("SELECT id,revision,status FROM sitting_minutes"))return {rowCount:1,rows:[{id:minutesId,revision:2,status:"submitted"}]};
  if(sql.includes("UPDATE sitting_minutes SET status='changes_requested'"))return {rowCount:1,rows:[{id:minutesId,revision:2,status:"changes_requested",review_note:"Fix attendance details."}]};
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected minutes review query "+sql);
 },release(){}});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+minutesSittingId+"/minutes/review",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({decision:"request_changes",note:"Fix attendance details."})});
  assert.equal(res.status,200);assert.equal((await res.json()).minutes.status,"changes_requested");
  assert.deepEqual(statements.filter(x=>["BEGIN","COMMIT","ROLLBACK"].includes(x)),["BEGIN","COMMIT"]);
 });
});

test("Clerk cannot publish minutes before Speaker approval",async()=>{
 const pool=poolFor("clerk",async sql=>{
  if(sql.includes("UPDATE sitting_minutes SET status='published'"))return {rowCount:0,rows:[]};
  throw Error("Unexpected minutes publish query "+sql);
 });
 pool.connect=async()=>({async query(sql){if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};if(sql.includes("UPDATE sitting_minutes SET status='published'"))return {rowCount:0,rows:[]};throw Error("Unexpected transaction query "+sql);},release(){}});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+minutesSittingId+"/minutes/publish",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:"{}"});
  assert.equal(res.status,409);assert.deepEqual(await res.json(),{error:"minutes_not_approved"});
 });
});


test("statutory one-third quorum applies before a Clerk configures a higher rule",async()=>{
 const sittingId="9f1e2d4c-5b6a-4789-8abc-1234567890ab";
 let sqlSeen="";
 const pool=poolFor("delegate",async(sql)=>{sqlSeen=sql;return {rows:[{
  sitting_id:sittingId,status:"published",quorum_rule_type:null,quorum_rule_value:null,
  eligible_delegate_count:60,present_delegate_count:18
 }],rowCount:1};});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/quorum",{headers:{cookie}});
  assert.equal(res.status,200);
  const body=await res.json();
  assert.equal(body.quorum.configured,false);
  assert.equal(body.quorum.satisfied,false);
  assert.equal(body.quorum.requiredCount,20);
  assert.match(sqlSeen,/assembly_delegate_seats/);
 });
});

test("Clerk can configure and audit a sitting quorum rule before the sitting starts",async()=>{
 const sittingId="9f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const statements=[];
 const pool=poolFor("clerk",async(sql,params=[])=>{
  statements.push(sql);
  if(sql.includes("SELECT id,status FROM sittings"))return {rows:[{id:sittingId,status:"draft"}],rowCount:1};
  if(sql.includes("UPDATE sittings SET quorum_rule_type"))return {rows:[{
   id:sittingId,quorum_rule_type:params[0],quorum_rule_value:params[1],
   quorum_configured_by:params[2],quorum_configured_at:"2026-12-14T00:00:00.000Z"
  }],rowCount:1};
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  return {rows:[]};
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/quorum",{
   method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},
   body:JSON.stringify({ruleType:"percentage",ruleValue:50})
  });
  assert.equal(res.status,200);
  const body=await res.json();
  assert.equal(body.quorumRule.quorum_rule_type,"percentage");
  assert.equal(body.quorumRule.quorum_rule_value,50);
  assert.ok(statements.some(sql=>sql.includes("INSERT INTO audit_logs")));
 });
});

test("non-Clerk cannot configure quorum and invalid percentages are rejected",async()=>{
 const sittingId="9f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("delegate");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const denied=await fetch(base+"/auth/operations/sittings/"+sittingId+"/quorum",{
   method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},
   body:JSON.stringify({ruleType:"percentage",ruleValue:50})
  });
  assert.equal(denied.status,403);
 });
 const clerkPool=poolFor("clerk");
 await serve(createApp({pool:clerkPool,fingerprintSecret:secret}),async base=>{
  const invalid=await fetch(base+"/auth/operations/sittings/"+sittingId+"/quorum",{
   method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},
   body:JSON.stringify({ruleType:"percentage",ruleValue:101})
  });
  assert.equal(invalid.status,400);
 });
});


test("Speaker opens a published sitting only after statutory quorum is verified",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";let updated=false,audited=false;
 const pool=poolFor("speaker",async(sql,params=[])=>{
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
  if(sql.includes("SELECT id,status,quorum_rule_type,quorum_rule_value FROM sittings"))return {rowCount:1,rows:[{id:sittingId,status:"published",quorum_rule_type:null,quorum_rule_value:null}]};
  if(sql.includes("SELECT count(*)::int AS count FROM agenda_items"))return {rows:[{count:3}]};
  if(sql.includes("AS eligible_count"))return {rows:[{eligible_count:60,present_count:22}]};
  if(sql.includes("UPDATE sittings SET status='in_progress'")){updated=true;return {rowCount:1,rows:[{id:sittingId,status:"in_progress"}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;assert.match(params[4],/quorum_configured/);return {rows:[]};}
  return {rows:[]};
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/open",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:"{}"});
  assert.equal(res.status,200);
  const body=await res.json();
  assert.equal(body.sitting.status,"in_progress");
  assert.equal(body.opening.quorumConfigured,false);
  assert.equal(body.opening.quorumSatisfied,true);
  assert.equal(body.opening.requiredCount,20);
  assert.equal(body.opening.presentDelegateCount,22);
  assert.equal(updated,true);assert.equal(audited,true);
 });
});

test("delegate cannot formally open an Assembly sitting",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("delegate");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/open",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:"{}"});
  assert.equal(res.status,403);
 });
});


test("scheduled reminder endpoint requires the configured bearer secret",async()=>{
 let queries=0;
 const pool=poolFor("admin",async sql=>{queries++;if(sql.includes("FROM stakeholder_assignments sa"))return {rows:[]};return {rows:[]};});
 await serve(createApp({pool,fingerprintSecret:secret,cronSecret:"test-cron-secret-long-enough"}),async base=>{
  const denied=await fetch(base+"/internal/cron/stakeholder-reminders",{method:"POST",headers:{authorization:"Bearer wrong"}});
  assert.equal(denied.status,404);
  assert.equal(queries,0);
  const accepted=await fetch(base+"/internal/cron/stakeholder-reminders",{method:"POST",headers:{authorization:"Bearer test-cron-secret-long-enough"}});
  assert.equal(accepted.status,200);
  assert.deepEqual(await accepted.json(),{status:"ok",dueAssignments:0,notificationsCreated:0});
  assert.equal(queries,1);
 });
});

test("minutes revision history is available to authorised minutes readers only",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("FROM sitting_minutes_revisions"))return {rows:[{id:"rev-1",revision:1,minutes_text:"Original sitting minutes text.",status:"draft",saved_at:new Date().toISOString(),prepared_by_name:"Test Clerk"}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/minutes/revisions",{headers:{cookie}});
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.revisions[0].revision,1);
  assert.equal(body.revisions[0].prepared_by_name,"Test Clerk");
 });
 await serve(createApp({pool:poolFor("public_child"),fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/minutes/revisions",{headers:{cookie}});
  assert.equal(response.status,403);
 });
});


test("Clerk publishes a draft sitting through the atomic publication path",async()=>{
 const sittingId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
 let published=false;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql.includes("WITH current_sitting AS")&&sql.includes("UPDATE sittings")){
   published=true;
   assert.deepEqual(params,[sittingId,userId]);
   assert.match(sql,/assembly_sitting_status_changed/);
   return {rowCount:1,rows:[{id:sittingId,status:"published"}]};
  }
  if(sql.includes("INSERT INTO user_notifications"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/sittings/"+sittingId+"/status",{
   method:"PATCH",
   headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},
   body:JSON.stringify({status:"published"})
  });
  assert.equal(res.status,200);
  assert.deepEqual((await res.json()).sitting,{id:sittingId,status:"published"});
  assert.equal(published,true);
 });
});


test("delegate can submit a signed petition and receives a reference code",async()=>{
 let saved=false,audited=false;
 const petition={id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab",reference_code:"KCA-PET-2026-00001",title:"Improve access to safe drinking water",status:"submitted",created_at:new Date()};
 const pool=poolFor("delegate",async(sql,params=[])=>{
  if(sql.includes("INSERT INTO petitions")){saved=true;assert.equal(params[0],userId);assert.equal(params[1], "Improve access to safe drinking water");assert.equal(params[2],"Children in our ward need reliable access to safe drinking water.");return {rows:[petition]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  if(sql.includes("INSERT INTO user_notifications"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/petitions",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:petition.title,petitionText:"Children in our ward need reliable access to safe drinking water.",signedConfirmation:true})});
  assert.equal(res.status,201);const data=await res.json();
  assert.equal(data.petition.reference_code,petition.reference_code);
  assert.equal(saved,true);assert.equal(audited,true);
 });
});

test("public child cannot submit a formal Assembly petition",async()=>{
 const pool=poolFor("public_child");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const res=await fetch(base+"/auth/operations/petitions",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({title:"A petition",petitionText:"This is a sufficiently long petition statement.",signedConfirmation:true})});
  assert.equal(res.status,403);
 });
});
