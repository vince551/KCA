import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createApp } from "../src/server.js";

const userId="4f1e2d4c-5b6a-4789-8abc-1234567890ab";
const sittingId="11111111-1111-4111-8111-111111111111";
const token="broadcast-session-token",csrf="broadcast-csrf-token";
const cookie=`sauti_yetu_session=${token}`;
const csrfHash=createHash("sha256").update(csrf).digest();
const secret="a-test-fingerprint-secret-that-is-long-enough";

function poolFor(role,direct=async()=>({rows:[]})){
 return {async query(sql,params=[]){
  if(sql.includes("FROM auth_sessions s"))return {rows:[{session_id:"s1",user_id:userId,csrf_token_hash:csrfHash,expires_at:new Date(Date.now()+60000),role,status:"active",full_name:"Test user"}]};
  if(sql.includes("UPDATE auth_sessions SET last_seen_at"))return {rows:[]};
  return direct(sql,params);
 },async connect(){return {query:direct,release(){}};}};
}
async function serve(app,run){const server=createServer(app);await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));try{await run("http://127.0.0.1:"+server.address().port);}finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}}

test("public live Assembly feed exposes only a published safe live video embed",async()=>{
 const pool={async query(sql){
  if(sql.includes("FROM sittings"))return {rows:[{id:sittingId,title:"Test sitting",status:"in_progress"}]};
  if(sql.includes("SELECT live_url,backup_live_url"))return {rows:[{live_url:"https://youtu.be/AbCdEf12345",backup_live_url:null,active_live_source:"primary",live_published:true,recording_published:false}]};
  if(sql.includes("FROM agenda_items"))return {rows:[]};
  if(sql.includes("FROM debate_requests"))return {rows:[]};
  if(sql.includes("FROM motions m JOIN votes"))return {rows:[]};
  if(sql.includes("FROM assembly_proceedings"))return {rows:[]};
  if(sql.includes("FROM sitting_minutes"))return {rows:[]};
  if(sql.includes("FROM sitting_attendance"))return {rows:[{count:0}]};
  throw Error("Unexpected query "+sql);
 }};
 await serve(createApp({pool}),async base=>{
  const response=await fetch(base+"/public/live-assembly");assert.equal(response.status,200);
  const data=await response.json();assert.deepEqual(data.broadcast,{type:"live",embedUrl:"https://www.youtube-nocookie.com/embed/AbCdEf12345"});
  assert.equal(JSON.stringify(data).includes("delegate"),false);
 });
});

test("public archive removes an untrusted recording URL rather than publishing it",async()=>{
 const pool={async query(sql){
  if(sql.includes("FROM sittings s"))return {rows:[{id:sittingId,title:"Concluded sitting",published_recording_url:"https://evil.example/watch?v=secret"}]};
  throw Error("Unexpected query "+sql);
 }};
 await serve(createApp({pool}),async base=>{
  const response=await fetch(base+"/public/assembly-archive");assert.equal(response.status,200);
  const data=await response.json();assert.equal(data.sittings[0].published_recording_url,null);
 });
});

test("Clerk can save a supported video source and the setting is audited",async()=>{
 let savedParams,audited=false;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql.includes("SELECT id,status FROM sittings"))return {rowCount:1,rows:[{id:sittingId,status:"in_progress"}]};
  if(sql.includes("SELECT checks FROM assembly_broadcast_readiness"))return {rows:[{checks:{"0":true,"1":true,"2":true,"3":true,"4":true,"5":true,"6":true}}]};
   if(sql.includes("SELECT rehearsal_outcome FROM assembly_broadcast_readiness"))return {rows:[{rehearsal_outcome:"passed"}]};
  if(sql.includes("SELECT count(*)::int AS count,count(acknowledged_at)::int AS acknowledged FROM assembly_broadcast_duty_roster"))return {rows:[{count:3,acknowledged:3}]};
  if(sql.includes("INSERT INTO assembly_broadcast_sources")){savedParams=params;return {rows:[{sitting_id:sittingId,live_url:params[1],backup_live_url:params[2],active_live_source:"primary",recording_url:null,live_published:true,recording_published:false}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  if(sql.includes("SELECT live_url,backup_live_url,active_live_source,recording_url,live_published,recording_published"))return {rows:[]};
  if(sql.includes("INSERT INTO assembly_broadcast_events"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast",{method:"PUT",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({liveUrl:"https://www.youtube.com/watch?v=AbCdEf12345",livePublished:true})});
  assert.equal(response.status,200);const data=await response.json();assert.equal(data.broadcast.livePublished,true);
  assert.equal(savedParams[1],"https://www.youtube.com/watch?v=AbCdEf12345");assert.equal(savedParams[2],null);assert.equal(audited,true);
 });
});

test("Clerk broadcast controls reject non-allowlisted video hosts",async()=>{
 let sittingQueried=false;
 const pool=poolFor("clerk",async(sql)=>{if(sql.includes("SELECT id,status FROM sittings"))sittingQueried=true;return {rows:[]};});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast",{method:"PUT",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({liveUrl:"https://evil.example/video",livePublished:true})});
  assert.equal(response.status,400);assert.deepEqual(await response.json(),{error:"unsupported_video_url"});assert.equal(sittingQueried,false);
 });
});

test("coordinator cannot manage Assembly broadcast sources",async()=>{
 const pool=poolFor("coordinator");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast",{headers:{cookie}});
  assert.equal(response.status,403);assert.deepEqual(await response.json(),{error:"permission_denied"});
 });
});


test("broadcast diagnostics return safe configuration state and recent operator history",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("FROM sittings s LEFT JOIN assembly_broadcast_sources"))return {rowCount:1,rows:[{
   sitting_id:sittingId,title:"Test sitting",status:"in_progress",
   live_url:"https://youtu.be/AbCdEf12345",recording_url:null,
   live_published:true,recording_published:false,updated_at:new Date(),
   history:[{id:"event-1",event_type:"live_published",details:{},created_at:new Date(),actor_name:"Test Clerk"}]
  }]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast",{headers:{cookie}});
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.broadcast.diagnostics.liveSource,"valid");
  assert.equal(data.broadcast.diagnostics.livePublication,"published");
  assert.equal(data.broadcast.history[0].event_type,"live_published");
 });
});

test("live broadcast cannot be published after a sitting has concluded",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id,status FROM sittings"))return {rowCount:1,rows:[{id:sittingId,status:"concluded"}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast",{
   method:"PUT",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},
   body:JSON.stringify({liveUrl:"https://youtu.be/AbCdEf12345",livePublished:true})
  });
  assert.equal(response.status,409);
  assert.deepEqual(await response.json(),{error:"live_stream_requires_active_sitting_and_source"});
 });
});

test("Clerk can load the per-sitting broadcast readiness checklist",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id,title,status FROM sittings"))return {rowCount:1,rows:[{id:sittingId,title:"Test sitting",status:"scheduled"}]};
  if(sql.includes("FROM assembly_broadcast_readiness"))return {rows:[{checks:{"0":true,"1":true},updated_at:new Date()}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-readiness",{headers:{cookie}});
  assert.equal(response.status,200);const data=await response.json();
  assert.equal(data.readiness.items.length,8);assert.equal(data.readiness.items[0].checked,true);assert.equal(data.readiness.complete,false);
 });
});

test("Clerk can save readiness checks and invalid checklist keys are rejected",async()=>{
 let saved=false,audited=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id FROM sittings"))return {rowCount:1,rows:[{id:sittingId}]};
  if(sql.includes("INSERT INTO assembly_broadcast_readiness")){saved=true;return {rows:[{checks:{"0":true,"1":true,"2":true,"3":true,"4":true,"5":true,"6":true,"7":true},updated_at:new Date()}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const headers={cookie,"x-csrf-token":csrf,"content-type":"application/json"};
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-readiness",{method:"PUT",headers,body:JSON.stringify({checks:{"0":true,"1":true,"2":true,"3":true,"4":true,"5":true,"6":true,"7":true}})});
  assert.equal(response.status,200);const data=await response.json();assert.equal(data.readiness.complete,true);assert.equal(saved,true);assert.equal(audited,true);
  const invalid=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-readiness",{method:"PUT",headers,body:JSON.stringify({checks:{"99":true}})});
  assert.equal(invalid.status,400);
 });
});

test("live publication is blocked until all seven operational readiness checks are complete",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id,status FROM sittings"))return {rowCount:1,rows:[{id:sittingId,status:"in_progress"}]};
  if(sql.includes("SELECT checks FROM assembly_broadcast_readiness"))return {rows:[{checks:{"0":true,"1":true}}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast",{method:"PUT",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({liveUrl:"https://youtu.be/AbCdEf12345",livePublished:true})});
  assert.equal(response.status,409);const data=await response.json();
  assert.equal(data.error,"broadcast_readiness_incomplete");assert.deepEqual(data.missingChecks,["2","3","4","5","6"]);
 });
});

test("recording publication requires the recording review check",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id,status FROM sittings"))return {rowCount:1,rows:[{id:sittingId,status:"concluded"}]};
  if(sql.includes("SELECT checks FROM assembly_broadcast_readiness"))return {rows:[{checks:{"0":true,"1":true,"2":true,"3":true,"4":true,"5":true,"6":true}}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast",{method:"PUT",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({recordingUrl:"https://youtu.be/AbCdEf12345",recordingPublished:true})});
  assert.equal(response.status,409);assert.deepEqual(await response.json(),{error:"recording_verification_required"});
 });
});

test("Clerk can record an audited broadcast rehearsal",async()=>{
 let audited=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id FROM sittings"))return {rowCount:1,rows:[{id:sittingId}]};
  if(sql.includes("INSERT INTO assembly_broadcast_readiness"))return {rows:[{rehearsal_outcome:"passed",rehearsal_notes:"Camera, audio and stream playback verified.",rehearsed_at:new Date()}]};
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-rehearsal",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({outcome:"passed",notes:"Camera, audio and stream playback verified."})});
  assert.equal(response.status,200);const data=await response.json();assert.equal(data.rehearsal.outcome,"passed");assert.equal(audited,true);
 });
});

test("live publication is blocked unless rehearsal has passed",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id,status FROM sittings"))return {rowCount:1,rows:[{id:sittingId,status:"in_progress"}]};
  if(sql.includes("SELECT checks FROM assembly_broadcast_readiness"))return {rows:[{checks:{"0":true,"1":true,"2":true,"3":true,"4":true,"5":true,"6":true}}]};
  if(sql.includes("SELECT rehearsal_outcome FROM assembly_broadcast_readiness"))return {rows:[{rehearsal_outcome:"needs_follow_up"}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast",{method:"PUT",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({liveUrl:"https://youtu.be/AbCdEf12345",livePublished:true})});
  assert.equal(response.status,409);assert.deepEqual(await response.json(),{error:"broadcast_rehearsal_not_passed"});
 });
});


test("Clerk can list private broadcast incidents for a sitting",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id FROM sittings"))return {rowCount:1,rows:[{id:sittingId}]};
  if(sql.includes("FROM assembly_broadcast_incidents i"))return {rows:[{id:"22222222-2222-4222-8222-222222222222",severity:"high",category:"Audio",summary:"Microphone feed dropped",details:"The chamber microphone feed was interrupted.",status:"open"}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-incidents",{headers:{cookie}});
  assert.equal(response.status,200);const data=await response.json();assert.equal(data.incidents.length,1);assert.equal(data.incidents[0].severity,"high");
 });
});

test("Clerk can record an audited broadcast incident and invalid details are rejected",async()=>{
 let audited=false,created=false;
 const incident={id:"22222222-2222-4222-8222-222222222222",severity:"medium",category:"Network",summary:"Connection became unstable",details:"The uplink dropped during the opening statement.",status:"open",opened_at:new Date()};
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id,title FROM sittings"))return {rowCount:1,rows:[{id:sittingId,title:"Test sitting"}]};
  if(sql.includes("INSERT INTO assembly_broadcast_incidents")){created=true;return {rows:[incident]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const headers={cookie,"x-csrf-token":csrf,"content-type":"application/json"};
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-incidents",{method:"POST",headers,body:JSON.stringify({severity:"medium",category:"Network",summary:"Connection became unstable",details:"The uplink dropped during the opening statement."})});
  assert.equal(response.status,201);assert.equal((await response.json()).incident.status,"open");assert.equal(created,true);assert.equal(audited,true);
  const invalid=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-incidents",{method:"POST",headers,body:JSON.stringify({severity:"urgent",category:"x",summary:"bad",details:"short"})});
  assert.equal(invalid.status,400);
 });
});

test("Clerk can resolve an open broadcast incident with an audited corrective action",async()=>{
 let audited=false,updated=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("UPDATE assembly_broadcast_incidents")){updated=true;return {rowCount:1,rows:[{id:"22222222-2222-4222-8222-222222222222",status:"resolved",corrective_action:"Switched to the backup uplink and verified stable audio.",resolved_at:new Date()}]};}
  if(sql.includes("INSERT INTO assembly_broadcast_incident_updates"))return {rows:[]};
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-incidents/22222222-2222-4222-8222-222222222222/resolve",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({correctiveAction:"Switched to the backup uplink and verified stable audio."})});
  assert.equal(response.status,200);assert.equal((await response.json()).incident.status,"resolved");assert.equal(updated,true);assert.equal(audited,true);
 });
});

test("Coordinator cannot access the private broadcast incident register",async()=>{
 const pool=poolFor("coordinator",async()=>{throw Error("Coordinator should not reach incident queries");});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-incidents",{headers:{cookie}});
  assert.equal(response.status,403);assert.deepEqual(await response.json(),{error:"permission_denied"});
 });
});


test("critical broadcast incidents notify active Clerk and Secretariat operators",async()=>{
 let notificationParams=null;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql.includes("SELECT id,title FROM sittings"))return {rowCount:1,rows:[{id:sittingId,title:"Test sitting"}]};
  if(sql.includes("INSERT INTO assembly_broadcast_incidents"))return {rows:[{id:"22222222-2222-4222-8222-222222222222",severity:"critical",category:"Stream",summary:"Public feed is down",details:"The public stream has stopped unexpectedly.",status:"open",escalated_at:new Date()}]};
  if(sql.includes("INSERT INTO user_notifications")){notificationParams=params;return {rowCount:2,rows:[]};}
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-incidents",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({severity:"critical",category:"Stream",summary:"Public feed is down",details:"The public stream has stopped unexpectedly."})});
  assert.equal(response.status,201);const data=await response.json();assert.ok(data.incident.escalated_at);
  assert.equal(notificationParams[0],"CRITICAL broadcast incident · Test sitting");
  assert.deepEqual(notificationParams[2],["clerk","secretariat"]);
 });
});

test("operator can acknowledge a critical broadcast incident and record the acknowledgement",async()=>{
 let updated=false,history=false,audited=false;
 const pool=poolFor("secretariat",async(sql)=>{
  if(sql.includes("UPDATE assembly_broadcast_incidents")){updated=true;return {rowCount:1,rows:[{id:"22222222-2222-4222-8222-222222222222",acknowledged_at:new Date()}]};}
  if(sql.includes("INSERT INTO assembly_broadcast_incident_updates")){history=true;return {rows:[]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-incidents/22222222-2222-4222-8222-222222222222/acknowledge",{method:"PATCH",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({note:"I have taken ownership and contacted the technical operator."})});
  assert.equal(response.status,200);assert.ok((await response.json()).acknowledgement.at);assert.equal(updated,true);assert.equal(history,true);assert.equal(audited,true);
 });
});

test("operator can append a follow-up note to an open broadcast incident",async()=>{
 let history=false,audited=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id FROM assembly_broadcast_incidents"))return {rowCount:1,rows:[{id:"22222222-2222-4222-8222-222222222222"}]};
  if(sql.includes("INSERT INTO assembly_broadcast_incident_updates")){history=true;return {rows:[{id:"33333333-3333-4333-8333-333333333333",update_type:"follow_up",note:"Backup encoder has been connected and is being tested.",created_at:new Date()}]};}
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-incidents/22222222-2222-4222-8222-222222222222/updates",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({note:"Backup encoder has been connected and is being tested."})});
  assert.equal(response.status,201);assert.equal((await response.json()).update.update_type,"follow_up");assert.equal(history,true);assert.equal(audited,true);
 });
});


test("broadcast roster is private to authorised broadcast operators",async()=>{
 const pool=poolFor("coordinator");
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-roster",{headers:{cookie}});
  assert.equal(response.status,403);assert.deepEqual(await response.json(),{error:"permission_denied"});
 });
});

test("Clerk can load active broadcast operators and the sitting duty roster",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id,title,status FROM sittings"))return {rowCount:1,rows:[{id:sittingId,title:"Test sitting",status:"scheduled"}]};
  if(sql.includes("SELECT id,full_name,role FROM users"))return {rows:[{id:userId,full_name:"Test Clerk",role:"clerk"}]};
  if(sql.includes("FROM assembly_broadcast_duty_roster"))return {rows:[{duty_role:"clerk",user_id:userId,full_name:"Test Clerk",role:"clerk"}]};
  if(sql.includes("FROM assembly_broadcast_duty_handovers"))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-roster",{headers:{cookie}});
  assert.equal(response.status,200);const data=await response.json();
  assert.equal(data.roster.operators.length,1);assert.equal(data.roster.assignments[0].duty_role,"clerk");assert.equal(data.roster.complete,false);
 });
});

test("Clerk can save a complete unique broadcast duty roster",async()=>{
 const ids=["4f1e2d4c-5b6a-4789-8abc-1234567890ab","5f1e2d4c-5b6a-4789-8abc-1234567890ab","6f1e2d4c-5b6a-4789-8abc-1234567890ab"];
 let committed=false,audited=false;
 const direct=async(sql,params=[])=>{
  if(sql.includes("SELECT id FROM sittings"))return {rowCount:1,rows:[{id:sittingId}]};
  if(sql.includes("SELECT id,role FROM users"))return {rowCount:3,rows:ids.map((id,index)=>({id,role:index===0?"clerk":"secretariat"}))};
  if(sql.includes("DELETE FROM assembly_broadcast_duty_roster"))return {rows:[]};
  if(sql.includes("INSERT INTO assembly_broadcast_duty_roster"))return {rows:[]};
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  if(sql==="COMMIT"){committed=true;return {rows:[]};}
  if(sql.includes("FROM assembly_broadcast_duty_roster"))return {rows:ids.map((id,index)=>({duty_role:["clerk","technical_operator","backup_operator"][index],user_id:id,full_name:"Operator "+index,role:index===0?"clerk":"secretariat"}))};
  if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
  throw Error("Unexpected query "+sql);
 };
 const pool=poolFor("clerk",direct);pool.connect=async()=>({query:direct,release(){}});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-roster",{method:"PUT",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({assignments:[{dutyRole:"clerk",userId:ids[0]},{dutyRole:"technical_operator",userId:ids[1]},{dutyRole:"backup_operator",userId:ids[2]}]})});
  assert.equal(response.status,200);const data=await response.json();assert.equal(data.roster.complete,true);assert.equal(data.roster.assignments.length,3);assert.equal(committed,true);assert.equal(audited,true);
 });
});

test("broadcast duty roster rejects duplicate operators and a non-Clerk clerk assignment",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id FROM sittings"))return {rowCount:1,rows:[{id:sittingId}]};
  if(sql.includes("SELECT id,role FROM users"))return {rowCount:3,rows:[{id:userId,role:"secretariat"}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const headers={cookie,"x-csrf-token":csrf,"content-type":"application/json"};
  const duplicate=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-roster",{method:"PUT",headers,body:JSON.stringify({assignments:[{dutyRole:"clerk",userId},{dutyRole:"technical_operator",userId},{dutyRole:"backup_operator",userId}]})});
  assert.equal(duplicate.status,400);assert.deepEqual(await duplicate.json(),{error:"invalid_broadcast_roster"});
 });
});


test("live publication is blocked until all three broadcast duty positions are assigned",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id,status FROM sittings"))return {rowCount:1,rows:[{id:sittingId,status:"in_progress"}]};
  if(sql.includes("SELECT checks FROM assembly_broadcast_readiness"))return {rows:[{checks:{"0":true,"1":true,"2":true,"3":true,"4":true,"5":true,"6":true}}]};
  if(sql.includes("SELECT rehearsal_outcome FROM assembly_broadcast_readiness"))return {rows:[{rehearsal_outcome:"passed"}]};
  if(sql.includes("SELECT count(*)::int AS count,count(acknowledged_at)::int AS acknowledged FROM assembly_broadcast_duty_roster"))return {rows:[{count:2,acknowledged:2}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast",{method:"PUT",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({liveUrl:"https://youtu.be/AbCdEf12345",livePublished:true})});
  assert.equal(response.status,409);assert.deepEqual(await response.json(),{error:"broadcast_roster_incomplete"});
 });
});


test("assigned broadcast operator can acknowledge their own duty",async()=>{
 let audited=false;
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("UPDATE assembly_broadcast_duty_roster SET acknowledged_at"))return {rowCount:1,rows:[{duty_role:"clerk",user_id:userId,acknowledged_at:"2026-12-15T10:00:00Z",acknowledgement_note:"Ready"}]};
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-roster/clerk/acknowledge",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({note:"Ready"})});
  assert.equal(response.status,200);assert.equal((await response.json()).acknowledgement.duty_role,"clerk");assert.equal(audited,true);
 });
});

test("operator can hand over an assigned duty and replacement must re-acknowledge",async()=>{
 const replacementId="5f1e2d4c-5b6a-4789-8abc-1234567890ab";
 let committed=false,history=false,reset=false;
 const direct=async(sql)=>{
  if(sql.includes("SELECT user_id FROM assembly_broadcast_duty_roster"))return {rowCount:1,rows:[{user_id:userId}]};
  if(sql.includes("SELECT id,role FROM users"))return {rowCount:1,rows:[{id:replacementId,role:"secretariat"}]};
  if(sql.includes("UPDATE assembly_broadcast_duty_roster SET user_id")){reset=true;return {rowCount:1,rows:[{duty_role:"technical_operator"}]};}
  if(sql.includes("INSERT INTO assembly_broadcast_duty_handovers")){history=true;return {rows:[]};}
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  if(sql==="COMMIT"){committed=true;return {rows:[]};}
  if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
  throw Error("Unexpected query "+sql);
 };
 const pool=poolFor("clerk",direct);pool.connect=async()=>({query:direct,release(){}});
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-roster/technical_operator/handover",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({replacementUserId:replacementId,note:"Taking over the audio desk."})});
  assert.equal(response.status,200);assert.equal((await response.json()).acknowledgementRequired,true);assert.equal(committed,true);assert.equal(history,true);assert.equal(reset,true);
 });
});

test("only the assigned operator may acknowledge or hand over a duty",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("UPDATE assembly_broadcast_duty_roster SET acknowledged_at"))return {rowCount:0,rows:[]};
  if(sql.includes("SELECT user_id FROM assembly_broadcast_duty_roster"))return {rowCount:1,rows:[{user_id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab"}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const headers={cookie,"x-csrf-token":csrf,"content-type":"application/json"};
  const ack=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-roster/clerk/acknowledge",{method:"POST",headers,body:JSON.stringify({})});
  assert.equal(ack.status,403);assert.deepEqual(await ack.json(),{error:"only_assigned_operator_can_acknowledge"});
  const handover=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast-roster/clerk/handover",{method:"POST",headers,body:JSON.stringify({replacementUserId:"5f1e2d4c-5b6a-4789-8abc-1234567890ab",note:"Change of shift requested."})});
  assert.equal(handover.status,403);assert.deepEqual(await handover.json(),{error:"only_assigned_operator_can_handover"});
 });
});

test("public live Assembly feed serves the approved backup source after failover",async()=>{
 const pool={async query(sql){
  if(sql.includes("FROM sittings"))return {rows:[{id:sittingId,title:"Test sitting",status:"in_progress"}]};
  if(sql.includes("SELECT live_url,backup_live_url"))return {rows:[{live_url:"https://youtu.be/AbCdEf12345",backup_live_url:"https://vimeo.com/123456789",active_live_source:"backup",live_published:true,recording_published:false}]};
  if(sql.includes("FROM agenda_items")||sql.includes("FROM debate_requests")||sql.includes("FROM motions m JOIN votes")||sql.includes("FROM assembly_proceedings")||sql.includes("FROM sitting_minutes"))return {rows:[]};
  if(sql.includes("FROM sitting_attendance"))return {rows:[{count:0}]};
  throw Error("Unexpected query "+sql);
 }};
 await serve(createApp({pool}),async base=>{
  const response=await fetch(base+"/public/live-assembly");assert.equal(response.status,200);
  const data=await response.json();assert.deepEqual(data.broadcast,{type:"live",embedUrl:"https://player.vimeo.com/video/123456789"});
 });
});

test("Clerk can activate the backup stream and open an audited continuity incident",async()=>{
 const calls=[];
 const pool=poolFor("clerk",async(sql,params)=>{
  calls.push({sql,params});
  if(sql.includes("SELECT s.status,s.title AS sitting_title,b.live_url"))return {rowCount:1,rows:[{status:"in_progress",sitting_title:"Test sitting",live_url:"https://youtu.be/AbCdEf12345",backup_live_url:"https://vimeo.com/123456789",active_live_source:"primary",live_published:true}]};
  if(sql.includes("INSERT INTO assembly_broadcast_incidents")||sql.includes("INSERT INTO user_notifications"))return {rows:[{id:"incident-1"}]};
  if(sql.includes("INSERT INTO audit_logs")||sql.includes("INSERT INTO assembly_broadcast_events")||sql.includes("UPDATE assembly_broadcast_sources SET active_live_source"))return {rows:[]};
  if(["BEGIN","COMMIT","ROLLBACK"].includes(sql))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast/failover",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({action:"activate_backup",reason:"Primary encoder lost connection; backup encoder is verified and streaming."})});
  assert.equal(response.status,200);const data=await response.json();
  assert.equal(data.failover.activeLiveSource,"backup");
  assert.equal(data.failover.embedUrl,"https://player.vimeo.com/video/123456789");
  assert.equal(calls.some(x=>x.sql.includes("INSERT INTO assembly_broadcast_incidents")),true);
  assert.equal(calls.some(x=>x.sql.includes("INSERT INTO user_notifications")),true);
  assert.equal(calls.some(x=>x.sql.includes("INSERT INTO audit_logs")),true);
 });
});

test("Clerk cannot activate a backup stream that has not been configured",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT s.status,s.title AS sitting_title,b.live_url"))return {rowCount:1,rows:[{status:"in_progress",sitting_title:"Test sitting",live_url:"https://youtu.be/AbCdEf12345",backup_live_url:null,active_live_source:"primary",live_published:true}]};
  if(["BEGIN","ROLLBACK"].includes(sql))return {rows:[]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/broadcast/failover",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({action:"activate_backup",reason:"Primary encoder is down and backup should be activated."})});
  assert.equal(response.status,409);assert.deepEqual(await response.json(),{error:"backup_live_source_unavailable"});
 });
});
