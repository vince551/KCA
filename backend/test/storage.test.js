import test from "node:test";
import assert from "node:assert/strict";
import { presignObject, configureBucketCors } from "../src/storage.js";

test("private object storage presigns bounded PUT and GET requests",()=>{
 const previous={...process.env};
 process.env.AWS_ACCESS_KEY_ID="test-access-key";
 process.env.AWS_SECRET_ACCESS_KEY="test-secret-key";
 process.env.AWS_ENDPOINT_URL_S3="https://storage.example.test";
 process.env.AWS_REGION="eu-central-1";
 process.env.AWS_S3_BUCKET="mcceas-official-records";
 try {
  const upload=presignObject({method:"PUT",objectKey:"official/user/file one.pdf",contentType:"application/pdf",expiresIn:600});
  const url=new URL(upload.url);
  assert.equal(upload.method,"PUT");
  assert.equal(upload.headers["content-type"],"application/pdf");
  assert.match(url.pathname,/mcceas-official-records\/official\/user\/file%20one\.pdf$/);
  assert.equal(url.searchParams.get("X-Amz-Expires"),"600");
  assert.equal(url.searchParams.get("X-Amz-SignedHeaders"),"content-type;host");
  assert.match(url.searchParams.get("X-Amz-Signature"),/^[a-f0-9]{64}$/);
  const download=presignObject({method:"GET",objectKey:"official/user/file.pdf",expiresIn:300});
  assert.equal(download.method,"GET");
  assert.equal(new URL(download.url).searchParams.get("X-Amz-Expires"),"300");
 } finally {
  for(const key of ["AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_ENDPOINT_URL_S3","AWS_REGION","AWS_S3_BUCKET"]) {
   if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];
  }
 }
});

test("private object storage refuses to sign without configured credentials",()=>{
 const keys=["AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_ENDPOINT_URL_S3","AWS_REGION","AWS_S3_BUCKET"];
 const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
 try {
  for(const key of keys)delete process.env[key];
  assert.throws(()=>presignObject({objectKey:"official/test.pdf"}),/storage_not_configured/);
 } finally {
  for(const key of keys){if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}
 }
});


test("private storage CORS is restricted to explicit approved origins",async()=>{
 const keys=["AWS_ACCESS_KEY_ID","AWS_SECRET_ACCESS_KEY","AWS_ENDPOINT_URL_S3","AWS_REGION","AWS_S3_BUCKET"];
 const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
 const oldFetch=global.fetch;let captured=null;
 for(const [key,value] of Object.entries({AWS_ACCESS_KEY_ID:"test-access",AWS_SECRET_ACCESS_KEY:"test-secret",AWS_ENDPOINT_URL_S3:"https://storage.example.test",AWS_REGION:"eu-central-1",AWS_S3_BUCKET:"mcceas-official-records"}))process.env[key]=value;
 global.fetch=async(url,options)=>{captured={url:String(url),options};return {ok:true};};
 try{
  assert.equal(await configureBucketCors(["https://ncceas-naipar.vercel.app","http://localhost:5173"]),true);
  assert.equal(captured.options.method,"PUT");
  assert.ok(captured.options.headers["content-md5"]);
  assert.match(captured.url,/mcceas-official-records\?cors=$/);
  assert.match(captured.options.headers.authorization,/Signature=[a-f0-9]{64}/);
  assert.match(captured.options.body,/https:\/\/ncceas-naipar\.vercel\.app/);
  assert.match(captured.options.body,/http:\/\/localhost:5173/);
  assert.doesNotMatch(captured.options.body,/<AllowedOrigin>\*<\/AllowedOrigin>/);
 }finally{
  global.fetch=oldFetch;
  for(const key of keys){if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}
 }
});
