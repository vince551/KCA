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
