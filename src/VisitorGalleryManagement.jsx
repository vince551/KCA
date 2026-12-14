import React,{useEffect,useMemo,useRef,useState} from "react";
import QRCode from "qrcode";
import {Html5QrcodeScanner} from "html5-qrcode";

const API=(import.meta.env.VITE_API_BASE_URL||"https://sauti-yetu-dev-api.onrender.com").replace(/\/$/,"");
const label=value=>(value||"").replaceAll("_"," ").replace(/^./,c=>c.toUpperCase());

export default function VisitorGalleryManagement({sittings=[],csrfToken,notify}){
 const [sittingId,setSittingId]=useState("");
 const [visitors,setVisitors]=useState([]);
 const [occupied,setOccupied]=useState(0);
 const [form,setForm]=useState({visitorName:"",organisation:"",visitPurpose:""});
 const [qr,setQr]=useState({});
 const [scannerOpen,setScannerOpen]=useState(false);
 const visitorsRef=useRef(visitors);visitorsRef.current=visitors;
 const [busy,setBusy]=useState("");
 const [error,setError]=useState("");
 const [loading,setLoading]=useState(false);
 const availableSittings=useMemo(()=>sittings.filter(s=>["published","in_progress"].includes(s.status)),[sittings]);
 useEffect(()=>{
  if(!sittingId&&availableSittings.length)setSittingId((availableSittings.find(s=>s.status==="in_progress")||availableSittings[0]).id);
  if(sittingId&&!availableSittings.some(s=>s.id===sittingId))setSittingId(availableSittings[0]?.id||"");
 },[availableSittings,sittingId]);
 const call=async(path,opts={})=>{
  const response=await fetch(API+"/auth/operations"+path,{credentials:"include",...opts,headers:{"content-type":"application/json",...(opts.method&&opts.method!=="GET"?{"x-csrf-token":csrfToken}:{}),...(opts.headers||{})}});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(data.error==="visitor_gallery_full"?"All 16 visitor seats are occupied. Check out a visitor before admitting another.":data.error==="visitor_not_approved"?"Approve this visitor before checking them in.":data.error||"The visitor request could not be completed.");
  return data;
 };
 const load=async()=>{
  if(!sittingId){setVisitors([]);setOccupied(0);return;}
  setLoading(true);setError("");
  try{const data=await call("/sittings/"+sittingId+"/visitors");setVisitors(data.visitors||[]);setOccupied(data.occupiedSeats||0);}
  catch(e){setError(e.message);}finally{setLoading(false);}
 };
 useEffect(()=>{load();},[sittingId]);
 useEffect(()=>{if(!sittingId)return;const timer=setInterval(load,10000);return()=>clearInterval(timer);},[sittingId]);
 const act=async(key,fn)=>{
  setBusy(key);setError("");
  try{await fn();await load();}
  catch(e){setError(e.message);}
  finally{setBusy("");}
 };
 const register=event=>{
  event.preventDefault();
  act("register",async()=>{
   await call("/sittings/"+sittingId+"/visitors",{method:"POST",body:JSON.stringify(form)});
   setForm({visitorName:"",organisation:"",visitPurpose:""});
   notify?.("Visitor registered. The admission pass is awaiting approval.");
  });
 };
 const decide=(visitor,status)=>act("decision-"+visitor.id,async()=>{
  await call("/sittings/"+sittingId+"/visitors/"+visitor.id+"/status",{method:"PATCH",body:JSON.stringify({status})});
  notify?.(status==="approved"?"Visitor approved. Their digital pass is ready.":"Visitor admission declined.");
 });
 const checkIn=visitor=>act("checkin-"+visitor.id,async()=>{
  const data=await call("/sittings/"+sittingId+"/visitors/"+visitor.id+"/check-in",{method:"POST"});
  notify?.("Visitor checked in and assigned gallery seat "+data.visitor.seat_number+".");
 });
 const checkOut=visitor=>act("checkout-"+visitor.id,async()=>{
  await call("/sittings/"+sittingId+"/visitors/"+visitor.id+"/check-out",{method:"POST"});
  notify?.("Visitor checked out. Their gallery seat is now available.");
 });
 const showPass=async visitor=>{
  setBusy("pass-"+visitor.id);setError("");
  try{
   const dataUrl=await QRCode.toDataURL("KCA-VISITOR:"+visitor.pass_code,{width:240,margin:2,errorCorrectionLevel:"M",color:{dark:"#102b43",light:"#ffffff"}});
   setQr(current=>({...current,[visitor.id]:dataUrl}));
  }catch{setError("The digital pass could not be generated.");}
  finally{setBusy("");}
 };
 useEffect(()=>{
  if(!scannerOpen)return;
  let scanner=null,scanned=false;
  try{
   scanner=new Html5QrcodeScanner("kca-visitor-qr-reader",{fps:10,qrbox:{width:220,height:220},rememberLastUsedCamera:true},false);
   scanner.render(decodedText=>{
    if(scanned)return;scanned=true;
    const passCode=decodedText.startsWith("KCA-VISITOR:")?decodedText.slice("KCA-VISITOR:".length):decodedText.trim();
    const visitor=visitorsRef.current.find(item=>item.pass_code===passCode);
    if(!visitor){setError("This QR code is not in the selected sitting's visitor register.");return;}
    if(visitor.status!=="approved"){setError("This visitor pass has not been approved or has already been used.");return;}
    scanner.clear().catch(()=>{});setScannerOpen(false);checkIn(visitor);
   },(scanError)=>{if(String(scanError).toLowerCase().includes("permission"))setError("Camera permission is required to scan visitor passes.");});
  }catch{setError("Camera scanner could not start. Check browser camera permission.");}
  return ()=>{if(scanner)scanner.clear().catch(()=>{});};
 },[scannerOpen,sittingId]);
 const occupiedSeats=new Map(visitors.filter(v=>v.status==="checked_in"&&v.seat_number).map(v=>[Number(v.seat_number),v]));
 const currentSitting=availableSittings.find(s=>s.id===sittingId);
 return <div className="visitor-gallery-management">
  <section className="panel">
   <div className="ops-panel-heading"><div><span className="eyebrow">ASSEMBLY HALL · PUBLIC GALLERY</span><h3>Visitor Gallery Management</h3><p className="muted small">Register visitors, approve admission and assign one of the 16 public gallery seats. Visitor details are visible only to authorised gallery staff.</p></div><div className="ops-actions"><span className="pill">{occupied}/16 seats occupied</span><button className="button button-light" type="button" onClick={()=>setScannerOpen(value=>!value)} disabled={!sittingId}>{scannerOpen?"Close scanner":"Scan visitor QR pass"}</button></div></div>
   <label>Assembly sitting<select value={sittingId} onChange={e=>setSittingId(e.target.value)}><option value="">Select a published or active sitting</option>{availableSittings.map(s=><option key={s.id} value={s.id}>{s.title} · {label(s.status)}</option>)}</select></label>
   {!availableSittings.length&&<p className="muted">There are no published or active sittings available for visitor admission yet.</p>}
   {scannerOpen&&<div className="ops-record"><b>Scan an approved visitor pass</b><p className="muted small">Allow camera access and hold the QR pass inside the frame. The pass is checked against this sitting’s register.</p><div id="kca-visitor-qr-reader" style={{maxWidth:420,margin:"12px auto"}}/></div>}
   {currentSitting&&<div className="impact-number-grid"><div><b>{occupied}</b><span>Visitors seated</span></div><div><b>{16-occupied}</b><span>Seats available</span></div><div><b>{visitors.filter(v=>v.status==="pending").length}</b><span>Awaiting approval</span></div><div><b>{visitors.length}</b><span>Total registered</span></div></div>}
   <h4>Gallery seating plan</h4>
   <p className="muted small">The gallery is separate from delegate seating. Each visitor is assigned a seat automatically at check-in.</p>
   <div style={{display:"grid",gridTemplateColumns:"repeat(4,minmax(0,1fr))",gap:8,maxWidth:560,margin:"14px auto 22px"}}>
    {Array.from({length:16},(_,index)=>{const number=index+1,visitor=occupiedSeats.get(number);return <div key={number} title={visitor?visitor.visitor_name:"Available visitor seat"} style={{border:"1px solid "+(visitor?"#1d9b6c":"#7893a7"),background:visitor?"rgba(29,155,108,.18)":"rgba(120,147,167,.08)",borderRadius:10,padding:"12px 6px",textAlign:"center",minHeight:56}}><b style={{display:"block"}}>{String(number).padStart(2,"0")}</b><small style={{display:"block",fontSize:10,overflowWrap:"anywhere"}}>{visitor?visitor.visitor_name:"Available"}</small></div>;})}
   </div>
   {currentSitting&&<form className="ops-form" onSubmit={register}>
    <h4>Register a visitor</h4>
    <p className="muted small">The visitor is registered as pending. Approval is required before a pass can be used for admission.</p>
    <label>Visitor full name<input required minLength={2} maxLength={160} value={form.visitorName} onChange={e=>setForm(x=>({...x,visitorName:e.target.value}))} placeholder="Full name as shown on identification"/></label>
    <label>Organisation / school (optional)<input maxLength={160} value={form.organisation} onChange={e=>setForm(x=>({...x,organisation:e.target.value}))} placeholder="School, organisation or community group"/></label>
    <label>Purpose of visit<textarea required minLength={5} maxLength={500} rows={2} value={form.visitPurpose} onChange={e=>setForm(x=>({...x,visitPurpose:e.target.value}))} placeholder="Brief reason for attending the sitting"/></label>
    <button className="button button-primary" disabled={busy==="register"||!sittingId}>{busy==="register"?"Registering…":"Register visitor"}</button>
   </form>}
  </section>
  <section className="panel">
   <div className="ops-panel-heading"><div><h3>Visitor admission register</h3><p className="muted small">Approve admission before check-in. Checked-out seats become available again.</p></div><button className="button button-light" onClick={load} disabled={loading}>Refresh</button></div>
   {error&&<p className="form-note" role="alert">{label(error)}</p>}
   {loading?<p className="muted">Loading visitor register…</p>:visitors.length?visitors.map(visitor=><article className="ops-record" key={visitor.id}>
    <div className="ops-panel-heading"><div><span className="pill">{label(visitor.status)}</span><h3>{visitor.visitor_name}</h3><small>{visitor.organisation||"Independent visitor"}{visitor.seat_number?" · Gallery seat "+visitor.seat_number:""}</small></div>{visitor.status==="checked_in"&&<b>SEAT {String(visitor.seat_number).padStart(2,"0")}</b>}</div>
    <p>{visitor.visit_purpose}</p>
    <small className="muted">Registered {new Date(visitor.created_at).toLocaleString()}{visitor.checked_in_at?" · Checked in "+new Date(visitor.checked_in_at).toLocaleString():""}{visitor.checked_out_at?" · Checked out "+new Date(visitor.checked_out_at).toLocaleString():""}</small>
    <div className="ops-actions" style={{flexWrap:"wrap"}}>
     {visitor.status==="pending"&&<><button className="button button-primary" disabled={busy==="decision-"+visitor.id} onClick={()=>decide(visitor,"approved")}>Approve admission</button><button className="button button-light" disabled={busy==="decision-"+visitor.id} onClick={()=>decide(visitor,"declined")}>Decline</button></>}
     {["approved","checked_in","checked_out"].includes(visitor.status)&&<button className="button button-light" disabled={busy==="pass-"+visitor.id} onClick={()=>showPass(visitor)}>{busy==="pass-"+visitor.id?"Preparing pass…":"View digital pass"}</button>}
     {visitor.status==="approved"&&<button className="button button-primary" disabled={busy==="checkin-"+visitor.id||occupied>=16} onClick={()=>checkIn(visitor)}>Check in & assign seat</button>}
     {visitor.status==="checked_in"&&<button className="button button-light" disabled={busy==="checkout-"+visitor.id} onClick={()=>checkOut(visitor)}>Check out visitor</button>}
    </div>
    {qr[visitor.id]&&<div style={{display:"flex",alignItems:"center",gap:16,flexWrap:"wrap",padding:14,background:"#f7fafc",borderRadius:12,color:"#102b43",marginTop:12}}><img src={qr[visitor.id]} alt={"Digital admission QR pass for "+visitor.visitor_name} width="120" height="120"/><div><b>Digital visitor pass</b><p style={{fontSize:12,margin:"6px 0"}}>Show this code to authorised gallery staff at the entrance.</p><code style={{fontSize:11,overflowWrap:"anywhere"}}>{visitor.pass_code}</code><button type="button" className="button button-light" style={{display:"block",marginTop:8}} onClick={()=>navigator.clipboard?.writeText(visitor.pass_code)}>Copy pass code</button></div></div>}
   </article>):<p className="muted">No visitors have been registered for this sitting.</p>}
  </section>
  <p className="ops-footnote">Visitor admission is managed by authorised staff. A digital pass does not guarantee entry until approved. The gallery holds a maximum of 16 checked-in visitors; visitors cannot occupy delegate seats, vote or request the parliamentary floor.</p>
 </div>;
}
