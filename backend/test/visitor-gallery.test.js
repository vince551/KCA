import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {createApp} from "../src/server.js";

const userId="4f1e2d4c-5b6a-4789-8abc-1234567890ab";
const sittingId="5f1e2d4c-5b6a-4789-8abc-1234567890ab";
const visitorId="6f1e2d4c-5b6a-4789-8abc-1234567890ab";
const token="gallery-session-token",csrf="gallery-csrf-token";
const cookie=`sauti_yetu_session=${token}`;
const csrfHash=createHash("sha256").update(csrf).digest();
const secret="a-test-fingerprint-secret-that-is-long-enough";

function poolFor(role,direct=async()=>({rows:[]})){
 return {
  async query(sql,params=[]){
   if(sql.includes("FROM auth_sessions s"))return {rows:[{session_id:"s1",user_id:userId,csrf_token_hash:csrfHash,expires_at:new Date(Date.now()+60000),role,status:"active",full_name:"Gallery test user"}]};
   if(sql.includes("UPDATE auth_sessions SET last_seen_at"))return {rows:[]};
   return direct(sql,params);
  },
  async connect(){return {query:async(sql,params=[])=>direct(sql,params),release(){}};}
 };
}
async function serve(app,fn){const server=createServer(app);await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));try{await fn("http://127.0.0.1:"+server.address().port);}finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}}

test("authorised Clerk can register a visitor and receive a unique digital pass code",async()=>{
 let inserted=false,audited=false;
 const pool=poolFor("clerk",async(sql,params)=>{
  if(sql.includes("SELECT id,status FROM sittings"))return {rowCount:1,rows:[{id:sittingId,status:"published"}]};
  if(sql.includes("INSERT INTO assembly_gallery_visitors")){
   inserted=true;assert.equal(params[0],sittingId);assert.equal(params[1],"Amina Otieno");assert.equal(params[5],userId);
   return {rows:[{id:visitorId,visitor_name:params[1],pass_code:params[4],status:"pending"}]};
  }
  if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
  throw Error("Unexpected visitor query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/visitors",{method:"POST",headers:{cookie,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({visitorName:"Amina Otieno",organisation:"Community Youth Forum",visitPurpose:"Observe the Assembly sitting."})});
  assert.equal(response.status,201);
  const body=await response.json();
  assert.equal(body.visitor.status,"pending");assert.ok(body.visitor.pass_code);
  assert.equal(inserted,true);assert.equal(audited,true);
 });
});

test("secretariat can read the visitor register but child participants cannot",async()=>{
 const secretariatPool=poolFor("secretariat",async sql=>{
  if(sql.includes("FROM assembly_gallery_visitors"))return {rows:[{id:visitorId,visitor_name:"Amina Otieno",status:"pending"}]};
  throw Error("Unexpected query "+sql);
 });
 await serve(createApp({pool:secretariatPool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/visitors",{headers:{cookie}});
  assert.equal(response.status,200);assert.equal((await response.json()).visitors.length,1);
 });
 const childPool=poolFor("public_child");
 await serve(createApp({pool:childPool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/visitors",{headers:{cookie}});
  assert.equal(response.status,403);
 });
});

test("live gallery status exposes occupied seat numbers without visitor identities",async()=>{
 let sqlSeen="";
 const pool=poolFor("speaker",async sql=>{
  sqlSeen=sql;
  return {rows:[{seat_number:2},{seat_number:7}]};
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/gallery-status",{headers:{cookie}});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{occupiedSeats:[2,7],capacity:16});
  assert.match(sqlSeen,/seat_number/);
  assert.doesNotMatch(sqlSeen,/visitor_name|organisation|visit_purpose|pass_code/);
 });
});

test("visitor check-in assigns the first available gallery seat and records the audit event",async()=>{
 const statements=[];
 const pool=poolFor("clerk",async(sql,params)=>{
  statements.push(sql);
  if(sql.includes("SELECT id FROM sittings"))return {rowCount:1,rows:[{id:sittingId}]};
  if(sql.includes("SELECT id,status FROM assembly_gallery_visitors"))return {rowCount:1,rows:[{id:visitorId,status:"approved"}]};
  if(sql.includes("SELECT seat_number FROM assembly_gallery_visitors"))return {rows:[{seat_number:1},{seat_number:2}]};
  if(sql.includes("UPDATE assembly_gallery_visitors SET status='checked_in'")){assert.equal(params[2],3);return {rows:[{id:visitorId,visitor_name:"Amina Otieno",seat_number:3,status:"checked_in"}]};}
  if(sql.includes("INSERT INTO audit_logs"))return {rows:[]};
  if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
  throw Error("Unexpected transaction query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/visitors/"+visitorId+"/check-in",{method:"POST",headers:{cookie,"x-csrf-token":csrf}});
  assert.equal(response.status,200);assert.equal((await response.json()).visitor.seat_number,3);
  assert.deepEqual(statements.filter(sql=>["BEGIN","COMMIT","ROLLBACK"].includes(sql)),["BEGIN","COMMIT"]);
 });
});

test("visitor check-in refuses admission when all sixteen gallery seats are occupied",async()=>{
 const pool=poolFor("clerk",async(sql)=>{
  if(sql.includes("SELECT id FROM sittings"))return {rowCount:1,rows:[{id:sittingId}]};
  if(sql.includes("SELECT id,status FROM assembly_gallery_visitors"))return {rowCount:1,rows:[{id:visitorId,status:"approved"}]};
  if(sql.includes("SELECT seat_number FROM assembly_gallery_visitors"))return {rows:Array.from({length:16},(_,i)=>({seat_number:i+1}))};
  if(sql==="BEGIN"||sql==="ROLLBACK")return {rows:[]};
  throw Error("Unexpected transaction query "+sql);
 });
 await serve(createApp({pool,fingerprintSecret:secret}),async base=>{
  const response=await fetch(base+"/auth/operations/sittings/"+sittingId+"/visitors/"+visitorId+"/check-in",{method:"POST",headers:{cookie,"x-csrf-token":csrf}});
  assert.equal(response.status,409);assert.deepEqual(await response.json(),{error:"visitor_gallery_full"});
 });
});
