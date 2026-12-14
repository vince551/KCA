import React,{useEffect,useState} from 'react';
import {Activity,CalendarDays,Clock3,Users,Vote,FileText,RefreshCw} from 'lucide-react';

const API_BASE=(import.meta.env.VITE_API_BASE_URL||'https://sauti-yetu-dev-api.onrender.com').replace(/\/$/,'');

export default function PublicLiveAssembly(){
  const [data,setData]=useState(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(true);
  const [lastUpdated,setLastUpdated]=useState(null);
  useEffect(()=>{
    let active=true;
    const load=async()=>{
      try{
        const response=await fetch(API_BASE+'/public/live-assembly',{cache:'no-store'});
        const payload=await response.json().catch(()=>({}));
        if(!response.ok)throw new Error('Live Assembly information is temporarily unavailable.');
        if(active){setData(payload);setError('');setLastUpdated(new Date());}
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
    <div className="public-live-assembly-head">
      <div><div className="public-eyebrow">THE ASSEMBLY · LIVE PUBLIC VIEW</div><h2>Follow the House in session.</h2><p>A read-only view of published Assembly business. Delegate controls and individual ballots remain private.</p></div>
      <span className="public-live-refresh"><RefreshCw size={13}/>{lastUpdated?'Updated '+lastUpdated.toLocaleTimeString():'Connecting…'}</span>
    </div>
    {loading&&!data?<div className="public-live-empty">Connecting to the Assembly feed…</div>:error&&!data?<div className="public-live-empty">{error}</div>:!sitting?<div className="public-live-empty"><Activity size={23}/><b>No sitting is currently available for public viewing.</b><span>When a sitting is formally published or called to order, its public information will appear here.</span></div>:<>
      <div className="public-live-status-card">
        <div className="public-live-status-top"><span className={sitting.status==='in_progress'?'is-live':'is-scheduled'}><i/>{status}</span><span>{sitting.session_number?'Session '+sitting.session_number:'Assembly sitting'}</span></div>
        <h3>{sitting.title}</h3>
        <div className="public-live-meta"><span><CalendarDays size={14}/>{new Date(sitting.scheduled_at).toLocaleString()}</span>{sitting.venue&&<span>{sitting.venue}</span>}<span><Users size={14}/>{data.attendanceCount} delegates checked in</span></div>
        {data.floor&&<div className="public-live-floor"><span className="public-live-pulse"/><div><b>The floor is active</b><small>{data.floor.motionTitle||'Assembly proceedings'} · A delegate is speaking</small></div><strong><Clock3 size={14}/>{Math.floor(data.floor.secondsRemaining/60)}:{String(data.floor.secondsRemaining%60).padStart(2,'0')}</strong></div>}
      </div>
      <div className="public-live-columns">
        <article className="public-live-box"><div className="public-live-box-title"><CalendarDays size={17}/><h3>Published order of business</h3></div>{data.agenda.length?data.agenda.map(item=><div className="public-live-agenda-item" key={item.id}><b>{item.item_number}. {item.title}</b>{item.estimated_minutes&&<small>{item.estimated_minutes} minutes allocated</small>}</div>):<p>No agenda items have been published for this sitting.</p>}</article>
        <article className="public-live-box"><div className="public-live-box-title"><Vote size={17}/><h3>Closed House divisions</h3></div>{data.divisions.length?data.divisions.map((item,index)=><div className="public-live-division" key={item.motionTitle+index}><b>{item.motionTitle}</b><div className="public-live-vote-counts"><span>For <strong>{item.yesCount}</strong></span><span>Against <strong>{item.noCount}</strong></span><span>Abstain <strong>{item.abstainCount}</strong></span></div><small>{item.votesCast} votes recorded · Division closed {new Date(item.closedAt).toLocaleString()}</small></div>):<p>No closed division results are available yet.</p>}</article>
      </div>
      {data.proceedings.length>0&&<article className="public-live-box public-live-proceedings"><div className="public-live-box-title"><Activity size={17}/><h3>Published proceedings</h3></div>{data.proceedings.map(item=><div className="public-live-proceeding" key={item.id}><b>{item.entry_type.replaceAll('_',' ')}</b>{item.motion_title&&<small>{item.motion_title}</small>}<p>{item.content}</p><small>{new Date(item.created_at).toLocaleString()}</small></div>)}</article>}
      {data.minutes&&<details className="public-live-minutes"><summary><FileText size={16}/> Read the signed and published sitting minutes</summary><div><p>{data.minutes.minutes_text}</p><small>Signed by {data.minutes.signer_name} · {new Date(data.minutes.signed_at).toLocaleDateString()} · Published {new Date(data.minutes.published_at).toLocaleDateString()}</small></div></details>}
    </>}
    <p className="public-live-privacy-note">Public display is limited to published agenda items, formally published proceedings and signed minutes, aggregate results from closed divisions, and attendance totals. Individual votes and delegate identity details are not displayed.</p>
  </section>;
}
