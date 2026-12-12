import { createHash, createHmac } from "node:crypto";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}
function hmac(key, value, encoding) {
  return createHmac("sha256", key).update(value).digest(encoding);
}
function encode(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, char => "%" + char.charCodeAt(0).toString(16).toUpperCase());
}
function signingKey(secret, date, region) {
  const dateKey = hmac("AWS4" + secret, date);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, "s3");
  return hmac(serviceKey, "aws4_request");
}

export function presignObject({ method = "GET", objectKey, contentType, expiresIn = 600 }) {
  const accessKey = process.env.AWS_ACCESS_KEY_ID;
  const secretKey = process.env.AWS_SECRET_ACCESS_KEY;
  const endpoint = process.env.AWS_ENDPOINT_URL_S3;
  const region = process.env.AWS_REGION;
  const bucket = process.env.AWS_S3_BUCKET;
  if (!accessKey || !secretKey || !endpoint || !region || !bucket) {
    throw new Error("storage_not_configured");
  }
  if (!["GET","PUT","HEAD"].includes(method)) throw new Error("storage_method_not_allowed");
  const base = new URL(endpoint);
  const host = base.host;
  const prefix = base.pathname.replace(/\/$/,"");
  const canonicalUri = (prefix + "/" + [bucket,...objectKey.split("/")].map(encode).join("/")).replace(/\/+/g,"/");
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g,"");
  const date = amzDate.slice(0,8);
  const scope = date + "/" + region + "/s3/aws4_request";
  const signedHeaders = contentType ? "content-type;host" : "host";
  const headers = (contentType ? "content-type:" + contentType.trim() + "\n" : "") + "host:" + host + "\n";
  const query = {
    "X-Amz-Algorithm":"AWS4-HMAC-SHA256",
    "X-Amz-Credential":accessKey + "/" + scope,
    "X-Amz-Date":amzDate,
    "X-Amz-Expires":String(expiresIn),
    "X-Amz-SignedHeaders":signedHeaders
  };
  const canonicalQuery = Object.entries(query).map(([k,v])=>[encode(k),encode(v)]).sort((a,b)=>a[0].localeCompare(b[0])).map(([k,v])=>k+"="+v).join("&");
  const canonicalRequest = [method,canonicalUri,canonicalQuery,headers,signedHeaders,"UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256",amzDate,scope,sha256(canonicalRequest)].join("\n");
  const signature = hmac(signingKey(secretKey,date,region),stringToSign,"hex");
  return { url: base.origin + canonicalUri + "?" + canonicalQuery + "&X-Amz-Signature=" + signature, method, headers: contentType ? {"content-type":contentType} : {}, expiresAt:new Date(now.getTime()+expiresIn*1000).toISOString() };
}

function xmlEscape(value) {
  return value.replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[char]));
}

export async function configureBucketCors(origins = []) {
  const accessKey=process.env.AWS_ACCESS_KEY_ID;
  const secretKey=process.env.AWS_SECRET_ACCESS_KEY;
  const endpoint=process.env.AWS_ENDPOINT_URL_S3;
  const region=process.env.AWS_REGION;
  const bucket=process.env.AWS_S3_BUCKET;
  if (!accessKey||!secretKey||!endpoint||!region||!bucket) return false;
  const allowed=[...new Set(origins.map(value=>value.trim()).filter(Boolean).map(value=>{
    const url=new URL(value);
    if (!["http:","https:"].includes(url.protocol)||url.origin!==value.replace(/\/$/,"")) throw new Error("invalid_storage_cors_origin");
    return url.origin;
  }))];
  if (!allowed.length) throw new Error("storage_cors_origins_required");
  const base=new URL(endpoint);
  const host=base.host;
  const prefix=base.pathname.replace(/\/$/,"");
  const canonicalUri=(prefix+"/"+encode(bucket)).replace(/\/+/g,"/");
  const xml="<CORSConfiguration xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\"><CORSRule>"+allowed.map(origin=>"<AllowedOrigin>"+xmlEscape(origin)+"</AllowedOrigin>").join("")+"<AllowedMethod>PUT</AllowedMethod><AllowedMethod>GET</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>";
  const now=new Date();
  const amzDate=now.toISOString().replace(/[:-]|\.\d{3}/g,"");
  const date=amzDate.slice(0,8);
  const scope=date+"/"+region+"/s3/aws4_request";
  const payloadHash=sha256(xml);
  const contentMd5=createHash("md5").update(xml).digest("base64");
  const canonicalQuery="cors=";
  const signedHeaders="content-md5;host;x-amz-content-sha256;x-amz-date";
  const canonicalHeaders="content-md5:"+contentMd5+"\n"+"host:"+host+"\n"+"x-amz-content-sha256:"+payloadHash+"\n"+"x-amz-date:"+amzDate+"\n";
  const canonicalRequest=["PUT",canonicalUri,canonicalQuery,canonicalHeaders,signedHeaders,payloadHash].join("\n");
  const stringToSign=["AWS4-HMAC-SHA256",amzDate,scope,sha256(canonicalRequest)].join("\n");
  const signature=hmac(signingKey(secretKey,date,region),stringToSign,"hex");
  const authorization="AWS4-HMAC-SHA256 Credential="+accessKey+"/"+scope+", SignedHeaders="+signedHeaders+", Signature="+signature;
  const response=await fetch(base.origin+canonicalUri+"?cors=",{method:"PUT",headers:{"content-type":"application/xml","content-md5":contentMd5,"x-amz-date":amzDate,"x-amz-content-sha256":payloadHash,authorization},body:xml});
  if (!response.ok) throw new Error("storage_cors_configuration_failed");
  return true;
}
