import React,{useEffect,useState} from 'react';
import {PublicAssemblyChamber3D} from './AssemblyChamber3D.jsx';
import {Activity,CalendarDays,Clock3,Users,Vote,FileText,RefreshCw,MonitorPlay,Maximize2,Minimize2,X} from 'lucide-react';

const API_BASE=(import.meta.env.VITE_API_BASE_URL||'https://sauti-yetu-dev-api.onrender.com').replace(/\/$/,'');

function formatClock(seconds){
  const safe=Math.max(0,Number(seconds)||0);
  return String(Math.floor(safe/60)).padStart(2,'0')+':'+String(safe%60).padStart(2,'0');
}
function BroadcastScreen({data,onClose}){
  const [now,setNow]=useState(Date.now());
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
  useEffect(()=>{
    const onKey=e=>{if(e.key==='Escape')onClose();};
    window.addEventListener('keydown',onKey);
    return()=>window.removeEventListener('keydown',onKey);
  },[onClose]);
  const sitting=data?.sitting;
  const remaining=data?.floor?Math.max(0,data.floor.secondsRemaining-Math.floor((now-(data.receivedAt||now))/1000)):0;
  const division=data?.divisions?.[0];
  return <div className="public-broadcast-screen" role="dialog" aria-modal="true" aria-label="Public Assembly broadcast screen">
    <header className="public-broadcast-topbar"><div className="public-broadcast-brand"><span className="public-broadcast-mark">KCA</span><div><b>KENYA CHILDREN’S ASSEMBLY</b><small>SAUTI YETU · PUBLIC SESSION DISPLAY</small></div></div><div className="public-broadcast-live"><i/>{sitting?.status==='in_progress'?'HOUSE IN SESSION':(sitting?.status||'NO LIVE SITTING').replaceAll('_',' ').toUpperCase()}</div><button onClick={onClose} aria-label="Close broadcast screen"><X size={19}/><span>Exit display</span></button></header>
    <main className="public-broadcast-main">
      <div className="public-broadcast-title"><div><span className="public-broadcast-kicker">OFFICIAL PUBLIC VIEW</span><h1>{sitting?.title||'Assembly Chamber'}</h1><p>{sitting?.scheduled_at?new Date(sitting.scheduled_at).toLocaleString(): 'No sitting details available'}{sitting?.venue?' · '+sitting.venue:''}</p></div><div className="public-broadcast-time">{new Date(now).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'})}<small>LOCAL TIME · EAT</small></div></div>
      <section className="public-broadcast-stage">
        <div className="public-broadcast-stage-label"><span><Activity size={16}/> FLOOR STATUS</span><span>{data?.attendanceCount||0} DELEGATES CHECKED IN</span></div>
        {data?.floor?<div className="public-broadcast-speaker"><div className="public-broadcast-speaking-indicator"><i/> LIVE FLOOR</div><h2>A delegate has the floor</h2><p>{data.floor.motionTitle||'Assembly proceedings'}</p><div className="public-broadcast-countdown">{formatClock(remaining)}</div><small>REMAINING SPEAKING TIME</small></div>:<div className="public-broadcast-open-floor"><Activity size={34}/><h2>The Assembly floor is open</h2><p>No active speaking turn is currently recorded.</p></div>}
      </section>
      {data?.broadcast?.embedUrl&&<section className="public-video-panel"><div className="public-live-box-title"><MonitorPlay size={17}/><h3>{data?.broadcast?.type==="live"?"Official live video":"Published sitting recording"}</h3><span className="public-archive-label">{data?.broadcast?.type==="live"?"LIVE VIDEO":"RECORDING"}</span></div><div className="public-video-frame"><iframe src={data.broadcast.embedUrl} title="Official Kenya Children’s Assembly video" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowFullScreen loading="lazy" referrerPolicy="strict-origin-when-cross-origin"/></div></section>}{!data?.broadcast?.embedUrl&&<div className="public-video-unavailable"><MonitorPlay size={17}/><span><b>LIVE VIDEO NOT CONNECTED</b><small>The anonymous 3D chamber and official Assembly information remain available.</small></span></div>}<PublicAssemblyChamber3D attendanceCount={data?.attendanceCount||0} floor={data?.floor} agenda={data?.agenda||[]} divisions={data?.divisions||[]}/>
      <section className="public-broadcast-lower">
        <article className="public-broadcast-panel"><div className="public-broadcast-panel-head"><CalendarDays size={19}/><h3>ORDER OF BUSINESS</h3></div>{data?.agenda?.length?data.agenda.slice(0,6).map(item=><div className="public-broadcast-agenda" key={item.id}><span>{String(item.item_number).padStart(2,'0')}</span><b>{item.title}</b></div>):<p className="public-broadcast-muted">No published agenda items.</p>}</article>
        <article className="public-broadcast-panel"><div className="public-broadcast-panel-head"><Vote size={19}/><h3>HOUSE DIVISION</h3></div>{division?<><b className="public-broadcast-motion">{division.motionTitle}</b><div className="public-broadcast-bars">{[['FOR',division.yesCount],['AGAINST',division.noCount],['ABSTAIN',division.abstainCount]].map(([label,value])=><div key={label}><span>{label}</span><b>{value}</b></div>)}</div><p className="public-broadcast-muted">{division.votesCast} votes · division closed</p></>:<p className="public-broadcast-muted">No closed voting results available yet.</p>}</article>
      </section>
      <footer className="public-broadcast-footer"><div><b>CHILDREN’S VOICES. PUBLIC ACCOUNTABILITY.</b><span>Official public information · Individual ballots and delegate controls remain private</span></div><div><RefreshCw size={13}/> Updates automatically</div></footer>
    </main>
  </div>;
}

export default function PublicLiveAssembly(){
  const [data,setData]=useState(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [lastUpdated,setLastUpdated]=useState(null);
  const [broadcast,setBroadcast]=useState(false);
  const [archive,setArchive]=useState([]);
  const [archiveError,setArchiveError]=useState('');
  useEffect(()=>{
    let active=true;
    const load=async()=>{
      try{
        const response=await fetch(API_BASE+'/public/live-assembly',{cache:'no-store'});
        const payload=await response.json().catch(()=>({}));
        if(!response.ok)throw new Error('Live Assembly information is temporarily unavailable.');
        if(active){setData({...payload,receivedAt:Date.now()});setError('');setLastUpdated(new Date());}
      }catch(e){if(active)setError(e.message);}
      finally{if(active)setLoading(false);}
    };
    load();
    const timer=setInterval(load,10000);
    return()=>{active=false;clearInterval(timer);};
  },[]);
  const sitting=data?.sitting;
  const status=sitting?.status?.replaceAll('_',' ')||'No live sitting';
  return <section className="public-live-assembly" id="live-assembly">
    {broadcast&&<BroadcastScreen data={data} onClose={()=>setBroadcast(false)}/>}
    <div className="public-live-assembly-head">
      <div><div className="public-eyebrow">THE ASSEMBLY · LIVE PUBLIC VIEW</div><h2>Follow the House in session.</h2><p>A read-only view of published Assembly business. Delegate controls and individual ballots remain private.</p></div>
      <div className="public-live-head-actions"><span className="public-live-refresh"><RefreshCw size={13}/>{lastUpdated?'Updated '+lastUpdated.toLocaleTimeString():'Connecting…'}</span><button className="public-live-broadcast-button" onClick={()=>setBroadcast(true)}><MonitorPlay size={16}/> Open broadcast screen <Maximize2 size={13}/></button></div>
    </div>
    {loading&&!data?<div className="public-live-empty">Connecting to the Assembly feed…</div>:error&&!data?<div className="public-live-empty">{error}</div>:!sitting?<div className="public-live-empty"><Activity size={23}/><b>No sitting is currently available for public viewing.</b><span>When a sitting is formally published or called to order, its public information will appear here.</span></div>:<>
      <div className="public-live-status-card">
        <div className="public-live-status-top"><span className={sitting.status==='in_progress'?'is-live':'is-scheduled'}><i/>{status}</span><span>{sitting.session_number?'Session '+sitting.session_number:'Assembly sitting'}</span></div>
        <h3>{sitting.title}</h3>
        <div className="public-live-meta"><span><CalendarDays size={14}/>{new Date(sitting.scheduled_at).toLocaleString()}</span>{sitting.venue&&<span>{sitting.venue}</span>}<span><Users size={14}/>{data.attendanceCount} delegates checked in</span></div>
        {data.floor&&<div className="public-live-floor"><span className="public-live-pulse"/><div><b>The floor is active</b><small>{data.floor.motionTitle||'Assembly proceedings'} · A delegate is speaking</small></div><strong><Clock3 size={14}/>{formatClock(data.floor.secondsRemaining)}</strong></div>}
      </div>
      {data.broadcast?.embedUrl&&<section className="public-video-panel"><div className="public-live-box-title"><MonitorPlay size={17}/><h3>{data?.broadcast?.type==="live"?"Official live video":"Published sitting recording"}</h3><span className="public-archive-label">{data?.broadcast?.type==="live"?"LIVE VIDEO":"RECORDING"}</span></div><div className="public-video-frame"><iframe src={data.broadcast.embedUrl} title="Official Kenya Children’s Assembly video" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowFullScreen loading="lazy" referrerPolicy="strict-origin-when-cross-origin"/></div></section>}{!data.broadcast?.embedUrl&&<div className="public-video-unavailable"><MonitorPlay size={17}/><span><b>LIVE VIDEO NOT CONNECTED</b><small>This page is showing the public 3D chamber and published Assembly information only.</small></span></div>}<PublicAssemblyChamber3D attendanceCount={data.attendanceCount||0} floor={data.floor} agenda={data.agenda||[]} divisions={data.divisions||[]}/>
      <div className="public-live-columns">
        <article className="public-live-box"><div className="public-live-box-title"><CalendarDays size={17}/><h3>Published order of business</h3></div>{data.agenda.length?data.agenda.map(item=><div className="public-live-agenda-item" key={item.id}><b>{item.item_number}. {item.title}</b>{item.estimated_minutes&&<small>{item.estimated_minutes} minutes allocated</small>}</div>):<p>No agenda items have been published for this sitting.</p>}</article>
        <article className="public-live-box"><div className="public-live-box-title"><Vote size={17}/><h3>Closed House divisions</h3></div>{data.divisions.length?data.divisions.map((item,index)=><div className="public-live-division" key={item.motionTitle+index}><b>{item.motionTitle}</b><div className="public-live-vote-counts"><span>For <strong>{item.yesCount}</strong></span><span>Against <strong>{item.noCount}</strong></span><span>Abstain <strong>{item.abstainCount}</strong></span></div><small>{item.votesCast} votes recorded · Division closed {new Date(item.closedAt).toLocaleString()}</small></div>):<p>No closed division results are available yet.</p>}</article>
      </div>
      {data.proceedings.length>0&&<article className="public-live-box public-live-proceedings"><div className="public-live-box-title"><Activity size={17}/><h3>Published proceedings</h3></div>{data.proceedings.map(item=><div className="public-live-proceeding" key={item.id}><b>{item.entry_type.replaceAll('_',' ')}</b>{item.motion_title&&<small>{item.motion_title}</small>}<p>{item.content}</p><small>{new Date(item.created_at).toLocaleString()}</small></div>)}</article>}
      {data.minutes&&<details className="public-live-minutes"><summary><FileText size={16}/> Read the signed and published sitting minutes</summary><div><p>{data.minutes.minutes_text}</p><small>Signed by {data.minutes.signer_name} · {new Date(data.minutes.signed_at).toLocaleDateString()} · Published {new Date(data.minutes.published_at).toLocaleDateString()}</small></div></details>}
    </>}
    <section className="public-assembly-archive" id="assembly-archive"><div className="public-assembly-archive-head"><div><span>OFFICIAL RECORDS · ARCHIVE</span><h3>Concluded Assembly proceedings</h3><p>Archived records are separate from the live chamber feed. Only published minutes and proceedings are shown; this archive does not imply that video recordings exist.</p></div><span className="public-archive-label">ARCHIVE · NOT LIVE</span></div>{archiveError?<p className="public-archive-empty">{archiveError}</p>:archive.length?archive.map(item=><details className="public-archive-item" key={item.id}><summary><span><b>{item.title}</b><small>{item.session_number?'Session '+item.session_number+' · ':''}{new Date(item.scheduled_at).toLocaleDateString()} · {item.venue||'Venue not recorded'}</small></span><span className="public-archive-counts">{item.published_proceedings_count||0} proceedings · {item.closed_divisions_count||0} divisions</span></summary><div className="public-archive-detail">{item.published_recording_url&&<p><a className="public-recording-link" href={item.published_recording_url} target="_blank" rel="noreferrer"><MonitorPlay size={15}/> Watch published sitting recording</a></p>}{item.minutes_text?<><h4>Signed sitting minutes</h4><p>{item.minutes_text}</p><small>Signed by {item.signer_name||'Authorised signatory'} · {item.signed_at?new Date(item.signed_at).toLocaleDateString():'Date not recorded'} · Published {item.published_at?new Date(item.published_at).toLocaleDateString():'date not recorded'}</small></>:<p>No signed minutes have been published for this sitting.</p>}</div></details>):<p className="public-archive-empty">No concluded sitting records have been published to the archive yet.</p>}</section>
    <p className="public-live-privacy-note">Public display is limited to published agenda items, formally published proceedings and signed minutes, aggregate results from closed divisions, and attendance totals. Individual votes and delegate identity details are not displayed.</p>
  </section>;
}
