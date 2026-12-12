import React,{useEffect,useState} from "react";
import {KeyRound,Save,ShieldCheck,UserRound} from "lucide-react";

const API=(import.meta.env.VITE_API_BASE_URL||"https://sauti-yetu-dev-api.onrender.com").replace(/\/$/,"");

export default function ProfileCentre({role,csrfToken,notify,onProfileUpdate}){
 const child=["public_child","delegate","speaker"].includes(role);
 const [profile,setProfile]=useState(null),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[changing,setChanging]=useState(false),[error,setError]=useState("");
 const [credentials,setCredentials]=useState({currentCredential:"",newCredential:"",confirmCredential:""});
 const call=async(path,options={})=>{
  const response=await fetch(API+"/auth"+path,{credentials:"include",...options,headers:{"content-type":"application/json",...(options.method&&options.method!=="GET"?{"x-csrf-token":csrfToken}:{}),...(options.headers||{})}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error||"The request could not be completed.");
  return data;
 };
 const load=async()=>{setLoading(true);setError("");try{const data=await call("/profile");setProfile(data.profile);}catch(e){setError(e.message);}finally{setLoading(false);}};
 useEffect(()=>{load();},[]);
 const update=(key,value)=>setProfile(p=>({...p,[key]:value}));
 const save=async e=>{e.preventDefault();setSaving(true);setError("");try{
  const fields=child?["fullName","school","subCounty","ward","gender"]:["fullName","organisation"];
  const body=child?{fullName:profile.full_name,school:profile.school,subCounty:profile.sub_county,ward:profile.ward,gender:profile.gender}:{fullName:profile.full_name,organisation:profile.organisation};
  const data=await call("/profile",{method:"PATCH",body:JSON.stringify(body)});setProfile(data.profile);onProfileUpdate?.(data.profile.full_name);notify("Your profile has been updated.");
 }catch(e){setError(e.message);}finally{setSaving(false);}};
 const changeCredential=async e=>{e.preventDefault();setError("");
  if(credentials.newCredential!==credentials.confirmCredential){setError("The new credentials do not match.");return;}
  if(credentials.newCredential.length<12){setError("Use at least 12 characters for your new credential.");return;}
  setChanging(true);try{
   await call("/credentials/change",{method:"POST",body:JSON.stringify({currentCredential:credentials.currentCredential,newCredential:credentials.newCredential})});
   setCredentials({currentCredential:"",newCredential:"",confirmCredential:""});notify("Credential changed. Other active sessions have been signed out.");
  }catch(e){setError(e.message==="current_credential_incorrect"?"Your current credential is incorrect.":e.message);}finally{setChanging(false);}
 };
 if(loading)return <section className="profile-centre"><p>Loading your account profile…</p></section>;
 if(!profile)return <section className="profile-centre"><p className="profile-error">{error||"Your profile could not be loaded."}</p><button className="button button-light" onClick={load}>Try again</button></section>;
 return <div className="profile-centre">
  <section className="profile-panel">
   <div className="profile-panel-heading"><UserRound size={19}/><div><h2>Account information</h2><p>Review and update the information associated with your account.</p></div></div>
   <form className="profile-form" onSubmit={save}>
    <label>Full name<input value={profile.full_name||""} onChange={e=>update("full_name",e.target.value)} required minLength={2} maxLength={160}/></label>
    {child?<><label>School<input value={profile.school||""} onChange={e=>update("school",e.target.value)} maxLength={200}/></label><div className="profile-grid"><label>Sub-county<input value={profile.sub_county||""} onChange={e=>update("sub_county",e.target.value)} /></label><label>Ward<input value={profile.ward||""} onChange={e=>update("ward",e.target.value)}/></label></div><label>Gender (optional)<input value={profile.gender||""} onChange={e=>update("gender",e.target.value)} maxLength={40}/></label></>:<label>Organisation<input value={profile.organisation||""} onChange={e=>update("organisation",e.target.value)} maxLength={200}/></label>}
    <div className="profile-readonly"><span>Account role</span><b>{(profile.role||"").replaceAll("_"," ")}</b>{profile.email_normalized&&<><span>Sign-in email</span><b>{profile.email_normalized}</b></>}<span>Account created</span><b>{new Date(profile.created_at).toLocaleDateString()}</b></div>
    {error&&<p className="profile-error" role="alert">{error}</p>}
    <button className="button button-primary" type="submit" disabled={saving}><Save size={15}/>{saving?"Saving…":"Save profile"}</button>
   </form>
  </section>
  <section className="profile-panel">
   <div className="profile-panel-heading"><KeyRound size={19}/><div><h2>Security credentials</h2><p>{child?"Change your private account passphrase.":"Change your account password."} You must know your current credential.</p></div></div>
   <form className="profile-form" onSubmit={changeCredential}>
    <label>Current {child?"passphrase":"password"}<input type="password" autoComplete="current-password" minLength={8} value={credentials.currentCredential} onChange={e=>setCredentials(x=>({...x,currentCredential:e.target.value}))} required/></label>
    <label>New {child?"passphrase":"password"}<input type="password" autoComplete="new-password" minLength={12} maxLength={128} value={credentials.newCredential} onChange={e=>setCredentials(x=>({...x,newCredential:e.target.value}))} required/><small>At least 12 characters. Do not reuse a password from another service.</small></label>
    <label>Confirm new {child?"passphrase":"password"}<input type="password" autoComplete="new-password" minLength={12} maxLength={128} value={credentials.confirmCredential} onChange={e=>setCredentials(x=>({...x,confirmCredential:e.target.value}))} required/></label>
    <button className="button button-light" type="submit" disabled={changing}><ShieldCheck size={15}/>{changing?"Updating…":"Update credentials"}</button>
   </form>
  </section>
  <p className="profile-security-note"><ShieldCheck size={16}/> Your credentials are securely hashed. Changing them signs out other active sessions.</p>
 </div>;
}
