import React, { useEffect, useState } from 'react';
import {
  ArrowRight, Menu, X, Landmark, ShieldCheck, Users, MessageCircle,
  Handshake, CalendarDays, FileText, HeartHandshake, ChevronRight,
  Globe2, BookOpen, Megaphone, Accessibility, LockKeyhole
} from 'lucide-react';
import './public-landing.css';
import PublicReportCentre from './PublicReportCentre.jsx';
import PublicResolutionsRegister from './PublicResolutionsRegister.jsx';
import PublicParticipationPortal from './PublicParticipationPortal.jsx';
import PublicLiveAssembly from './PublicLiveAssembly.jsx';
import './public-live-assembly.css';

const API_BASE=(import.meta.env.VITE_API_BASE_URL||'https://sauti-yetu-dev-api.onrender.com').replace(/\/$/,'');

const pillars = [
  { number:'01', icon:Landmark, title:'Official Assembly Hall', text:'A structured space for verified delegates to prepare for sittings, follow Assembly business and access approved records.', link:'Explore the Assembly' },
  { number:'02', icon:MessageCircle, title:'Open Child Participation', text:'A welcoming route for children across Mombasa County to raise ideas, share community priorities and take part in consultations.', link:'Make your voice heard' },
  { number:'03', icon:Handshake, title:'Shared Advocacy & Accountability', text:'A transparent journey from children’s contributions to review, referral, stakeholder response and follow-up.', link:'See how action is tracked' }
];

export default function PublicLanding({ onEnterWorkspace, onRegister }) {
  const [menuOpen,setMenuOpen]=useState(false);
  const [publicInfo,setPublicInfo]=useState({sittings:[],agenda:[],voices:[],documents:[],stakeholderUpdates:[],resolutions:[],annualReports:[],consultations:[]});
  const [infoLoading,setInfoLoading]=useState(true);
  const [infoError,setInfoError]=useState('');
  useEffect(()=>{let active=true;Promise.all([fetch(API_BASE+'/public/information'),fetch(API_BASE+'/public/accountability-reports'),fetch(API_BASE+'/public/consultations')]).then(async([infoResponse,reportsResponse,consultationsResponse])=>{if(!infoResponse.ok)throw new Error('Public information is temporarily unavailable.');if(!reportsResponse.ok)throw new Error('Public annual reports are temporarily unavailable.');if(!consultationsResponse.ok)throw new Error('Public consultations are temporarily unavailable.');return [await infoResponse.json(),await reportsResponse.json(),await consultationsResponse.json()];}).then(([data,reports,consultations])=>{if(active)setPublicInfo({sittings:data.sittings||[],agenda:data.agenda||[],voices:data.voices||[],documents:data.documents||[],stakeholderUpdates:data.stakeholderUpdates||[],resolutions:data.resolutions||[],annualReports:reports.reports||[],consultations:consultations.consultations||[]});}).catch(error=>{if(active)setInfoError(error.message);}).finally(()=>{if(active)setInfoLoading(false);});return()=>{active=false;};},[]);
  const downloadPublicDocument=async document=>{try{const response=await fetch(API_BASE+'/public/documents/'+document.id+'/download');const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Download is unavailable.');window.location.assign(data.download.url);}catch(error){setInfoError(error.message);}};
  const closeMenu=()=>setMenuOpen(false);
  const go=(id)=>{closeMenu();document.getElementById(id)?.scrollIntoView({behavior:'smooth',block:'start'});};
  return <div className="public-site">
    <a className="public-skip-link" href="#home">Skip to main content</a>
    <div className="public-topline"><span><Globe2 size={13}/> MOMBASA COUNTY · KENYA</span><span>Children’s participation. Shared responsibility.</span></div>
    <header className="public-header">
      <a className="public-brand" href="#home" onClick={closeMenu} aria-label="MCCeAS Sauti Yetu home">
        <span className="public-brand-mark"><Landmark size={25}/></span>
        <span className="public-brand-copy"><strong>MCCeAS</strong><small>SAUTI YETU</small></span>
      </a>
      <button className="public-menu-toggle" onClick={()=>setMenuOpen(!menuOpen)} aria-label={menuOpen?'Close menu':'Open menu'} aria-expanded={menuOpen} aria-controls="public-navigation">{menuOpen?<X/>:<Menu/>}</button>
      <nav id="public-navigation" className={menuOpen?'public-nav open':'public-nav'} aria-label="Main navigation">
        <button onClick={()=>go('home')}>Home</button><button onClick={()=>go('about')}>About</button><button onClick={()=>go('pillars')}>How it works</button><button onClick={()=>go('participate')}>Participation</button><button onClick={()=>go('live-assembly')}>Live Assembly</button><button onClick={()=>go('updates')}>Updates</button><button onClick={()=>go('resolutions')}>Resolutions</button><button onClick={()=>go('annual-reports')}>Annual reports</button><button onClick={()=>go('safety')}>Safety</button>
        <button className="public-nav-login" onClick={()=>{closeMenu();onEnterWorkspace();}}>Secure sign in <ArrowRight size={15}/></button>
      </nav>
    </header>

    <main id="home">
      <section className="public-hero">
        <div className="public-hero-copy">
          <div className="public-kicker"><span/> A DIGITAL SPACE FOR CHILDREN’S VOICES</div>
          <h1>Our voices.<br/><em>Our county. Our future.</em></h1>
          <p className="public-hero-lede">A digital platform for children's representation, participation and accountability across Mombasa County.</p>
          <div className="public-hero-actions">
            <button className="public-button primary" onClick={onRegister}>Participate <ArrowRight size={17}/></button>
            <button className="public-button secondary" onClick={()=>go('pillars')}>Discover the platform</button>
          </div>
          <div className="public-hero-note"><ShieldCheck size={17}/> Designed around dignity, safety and meaningful participation.</div>
        </div>
        <div className="public-hero-visual" aria-label="Illustration representing children’s participation">
          <div className="public-orbit orbit-a"/><div className="public-orbit orbit-b"/>
          <div className="public-seal"><Landmark size={53}/><strong>SAUTI<br/>YETU</strong><small>MCCeAS</small></div>
          <div className="public-float float-one"><Users size={17}/><span><b>Representation</b><small>Children’s Assembly</small></span></div>
          <div className="public-float float-two"><MessageCircle size={17}/><span><b>Participation</b><small>Every voice matters</small></span></div>
          <div className="public-hero-caption">MOMBASA COUNTY CHILDREN E-ASSEMBLY</div>
        </div>
        <div className="public-hero-bottom"><span>01 / REPRESENTATION</span><span>02 / PARTICIPATION</span><span>03 / ACCOUNTABILITY</span></div>
      </section>

      <section className="public-intro" id="about">
        <div><div className="public-eyebrow">ABOUT THE PLATFORM</div><h2>A place for children to be heard — and taken seriously.</h2></div>
        <div className="public-intro-copy"><p>MCCeAS is the institutional platform identity. Sauti Yetu is the digital experience that brings Assembly information, open participation and accountability pathways together.</p><p>The first phase is focused on Mombasa County. Public participation is distinct from the formal responsibilities and voting rights of verified Assembly delegates.</p><button className="public-text-link" onClick={()=>go('pillars')}>Explore the three pillars <ArrowRight size={16}/></button></div>
      </section>

      <section className="public-pillars" id="pillars">
        <div className="public-section-heading"><div><div className="public-eyebrow">ONE PLATFORM · THREE PATHWAYS</div><h2>How Sauti Yetu works</h2></div><p>Different ways to engage, connected by one commitment: children’s voices deserve a meaningful response.</p></div>
        <div className="public-pillar-grid">{pillars.map(item=><article className="public-pillar-card" key={item.number}><div className="public-pillar-top"><span>{item.number}</span><item.icon size={23}/></div><h3>{item.title}</h3><p>{item.text}</p><button onClick={item.number==='01'?onEnterWorkspace:()=>go(item.number==='02'?'participate':'updates')}>{item.link}<ArrowRight size={15}/></button></article>)}</div>
      </section>

      <PublicParticipationPortal agenda={publicInfo.agenda} sittings={publicInfo.sittings} consultations={publicInfo.consultations} loading={infoLoading} error={infoError} onRegister={onRegister} onSignIn={onEnterWorkspace} />

      <PublicLiveAssembly />

      <section className="public-updates" id="updates">
        <div className="public-section-heading"><div><div className="public-eyebrow">STAY INFORMED</div><h2>Assembly information & updates</h2></div><span className="public-info-label">PUBLIC INFORMATION</span></div>
        <div className="public-update-grid">
          <article className="public-update-card"><span className="public-update-icon"><CalendarDays size={20}/></span><div><small>ASSEMBLY CALENDAR</small><h3>Upcoming sittings and activities</h3><p>Access the Assembly calendar and check the status of published activities.</p></div><button onClick={onEnterWorkspace}>Open calendar <ChevronRight size={16}/></button></article>
          <article className="public-update-card"><span className="public-update-icon"><FileText size={20}/></span><div><small>PUBLIC RECORDS</small><h3>Documents and Assembly records</h3><p>Find approved public documents, reports and records when they are published.</p></div><button onClick={onEnterWorkspace}>Explore records <ChevronRight size={16}/></button></article>
          <article className="public-update-card"><span className="public-update-icon"><HeartHandshake size={20}/></span><div><small>CHILDREN’S PRIORITIES</small><h3>From participation to follow-up</h3><p>Understand how issues may be reviewed, referred and tracked for a response.</p></div><button onClick={()=>go('pillars')}>See the process <ChevronRight size={16}/></button></article>
        </div>
        <div className="public-live-grid">
          <section className="public-live-panel"><div className="public-live-heading"><CalendarDays size={17}/><h3>Published sitting calendar</h3></div>{infoLoading?<p>Loading approved information…</p>:publicInfo.sittings.length?publicInfo.sittings.map(s=><article className="public-live-item" key={s.id}><b>{s.title}</b><small>{new Date(s.scheduled_at).toLocaleString()} · {s.venue||'Venue to be confirmed'} · {s.status.replaceAll('_',' ')}</small>{publicInfo.agenda.some(a=>a.sitting_id===s.id)&&<small>Published order paper: {publicInfo.agenda.filter(a=>a.sitting_id===s.id).map(a=>a.title).join(' · ')}</small>}</article>):<p>{infoError||'No sitting information has been formally published yet.'}</p>}</section>
          <section className="public-live-panel"><div className="public-live-heading"><MessageCircle size={17}/><h3>Children’s published priorities</h3></div>{infoLoading?<p>Loading approved contributions…</p>:publicInfo.voices.length?publicInfo.voices.map(v=><article className="public-live-item" key={v.id}><div><b>{v.title}</b><small>{v.theme.replaceAll('_',' ')} · {[v.ward,v.sub_county,v.county].filter(Boolean).join(', ')||'Mombasa County'}</small></div></article>):<p>{infoError||'No contributions have been approved for public release yet.'}</p>}</section>
          <section className="public-live-panel"><div className="public-live-heading"><FileText size={17}/><h3>Published official documents</h3></div>{infoLoading?<p>Loading approved documents…</p>:publicInfo.documents.length?publicInfo.documents.map(d=><article className="public-live-item" key={d.id}><div><b>{d.title}</b><small>{d.sitting_title||'MCCeAS'} · {d.document_type.replaceAll('_',' ')} · {(Number(d.byte_size)/1024/1024).toFixed(2)} MB</small></div><button onClick={()=>downloadPublicDocument(d)}>Download PDF <ArrowRight size={14}/></button></article>):<p>{infoError||'No official documents have been approved for public release yet.'}</p>}</section>
          <section className="public-live-panel"><div className="public-live-heading"><Handshake size={17}/><h3>Stakeholder action updates</h3></div>{infoLoading?<p>Loading approved stakeholder updates…</p>:publicInfo.stakeholderUpdates.length?publicInfo.stakeholderUpdates.map(u=><article className="public-live-item" key={u.id}><div><b>{u.motion_title}</b><small>{u.resolution_number} · {u.organisation} · {u.status.replaceAll('_',' ')}</small><p>{u.public_summary}</p><small>{new Date(u.created_at).toLocaleDateString()}</small></div></article>):<p>{infoError||'No stakeholder updates have been approved for public release yet.'}</p>}</section>
          <section className="public-live-panel public-resolution-panel"><div className="public-live-heading"><Landmark size={17}/><h3>Issued Assembly resolutions</h3></div>{infoLoading?<p>Loading approved resolutions…</p>:publicInfo.resolutions.length?publicInfo.resolutions.map(r=>{const total=Number(r.assigned_actions)||0,done=Number(r.completed_actions)||0,overdue=Number(r.overdue_actions)||0,percent=total?Math.round(done/total*100):0;return <article className="public-live-item public-resolution-item" key={r.resolution_number}><div><b>{r.resolution_number} · {r.motion_title}</b><small>{r.sitting_title} · {String(r.result||'').replaceAll('_',' ')} · Issued {r.approved_at?new Date(r.approved_at).toLocaleDateString():'date pending'}</small><div className="public-resolution-progress"><span style={{width:percent+'%'}}/></div><small>{done} of {total} assigned actions completed · {overdue} overdue · {Number(r.published_updates)||0} approved progress summaries</small></div></article>}):<p>{infoError||'No formally issued resolutions have been published yet.'}</p>}</section>
          <section className="public-live-panel public-resolution-panel"><div className="public-live-heading"><FileText size={17}/><h3>Official Assembly annual reports</h3></div>{infoLoading?<p>Loading published annual reports…</p>:publicInfo.annualReports.length?publicInfo.annualReports.map(report=>{const resolutions=report.report_snapshot?.resolutions||[],actions=report.report_snapshot?.implementation||[],votes=resolutions.reduce((sum,item)=>sum+Number(item.votes_cast||0),0),passed=resolutions.filter(item=>item.result==="passed").length;return <article className="public-live-item" key={report.id}><div><b>{report.title}</b><small>{String(report.period_from).slice(0,10)} to {String(report.period_to).slice(0,10)} · Published {new Date(report.published_at).toLocaleDateString()}</small><p>{report.foreword}</p><div className="public-resolution-progress"><span style={{width:(resolutions.length?Math.round(passed/resolutions.length*100):0)+"%"}}/></div><small>{resolutions.length} resolutions · {passed} passed · {votes} votes recorded · {actions.length} implementation actions</small><details><summary>Read report contents</summary><h4>Assembly resolutions</h4>{resolutions.length?resolutions.map((item,index)=><div className="public-live-item" key={item.resolution_number||index}><b>{item.resolution_number} · {item.motion_title}</b><small>{item.sitting_title} · {item.result==="passed"?"Passed":"Not passed"} · {item.votes_cast||0} votes ({item.votes_in_favour||0} in favour, {item.votes_against||0} against, {item.abstentions||0} abstentions)</small></div>):<p>No resolution records were included in this reporting period.</p>}<h4>Published implementation updates</h4>{actions.length?actions.map((item,index)=><div className="public-live-item" key={item.resolution_number+"-"+index}><b>{item.resolution_number} · {item.organisation}</b><small>{item.motion_title} · Deadline: {item.due_at?new Date(item.due_at).toLocaleDateString():"Not set"} · {item.published_status||"No published update"}</small><p>{item.public_summary||"No public progress summary was available when the report was archived."}</p></div>):<p>No implementation records were included in this reporting period.</p>}<p className="public-data-note">This report is an archived Assembly record. Published stakeholder updates are reported information and are not independently verified impact assessments.</p></details></div></article>}):<p>{infoError||"No annual accountability reports have been approved for public release yet."}</p>}</section>
        </div>
        <p className="public-data-note"><span/> Only information approved for public release is published here. Sitting dates, Assembly records and stakeholder updates appear after formal confirmation.</p>
      </section>

      <PublicResolutionsRegister resolutions={publicInfo.resolutions} updates={publicInfo.stakeholderUpdates} loading={infoLoading} error={infoError} />

      <PublicReportCentre />

      <section className="public-safety" id="safety">
        <div className="public-safety-icon"><LockKeyhole size={24}/></div>
        <div><div className="public-eyebrow">SAFETY & PRIVACY FIRST</div><h2>Children’s safety is not an afterthought.</h2><p>Share only information needed for participation. Contributions remain restricted to authorised reviewers until an approved, de-identified summary is published. Protection-related concerns are handled in a separate restricted review pathway and are never published. This platform is not an emergency response service. If someone is in immediate danger, contact a trusted adult or an appropriate local emergency service.</p><p className="public-safety-note">Before real-world onboarding, the Assembly must approve its safeguarding lead, referral directory, escalation timelines, privacy and retention schedule, and complaints pathway. Do not submit highly sensitive disclosures through the platform until those arrangements are formally in place.</p></div>
        <button className="public-text-link" onClick={onEnterWorkspace}>Read safety guidance <ArrowRight size={16}/></button>
      </section>
      <section className="public-privacy" id="privacy">
        <div className="public-eyebrow">INFORMATION & ACCOUNTABILITY</div>
        <h2>What information does the platform use?</h2>
        <div className="public-privacy-grid">
          <article><h3>Participation accounts</h3><p>Account name or display name, age, school and county location details are used to support participation. Gender is optional. Child login credentials are stored as secure hashes, not readable passwords.</p></article>
          <article><h3>Voices and follow-up</h3><p>Contributions, review decisions, referrals and stakeholder responses are used to track issues and institutional follow-up. Stakeholder comments remain restricted; only a separate de-identified summary approved by a Clerk is published. Safeguarding disclosures are never published.</p></article>
          <article><h3>Formal Assembly records</h3><p>Verified delegate attendance, motions, voting records, resolutions and approved documents are restricted to the roles authorised to access them. Official actions are recorded in an audit trail.</p></article>
        </div>
        <p className="public-privacy-note">A formal privacy notice, retention periods, access and correction process, complaint route and responsible data-protection contacts must be approved by the institution before real children’s information is collected. This information page is not a substitute for that approved policy.</p>
      </section>
    </main>

    <footer className="public-footer">
      <div className="public-footer-main"><div className="public-brand footer-brand"><span className="public-brand-mark"><Landmark size={23}/></span><span className="public-brand-copy"><strong>MCCeAS</strong><small>SAUTI YETU</small></span></div><p>A digital platform for children's representation, participation and accountability.</p><div className="public-footer-links"><button onClick={()=>go('about')}>About</button><button onClick={()=>go('pillars')}>How it works</button><button onClick={()=>go('annual-reports')}>Annual reports</button><button onClick={()=>go('safety')}>Safety</button><button onClick={()=>go('privacy')}>Privacy information</button><button onClick={onEnterWorkspace}>Secure sign in</button></div></div>
      <div className="public-footer-bottom"><span>© {new Date().getFullYear()} MCCeAS · Sauti Yetu</span><span>Mombasa County, Kenya</span></div>
      <div className="public-disclaimer"><Accessibility size={14}/> MCCeAS supports digital participation and Assembly workflows. It does not replace recognised Assembly structures or confer public authority on unverified accounts.</div>
    </footer>
  </div>;
}
