import React,{useEffect,useState} from "react";
import {FileText,Send,CalendarDays,CheckCircle2,ShieldCheck} from "lucide-react";
const API=(import.meta.env.VITE_API_BASE_URL||"https://sauti-yetu-dev-api.onrender.com").replace(/\/$/,"");
const label=v=>(v||"").replaceAll("_"," ").replace(/^./,c=>c.toUpperCase());
export default function PetitionWorkspace({role,csrfToken,notify}){
 const manager=["clerk","speaker","secretariat"].includes(role);
 const canSubmit=["delegate","speaker"].includes(role);
 const [petitions,setPetitions]=useState([]),[committees,setCommittees]=useState([]),[meetings,setMeetings]=useState({});
 const [form,setForm]=useState({title:"",petitionText:"",signedConfirmation:false});
 const [decision,setDecision]=useState({}),[hearing,setHearing]=useState({}),[outcome,setOutcome]=useState({}),[response,setResponse]=useState({}),[dispatch,setDispatch]=useState({});
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(""),[error,setError]=useState("");
 const [clock,setClock]=useState(Date.now());
 useEffect(()=>{const timer=setInterval(()=>setClock(Date.now()),1000);return ()=>clearInterval(timer);},[]);
 const call=async(path,options={})=>{const r=await fetch(API+"/auth/operations"+path,{credentials:"include",...options,headers:{"content-type":"application/json",...(options.method&&options.method!=="GET"?{"x-csrf-token":csrfToken}:{}),...(options.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"The request could not be completed.");return d;};
 const load=async()=>{setLoading(true);setError("");try{const d=await call("/petitions");setPetitions(d.petitions||[]);if(manager){const c=await call("/committees");const list=c.committees||[];setCommittees(list);const pairs=await Promise.all(list.map(async x=>[x.id,(await call("/committees/"+x.id+"/meetings")).meetings||[]]));setMeetings(Object.fromEntries(pairs));}}catch(e){setError(e.message);}finally{setLoading(false);}};
 useEffect(()=>{load();},[role]);
 const act=async(key,fn)=>{setBusy(key);setError("");try{await fn();await load();notify("Petition register updated.");}catch(e){setError(e.message);}finally{setBusy("");}};
 const submit=e=>{e.preventDefault();act("submit",async()=>{await call("/petitions",{method:"POST",body:JSON.stringify({...form})});setForm({title:"",petitionText:"",signedConfirmation:false});});};
 const decide=(p,choice)=>act("decision-"+p.id,async()=>{const d=decision[p.id]||{};await call("/petitions/"+p.id+"/decision",{method:"PATCH",body:JSON.stringify({decision:choice,reason:d.reason||""})});});
 const schedule=p=>act("hearing-"+p.id,async()=>{const h=hearing[p.id]||{};await call("/petitions/"+p.id+"/hearing",{method:"PATCH",body:JSON.stringify({committeeId:h.committeeId,meetingId:h.meetingId})});});
 const startHearing=p=>act("start-"+p.id,async()=>{await call("/petitions/"+p.id+"/hearing/start",{method:"POST",body:JSON.stringify({})});});
 const recordHearing=p=>act("outcome-"+p.id,async()=>{await call("/petitions/"+p.id+"/hearing-outcome",{method:"PATCH",body:JSON.stringify({hearingSummary:outcome[p.id]||""})});});
 const submitResponse=p=>act("response-"+p.id,async()=>{await call("/petitions/"+p.id+"/committee-response",{method:"POST",body:JSON.stringify({responseText:response[p.id]||""})});});
 const sendResponse=p=>act("send-"+p.id,async()=>{const d=dispatch[p.id]||{};await call("/petitions/"+p.id+"/send-response",{method:"PATCH",body:JSON.stringify({channel:d.channel||"platform",reference:d.reference||""})});});
 const close=p=>act("close-"+p.id,async()=>{await call("/petitions/"+p.id+"/close",{method:"PATCH",body:JSON.stringify({})});});
 if(loading)return <div className="panel"><p>Loading petition register…</p></div>;
 return <div className="petition-workspace">
  <section className="panel">
   <div className="ops-panel-heading"><div><span className="eyebrow">FORMAL ASSEMBLY BUSINESS</span><h2><FileText size={19}/> Petition Register</h2><p className="muted small">Submit, review, schedule hearings, record committee responses and track delivery to petitioners.</p></div><span className="pill">{petitions.length} records</span></div>
   {error&&<p className="ops-error" role="alert">{error}</p>}
   {canSubmit&&<form className="ops-form" onSubmit={submit}>
    <h3>Submit a written petition</h3>
    <label>Petition title</label><input required minLength={5} maxLength={240} value={form.title} onChange={e=>setForm(x=>({...x,title:e.target.value}))}/>
    <label>Petition text</label><textarea required minLength={20} maxLength={8000} rows={5} value={form.petitionText} onChange={e=>setForm(x=>({...x,petitionText:e.target.value}))} placeholder="Explain the matter being brought before the Assembly."/>
    <label>Signed petition PDF (optional, maximum 15 MB)</label><input type="file" accept="application/pdf,.pdf" onChange={e=>setAttachmentFile(e.target.files?.[0]||null)}/><small className="muted">Attach a scan or electronic PDF copy of the signed written petition. Only PDF files are accepted.</small>
    <label className="checkbox-label"><input type="checkbox" checked={form.signedConfirmation} onChange={e=>setForm(x=>({...x,signedConfirmation:e.target.checked}))}/> I confirm that this is my written petition and that I have signed it.</label>
    <p className="muted small">This electronic confirmation records the submitter’s declaration. It does not replace any separate signature or supporting document required by the Secretariat.</p>
    <button className="button button-primary" disabled={busy==="submit"||!form.signedConfirmation}><Send size={15}/> Submit petition</button>
   </form>}
  </section>
  <section className="panel">
   <h3>{manager?"Petition case register":"My petitions"}</h3>
   {!petitions.length?<p className="muted">No petitions have been recorded.</p>:petitions.map(p=><article className="ops-record" key={p.id}>
    <div className="ops-actions"><span className="pill">{p.reference_code}</span><span className="pill">{label(p.status)}</span></div>
    <h3>{p.title}</h3><p className="petition-body">{p.petition_text}</p><small>{new Date(p.created_at).toLocaleString()}{manager&&p.petitioner_name?" · Submitted by "+p.petitioner_name:""}</small>
    {manager&&p.review_reason&&<p><b>Review reason:</b> {p.review_reason}</p>}
    {p.committee_name&&<p><b>Hearing:</b> {p.committee_name} · {p.committee_meeting_title||"Meeting"} · {p.committee_meeting_at?new Date(p.committee_meeting_at).toLocaleString():""}</p>}
    {p.attachments?.length>0&&<div className="ops-review-controls"><b>Signed petition documents</b>{p.attachments.map(file=><div className="ops-actions" key={file.id}><span>{file.title} · {(Number(file.byteSize)/1024/1024).toFixed(2)} MB</span><button type="button" className="button button-light" onClick={async()=>{try{const d=await call("/documents/"+file.id+"/download");window.open(d.download.url,"_blank","noopener,noreferrer");}catch(e){setError(e.message);}}}>Download PDF</button></div>)}</div>}
    {p.hearing_summary&&<p><b>Hearing record:</b> {p.hearing_summary}</p>}
    {p.response_text&&(manager||["response_sent","closed"].includes(p.status))&&<p><b>Committee response:</b> {p.response_text}</p>}
    {p.response_sent_at&&<small>Response sent {new Date(p.response_sent_at).toLocaleString()} via {label(p.response_channel)}</small>}
    {manager&&p.status==="submitted"&&<div className="ops-review-controls"><label>Decision reason<textarea rows={2} minLength={10} value={decision[p.id]?.reason||""} onChange={e=>setDecision(x=>({...x,[p.id]:{reason:e.target.value}}))} placeholder="Record the reason for accepting or declining."/></label><div className="ops-actions"><button className="button button-light" disabled={busy==="decision-"+p.id||(decision[p.id]?.reason||"").trim().length<10} onClick={()=>decide(p,"declined")}>Decline</button><button className="button button-primary" disabled={busy==="decision-"+p.id||(decision[p.id]?.reason||"").trim().length<10} onClick={()=>decide(p,"accepted")}>Accept for consideration</button></div></div>}
    {manager&&p.status==="accepted"&&<div className="ops-review-controls"><label>Responsible committee<select value={hearing[p.id]?.committeeId||""} onChange={e=>setHearing(x=>({...x,[p.id]:{committeeId:e.target.value,meetingId:""}}))}><option value="">Select committee</option>{committees.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>Published committee meeting<select value={hearing[p.id]?.meetingId||""} onChange={e=>setHearing(x=>({...x,[p.id]:{...x[p.id],meetingId:e.target.value}}))}><option value="">Select meeting</option>{(meetings[hearing[p.id]?.committeeId]||[]).filter(m=>["published","in_progress"].includes(m.status)).map(m=><option key={m.id} value={m.id}>{m.title} · {new Date(m.scheduled_at).toLocaleString()}</option>)}</select></label><button className="button button-primary" disabled={busy==="hearing-"+p.id||!hearing[p.id]?.committeeId||!hearing[p.id]?.meetingId} onClick={()=>schedule(p)}><CalendarDays size={14}/> Schedule hearing</button></div>}
    {manager&&p.status==="hearing_scheduled"&&<div className="ops-review-controls"><small className="muted">The five-minute presentation clock can start when the linked committee meeting is formally in progress.</small><button className="button button-primary" disabled={busy==="start-"+p.id} onClick={()=>startHearing(p)}>Start five-minute hearing</button></div>}
    {manager&&p.status==="hearing_in_progress"&&<div className="ops-review-controls"><p><b>Petitioner presentation time remaining:</b> <strong>{Math.floor(Math.max(0,new Date(p.hearing_deadline_at).getTime()-clock)/60000)}:{String(Math.floor((Math.max(0,new Date(p.hearing_deadline_at).getTime()-clock)%60000)/1000)).padStart(2,"0")}</strong></p><label>Hearing record<textarea rows={3} minLength={10} maxLength={4000} value={outcome[p.id]||""} onChange={e=>setOutcome(x=>({...x,[p.id]:e.target.value}))} placeholder="Record the proceedings and outcome."/></label><small className="muted">The timer is controlled by the server. You may record completion earlier; the maximum presentation window is five minutes.</small><button className="button button-primary" disabled={busy==="outcome-"+p.id||(outcome[p.id]||"").trim().length<10} onClick={()=>recordHearing(p)}>Record hearing completed</button></div>}
    {p.status==="heard"&&["delegate","speaker"].includes(role)&&<div className="ops-review-controls"><label>Committee response<textarea rows={3} minLength={10} maxLength={8000} value={response[p.id]||""} onChange={e=>setResponse(x=>({...x,[p.id]:e.target.value}))} placeholder="Submit the committee's findings and response."/></label><button className="button button-primary" disabled={busy==="response-"+p.id||(response[p.id]||"").trim().length<10} onClick={()=>submitResponse(p)}>Submit committee response</button></div>}
    {manager&&p.status==="response_submitted"&&<div className="ops-review-controls"><label>Delivery method<select value={dispatch[p.id]?.channel||"platform"} onChange={e=>setDispatch(x=>({...x,[p.id]:{...x[p.id],channel:e.target.value}}))}><option value="platform">Platform notification</option><option value="in_person">In person</option><option value="email">Email</option><option value="postal">Postal</option></select></label><label>Delivery reference (optional)<input maxLength={240} value={dispatch[p.id]?.reference||""} onChange={e=>setDispatch(x=>({...x,[p.id]:{...x[p.id],reference:e.target.value}}))}/></label><button className="button button-primary" disabled={busy==="send-"+p.id} onClick={()=>sendResponse(p)}>Record response sent</button></div>}
    {manager&&p.status==="response_sent"&&<button className="button button-light" disabled={busy==="close-"+p.id} onClick={()=>close(p)}><CheckCircle2 size={14}/> Close petition</button>}
   </article>)}
  </section>
  <p className="ops-footnote"><ShieldCheck size={14}/> Petition details are restricted to the petitioner and authorised officers. Only approved, de-identified information should be published.</p>
 </div>;
}
