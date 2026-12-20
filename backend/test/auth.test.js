import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import argon2 from "argon2";
import { createServer } from "node:http";
import { createApp } from "../src/server.js";


function transactionCapablePool(pool) {
  if (pool.connect) return pool;
  return {
    ...pool,
    async connect() {
      return {
        async query(sql, params = []) {
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql) || sql.includes("pg_advisory_xact_lock")) return { rows: [] };
          return pool.query(sql, params);
        },
        release() {}
      };
    }
  };
}

async function withServer(app, run) {
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("login creates an opaque session and logout requires the session CSRF token", async () => {
  const passwordHash = await argon2.hash("correct horse battery staple", { type: argon2.argon2id });
  let csrfHash;
  let revoked = false;
  const user = {
    id: "9d6c4b7d-13d9-4e1f-8b1c-1f6e53a7a9a0",
    full_name: "Test Coordinator",
    role: "coordinator",
    status: "active",
    email_normalized: "coordinator@example.org",
    password_hash: passwordHash,
    passphrase_hash: null
  };
  const pool = {
    async query(sql, params = []) {
      if (sql.includes("AS account_attempts")) {
        return { rows: [{ account_attempts: 0, network_attempts: 0 }] };
      }
      if (sql.includes("FROM users") && sql.includes("child_login_id_hash")) {
        return { rows: [user] };
      }
      if (sql.includes("INSERT INTO auth_attempts")) return { rows: [] };
      if (sql.includes("INSERT INTO auth_sessions")) {
        csrfHash = params[2];
        return { rows: [] };
      }
      if (sql.includes("UPDATE users SET last_login_at")) return { rows: [] };
      if (sql.includes("FROM auth_sessions s")) {
        return {
          rows: [{
            session_id: "session-1",
            user_id: user.id,
            csrf_token_hash: csrfHash,
            expires_at: new Date(Date.now() + 60_000),
            role: user.role,
            status: "active",
            full_name: user.full_name
          }]
        };
      }
      if (sql.includes("UPDATE auth_sessions SET csrf_token_hash")) { csrfHash = params[0]; return { rows: [] }; }
      if (sql.includes("UPDATE auth_sessions SET last_seen_at")) return { rows: [] };
      if (sql.includes("UPDATE auth_sessions SET revoked_at")) {
        revoked = true;
        return { rows: [] };
      }
      throw new Error("Unexpected query in authentication test.");
    }
  };

  await withServer(createApp({
    pool: transactionCapablePool(pool),
    production: true,
    fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough"
  }), async (baseUrl) => {
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        identifier: "Coordinator@Example.org",
        secret: "correct horse battery staple",
        accountType: "official"
      })
    });
    assert.equal(login.status, 200);
    const body = await login.json();
    assert.equal(body.user.role, "coordinator");
    assert.ok(body.user.permissions.includes("children:review"));
    assert.equal(body.user.permissions.includes("votes:cast"), false);
    assert.ok(body.csrfToken);
    const setCookie = login.headers.get("set-cookie");
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /SameSite=None/i);
    const cookie = setCookie.split(";")[0];

    const me = await fetch(`${baseUrl}/auth/me`, { headers: { cookie } });
    assert.equal(me.status, 200);
    const restored = await me.json();
    assert.deepEqual(restored.user, { id: user.id, name: user.full_name, role: "coordinator", permissions: body.user.permissions });
    assert.ok(restored.csrfToken);

    const blockedLogout = await fetch(`${baseUrl}/auth/logout`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: "{}"
    });
    assert.equal(blockedLogout.status, 403);
    assert.equal(revoked, false);

    const logout = await fetch(`${baseUrl}/auth/logout`, {
      method: "POST",
      headers: { cookie, "x-csrf-token": restored.csrfToken }
    });
    assert.equal(logout.status, 200);
    assert.equal(revoked, true);
  });
});

test("authentication stays unavailable until the fingerprint secret is configured", async () => {
  const pool = { query: async () => ({ rows: [] }) };
  await withServer(createApp({ pool: transactionCapablePool(pool), fingerprintSecret: "too-short" }), async (baseUrl) => {
    const response = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: "person@example.org", secret: "some-long-secret" })
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "authentication_not_configured" });
  });
});


test("authenticated child can read and update only permitted own-profile fields",async()=>{
 const userId="3b2a1908-7654-4321-8abc-1234567890ab",token="profile-session-token",csrf="profile-csrf-token";
 const sessionHash=createHash("sha256").update(token).digest(),csrfHash=createHash("sha256").update(csrf).digest();
 let updated=false,audited=false;
 const profile={id:userId,full_name:"Test Child",role:"public_child",email_normalized:null,age:14,gender:"",school:"Old School",county:"Mombasa",sub_county:"Nyali",ward:"Kongowea",organisation:null,created_at:new Date()};
 const pool={
  async query(sql,params=[]){
   if(sql.includes("FROM auth_sessions s"))return {rows:[{session_id:"session-1",user_id:userId,csrf_token_hash:csrfHash,expires_at:new Date(Date.now()+60000),role:"public_child",status:"active",full_name:"Test Child"}]};
   if(sql.includes("UPDATE auth_sessions SET last_seen_at"))return {rows:[]};
   if(sql.includes("FROM users WHERE id=$1 LIMIT 1"))return {rows:[profile]};
   if(sql.includes("UPDATE users SET")&&sql.includes("RETURNING id,full_name")){updated=true;profile.full_name=params[1];profile.school=params[2];profile.sub_county=params[3];profile.ward=params[4];return {rows:[profile]};}
   if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
   throw new Error("Unexpected profile query: "+sql);
  }
 };
 await withServer(createApp({pool,fingerprintSecret:"a-test-fingerprint-secret-that-is-long-enough"}),async base=>{
  const headers={cookie:"sauti_yetu_session="+token,"content-type":"application/json","x-csrf-token":csrf};
  const get=await fetch(base+"/auth/profile",{headers});assert.equal(get.status,200);
  const patch=await fetch(base+"/auth/profile",{method:"PATCH",headers,body:JSON.stringify({fullName:"Updated Child",school:"New School",subCounty:"Kisauni",ward:"Mtopanga"})});
  assert.equal(patch.status,200);assert.equal(updated,true);assert.equal(audited,true);
  const denied=await fetch(base+"/auth/profile",{method:"PATCH",headers,body:JSON.stringify({organisation:"Not allowed"})});
  assert.equal(denied.status,403);
 });
});

test("child can change passphrase only after verifying the current one",async()=>{
 const userId="3b2a1908-7654-4321-8abc-1234567890ab",token="credential-session-token",csrf="credential-csrf-token";
 const csrfHash=createHash("sha256").update(csrf).digest();
 const oldHash=await argon2.hash("old secure passphrase",{type:argon2.argon2id});
 let newHash=null,otherSessionsRevoked=false,audited=false;
 const pool={
  async query(sql){
   if(sql.includes("FROM auth_sessions s"))return {rows:[{session_id:"session-1",user_id:userId,csrf_token_hash:csrfHash,expires_at:new Date(Date.now()+60000),role:"public_child",status:"active",full_name:"Test Child"}]};
   if(sql.includes("UPDATE auth_sessions SET last_seen_at"))return {rows:[]};
   if(sql.includes("SELECT passphrase_hash AS credential_hash"))return {rows:[{credential_hash:oldHash}]};
   throw new Error("Unexpected credential query: "+sql);
  },
  async connect(){return {async query(sql,params=[]){
   if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
   if(sql.includes("UPDATE users SET passphrase_hash")){newHash=params[0];return {rows:[]};}
   if(sql.includes("UPDATE auth_sessions SET revoked_at")){otherSessionsRevoked=true;return {rows:[]};}
   if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
   throw new Error("Unexpected transaction query: "+sql);
  },release(){}};}
 };
 await withServer(createApp({pool,fingerprintSecret:"a-test-fingerprint-secret-that-is-long-enough"}),async base=>{
  const headers={cookie:"sauti_yetu_session="+token,"content-type":"application/json","x-csrf-token":csrf};
  const wrong=await fetch(base+"/auth/credentials/change",{method:"POST",headers,body:JSON.stringify({currentCredential:"wrong current credential",newCredential:"a brand new secure passphrase"})});
  assert.equal(wrong.status,400);assert.equal(newHash,null);
  const changed=await fetch(base+"/auth/credentials/change",{method:"POST",headers,body:JSON.stringify({currentCredential:"old secure passphrase",newCredential:"a brand new secure passphrase"})});
  assert.equal(changed.status,200);assert.equal(await argon2.verify(newHash,"a brand new secure passphrase"),true);
  assert.equal(otherSessionsRevoked,true);assert.equal(audited,true);
 });
});


test("one-time recovery token resets a child passphrase and revokes sessions",async()=>{
 const userId="4c2a1908-7654-4321-8abc-1234567890ab",token="one-time-recovery-token-that-is-long-enough";
 const tokenHash=createHash("sha256").update(token).digest();
 let credentialHash=null,tokenConsumed=false,sessionsRevoked=false,audited=false;
 const pool={
  async query(sql){
   if(sql.includes("AS account_attempts"))return {rows:[{account_attempts:0,network_attempts:0}]};
   throw new Error("Unexpected recovery query: "+sql);
  },
  async connect(){return {async query(sql,params=[]){
   if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
   if(sql.includes("FROM users u JOIN credential_recovery_tokens")){assert.deepEqual(params.slice(0,1),["child@example.org"]);assert.equal(Buffer.from(params[2]).toString("hex"),tokenHash.toString("hex"));return {rowCount:1,rows:[{id:userId,role:"public_child",status:"active",recovery_id:"recovery-1"}]};}
   if(sql.includes("UPDATE users SET passphrase_hash")){credentialHash=params[0];return {rows:[]};}
   if(sql.includes("UPDATE credential_recovery_tokens SET used_at")){tokenConsumed=true;return {rows:[]};}
   if(sql.includes("UPDATE auth_sessions SET revoked_at")){sessionsRevoked=true;return {rows:[]};}
   if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
   if(sql.includes("INSERT INTO auth_attempts"))return {rows:[]};
   throw new Error("Unexpected transaction query: "+sql);
  },release(){}};}
 };
 await withServer(createApp({pool,fingerprintSecret:"a-test-fingerprint-secret-that-is-long-enough"}),async base=>{
  const response=await fetch(base+"/auth/credentials/recover",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({identifier:"Child@Example.org",token,newCredential:"a newly chosen secure passphrase"})});
  assert.equal(response.status,200);assert.equal((await response.json()).status,"credential_recovered");
  assert.equal(await argon2.verify(credentialHash,"a newly chosen secure passphrase"),true);
  assert.equal(tokenConsumed,true);assert.equal(sessionsRevoked,true);assert.equal(audited,true);
 });
});

test("administrator can issue a short-lived one-time recovery token for another active account",async()=>{
 const adminId="4c2a1908-7654-4321-8abc-1234567890ab",targetId="5c2a1908-7654-4321-8abc-1234567890ab";
 const sessionToken="admin-recovery-session",csrf="admin-recovery-csrf";
 const csrfHash=createHash("sha256").update(csrf).digest();let tokenHash=null,audited=false;
 const pool={
  async query(sql){
   if(sql.includes("FROM auth_sessions s"))return {rows:[{session_id:"admin-session",user_id:adminId,csrf_token_hash:csrfHash,expires_at:new Date(Date.now()+60000),role:"admin",status:"active",full_name:"Admin"}]};
   if(sql.includes("UPDATE auth_sessions SET last_seen_at"))return {rows:[]};
   throw new Error("Unexpected admin recovery query: "+sql);
  },
  async connect(){return {async query(sql,params=[]){
   if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
   if(sql.includes("SELECT id,role,status FROM users WHERE id=$1 FOR UPDATE"))return {rowCount:1,rows:[{id:targetId,role:"public_child",status:"active"}]};
   if(sql.includes("UPDATE credential_recovery_tokens SET used_at"))return {rows:[]};
   if(sql.includes("INSERT INTO credential_recovery_tokens")){tokenHash=params[1];assert.equal(params[0],targetId);return {rows:[]};}
   if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
   throw new Error("Unexpected transaction query: "+sql);
  },release(){}};}
 };
 await withServer(createApp({pool,fingerprintSecret:"a-test-fingerprint-secret-that-is-long-enough"}),async base=>{
  const response=await fetch(base+"/auth/admin/accounts/"+targetId+"/recovery-token",{method:"POST",headers:{cookie:"sauti_yetu_session="+sessionToken,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({reason:"Account holder verified by authorised coordinator"})});
  assert.equal(response.status,201);const data=await response.json();assert.ok(data.recoveryToken);assert.ok(data.expiresAt);assert.equal(Buffer.from(tokenHash).toString("hex"),createHash("sha256").update(data.recoveryToken).digest("hex"));assert.equal(audited,true);
 });
});


test("administrator can provision an official account with an out-of-band first-login token",async()=>{
 const adminId="6d2a1908-7654-4321-8abc-1234567890ab",targetId="7d2a1908-7654-4321-8abc-1234567890ab",sessionToken="official-create-session",csrf="official-create-csrf";
 const csrfHash=createHash("sha256").update(csrf).digest();let created=false,recoveryStored=false,audited=false;
 const pool={
  async query(sql){
   if(sql.includes("FROM auth_sessions s"))return {rows:[{session_id:"admin-session",user_id:adminId,csrf_token_hash:csrfHash,expires_at:new Date(Date.now()+60000),role:"admin",status:"active",full_name:"Admin"}]};
   if(sql.includes("UPDATE auth_sessions SET last_seen_at"))return {rows:[]};
   throw new Error("Unexpected account provisioning query: "+sql);
  },
  async connect(){return {async query(sql,params=[]){
   if(sql==="BEGIN"||sql==="COMMIT"||sql==="ROLLBACK")return {rows:[]};
   if(sql.includes("INSERT INTO users (full_name,role,status,email_normalized,password_hash,organisation)")){created=true;assert.equal(params[1],"coordinator");assert.equal(params[2],"coord@example.org");return {rowCount:1,rows:[{id:targetId,full_name:params[0],role:"coordinator",status:"active",email_normalized:params[2],organisation:params[4]}]};}
   if(sql.includes("INSERT INTO credential_recovery_tokens")){recoveryStored=true;assert.equal(params[0],targetId);return {rows:[]};}
   if(sql.includes("INSERT INTO audit_logs")){audited=true;return {rows:[]};}
   throw new Error("Unexpected transaction query: "+sql);
  },release(){}};}
 };
 await withServer(createApp({pool,fingerprintSecret:"a-test-fingerprint-secret-that-is-long-enough"}),async base=>{
  const response=await fetch(base+"/auth/admin/accounts",{method:"POST",headers:{cookie:"sauti_yetu_session="+sessionToken,"x-csrf-token":csrf,"content-type":"application/json"},body:JSON.stringify({fullName:"Assembly Coordinator",email:"Coord@Example.org",role:"coordinator",organisation:"Mombasa County",reason:"Appointment confirmed by the Assembly Secretariat"})});
  assert.equal(response.status,201);const data=await response.json();assert.equal(data.account.id,targetId);assert.ok(data.recoveryToken);assert.equal(created,true);assert.equal(recoveryStored,true);assert.equal(audited,true);
 });
});


test("child can sign in with a chosen username and passphrase", async () => {
  const passphraseHash = await argon2.hash("a private child passphrase", { type: argon2.argon2id });
  let csrfHash;
  const user = { id: "8d6c4b7d-13d9-4e1f-8b1c-1f6e53a7a9a0", full_name: "Sample Child", role: "public_child", status: "active", email_normalized: null, password_hash: null, passphrase_hash: passphraseHash };
  const pool = {
    async query(sql) {
      if (sql.includes("AS account_attempts")) return { rows: [{ account_attempts: 0, network_attempts: 0 }] };
      if (sql.includes("FROM users") && sql.includes("username = $1")) return { rows: [user] };
      if (sql.includes("INSERT INTO auth_attempts")) return { rows: [] };
      if (sql.includes("INSERT INTO auth_sessions")) { csrfHash = sql; return { rows: [] }; }
      if (sql.includes("UPDATE users SET last_login_at")) return { rows: [] };
      if (sql.includes("FROM auth_sessions s")) return { rows: [{ session_id: "child-session", user_id: user.id, csrf_token_hash: createHash("sha256").update("unused").digest(), expires_at: new Date(Date.now()+60000), role: user.role, status: "active", full_name: user.full_name }] };
      throw new Error("Unexpected username login query: " + sql);
    }
  };
  await withServer(createApp({ pool: transactionCapablePool(pool), fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(baseUrl + "/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: "Sample.Child", secret: "a private child passphrase", accountType: "child" }) });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.user.role, "public_child");
    assert.ok(body.csrfToken);
    assert.ok(response.headers.get("set-cookie"));
  });
});


test("administrator can promote a Clerk account to Speaker without changing official credentials", async () => {
  const adminId = "1d6c4b7d-13d9-4e1f-8b1c-1f6e53a7a9a0";
  const clerkId = "2d6c4b7d-13d9-4e1f-8b1c-1f6e53a7a9a0";
  const sessionToken = "role-change-admin-session";
  const csrf = "role-change-admin-csrf";
  const csrfHash = createHash("sha256").update(csrf).digest();
  let updatedRole = null;
  let auditRecorded = false;
  const pool = {
    async query(sql) {
      if (sql.includes("FROM auth_sessions s")) return { rows: [{
        session_id: "admin-session", user_id: adminId, csrf_token_hash: csrfHash,
        expires_at: new Date(Date.now() + 60000), role: "admin", status: "active", full_name: "Admin"
      }] };
      if (sql.includes("UPDATE auth_sessions SET last_seen_at")) return { rows: [] };
      throw new Error("Unexpected role-change query: " + sql);
    },
    async connect() {
      return {
        async query(sql, params = []) {
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return { rows: [] };
          if (sql.includes("SELECT id, role, status, password_hash, passphrase_hash FROM users WHERE id = $1 FOR UPDATE")) {
            assert.equal(params[0], clerkId);
            return { rowCount: 1, rows: [{ id: clerkId, role: "clerk", status: "active", password_hash: "official-password-hash", passphrase_hash: null }] };
          }
          if (sql.includes("UPDATE users SET role = $1")) {
            updatedRole = params[0];
            assert.equal(updatedRole, "speaker");
            return { rows: [] };
          }
          if (sql.includes("UPDATE auth_sessions SET revoked_at")) return { rows: [] };
          if (sql.includes("INSERT INTO audit_logs")) {
            auditRecorded = true;
            assert.equal(JSON.parse(params[2]).previous_role, "clerk");
            assert.equal(JSON.parse(params[2]).new_role, "speaker");
            return { rows: [] };
          }
          throw new Error("Unexpected transaction query: " + sql);
        },
        release() {}
      };
    }
  };
  await withServer(createApp({ pool: transactionCapablePool(pool), fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(baseUrl + "/auth/admin/accounts/" + clerkId + "/role", {
      method: "PATCH",
      headers: {
        cookie: "sauti_yetu_session=" + sessionToken,
        "x-csrf-token": csrf,
        "content-type": "application/json"
      },
      body: JSON.stringify({ role: "speaker", reason: "Formal appointment as Assembly Speaker" })
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { account: { id: clerkId, role: "speaker" }, sessionsRevoked: true });
    assert.equal(updatedRole, "speaker");
    assert.equal(auditRecorded, true);
  });
});

test("Speaker accounts authenticate with official passwords", async () => {
  const passwordHash = await argon2.hash("speaker official password", { type: argon2.argon2id });
  let csrfHash;
  const user = {
    id: "3d6c4b7d-13d9-4e1f-8b1c-1f6e53a7a9a0",
    full_name: "Test Speaker",
    role: "speaker",
    status: "active",
    email_normalized: "speaker@example.org",
    password_hash: passwordHash,
    passphrase_hash: null
  };
  const pool = {
    async query(sql) {
      if (sql.includes("AS account_attempts")) return { rows: [{ account_attempts: 0, network_attempts: 0 }] };
      if (sql.includes("FROM users") && sql.includes("child_login_id_hash")) return { rows: [user] };
      if (sql.includes("INSERT INTO auth_attempts")) return { rows: [] };
      if (sql.includes("INSERT INTO auth_sessions")) { csrfHash = createHash("sha256").update("unused").digest(); return { rows: [] }; }
      if (sql.includes("UPDATE users SET last_login_at")) return { rows: [] };
      throw new Error("Unexpected Speaker login query: " + sql);
    }
  };
  await withServer(createApp({ pool: transactionCapablePool(pool), fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
    const response = await fetch(baseUrl + "/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: "speaker@example.org", secret: "speaker official password", accountType: "official" })
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.user.role, "speaker");
    assert.ok(body.user.permissions.includes("motions:preside"));
  });
});


test("guest contribution, rate-limit counter and audit entry commit atomically",async()=>{
 const statements=[];
 const pool={
  async query(){throw new Error("Guest route must use a transaction client.");},
  async connect(){return {async query(sql,params=[]){
   statements.push(sql);
   if(sql.includes("SELECT count(*)::int AS attempts"))return {rows:[{attempts:0}]};
   if(sql.includes("INSERT INTO concerns"))return {rows:[{id:"6f1e2d4c-5b6a-4789-8abc-1234567890ab"}]};
   return {rows:[]};
  },release(){}};}
 };
 await withServer(createApp({pool,fingerprintSecret:"a-test-fingerprint-secret-that-is-long-enough"}),async baseUrl=>{
  const res=await fetch(baseUrl+"/auth/guest/voices",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({theme:"education",title:"Safer school crossings",description:"Children need safer crossings near the school entrance."})});
  assert.equal(res.status,201);
  assert.ok(statements.some(sql=>sql.includes("pg_advisory_xact_lock")));
  assert.ok(statements.some(sql=>sql.includes("INSERT INTO concerns")));
  assert.ok(statements.some(sql=>sql.includes("INSERT INTO auth_attempts")));
  assert.ok(statements.some(sql=>sql.includes("INSERT INTO audit_logs")));
  assert.equal(statements.at(-1),"COMMIT");
 });
});

test("guest contribution rate limit rolls back without creating a concern",async()=>{
 const statements=[];
 const pool={
  async query(){throw new Error("Guest route must use a transaction client.");},
  async connect(){return {async query(sql){statements.push(sql);if(sql.includes("SELECT count(*)::int AS attempts"))return {rows:[{attempts:3}]};return {rows:[]};},release(){}};}
 };
 await withServer(createApp({pool,fingerprintSecret:"a-test-fingerprint-secret-that-is-long-enough"}),async baseUrl=>{
  const res=await fetch(baseUrl+"/auth/guest/voices",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({theme:"education",title:"Safer school crossings",description:"Children need safer crossings near the school entrance."})});
  assert.equal(res.status,429);
  assert.ok(statements.includes("ROLLBACK"));
  assert.equal(statements.some(sql=>sql.includes("INSERT INTO concerns")),false);
 });
});


test("login enforces account and network limits while holding both advisory locks", async () => {
  for (const limitsRow of [
    { account_attempts: 8, network_attempts: 0 },
    { account_attempts: 0, network_attempts: 30 }
  ]) {
    const statements = [];
    const pool = {
      async query() { throw new Error("Login must use a transaction client."); },
      async connect() {
        return {
          async query(sql) {
            statements.push(sql);
            if (sql.includes("AS account_attempts")) return { rows: [limitsRow] };
            return { rows: [] };
          },
          release() {}
        };
      }
    };
    await withServer(createApp({ pool, fingerprintSecret: "a-test-fingerprint-secret-that-is-long-enough" }), async baseUrl => {
      const response = await fetch(baseUrl + "/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ identifier: "person@example.org", secret: "some-long-secret" })
      });
      assert.equal(response.status, 429);
      assert.deepEqual(await response.json(), { error: "too_many_attempts" });
      assert.equal(statements.filter(sql => sql.includes("pg_advisory_xact_lock")).length, 2);
      assert.equal(statements.at(-1), "ROLLBACK");
      assert.equal(statements.some(sql => sql.includes("FROM users")), false);
      assert.equal(statements.some(sql => sql.includes("INSERT INTO auth_attempts")), false);
    });
  }
});
