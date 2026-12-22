import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity, ArrowRight, Bell, BookOpen, CalendarDays, Check, ChevronDown,
  ChevronRight, CircleHelp, ClipboardList, FileText, Flag, Handshake,
  HeartHandshake, Home, Landmark, Menu, MessageCircle, Plus, Search,
  ShieldCheck, Sparkles, Users, Vote, X, Send, Clock3, MapPin, LogOut,
  PanelLeftClose, UserCheck, UserCog
} from 'lucide-react';
import { agenda, motions as initialMotions, forums as initialForums, members } from './data';
import PublicLanding from './PublicLanding.jsx';
import ChildRegistration from './ChildRegistration.jsx';
import OperationsCentre from './OperationsCentre.jsx';
import ProfileCentre from './ProfileCentre.jsx';
import CommitteeWorkspace from './CommitteeWorkspace.jsx';
import PetitionWorkspace from './PetitionWorkspace.jsx';
import CoordinatorConsentReview from './CoordinatorConsentReview.jsx';

const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'https://sauti-yetu-dev-api.onrender.com').replace(/\/$/, '');
const roleLabels = { public_child: 'Child participant', delegate: 'Assembly delegate', speaker: 'Assembly speaker', clerk: 'Assembly clerk', coordinator: 'Coordinator', stakeholder: 'Stakeholder', admin: 'Administrator', secretariat: 'Secretariat reviewer' };
const roleHome = { public_child: 'My Consultations', delegate: 'Assembly Operations', speaker: 'Assembly Operations', clerk: 'Assembly Operations', coordinator: 'Voice Review & Fast-Track', stakeholder: 'Stakeholder Response', admin: 'Administration', secretariat: 'Visitor Gallery Management' };


const navGroups = [
  { label: 'ASSEMBLY WORKSPACE', items: [
    ['Voices & Feedback', MessageCircle, 'proposals:read'],
    ['My Consultations', MessageCircle, 'consultations:respond'],
    ['Consultation Management', ClipboardList, 'consultations:manage'],
    ['Voice Review & Fast-Track', Flag, 'concerns:triage'],
    ['Safeguarding Referrals', ShieldCheck, 'safeguarding:refer'],
    ['Assembly Operations', ClipboardList, 'assembly:read'],
    ['Assembly Sittings', CalendarDays, 'assembly:read'],
    ['Motions & Voting', Vote, 'motions:read'],
    ['Assembly Hall', Landmark, 'assembly:read'],
    ['Visitor Gallery Management', Users, 'gallery:manage'],
    ['Committee Workspace', Users, 'committees:read_own'],
    ['Petition Register', FileText, 'petitions:create'],
    ['Stakeholder Response', Handshake, 'stakeholder:assignments:read'],
    ['Stakeholder Update Review', FileText, 'stakeholder:updates:review'],
    ['Official Documents', FileText, 'documents:read']
  ]},
  { label: 'GOVERNANCE & OVERSIGHT', items: [
    ['My Profile', UserCog, 'profile:read_own'],
    ['Delegate Verification', UserCheck, 'delegates:verify'], ['Guardian Consent & Child Accounts', ShieldCheck, 'children:review'], ['Stakeholder Follow-up', Handshake, 'assignments:read'], ['Participation Monitoring', Activity, 'impact:read'], ['Coordinator Reports', FileText, 'impact:read'], ['Impact & Monitoring', Activity, 'impact:read'], ['Administrator Succession', ShieldCheck, 'profile:read_own'], ['Administration', UserCog, 'accounts:manage']
  ]}
];

function App() {
  const [experience, setExperience] = useState('public');
  const [active, setActive] = useState('Overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);
  const [recoveryForm, setRecoveryForm] = useState({identifier:'',token:'',newCredential:''});
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryError, setRecoveryError] = useState('');
  const [loginMode, setLoginMode] = useState('child');
  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [csrfToken, setCsrfToken] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [role, setRole] = useState('Assembly Secretariat');
  const [accountRole, setAccountRole] = useState('');
  const [permissions, setPermissions] = useState([]);
  const [name, setName] = useState('Guest');
  const [modal, setModal] = useState('');
  const [search, setSearch] = useState('');
  const [motions, setMotions] = useState(initialMotions);
  const [forums, setForums] = useState(initialForums);
  const [notice, setNotice] = useState('');
  const [proposal, setProposal] = useState('');
  const [proposalTitle, setProposalTitle] = useState('');
  const [selectedMotion, setSelectedMotion] = useState(null);
  const [notifications,setNotifications]=useState([]);
  const [unreadNotifications,setUnreadNotifications]=useState(0);
  const [notificationsOpen,setNotificationsOpen]=useState(false);

  const filteredMembers = useMemo(() => members.filter(m => (m.name + m.ward).toLowerCase().includes(search.toLowerCase())), [search]);

  const notify = (message) => { setNotice(message); window.setTimeout(() => setNotice(''), 3200); };
  const loadNotifications=async()=>{try{const response=await fetch(API_BASE+'/auth/operations/notifications',{credentials:'include'});if(!response.ok)return;const data=await response.json();setNotifications(data.notifications||[]);setUnreadNotifications(data.unreadCount||0);}catch{}};
  const markNotificationRead=async id=>{try{const response=await fetch(API_BASE+'/auth/operations/notifications/'+id+'/read',{method:'PATCH',credentials:'include',headers:{'x-csrf-token':csrfToken}});if(response.ok)await loadNotifications();}catch{}};
  const markAllNotificationsRead=async()=>{try{const response=await fetch(API_BASE+'/auth/operations/notifications/read-all',{method:'POST',credentials:'include',headers:{'x-csrf-token':csrfToken}});if(response.ok)await loadNotifications();}catch{}};
  useEffect(()=>{if(!signedIn)return;loadNotifications();const timer=window.setInterval(loadNotifications,60000);return()=>window.clearInterval(timer);},[signedIn,csrfToken]);
  const canAccess = (permission) => permissions.includes(permission) || (!signedIn && ['workspace:read', 'forums:read', 'proposals:read', 'proposals:create'].includes(permission));
  const navigate = (page) => {
    const permission = navGroups.flatMap(group => group.items).find(item => item[0] === page)?.[2];
    if (permission && !canAccess(permission)) { notify('Your account does not have access to that section.'); return; }
    setActive(page); setSidebarOpen(false); setSearch('');
  };

  useEffect(() => {
    let mounted = true;
    fetch(API_BASE + '/auth/me', { credentials: 'include' })
      .then(async response => response.ok ? response.json() : null)
      .then(data => {
        if (!mounted || !data?.user) return;
        setName(data.user.name || 'Sauti Yetu user');
        setRole(roleLabels[data.user.role] || 'Account holder');
        setAccountRole(data.user.role || '');
        setPermissions(Array.isArray(data.user.permissions) ? data.user.permissions : ['workspace:read', 'forums:read', 'proposals:read', 'proposals:create']);
        setCsrfToken(data.csrfToken || '');
        setSignedIn(true);
        setActive(roleHome[data.user.role] || 'Voices & Feedback');
        setExperience('workspace');
      })
      .catch(() => {});
    return () => { mounted = false; };
  }, []);

  const handleLogin = async (event) => {
    event.preventDefault();
    setAuthBusy(true);
    setAuthError('');
    try {
      const response = await fetch(API_BASE + '/auth/login', {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identifier: loginUsername.trim(), secret: loginPassword, accountType: loginMode })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const messages = { authentication_not_configured: 'Sign-in is not configured on the server yet.', authentication_unavailable: 'The authentication service is temporarily unavailable.', too_many_attempts: 'Too many sign-in attempts. Please wait before trying again.', invalid_credentials_or_pending_account: 'The username or password is incorrect, or the account is not active.' };
        throw new Error(messages[data.error] || 'We could not sign you in. Check your details and try again.');
      }
      setName(data.user?.name || 'Sauti Yetu user');
      setRole(roleLabels[data.user?.role] || 'Account holder');
      setAccountRole(data.user?.role || '');
      setPermissions(Array.isArray(data.user?.permissions) ? data.user.permissions : ['workspace:read', 'forums:read', 'proposals:read', 'proposals:create']);
      setCsrfToken(data.csrfToken || '');
      setSignedIn(true);
      setActive(roleHome[data.user?.role] || 'Voices & Feedback');
      setExperience('workspace');
      setLoginPassword('');
      setShowLogin(false);
      notify('You are signed in securely.');
    } catch (error) { setAuthError(error.message || 'Unable to connect to the authentication service.'); }
    finally { setAuthBusy(false); }
  };

  const handleRecovery=async event=>{
    event.preventDefault();setRecoveryBusy(true);setRecoveryError('');
    try{
      const response=await fetch(API_BASE+'/auth/credentials/recover',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(recoveryForm)});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error==='recovery_token_invalid'?'The recovery token is invalid, expired or already used.':data.error||'Credential recovery could not be completed.');
      setRecoveryForm({identifier:'',token:'',newCredential:''});setShowRecovery(false);setShowLogin(true);notify('Credential reset. Sign in using your new credential.');
    }catch(error){setRecoveryError(error.message);}finally{setRecoveryBusy(false);}
  };

  const handleLogout = async () => {
    if (!signedIn) { setShowLogin(true); return; }
    try {
      const response = await fetch(API_BASE + '/auth/logout', { method: 'POST', credentials: 'include', headers: { 'x-csrf-token': csrfToken } });
      if (!response.ok && response.status !== 401) throw new Error('Could not end your session. Please try again.');
      setSignedIn(false); setCsrfToken(''); setName('Guest'); setRole('Assembly workspace'); setAccountRole(''); setPermissions([]);
      setLoginUsername(''); setLoginPassword(''); setExperience('public'); setActive('Overview');
      notify('You have signed out.');
    } catch (error) { notify(error.message || 'Sign-out failed. Please try again.'); }
  };
  const submitProposal = async (e) => {
    e.preventDefault();
    if (!signedIn || !proposalTitle.trim() || !proposal.trim()) return;
    try {
      const response = await fetch(API_BASE + '/auth/operations/voices', {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ theme: 'other', title: proposalTitle.trim(), description: proposal.trim() })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Your contribution could not be submitted.');
      setProposal(''); setProposalTitle(''); setModal('');
      notify('Your contribution has been submitted for review.');
    } catch (error) {
      notify(error.message || 'Your contribution could not be submitted.');
    }
  };

  const pageTitle = active === 'Overview' ? 'Good afternoon' : active;
  const pageDescription = active === 'Overview'
    ? 'Here is what is happening across the Mombasa County Children E-Assembly.'
    : descriptions[active] || 'A shared space for children to participate, deliberate and follow up on issues that matter.';

  if (experience === 'public') return <PublicLanding onEnterWorkspace={() => { setExperience('workspace'); setShowLogin(true); }} onRegister={() => { setExperience('workspace'); setModal('register'); }} />;

  return <div className="app-shell">
    <a className="skip-link" href="#main-content">Skip to main content</a>
    <aside className={`sidebar ${sidebarOpen ? 'sidebar-open' : ''}`}>
      <div className="brand">
        <div className="brand-mark"><Landmark size={23}/></div>
        <div><strong>MCCeAS</strong><span>SAUTI YETU · MOMBASA</span></div>
        <button className="icon-btn sidebar-close" onClick={() => setSidebarOpen(false)} aria-label="Close menu"><X size={18}/></button>
      </div>
      <div className="workspace-label">DIGITAL ASSEMBLY</div>
      <div className="profile-switch">
        <div className="profile-avatar">{signedIn ? name.split(' ').map(part=>part[0]).join('').slice(0,2).toUpperCase() : 'SY'}</div><div className="profile-copy"><b>{signedIn ? name : 'Assembly workspace'}</b><span>{signedIn ? role : 'Secure access required'}</span></div><ChevronDown size={15}/>
      </div>
      <nav className="side-nav">
        {navGroups.map(group => {
          const allowedItems = group.items.filter(([label, , permission]) => canAccess(permission) && !(accountRole === 'coordinator' && label === 'Impact & Monitoring'));
          if (!allowedItems.length) return null;
          return <div className="nav-group" key={group.label}>
            <p>{group.label}</p>
            {allowedItems.map(([label, Icon]) => <button key={label} onClick={() => navigate(label)} className={active === label ? 'nav-link active' : 'nav-link'} aria-current={active===label?'page':undefined}><Icon size={18}/><span>{label}</span>{label === 'Open Forums' && <span className="nav-count">3</span>}</button>)}
          </div>;
        })}
      </nav>
      <div className="sidebar-bottom">
        <div className="safety-card"><div className="safety-icon"><ShieldCheck size={18}/></div><b>Your voice matters</b><p>Speak up respectfully. Your safety and privacy come first.</p><button onClick={() => setModal('safety')}>Safety guidelines <ArrowRight size={13}/></button></div>
        <div className="sidebar-foot"><span className="online-dot"/> MCCeAS secure workspace</div>
      </div>
    </aside>
    {sidebarOpen && <button className="mobile-scrim" onClick={() => setSidebarOpen(false)} aria-label="Close navigation"/>}
    <main className="main-area" id="main-content">
      <header className="topbar">
        <div className="top-left"><button className="icon-btn menu-btn" onClick={() => setSidebarOpen(true)} aria-label="Open menu"><Menu size={20}/></button><div className="crumb">MCCeAS <ChevronRight size={14}/><b>{active}</b></div></div>
        <div className="top-actions"><div className="session-pill"><span/> SECURE SESSION</div><div className="notification-wrap"><button className="icon-btn notification-btn" onClick={()=>setNotificationsOpen(value=>!value)} aria-label="Notifications" aria-expanded={notificationsOpen}><Bell size={19}/>{unreadNotifications>0&&<i/>}{unreadNotifications>0&&<span className="notification-count">{unreadNotifications>99?"99+":unreadNotifications}</span>}</button>{notificationsOpen&&<div className="notification-panel"><div className="notification-panel-head"><div><b>Notifications</b><small>{unreadNotifications} unread</small></div><button type="button" onClick={markAllNotificationsRead} disabled={!unreadNotifications}>Mark all read</button></div><div className="notification-list">{notifications.length?notifications.map(item=><button type="button" className={item.read_at?"notification-item":"notification-item unread"} key={item.id} onClick={()=>{markNotificationRead(item.id);if(item.href)setActive(item.href);setNotificationsOpen(false);}}><span className="notification-dot"/><span><b>{item.title}</b><small>{item.message}</small><time>{new Date(item.created_at).toLocaleString()}</time></span></button>):<p className="notification-empty">You’re all caught up. New updates will appear here.</p>}</div></div>}</div><button className="user-chip" onClick={handleLogout} title={signedIn ? "Sign out" : "Sign in"}><span className="user-avatar">{signedIn ? name.slice(0,1).toUpperCase() : "G"}</span><span>{signedIn ? "Sign out" : "Sign in"}</span>{signedIn ? <LogOut size={14}/> : <ChevronDown size={14}/>}</button></div>
      </header>
      <div className="page-content">
        <section className="page-heading"><div><div className="eyebrow"><span className="eyebrow-line"/>MOMBASA COUNTY CHILDREN E-ASSEMBLY</div><h1>{pageTitle}{active === 'Overview' && <span className="heading-name">, {signedIn ? name.split(' ')[0] : 'delegate'}</span>}</h1><p>{pageDescription}</p></div><div className="heading-buttons"><button className="button button-light" onClick={() => setModal('agenda')}><CalendarDays size={16}/> View calendar</button>{canAccess('proposals:create') && <button className="button button-primary" onClick={() => setModal('proposal')}><Plus size={17}/> Submit a voice</button>}</div></section>

        {active === 'Overview' && <Overview motions={motions} forums={forums} onNavigate={navigate} onOpen={setModal} onMotion={setSelectedMotion}/>}
        {active === 'Assembly Hall' && <OperationsCentre section="Assembly Hall" role={accountRole} csrfToken={csrfToken} notify={notify}/>}
        {active === 'Assembly Sittings' && <OperationsCentre section="Assembly Sittings" role={accountRole} csrfToken={csrfToken} notify={notify}/>}
        {active === 'Motions & Voting' && <OperationsCentre section="Motions & Voting" role={accountRole} csrfToken={csrfToken} notify={notify}/>}
        {active === 'Order Paper' && <OrderPaper onOpen={setModal}/>}
        {active === 'Members Register' && <Members members={filteredMembers} search={search} setSearch={setSearch}/>}
        {active === 'Hansard & Records' && <Records/>}
        {active === 'Open Forums' && <Forums forums={forums} onOpen={setModal}/>}
        {active === 'Community Proposals' && <Proposals forums={forums} onOpen={setModal}/>}
        {active === 'Stakeholder Action' && <Stakeholder/>}
        {active === 'Delegate Verification' && <DelegateVerification csrfToken={csrfToken} notify={notify}/>}
        {active === 'Guardian Consent & Child Accounts' && <CoordinatorConsentReview csrfToken={csrfToken} notify={notify}/>}
        {active === 'Administration' && <AdminConsole csrfToken={csrfToken} notify={notify}/>}
        {active === 'Administrator Succession' && <SuccessionCentre role={accountRole} csrfToken={csrfToken} notify={notify}/>}
        {active === 'My Profile' && <ProfileCentre role={accountRole} csrfToken={csrfToken} notify={notify} onProfileUpdate={setName}/>}
        {active === 'Committee Workspace' && <CommitteeWorkspace role={accountRole} csrfToken={csrfToken} notify={notify}/>}
        {active === 'Petition Register' && <PetitionWorkspace role={accountRole} csrfToken={csrfToken} notify={notify}/>}
        {['My Consultations','Consultation Management','Voices & Feedback','Voice Review & Fast-Track','Safeguarding Referrals','Assembly Operations','Visitor Gallery Management','Stakeholder Response','Stakeholder Update Review','Official Documents','Impact & Monitoring','Stakeholder Follow-up','Participation Monitoring','Coordinator Reports'].includes(active) && <OperationsCentre section={active} role={accountRole} csrfToken={csrfToken} notify={notify}/>}

        <footer className="main-footer"><div><b>MCCeAS</b> · Mombasa County Children E-Assembly</div><div>Children’s participation. Shared responsibility. <span>© 2026</span></div></footer>
      </div>
    </main>

    {showLogin && <div className="modal-backdrop" onMouseDown={() => { setShowLogin(false); if (!signedIn) setExperience('public'); }}><div className="modal login-modal" onMouseDown={e => e.stopPropagation()}><button className="modal-x" onClick={() => { setShowLogin(false); if (!signedIn) setExperience('public'); }}><X size={18}/></button><div className="modal-symbol"><Landmark size={23}/></div><div className="eyebrow">MCCeAS SECURE ACCESS</div><h2>Welcome to Sauti Yetu</h2><p className="muted">One access point for children, delegates and authorised adults.</p><div className="login-tabs"><button className={loginMode==='child'?'selected':''} onClick={()=>{setLoginMode('child');setAuthError('');}}>Child / Delegate</button><button className={loginMode==='official'?'selected':''} onClick={()=>{setLoginMode('official');setAuthError('');}}>Official / Stakeholder</button></div><form onSubmit={handleLogin}><label>{loginMode==='child'?'Your username':'Official work email'}</label><input value={loginUsername} onChange={e=>{setLoginUsername(e.target.value);setAuthError('');}} placeholder={loginMode==='child'?'Choose your username':'name@organisation.go.ke'} autoComplete="username" required/><label>{loginMode==='child'?'Private passphrase':'Password'}</label><div className="password-field"><input type={showLoginPassword ? "text" : "password"} value={loginPassword} onChange={e=>{setLoginPassword(e.target.value);setAuthError('');}} placeholder={loginMode==='child'?'Enter your account passphrase':'Enter your password'} autoComplete="current-password" required/><button className="register-link" type="button" onClick={()=>setShowLoginPassword(value=>!value)} aria-pressed={showLoginPassword}>{showLoginPassword?"Hide password":"Show password"}</button></div><div className="login-extra">{loginMode==='child'?<span>Sign in with the username you chose when registering.</span>:<span>Official accounts must be created or authorised by an administrator.</span>}</div>{authError&&<p className="form-note" role="alert">{authError}</p>}<button className="button button-primary full" type="submit" disabled={authBusy}>{authBusy?'Verifying account…':'Continue securely'} <ArrowRight size={16}/></button></form><div className="security-note"><ShieldCheck size={16}/> Your credentials are checked by the Sauti Yetu API. Sessions use secure, HTTP-only cookies.</div><button className="register-link" onClick={()=>{setShowLogin(false);setModal('register')}}>Want to contribute? <b>Share an idea without an account</b></button><button className="register-link" onClick={()=>{setShowLogin(false);setShowRecovery(true);setRecoveryError('');}}>Forgot your credential? <b>Recover account</b></button></div></div>}

    {showRecovery&&<div className="modal-backdrop" onMouseDown={()=>setShowRecovery(false)}><div className="modal login-modal" onMouseDown={e=>e.stopPropagation()}><button className="modal-x" onClick={()=>setShowRecovery(false)}><X size={18}/></button><div className="modal-symbol"><ShieldCheck size={23}/></div><div className="eyebrow">SECURE ACCOUNT RECOVERY</div><h2>Reset your credential</h2><p className="muted">Ask an authorised administrator to verify your identity and issue a one-time recovery token. The token is delivered separately and expires after 30 minutes.</p><form onSubmit={handleRecovery}><label>{loginMode==='child'?'Your username':'Official work email'}</label><input value={recoveryForm.identifier} onChange={e=>setRecoveryForm(x=>({...x,identifier:e.target.value}))} required autoComplete="username"/><label>One-time recovery token</label><input value={recoveryForm.token} onChange={e=>setRecoveryForm(x=>({...x,token:e.target.value}))} required autoComplete="off"/><label>New {loginMode==='child'?'passphrase':'password'}</label><input type="password" minLength={12} maxLength={128} value={recoveryForm.newCredential} onChange={e=>setRecoveryForm(x=>({...x,newCredential:e.target.value}))} required autoComplete="new-password"/>{recoveryError&&<p className="form-note" role="alert">{recoveryError}</p>}<button className="button button-primary full" type="submit" disabled={recoveryBusy}>{recoveryBusy?'Resetting credential…':'Reset credential securely'}</button></form><button className="register-link" onClick={()=>{setShowRecovery(false);setShowLogin(true);}}>Return to sign in</button></div></div>}

    {modal && <Modal type={modal} onClose={() => { setModal(''); if (modal === 'register' && !signedIn) setExperience('public'); }} onSubmit={submitProposal} proposal={proposal} setProposal={setProposal} proposalTitle={proposalTitle} setProposalTitle={setProposalTitle} notify={notify}/>}
    {selectedMotion && <div className="modal-backdrop" onMouseDown={() => setSelectedMotion(null)}><div className="modal" onMouseDown={e => e.stopPropagation()}><button className="modal-x" onClick={() => setSelectedMotion(null)}><X size={18}/></button><div className="eyebrow">MOTION DETAILS · {selectedMotion.id}</div><h2>{selectedMotion.title}</h2><p className="muted">{selectedMotion.committee} · Submitted {selectedMotion.date}</p><div className="detail-stat"><span>Current status</span><b>{selectedMotion.status}</b></div><div className="detail-stat"><span>Recorded support</span><b>{selectedMotion.support} delegates</b></div><p className="muted small">Formal voting is available only to verified delegates through an authorised, active sitting.</p><button className="button button-primary full" onClick={() => setSelectedMotion(null)}>Close details</button></div></div>}
    {notice && <div className="toast" role="status" aria-live="polite"><Check size={17}/>{notice}</div>}
  </div>;
}

const descriptions = {
  'Assembly Hall': 'The formal workspace for verified delegates, scheduled sittings and parliamentary business.',
  'Order Paper': 'The proposed sequence of business for an Assembly sitting.',
  'Motions & Voting': 'Track motions, debate stages and recorded outcomes.',
  'Members Register': 'A demonstration directory of Assembly delegates and their roles.',
  'Hansard & Records': 'Browse sitting records, minutes and official documents.',
  'Open Forums': 'A public participation space where children can share experiences and ideas.',
  'Community Proposals': 'Ideas raised by children for discussion, referral and follow-up.',
  'Stakeholder Action': 'Follow the journey from children’s contributions to stakeholder responses.',
  'Delegate Verification': 'Review active public participants and record verified Assembly delegate appointments.',
  'Administration': 'Manage authorised accounts, role assignments and access status.'
};

function SectionHeader({title, action, onAction}) { return <div className="section-head"><div><h2>{title}</h2></div>{action && <button className="text-action" onClick={onAction}>{action}<ArrowRight size={14}/></button>}</div>; }
function Overview({motions, forums, onNavigate, onOpen, onMotion}) {
  return <>
    <section className="hero-panel"><div className="hero-copy"><div className="hero-kicker"><span/> THE CHILDREN’S ASSEMBLY PLATFORM</div><h2>Every child has a voice.<br/><em>Every voice can move us forward.</em></h2><p>A shared digital space to deliberate, raise community priorities and follow up on the issues affecting children across Mombasa County.</p><div className="hero-actions"><button className="button button-white" onClick={() => onNavigate('Assembly Hall')}>Enter Assembly Hall <ArrowRight size={16}/></button><button className="hero-link" onClick={() => onNavigate('Open Forums')}>Explore children’s voices</button></div></div><div className="hero-art"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="hero-emblem"><Landmark size={45}/><span>SAUTI<br/>YETU</span></div><div className="floating-note note-one"><MessageCircle size={15}/> Ideas shared</div><div className="floating-note note-two"><Users size={15}/> Children first</div></div><div className="hero-bottom"><span><ShieldCheck size={15}/> Participation with dignity and safety</span><span>MOMBASA COUNTY <b>·</b> KENYA</span></div></section>
    <section className="stats-grid"><Stat icon={Users} label="Registered delegates" value="—" note="Verification not connected" /><Stat icon={CalendarDays} label="Assembly sittings" value="04" note="Illustrative schedule" /><Stat icon={FileText} label="Active motions" value={motions.filter(m=>m.status!=='Adopted').length.toString().padStart(2,'0')} note="Sample records" /><Stat icon={MessageCircle} label="Open discussions" value={forums.length.toString().padStart(2,'0')} note="Community themes" /></section>
    <div className="content-grid"><div className="content-main"><section className="panel"><SectionHeader title="Next Assembly sitting" action="Full order paper" onAction={() => onNavigate('Order Paper')}/><div className="sitting-card"><div className="date-block"><b>12</b><span>NOV</span><small>2026</small></div><div className="sitting-info"><span className="status-label"><i/> SCHEDULED · DEMO</span><h3>Children’s Assembly — Plenary Sitting</h3><p><Clock3 size={14}/> 9:00 AM – 1:00 PM <MapPin size={14}/> Mombasa County</p><span className="muted small">Agenda items are illustrative and subject to official confirmation.</span></div><button className="round-arrow" onClick={() => onNavigate('Order Paper')}><ArrowRight size={18}/></button></div></section>
    <section className="panel"><SectionHeader title="Business before the Assembly" action="View all motions" onAction={() => onNavigate('Motions & Voting')}/><div className="motion-list">{motions.slice(0,2).map(m=><button className="motion-row" key={m.id} onClick={() => onMotion(m)}><div className="motion-icon"><FileText size={18}/></div><div className="motion-copy"><b>{m.title}</b><span>{m.id} · {m.committee}</span></div><span className={`pill ${m.status==='Adopted'?'pill-green':''}`}>{m.status}</span><ChevronRight size={17}/></button>)}</div></section></div>
    <div className="content-side"><section className="panel"><SectionHeader title="Children’s voices" action="Open forums" onAction={() => onNavigate('Open Forums')}/><div className="forum-mini-list">{forums.slice(0,3).map((f,i)=><button className="forum-mini" key={f.title} onClick={() => onNavigate('Open Forums')}><span className={`forum-dot ${f.color}`}/><span><b>{f.title}</b><small>{f.replies} contributions · {f.category}</small></span><ChevronRight size={16}/></button>)}</div><button className="button button-outline full" onClick={() => onOpen('proposal')}><Plus size={16}/> Add your voice</button></section>
    <section className="impact-card"><div className="impact-icon"><HeartHandshake size={20}/></div><span className="eyebrow">FROM VOICE TO ACTION</span><h3>Participation should lead to a response.</h3><p>See how proposals can be referred, tracked and answered by relevant stakeholders.</p><button onClick={() => onNavigate('Stakeholder Action')}>Explore accountability <ArrowRight size={15}/></button></section></div></div>
    <section className="pillar-strip"><div><span>01</span><b>Official Assembly Hall</b><small>Deliberation & records</small></div><div><span>02</span><b>Open Child Participation</b><small>Ideas & community voices</small></div><div><span>03</span><b>Shared Accountability</b><small>Referrals & responses</small></div></section>
  </>;
}
function Stat({icon:Icon,label,value,note}) { return <div className="stat-card"><div className="stat-top"><span>{label}</span><Icon size={18}/></div><b>{value}</b><small>{note}</small></div>; }
function AssemblyHall({onOpen}) {
  const [queue,setQueue]=useState([{name:'Amina M.',ward:'Nyali',status:'Speaking'},{name:'Brian K.',ward:'Kisauni',status:'Next'},{name:'Wanjiru N.',ward:'Likoni',status:'Waiting'}]);
  const [vote,setVote]=useState('');
  const [requested,setRequested]=useState(false);
  const [seconds,setSeconds]=useState(120);
  const [mic,setMic]=useState(false);
  const cast=(choice)=>{setVote(choice);};
  return <>
    <div className="hall-topline"><div><span className="live-dot"/> LIVE ASSEMBLY HALL <small>DEMONSTRATION SESSION</small></div><span className="hall-sitting"><CalendarDays size={16}/> Sitting No. 04 · 12 Nov 2026</span></div>
    <div className="hall-grid">
      <section className="hall-stage">
        <div className="hall-stage-head"><span><span className="live-dot"/> LIVE · PLENARY CHAMBER</span><span>28 viewers · sample</span></div>
        <div className="speaker-screen"><div className="chamber-watermark"><Landmark size={56}/><b>SAUTI YETU</b><small>CHILDREN’S e-ASSEMBLY</small></div><div className="speaker-caption"><span className="speaker-avatar">AM</span><div><b>Hon. Amina M. — Nyali</b><small>Presiding speaker · Sample profile</small></div><div className="speaker-timer"><Clock3 size={15}/><b>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</b><small>TIME REMAINING</small></div></div></div>
        <div className="hall-quorum"><div><b>Quorum</b><span>12 / 15 delegates present</span></div><div className="quorum-track"><i/></div><strong><Check size={14}/> Quorum met</strong></div>
        <div className="hall-controls"><button className={mic?'button button-primary':'button button-light'} onClick={()=>setMic(!mic)}><Activity size={15}/>{mic?'Microphone on':'Microphone muted'}</button><button className={requested?'button button-light':'button button-primary'} onClick={()=>{setRequested(!requested);if(!requested)setQueue(q=>[...q,{name:'You (demo)',ward:'Your ward',status:'Waiting'}]);else setQueue(q=>q.filter(p=>p.name!=='You (demo)'));}}><MessageCircle size={15}/>{requested?'Cancel request':'Request to speak'}</button><button className="button button-light" onClick={()=>onOpen('agenda')}><ClipboardList size={15}/> Order paper</button></div>
        <p className="hall-disclaimer">Video/audio streaming is not connected. The chamber panel is a visual prototype; no real meeting is taking place.</p>
      </section>
      <section className="panel hall-side"><SectionHeader title="Speaker queue"/><div className="queue-table"><div className="queue-head"><span>#</span><span>Delegate</span><span>Ward</span><span>Status</span></div>{queue.map((p,i)=><div className={p.status==='Speaking'?'queue-row speaking':''} key={p.name}><b>{i+1}</b><span>{p.name}</span><span>{p.ward}</span><em className={p.status.toLowerCase()}>{p.status}</em></div>)}</div>
        <div className="active-motion"><span className="eyebrow">ACTIVE MOTION</span><h3>Safe and inclusive learning spaces</h3><p>Motion MOT-026 · Education & Skills Committee</p><span className="pill">Under debate · Sample</span></div>
        <div className="vote-box"><SectionHeader title="Voting panel"/><p>How would you vote on this motion?</p><div className="vote-options">{['Yes','No','Abstain'].map(v=><button key={v} className={'vote-choice '+v.toLowerCase()+(vote===v?' chosen':'')} onClick={()=>cast(v)}><b>{v}</b><strong>{v==='Yes'?'12':v==='No'?'2':'1'}</strong><small>{v==='Yes'?'80%':v==='No'?'13%':'7%'}</small></button>)}</div>{vote&&<div className="vote-feedback"><Check size={14}/> Demo selection: {vote}. No ballot has been submitted or recorded.</div>}</div>
      </section>
    </div>
    <div className="hall-actionbar"><button onClick={()=>onOpen('agenda')}><ClipboardList size={17}/> Order Paper</button><button onClick={()=>onOpen('agenda')}><BookOpen size={17}/> Hansard</button><button onClick={()=>onOpen('safety')}><ShieldCheck size={17}/> Help & safety</button><button onClick={()=>onOpen('agenda')}><FileText size={17}/> Sitting records</button></div>
    <section className="panel hall-programme"><SectionHeader title="Sitting programme"/><Agenda/></section>
  </>;
}
function Agenda(){return <div className="agenda-list">{agenda.map((a,i)=><div className="agenda-item" key={a.title}><span className="agenda-time">{a.time}</span><span className="agenda-track"><i/></span><div><b>{a.title}</b><p>{a.detail}</p></div><span className="pill">{a.tag}</span></div>)}</div>}
function OrderPaper({onOpen}) { return <><div className="panel order-summary"><div><span className="eyebrow">PROPOSED ORDER PAPER · DEMO</span><h2>Plenary Sitting No. 04</h2><p className="muted">Thursday, 12 November 2026 · Mombasa County</p></div><button className="button button-primary" onClick={()=>onOpen('agenda')}><FileText size={16}/> View agenda</button></div><section className="panel"><SectionHeader title="Order of business"/><Agenda/><p className="footnote">This is a sample programme for interface demonstration only. It is not an adopted Order Paper or a substitute for approved Assembly Standing Orders.</p></section></>; }
function Motions({motions,onMotion,onOpen}) {return <><div className="toolbar"><div className="filter-label"><span className="filter-dot"/> All motions <span className="muted">({motions.length})</span></div><button className="button button-primary" onClick={()=>onOpen('proposal')}><Plus size={16}/> Raise a proposal</button></div><section className="panel"><div className="table-head"><span>Motion</span><span>Committee</span><span>Status</span><span>Support</span><span/></div>{motions.map(m=><button className="table-row" key={m.id} onClick={()=>onMotion(m)}><span><b>{m.title}</b><small>{m.id} · {m.date}</small></span><span>{m.committee}</span><span><i className="table-status"/> {m.status}</span><span>{m.support}</span><ChevronRight size={17}/></button>)}</section><p className="footnote">All motions and support counts shown are illustrative. No vote is being cast or stored.</p></>}
function Members({members,search,setSearch}) {return <><div className="toolbar"><div className="search-box"><Search size={17}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search delegates or wards..."/></div><span className="muted small">Sample directory · {members.length} shown</span></div><section className="panel"><div className="table-head member-head"><span>Delegate</span><span>Ward</span><span>Role</span><span>Verification</span></div>{members.map(m=><div className="table-row member-row" key={m.name}><span className="member-name"><i>{m.initials}</i><b>{m.name}</b></span><span>{m.ward}</span><span>{m.role}</span><span className={m.status==='Verified'?'verified':'pending'}>{m.status==='Verified'?<Check size={14}/>:<Clock3 size={14}/>} {m.status}</span></div>)}</section><p className="footnote">Names and details are fictional sample records. A real register requires consent, verification and restricted access.</p></>}
function Records(){return <><div className="hansard-document"><div className="hansard-brand"><Landmark size={28}/><span>MOMBASA COUNTY CHILDREN E-ASSEMBLY</span><b>SAUTI YETU</b></div><div className="eyebrow">OFFICIAL RECORD TEMPLATE · DEMONSTRATION</div><h2>HANSARD — Sitting No. 04</h2><h3>Thursday, 12 November 2026 · Mombasa County</h3><p className="muted">Session status: Proposed · Document version: Draft template</p><div className="hansard-rule">MOTION & RESOLUTION REGISTER</div><div className="hansard-table"><b>Reference</b><b>Motion</b><b>Stage</b><span>MOT-026</span><span>Safe and inclusive learning spaces</span><strong>Under debate</strong><span>MOT-025</span><span>Access to safe drinking water in schools</span><strong>Committee review</strong></div><div className="hansard-rule">MINUTES EXCERPT</div><p className="hansard-minutes">This section is reserved for an approved, verified sitting transcript and minutes. No proceedings have been recorded by this demonstration.</p><div className="hansard-signatures"><span>Child Speaker signature: __________________</span><span>Clerk signature: __________________</span></div><div className="hansard-stamp">DRAFT<br/>TEMPLATE</div></div><div className="hansard-actions"><button className="button button-primary" onClick={()=>alert('PDF generation is not connected yet.') }><FileText size={16}/> Download PDF</button><button className="button button-light" onClick={()=>window.print()}><FileText size={16}/> Print template</button><button className="button button-outline" onClick={()=>alert('CSV export is not connected yet.')}>Export CSV</button></div><p className="footnote">An official Hansard must be generated from authenticated attendance, approved minutes and verified voting records. This page is a non-official layout prototype.</p></>}
function Forums({forums,onOpen}){return <><div className="notice-banner"><MessageCircle size={19}/><div><b>Open participation is not delegate voting</b><span>Any child may contribute to public discussions. Contributions do not grant parliamentary status or voting rights.</span></div></div><div className="forum-grid">{forums.map((f,i)=><article className="forum-card" key={f.title}><div className={`forum-card-icon ${f.color}`}>{i===0?<BookOpen size={21}/>:i===1?<HeartHandshake size={21}/>:<Activity size={21}/>}</div><span className="eyebrow">{f.category}</span><h3>{f.title}</h3><p>{f.text}</p><div className="forum-card-foot"><span><MessageCircle size={14}/>{f.replies} contributions</span><button onClick={()=>onOpen('proposal')}>Contribute <ArrowRight size={14}/></button></div></article>)}</div><p className="footnote">This demonstration does not publish content to a server. Real public forums need moderation, privacy controls and safeguarding escalation.</p></>}
function Proposals({forums,onOpen}){return <><div className="toolbar"><p className="muted">Ideas shared by children for discussion and possible referral.</p><button className="button button-primary" onClick={()=>onOpen('proposal')}><Plus size={16}/> New proposal</button></div><section className="panel">{forums.map((f,i)=><div className="record-row" key={f.title}><div className="proposal-number">{String(i+1).padStart(2,'0')}</div><div><b>{f.title}</b><small>{f.category} · {f.replies} contributions</small><p className="muted small">{f.text}</p></div><span className="pill">Received</span></div>)}</section><p className="footnote">A proposal is not automatically an Assembly motion or a government commitment.</p></>}
function Stakeholder(){return <><div className="impact-banner"><Handshake size={24}/><div><h2>From children’s priorities to shared action</h2><p>Track referrals, responses and commitments transparently — without promising outcomes outside the Assembly’s control.</p></div></div><section className="panel"><SectionHeader title="Illustrative action tracker"/><div className="action-track">{[['01','Children raise an issue','Contribution received','done'],['02','Assembly or committee reviews','Review and prioritisation','done'],['03','Referral to relevant stakeholder','Referral pending','current'],['04','Response and follow-up','Awaiting response','']].map(a=><div className="action-step" key={a[0]}><span className={`step-number ${a[3]}`}>{a[0]}</span><div><b>{a[1]}</b><small>{a[2]}</small></div><span className={`step-state ${a[3]}`}>{a[3]==='done'?'Completed':a[3]==='current'?'In progress':'Upcoming'}</span></div>)}</div></section><p className="footnote">This is a workflow illustration. No stakeholder has been contacted and no real-world action status is being represented.</p></>}
function DelegateVerification({csrfToken,notify}) {
  const [candidates,setCandidates] = useState([]);
  const [references,setReferences] = useState({});
  const [notes,setNotes] = useState({});
  const [loading,setLoading] = useState(true);
  const [busy,setBusy] = useState('');
  const [error,setError] = useState('');
  const load = async () => {
    setLoading(true); setError('');
    try {
      const response = await fetch(API_BASE + '/auth/coordinator/delegates/candidates', { credentials: 'include' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not load verification candidates.');
      setCandidates(data.candidates || []);
    } catch (err) { setError(err.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);
  const verify = async (candidate) => {
    const reference = (references[candidate.id] || '').trim();
    if (reference.length < 3) { setError('Enter an election or appointment reference before verifying.'); return; }
    setBusy(candidate.id); setError('');
    try {
      const response = await fetch(API_BASE + '/auth/coordinator/delegates/' + candidate.id + '/verify', {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ verificationReference: reference, notes: notes[candidate.id] || '' })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Delegate verification failed.');
      setCandidates(items => items.filter(item => item.id !== candidate.id));
      notify('Delegate status verified and recorded.');
    } catch (err) { setError(err.message); }
    finally { setBusy(''); }
  };
  return <section className="panel">
    <SectionHeader title="Delegate verification" action="Refresh" onAction={load}/>
    <p className="muted small">Only active public-child accounts appear here. Confirm the election or appointment through the authorised Assembly process before changing status.</p>
    {error && <p className="form-note" role="alert">{error}</p>}
    {loading ? <p className="muted">Loading verification queue…</p> : candidates.length === 0 ? <p className="muted">No active public participants are currently awaiting delegate verification.</p> :
      <div className="admin-list">{candidates.map(candidate => <article className="admin-account" key={candidate.id}>
        <div className="admin-account-head"><div><b>{candidate.full_name}</b><small>{[candidate.ward,candidate.sub_county,candidate.county].filter(Boolean).join(' · ')}</small></div><span className="pill">Public participant</span></div>
        <small className="muted">{candidate.school || 'School not recorded'}{candidate.age ? ' · Age ' + candidate.age : ''}</small>
        <label>Election / appointment reference</label>
        <input value={references[candidate.id] || ''} onChange={e=>setReferences(v=>({...v,[candidate.id]:e.target.value}))} placeholder="e.g. MCA-ELECTION-2026-014"/>
        <label>Verification notes (optional)</label>
        <input value={notes[candidate.id] || ''} onChange={e=>setNotes(v=>({...v,[candidate.id]:e.target.value}))} placeholder="Record the basis for verification"/>
        <button className="button button-primary" disabled={busy===candidate.id} onClick={()=>verify(candidate)}>{busy===candidate.id?'Recording…':'Verify delegate'}</button>
      </article>)}</div>}
  </section>;
}

const AUDIT_DESCRIPTIONS = {
  guest_voice_submitted:"A child submitted a contribution.",
  child_voice_submitted:"A child submitted a contribution.",
  child_voice_triaged:"A contribution was reviewed by an authorised officer.",
  safeguarding_queue_accessed:"An authorised officer viewed safeguarding referrals.",
  safeguarding_concern_kept_under_review:"A safeguarding concern was kept under review.",
  safeguarding_external_referral_recorded:"A safeguarding referral was formally recorded.",
  safeguarding_referral_history_accessed:"An authorised officer viewed safeguarding referral history.",
  safeguarding_referral_follow_up_updated:"A safeguarding follow-up record was updated.",
  assembly_sitting_created:"A new Assembly sitting was created.",
  assembly_sitting_status_changed:"The status of an Assembly sitting was updated.",
  assembly_agenda_item_created:"An agenda item was added to a sitting.",
  assembly_agenda_item_updated:"An agenda item was updated.",
  assembly_motion_submitted:"A formal motion was submitted.",
  public_voice_linked_to_motion:"A published children’s contribution was linked to a motion.",
  assembly_motion_status_changed:"The status of a motion was updated.",
  assembly_motion_division_opened:"The Speaker opened voting on a motion.",
  assembly_motion_division_closed:"The Speaker closed voting and recorded the result.",
  assembly_vote_cast:"A delegate cast a vote.",
  assembly_resolution_approved:"An Assembly resolution was recorded.",
  stakeholder_assignment_created:"An implementation action was assigned to a stakeholder.",
  stakeholder_update_publication_reviewed:"A stakeholder progress report was reviewed for publication.",
  stakeholder_action_updated:"A stakeholder submitted an implementation progress update.",
  assembly_attendance_register_accessed:"The Assembly attendance register was viewed.",
  assembly_attendance_recorded:"A delegate checked in for an Assembly sitting.",
  assembly_attendance_history_accessed:"An authorised Clerk viewed the sitting attendance event history.",
  assembly_attendance_checked_out:"A member’s departure was recorded in the sitting attendance register.",
  assembly_attendance_corrected:"An authorised Clerk corrected an attendance record with a recorded reason.",
  assembly_debate_requested:"A delegate requested permission to speak.",
  assembly_debate_request_decided:"The Speaker made a decision on a speaking request.",
  assembly_amendment_proposed:"An amendment to a motion was proposed.",
  assembly_amendment_admissibility_ruled:"The Speaker ruled on an amendment.",
  assembly_amendment_vote_opened:"Voting was opened on an amendment.",
  assembly_amendment_vote_closed:"Voting on an amendment was closed.",
  assembly_amendment_vote_cast:"A delegate voted on an amendment.",
  assembly_point_of_order_raised:"A point of order was raised.",
  assembly_speaker_ruling_recorded:"The Speaker’s ruling was entered in the official record.",
  assembly_proceedings_note_recorded:"The Clerk added a procedural note to the official sitting record.",
  official_document_upload_started:"An official document upload was initiated.",
  official_document_uploaded:"An official document was uploaded.",
  official_document_download_link_issued:"An authorised document download was requested.",
  official_document_published:"An official Assembly document was published.",
  committee_candidate_directory_accessed:"The committee candidate directory was viewed.",
  assembly_committee_created:"An Assembly committee was created.",
  assembly_committee_status_updated:"The status of an Assembly committee was updated.",
  committee_member_appointed:"A member was appointed to an Assembly committee.",
  committee_membership_ended:"A committee membership ended.",
  committee_meeting_created:"A committee meeting was scheduled.",
  committee_meeting_status_updated:"The status of a committee meeting was updated.",
  committee_report_submitted:"A committee submitted a report.",
  committee_report_reviewed:"A committee report was reviewed.",
  admin_account_directory_accessed:"The official account directory was viewed.",
  official_account_created:"A new official account was created.",
  account_recovery_token_issued:"An account recovery request was issued.",
  account_role_changed:"An account’s official role was changed.",
  administrator_succession_proposed:"An administrator proposed a formal transfer of authority.",
  administrator_succession_accepted:"The nominated successor accepted the administrator appointment.",
  administrator_succession_completed:"The successor verified administrator access and completed the handover.",
  administrator_succession_cancelled:"A pending administrator handover was cancelled.",
  delegate_candidate_list_accessed:"The delegate verification list was viewed.",
  delegate_verified:"A delegate was verified.",
  own_profile_updated:"A user updated their profile.",
  own_credential_changed:"A user changed their sign-in credentials.",
  account_credential_recovered:"A user recovered their sign-in credentials.",
  guardian_paper_consent_verified:"A guardian’s written consent was verified.",
  initial_admin_provisioned:"The initial administrator account was established.",
  accountability_report_archived:"An Assembly accountability report was saved to the official archive.",
  assembly_broadcast_duty_acknowledged:"A broadcast team member acknowledged their assigned duty.",
  assembly_broadcast_duty_handed_over:"A broadcast duty was formally handed over.",
  assembly_broadcast_failover_switched:"The Assembly broadcast was switched to its backup source.",
  assembly_broadcast_incident_acknowledged:"A broadcast incident was acknowledged by the response team.",
  assembly_broadcast_incident_follow_up_added:"A follow-up action was added to a broadcast incident.",
  assembly_broadcast_incident_opened:"A broadcast incident was reported.",
  assembly_broadcast_incident_resolved:"A broadcast incident was marked as resolved.",
  assembly_broadcast_readiness_updated:"Broadcast readiness information was updated.",
  assembly_broadcast_rehearsal_recorded:"A broadcast rehearsal was recorded.",
  assembly_broadcast_roster_updated:"The broadcast duty roster was updated.",
  assembly_broadcast_source_updated:"The Assembly broadcast source settings were updated.",
  assembly_minutes_draft_saved:"A draft of the sitting minutes was saved.",
  assembly_minutes_published:"Speaker-approved sitting minutes were published.",
  assembly_minutes_submitted:"The sitting minutes were submitted for Speaker review.",
  assembly_quorum_rule_configured:"The quorum requirement for a sitting was configured.",
  assembly_sitting_opened_by_speaker:"The Speaker formally opened an Assembly sitting.",
  child_voice_review_queue_accessed:"An authorised officer viewed the children’s contribution review queue.",
  consultation_created:"A public consultation was created.",
  consultation_response_submitted:"A participant submitted a consultation response.",
  consultation_status_changed:"The status of a public consultation was updated.",
  gallery_visitor_checked_in:"A registered gallery visitor checked in.",
  gallery_visitor_checked_out:"A gallery visitor checked out.",
  gallery_visitor_decision_recorded:"An authorised officer recorded a gallery visitor decision.",
  gallery_visitor_registered:"A visitor was registered for the Assembly gallery."
};
const auditDescription = event => AUDIT_DESCRIPTIONS[event.action] || "An authorised platform activity was recorded.";
const auditEntityLabel = type => ({
  concern:"Children’s contribution", sitting:"Assembly sitting", motion:"Assembly motion",
  resolution:"Assembly resolution", stakeholder_assignment:"Stakeholder action",
  stakeholder_update:"Stakeholder progress report", user:"User account",
  account:"User account", account_directory:"Official account directory", administrator_succession:"Administrator handover",
  assembly_committee:"Assembly committee", committee_meeting:"Committee meeting",
  committee_report:"Committee report", document:"Official document",
  attendance:"Assembly attendance", debate_request:"Speaking request",
  amendment:"Motion amendment", point_of_order:"Point of order",
  safeguarding_referral:"Safeguarding referral", accountability_report:"Assembly accountability report",
  broadcast_incident:"Broadcast incident", broadcast_duty:"Broadcast team duty",
  broadcast_roster:"Broadcast duty roster", broadcast_source:"Broadcast source",
  consultation:"Public consultation", consultation_response:"Consultation response",
  gallery_visitor:"Gallery visitor", quorum_rule:"Sitting quorum requirement",
  minutes:"Official sitting minutes"
}[type] || "Assembly activity");
 
function SuccessionCentre({role,csrfToken,notify}) {
  const [record,setRecord]=useState(null);
  const [accounts,setAccounts]=useState([]);
  const [successorId,setSuccessorId]=useState('');
  const [outgoingNextRole,setOutgoingNextRole]=useState('coordinator');
  const [reason,setReason]=useState('');
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const apiError=async response=>{const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'The request could not be completed.');return data;};
  const refresh=async()=>{
    setLoading(true);setError('');
    try{
      const data=await apiError(await fetch(API_BASE+'/auth/admin/succession',{credentials:'include'}));
      setRecord(data.succession||null);
      if(role==='admin'){
        const list=await apiError(await fetch(API_BASE+'/auth/admin/accounts?status=active',{credentials:'include'}));
        setAccounts((list.accounts||[]).filter(a=>a.id!==data.currentUserId&&a.role!=='public_child'&&a.role!=='delegate'));
      }
    }catch(err){setError(err.message);}finally{setLoading(false);}
  };
  useEffect(()=>{refresh();},[role]);
  const start=async event=>{
    event.preventDefault();if(!successorId||reason.trim().length<10)return;
    setBusy(true);setError('');
    try{
      await apiError(await fetch(API_BASE+'/auth/admin/succession',{method:'POST',credentials:'include',headers:{'content-type':'application/json','x-csrf-token':csrfToken},body:JSON.stringify({successorId,outgoingNextRole,reason:reason.trim()})}));
      setReason('');await refresh();notify('Administrator handover proposed. The selected successor must accept it.');
    }catch(err){setError(err.message);}finally{setBusy(false);}
  };
  const accept=async()=>{
    if(!record||!window.confirm('Accept the administrator appointment? Your account will become an administrator and you must sign in again. The current administrator will retain access until you verify your dashboard.'))return;
    setBusy(true);setError('');
    try{
      await apiError(await fetch(API_BASE+'/auth/admin/succession/'+record.id+'/accept',{method:'POST',credentials:'include',headers:{'x-csrf-token':csrfToken}}));
      window.location.reload();
    }catch(err){setError(err.message);setBusy(false);}
  };
  const complete=async()=>{
    if(!record||!window.confirm('Confirm that you have signed in again and successfully accessed the Administrator Dashboard? This will complete the handover and change the outgoing administrator to their agreed role.'))return;
    setBusy(true);setError('');
    try{
      await apiError(await fetch(API_BASE+'/auth/admin/succession/'+record.id+'/complete',{method:'POST',credentials:'include',headers:{'x-csrf-token':csrfToken}}));
      await refresh();notify('Administrator handover completed and recorded in the audit trail.');
    }catch(err){setError(err.message);}finally{setBusy(false);}
  };
  const cancel=async()=>{
    if(!record||!window.confirm('Cancel this pending administrator handover?'))return;
    setBusy(true);setError('');
    try{await apiError(await fetch(API_BASE+'/auth/admin/succession/'+record.id+'/cancel',{method:'POST',credentials:'include',headers:{'x-csrf-token':csrfToken}}));await refresh();notify('Pending handover cancelled.');}
    catch(err){setError(err.message);}finally{setBusy(false);}
  };
  return <div className="admin-console">
    <section className="panel">
      <SectionHeader title="Administrator succession" action="Refresh" onAction={refresh}/>
      <p className="muted small">A secure, audited transfer of platform authority. The outgoing administrator remains active until the successor has signed in again and confirmed access to the Administrator Dashboard.</p>
      {error&&<p className="form-note" role="alert">{error}</p>}
      {loading?<p className="muted">Checking handover status…</p>:record?<div className="admin-overview-panel">
        <div className="audit-event-top"><h3>Handover {record.status==='pending'?'awaiting acceptance':'awaiting final confirmation'}</h3><span className="pill">{record.status}</span></div>
        <p><b>Outgoing administrator:</b> {record.outgoing_name}</p>
        <p><b>Proposed successor:</b> {record.successor_name}</p>
        <p><b>Outgoing role after transfer:</b> {record.outgoing_next_role.replaceAll('_',' ')}</p>
        <p><b>Reason:</b> {record.reason}</p>
        {record.status==='pending'&&record.isSuccessor&&<><p className="muted small">The current administrator has nominated you. Accepting will confirm your appointment and end your current session so you can sign in again securely.</p><button className="button button-primary" disabled={busy} onClick={accept}>{busy?'Accepting…':'Accept administrator appointment'}</button></>}
        {record.status==='pending'&&record.isOutgoing&&<><p className="muted small">Waiting for the nominated successor to accept. Your administrator access remains unchanged.</p><button className="button button-outline" disabled={busy} onClick={cancel}>Cancel handover</button></>}
        {record.status==='accepted'&&record.isSuccessor&&<><div className="form-note"><ShieldCheck size={16}/> You have been appointed administrator. Sign in again, confirm that the Administrator Dashboard opens, then complete the handover below.</div><button className="button button-primary" disabled={busy} onClick={complete}>{busy?'Completing…':'Confirm access and complete handover'}</button></>}
        {record.status==='accepted'&&record.isOutgoing&&<p className="muted small">The successor has accepted. Your administrator access remains active until they confirm successful access and complete the handover.</p>}
      </div>:role==='admin'?<form className="admin-create-form" onSubmit={start}>
        <div><h3>Appoint the next administrator</h3><p>Select an active official account. The successor must accept before being promoted. You remain an administrator until the successor confirms access.</p></div>
        <div className="admin-create-grid">
          <label>Successor account<select value={successorId} onChange={e=>setSuccessorId(e.target.value)} required><option value="">Choose an active official</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.full_name} · {a.role.replaceAll('_',' ')}</option>)}</select></label>
          <label>Your role after handover<select value={outgoingNextRole} onChange={e=>setOutgoingNextRole(e.target.value)}><option value="coordinator">Coordinator</option><option value="clerk">Assembly clerk</option><option value="secretariat">Secretariat reviewer</option><option value="stakeholder">Stakeholder</option></select></label>
          <label className="admin-create-reason">Reason for transfer<textarea value={reason} onChange={e=>setReason(e.target.value)} minLength={10} maxLength={500} rows={3} placeholder="Record the reason and authority for this handover" required/></label>
        </div>
        <button className="button button-primary" type="submit" disabled={busy||!successorId||reason.trim().length<10}>{busy?'Submitting…':'Propose administrator handover'}</button>
      </form>:<p className="muted">There is no administrator handover awaiting your action.</p>}
      <div className="admin-overview-panel"><h3>How the handover works</h3><ol><li>The current administrator proposes a successor and chooses their next role.</li><li>The successor reviews and accepts the appointment.</li><li>The successor signs in again with administrator access.</li><li>The successor verifies the dashboard and completes the handover. Only then is the outgoing administrator demoted.</li></ol></div>
    </section>
  </div>;
}

function AdminConsole({csrfToken,notify}) {
  const [tab,setTab]=useState('overview');
  const [summary,setSummary]=useState(null);
  const [accounts,setAccounts]=useState([]);
  const [events,setEvents]=useState([]);
  const [query,setQuery]=useState('');
  const [status,setStatus]=useState('active');
  const [roleFilter,setRoleFilter]=useState('');
  const [loading,setLoading]=useState(false);
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const [roles,setRoles]=useState({});
  const [reasons,setReasons]=useState({});
  const [officialForm,setOfficialForm]=useState({fullName:'',email:'',role:'coordinator',organisation:'',reason:''});
  const [auditQuery,setAuditQuery]=useState('');
  const [auditLimit,setAuditLimit]=useState('50');
  const apiError=async response=>{const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'The request could not be completed.');return data;};
  const loadSummary=async()=>{
    setLoading(true);setError('');
    try{const data=await apiError(await fetch(API_BASE+'/auth/admin/summary',{credentials:'include'}));setSummary(data);}
    catch(err){setError(err.message);}finally{setLoading(false);}
  };
  const loadAccounts=async()=>{
    setLoading(true);setError('');
    try{const params=new URLSearchParams();if(status)params.set('status',status);if(roleFilter)params.set('role',roleFilter);if(query.trim())params.set('q',query.trim());
      const data=await apiError(await fetch(API_BASE+'/auth/admin/accounts?'+params,{credentials:'include'}));
      setAccounts(data.accounts||[]);
    }catch(err){setError(err.message);}finally{setLoading(false);}
  };
  const loadAudit=async()=>{
    setLoading(true);setError('');
    try{const params=new URLSearchParams({limit:auditLimit});if(auditQuery.trim())params.set('q',auditQuery.trim());
      const data=await apiError(await fetch(API_BASE+'/auth/admin/audit?'+params,{credentials:'include'}));
      setEvents(data.events||[]);
    }catch(err){setError(err.message);}finally{setLoading(false);}
  };
  useEffect(()=>{if(tab==='overview')loadSummary();else if(tab==='accounts')loadAccounts();else loadAudit();},[tab,status,roleFilter]);
  const refresh=()=>tab==='overview'?loadSummary():tab==='accounts'?loadAccounts():loadAudit();
  const updateStatus=async account=>{
    const next=account.status==='active'?'suspended':'active';
    if(!window.confirm((next==='suspended'?'Suspend ':'Reactivate ')+account.full_name+'?'))return;
    setBusy(account.id);setError('');
    try{await apiError(await fetch(API_BASE+'/auth/admin/accounts/'+account.id+'/status',{method:'PATCH',credentials:'include',headers:{'content-type':'application/json','x-csrf-token':csrfToken},body:JSON.stringify({status:next})}));await loadAccounts();notify('Account status updated and audited.');}
    catch(err){setError(err.message);}finally{setBusy('');}
  };
  const updateRole=async account=>{
    const next=roles[account.id]||account.role;const reason=(reasons[account.id]||'').trim();
    if(next===account.role)return;if(reason.length<3){setError('A reason of at least 3 characters is required for every role change.');return;}
    setBusy(account.id);setError('');
    try{await apiError(await fetch(API_BASE+'/auth/admin/accounts/'+account.id+'/role',{method:'PATCH',credentials:'include',headers:{'content-type':'application/json','x-csrf-token':csrfToken},body:JSON.stringify({role:next,reason})}));await loadAccounts();notify('Role updated. The change is recorded in the audit log.');}
    catch(err){setError(err.message);}finally{setBusy('');}
  };
  const createOfficial=async event=>{
    event.preventDefault();setBusy('create-official');setError('');
    try{
      const data=await apiError(await fetch(API_BASE+'/auth/admin/accounts',{method:'POST',credentials:'include',headers:{'content-type':'application/json','x-csrf-token':csrfToken},body:JSON.stringify(officialForm)}));
      window.prompt("Official account created. Deliver this one-time recovery token to "+data.account.email_normalized+" through a verified separate channel. It expires at "+new Date(data.expiresAt).toLocaleString()+".",data.recoveryToken);
      setOfficialForm({fullName:'',email:'',role:'coordinator',organisation:'',reason:''});await loadAccounts();notify("Official account created and audited.");
    }catch(err){setError(err.message);}finally{setBusy('');}
  };
  const issueRecoveryToken=async account=>{
    const reason=window.prompt("Record why credential recovery is required for "+account.full_name+". Minimum 10 characters.");
    if(!reason||reason.trim().length<10)return;
    setBusy(account.id);setError('');
    try{
      const data=await apiError(await fetch(API_BASE+'/auth/admin/accounts/'+account.id+'/recovery-token',{method:'POST',credentials:'include',headers:{'content-type':'application/json','x-csrf-token':csrfToken},body:JSON.stringify({reason:reason.trim()})}));
      window.prompt("Deliver this one-time token to the verified account holder through a separate trusted channel. It expires at "+new Date(data.expiresAt).toLocaleString()+". Do not send it in a public message.",data.recoveryToken);
      await loadAccounts();notify("One-time recovery token issued and audited.");
    }catch(err){setError(err.message);}finally{setBusy('');}
  };
  const roleOptions=['public_child','delegate','speaker','clerk','coordinator','stakeholder','admin','secretariat'];
  const total=summary?.summary?.total||0;
  return <div className="admin-console">
    <section className="panel">
      <SectionHeader title="Administrator control centre" action="Refresh" onAction={refresh}/>
      <p className="muted small">Privileged platform operations. Every account status and role change is recorded. Formal Assembly roles must be supported by documented authority.</p>
      <div className="admin-tabs" role="tablist" aria-label="Administration sections">
        <button className={tab==='overview'?'selected':''} onClick={()=>setTab('overview')}>Overview</button>
        <button className={tab==='accounts'?'selected':''} onClick={()=>setTab('accounts')}>Accounts</button>
        <button className={tab==='audit'?'selected':''} onClick={()=>setTab('audit')}>Audit trail</button>
      </div>
      {error&&<p className="form-note" role="alert">{error}</p>}
      {tab==='overview'?<>
        {loading?<p className="muted">Loading platform summary…</p>:summary&&<>
          <div className="admin-metrics">
            <div><span>Total accounts</span><b>{summary.summary.total}</b></div>
            <div><span>Active</span><b>{summary.summary.active}</b></div>
            <div><span>Suspended</span><b>{summary.summary.suspended}</b></div>
            <div><span>Pending</span><b>{summary.summary.pending}</b></div>
          </div>
          <div className="admin-overview-grid">
            <section className="admin-overview-panel"><h3>Accounts by role</h3>
              {(summary.roles||[]).map(item=><div className="admin-role-stat" key={item.role}><span>{item.role.replaceAll('_',' ')}</span><b>{item.count}</b><i><em style={{width:(total?Math.max(2,item.count/total*100):0)+'%'}}/></i></div>)}
              {summary.roles?.length===0&&<p className="muted small">No accounts have been created yet.</p>}
            </section>
            <section className="admin-overview-panel"><h3>Recent administrative activity</h3>
              {(summary.recentEvents||[]).length===0?<p className="muted small">No audit events recorded yet.</p>:<div className="audit-list compact-audit">{summary.recentEvents.map(event=><article className="audit-event" key={event.id}><div className="audit-event-top"><b>{auditDescription(event)}</b><time>{new Date(event.created_at).toLocaleString()}</time></div><p>{event.actor_name||'System'}</p><small>{auditEntityLabel(event.entity_type)}</small></article>)}</div>}
              <button className="button button-light" onClick={()=>setTab('audit')}>Open full audit trail</button>
            </section>
          </div>
        </>}
      </>:tab==='accounts'?<>
        <form className="admin-create-form" onSubmit={createOfficial}>
          <div><h3>Create an official account</h3><p>For clerks, coordinators, stakeholders and secretariat reviewers. Administrator appointments must use the formal succession process.</p></div>
          <div className="admin-create-grid">
            <label>Full name<input value={officialForm.fullName} onChange={e=>setOfficialForm(x=>({...x,fullName:e.target.value}))} minLength={2} maxLength={160} required/></label>
            <label>Work email<input type="email" value={officialForm.email} onChange={e=>setOfficialForm(x=>({...x,email:e.target.value}))} maxLength={200} required/></label>
            <label>Official role<select value={officialForm.role} onChange={e=>setOfficialForm(x=>({...x,role:e.target.value}))}><option value="coordinator">Coordinator</option><option value="clerk">Assembly clerk</option><option value="secretariat">Secretariat reviewer</option><option value="stakeholder">Stakeholder</option></select></label>
            <label>Organisation (optional)<input value={officialForm.organisation} onChange={e=>setOfficialForm(x=>({...x,organisation:e.target.value}))} maxLength={200}/></label>
            <label className="admin-create-reason">Provisioning reason<input value={officialForm.reason} onChange={e=>setOfficialForm(x=>({...x,reason:e.target.value}))} minLength={10} maxLength={500} placeholder="Record the appointment or authorisation basis" required/></label>
          </div>
          <button className="button button-primary" type="submit" disabled={busy==='create-official'}>{busy==='create-official'?'Creating account…':'Create official account'}</button>
        </form>
        <div className="toolbar admin-filters">
          <div className="search-box"><Search size={17}/><input value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>e.key==='Enter'&&loadAccounts()} placeholder="Search name or official email"/></div>
          <select value={roleFilter} onChange={e=>setRoleFilter(e.target.value)}><option value="">All roles</option>{roleOptions.map(value=><option key={value} value={value}>{value.replaceAll('_',' ')}</option>)}</select>
          <select value={status} onChange={e=>setStatus(e.target.value)}><option value="active">Active accounts</option><option value="suspended">Suspended accounts</option><option value="">All statuses</option></select>
          <button className="button button-light" onClick={loadAccounts}>Search</button>
        </div>
        <div className="admin-metrics"><div><span>Accounts in this result</span><b>{loading?'…':accounts.length}</b></div><div><span>Active in result</span><b>{accounts.filter(a=>a.status==='active').length}</b></div><div><span>Suspended in result</span><b>{accounts.filter(a=>a.status==='suspended').length}</b></div></div>
        {loading?<p className="muted">Loading accounts…</p>:accounts.length===0?<p className="muted">No accounts match these filters.</p>:
          <div className="admin-list">{accounts.map(account=><article className="admin-account" key={account.id}>
            <div className="admin-account-head"><div><b>{account.full_name}</b><small>{account.email_normalized||'Child login account'} · {[account.ward,account.sub_county].filter(Boolean).join(' · ')}</small></div><span className="pill">{account.status}</span></div>
            <div className="admin-role-row"><label>Assigned role</label><select value={roles[account.id]||account.role} onChange={e=>setRoles(v=>({...v,[account.id]:e.target.value}))}>{roleOptions.map(value=><option key={value} value={value}>{value.replaceAll('_',' ')}</option>)}</select><button className="button button-light" disabled={busy===account.id||(roles[account.id]||account.role)===account.role} onClick={()=>updateRole(account)}>Save role</button></div>
            {(roles[account.id]||account.role)!==account.role&&<input value={reasons[account.id]||''} onChange={e=>setReasons(v=>({...v,[account.id]:e.target.value}))} placeholder="Reason for role change (required)"/>}
            <button className="button button-outline" disabled={busy===account.id} onClick={()=>updateStatus(account)}>{busy===account.id?'Updating…':account.status==='active'?'Suspend account':'Reactivate account'}</button>
            <button className="button button-light" disabled={busy===account.id||account.status!=="active"} onClick={()=>issueRecoveryToken(account)}>Issue recovery token</button>
          </article>)}</div>}
      </>:<>
        <div className="toolbar admin-filters"><div className="search-box"><Search size={17}/><input value={auditQuery} onChange={e=>setAuditQuery(e.target.value)} onKeyDown={e=>e.key==='Enter'&&loadAudit()} placeholder="Search activity or administrator"/></div><select value={auditLimit} onChange={e=>setAuditLimit(e.target.value)}><option value="25">Latest 25</option><option value="50">Latest 50</option><option value="100">Latest 100</option></select><button className="button button-light" onClick={loadAudit}>Search</button></div>
        {loading?<p className="muted">Loading audit events…</p>:events.length===0?<p className="muted">No audit events match this search.</p>:
          <div className="audit-list">{events.map(event=><article className="audit-event" key={event.id}><div className="audit-event-top"><b>{auditDescription(event)}</b><time>{new Date(event.created_at).toLocaleString()}</time></div><p>{event.actor_name||'System'}{event.actor_email?' · '+event.actor_email:''}</p><small>{auditEntityLabel(event.entity_type)}</small></article>)}</div>}
      </>}
    </section>
  </div>;
}

function Modal({type,onClose,onSubmit,proposal,setProposal,proposalTitle,setProposalTitle,notify}){const isProposal=type==='proposal';if(type==='register')return <ChildRegistration onClose={onClose} notify={notify}/>;return <div className="modal-backdrop" onMouseDown={onClose}><div className="modal" onMouseDown={e=>e.stopPropagation()}><button className="modal-x" onClick={onClose}><X size={18}/></button>{isProposal?<><div className="modal-symbol"><MessageCircle size={22}/></div><div className="eyebrow">CHILDREN’S PARTICIPATION</div><h2>Share your voice</h2><p className="muted">Share an idea or concern respectfully. Please do not include private details about yourself or another child.</p><form onSubmit={onSubmit}><label>Give your idea a title</label><input value={proposalTitle} onChange={e=>setProposalTitle(e.target.value)} placeholder="What would you like to talk about?" required/><label>Your contribution</label><textarea value={proposal} onChange={e=>setProposal(e.target.value)} placeholder="Describe the issue or idea..." rows="5" required/><div className="form-note"><ShieldCheck size={15}/> Your contribution is sent securely to authorised reviewers and remains private until moderated.</div><button className="button button-primary full" type="submit"><Send size={16}/> Add contribution</button></form></>:type==='agenda'?<><div className="modal-symbol"><CalendarDays size={22}/></div><div className="eyebrow">PROPOSED PROGRAMME</div><h2>Plenary Sitting No. 04</h2><p className="muted">Thursday, 12 November 2026 · 9:00 AM – 1:00 PM</p><Agenda/><p className="footnote">Illustrative agenda only. Confirm approved procedure and sitting details with the Assembly Secretariat.</p><button className="button button-primary full" onClick={onClose}>Close</button></>:<><div className="modal-symbol"><ShieldCheck size={22}/></div><div className="eyebrow">CHILD SAFEGUARDING</div><h2>Safety comes first</h2><ul className="safety-list"><li>Do not post phone numbers, home addresses, passwords or private documents.</li><li>Be respectful. Do not bully, threaten or identify another child without consent.</li><li>Do not share abuse disclosures in public forums. Use a restricted, trained safeguarding channel.</li><li>If someone is in immediate danger, contact a trusted adult or appropriate child-protection service.</li></ul><button className="button button-primary full" onClick={onClose}>I understand</button></>}</div></div>}
export default App;