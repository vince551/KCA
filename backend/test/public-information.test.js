import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp } from "../src/server.js";

async function serve(app,run){
 const server=createServer(app);
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 try{await run("http://127.0.0.1:"+server.address().port);}
 finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
}

test("public information endpoint exposes only published sitting and document fields without sign-in",async()=>{
 const pool={async query(sql){
  if(sql.includes("FROM sittings"))return {rows:[{id:"11111111-1111-4111-8111-111111111111",title:"Published sitting",status:"published"}]};
  if(sql.includes("FROM agenda_items ai"))return {rows:[{id:"33333333-3333-4333-8333-333333333333",sitting_id:"11111111-1111-4111-8111-111111111111",item_number:1,title:"Opening remarks"}]};
  if(sql.includes("FROM public_concern_summary"))return {rows:[{id:"44444444-4444-4444-8444-444444444444",theme:"education",title:"Improve school facilities",county:"Mombasa"}]};
  if(sql.includes("FROM official_documents")){assert.match(sql,/visibility='published'/);return {rows:[{id:"22222222-2222-4222-8222-222222222222",title:"Published minutes"}]};}
  if(sql.includes("FROM stakeholder_updates su")){assert.match(sql,/publication_status='published'/);return {rows:[{id:"55555555-5555-4555-8555-555555555555",public_summary:"The county confirmed a school water assessment.",status:"in_progress"}]};}
  if(sql.includes("FROM resolutions r")){assert.match(sql,/r.status='sent'/);assert.match(sql,/publication_status='published'/);return {rows:[{resolution_number:"MCC/RES/001",result:"passed",motion_title:"Improve school water access",sitting_title:"First sitting",assigned_actions:2,completed_actions:1,overdue_actions:0,published_updates:1}]};}
  throw Error("Unexpected query "+sql);
 }};
 await serve(createApp({pool}),async base=>{
  const response=await fetch(base+"/public/information");
  assert.equal(response.status,200);
  const data=await response.json();
  assert.equal(data.sittings.length,1);assert.equal(data.agenda.length,1);assert.equal(data.voices.length,1);assert.equal(data.documents.length,1);assert.equal(data.stakeholderUpdates.length,1);assert.equal(data.resolutions.length,1);
  assert.equal(data.documents[0].title,"Published minutes");assert.equal(data.stakeholderUpdates[0].public_summary,"The county confirmed a school water assessment.");
  assert.equal(data.resolutions[0].resolution_number,"MCC/RES/001");assert.equal(data.resolutions[0].completed_actions,1);assert.equal(data.resolutions[0].overdue_actions,0);
 });
});

test("public document download refuses private or pending files",async()=>{
 const pool={async query(sql,params){
  assert.match(sql,/status='available' AND visibility='published'/);
  assert.equal(params[0],"22222222-2222-4222-8222-222222222222");
  return {rowCount:0,rows:[]};
 }};
 await serve(createApp({pool}),async base=>{
  const response=await fetch(base+"/public/documents/22222222-2222-4222-8222-222222222222/download");
  assert.equal(response.status,404);
 });
});

test("public document download returns a short-lived signed URL only for published files",async()=>{
 const keys=["AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_ENDPOINT_URL_S3","AWS_REGION","AWS_S3_BUCKET"];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 for(const [k,v] of Object.entries({AWS_ACCESS_KEY_ID:"test-access",AWS_SECRET_ACCESS_KEY:"test-secret",AWS_ENDPOINT_URL_S3:"https://storage.example.test",AWS_REGION:"eu-central-1",AWS_S3_BUCKET:"mcceas-official-records"}))process.env[k]=v;
 const pool={async query(){return {rowCount:1,rows:[{id:"22222222-2222-4222-8222-222222222222",object_key:"official/test/minutes.pdf",title:"Minutes",original_filename:"minutes.pdf"}]};}};
 try{
  await serve(createApp({pool}),async base=>{
   const response=await fetch(base+"/public/documents/22222222-2222-4222-8222-222222222222/download");
   assert.equal(response.status,200);const data=await response.json();assert.match(data.download.url,/X-Amz-Signature=/);assert.equal(data.document.fileName,"Minutes.pdf");
  });
 }finally{for(const k of keys){if(previous[k]===undefined)delete process.env[k];else process.env[k]=previous[k];}}
});
