import React,{Suspense,useEffect,useMemo,useRef,useState} from "react";
import {Canvas} from "@react-three/fiber";
import {OrbitControls,Text,ContactShadows,Environment} from "@react-three/drei";
import "./AssemblyChamber3D.css";

const ROWS=[8,10,12,14,16,18,22];
const formatTime=value=>{const seconds=Math.max(0,Number(value)||0);return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");};
const gold="#d9b56d",navy="#102b4d";
const labelStatus=value=>(value||"").replaceAll("_"," ").toUpperCase();

function Seat({seat,selected,onSelect,voteStatus,divisionOpen,ownHasVoted,publicView=false}){
 const member=seat.member,speaking=!!member?.is_speaking,occupied=!!member,own=!!member?.is_own,micReady=member?.microphone_status==="requested"||member?.microphone_status==="recognised";
 const material=speaking?"#16a66a":own?"#d9b56d":occupied?"#286b8e":"#173e5b";
 return <group position={seat.position} rotation={[0,seat.rotation,0]} onClick={e=>{e.stopPropagation();onSelect(seat.seatNumber);}}>
  <mesh position={[0,.48,-.12]} castShadow receiveShadow>
   <boxGeometry args={[.76,.9,.2]}/><meshStandardMaterial color={material} roughness={.32} metalness={.18} emissive={speaking?"#087b48":own?"#8a6425":"#071c2d"} emissiveIntensity={speaking?1.1:own?.65:.12}/>
  </mesh>
  <mesh position={[0,.16,.2]} castShadow receiveShadow>
   <boxGeometry args={[.78,.2,.72]}/><meshStandardMaterial color={speaking?"#35d78c":own?"#f0cc7c":occupied?"#367e9e":"#204c69"} roughness={.38} metalness={.12}/>
  </mesh>
  <mesh position={[-.34,.29,.05]} castShadow><boxGeometry args={[.09,.38,.48]}/><meshStandardMaterial color="#c2a267" metalness={.55} roughness={.38}/></mesh>
  <mesh position={[.34,.29,.05]} castShadow><boxGeometry args={[.09,.38,.48]}/><meshStandardMaterial color="#c2a267" metalness={.55} roughness={.38}/></mesh>
  <mesh position={[0,.025,.04]} receiveShadow><boxGeometry args={[.8,.06,.78]}/><meshStandardMaterial color="#102b43" roughness={.7}/></mesh>
  <mesh position={[0,.55,.72]} castShadow><boxGeometry args={[1.05,.09,.62]}/><meshStandardMaterial color="#17334b" metalness={.42} roughness={.3}/></mesh>
  <mesh position={[0,.31,.72]}><boxGeometry args={[.08,.42,.08]}/><meshStandardMaterial color="#b99a60" metalness={.65} roughness={.3}/></mesh>
  <mesh position={[0,.72,.92]}><cylinderGeometry args={[.018,.025,.34,8]}/><meshStandardMaterial color={speaking?"#22e889":micReady?"#e7b85e":"#b9c9d6"} metalness={.8} roughness={.22}/></mesh>
  <mesh position={[0,.89,.92]}><sphereGeometry args={[.045,10,8]}/><meshStandardMaterial color={speaking?"#8affc2":micReady?"#ffd27a":"#6d91aa"} emissive={speaking?"#22e889":micReady?"#9b641b":"#000000"} emissiveIntensity={speaking ? 2 : micReady ? .65 : 0}/></mesh>
  <mesh position={[0,.70,1.025]} castShadow><boxGeometry args={[.94,.48,.055]}/><meshStandardMaterial color={speaking?"#0d3b35":"#102b43"} emissive={speaking?"#064b37":"#071c2d"} emissiveIntensity={speaking ? .22 : 0} metalness={.45} roughness={.3}/></mesh>
  <Text position={[0,.84,1.06]} fontSize={.075} maxWidth={.9} color="#f0d89d" anchorX="center" anchorY="middle">{publicView?(occupied?"IN SESSION":"AVAILABLE"):member?.full_name||"DELEGATE"}</Text>
  <Text position={[0,.75,1.06]} fontSize={.047} maxWidth={.9} color="#b9d0e2" anchorX="center" anchorY="middle">{publicView?(occupied?"ASSEMBLY DELEGATE":"OPEN SEAT"):member?([member.ward,member.sub_county,member.county].filter(Boolean).join(" · ")||("SEAT "+String(seat.seatNumber).padStart(2,"0"))):"AVAILABLE · SEAT "+String(seat.seatNumber).padStart(2,"0")}</Text>
  <Text position={[0,.65,1.06]} fontSize={.038} maxWidth={.9} color={speaking?"#8affc2":divisionOpen?(voteStatus?.hasVoted|| (member?.is_own&&ownHasVoted)?"#8affc2":"#f3cf83"):"#9eb9ca"} anchorX="center" anchorY="middle">{publicView?(occupied?"SEATED":"AVAILABLE"):member?(speaking?"MIC LIVE":member.microphone_status==="requested"?"REQUEST QUEUED":member.microphone_status==="recognised"?"MIC READY":"MIC OFF"):"SEAT AVAILABLE"}{divisionOpen&&member?" · "+(voteStatus?.hasVoted|| (member.is_own&&ownHasVoted)?"VOTED":voteStatus?"AWAITING":"DIVISION"):""}</Text>
  <Text position={[0,.55,1.06]} fontSize={.045} maxWidth={.9} color={speaking?"#8affc2":divisionOpen&&member?(voteStatus?.hasVoted||(member.is_own&&ownHasVoted)?"#8affc2":"#f3cf83"):"#b9d0e2"} anchorX="center" anchorY="middle">{publicView?(occupied?"PARTICIPATING":"AWAITING DELEGATE"):speaking?"TIME LEFT · "+formatTime(member.seconds_remaining):divisionOpen&&member?(voteStatus?(voteStatus.hasVoted?"BALLOT RECORDED":"BALLOT DUE"):member.is_own?(ownHasVoted?"YOUR BALLOT RECORDED":"YOUR BALLOT DUE"):"VOTING IN PROGRESS"):member?(member.microphone_status==="requested"?"WAITING FOR RECOGNITION":member.microphone_status==="recognised"?"READY FOR THE FLOOR":"READY"):"AWAITING DELEGATE"}</Text>
  <mesh position={[0,1.02,-.115]}><sphereGeometry args={[.055,12,10]}/><meshStandardMaterial color={speaking?"#8affc2":own?"#ffe3a0":occupied?"#d9b56d":"#6d91aa"} emissive={speaking?"#22e889":own?"#d9b56d":"#000000"} emissiveIntensity={speaking?2:own?.8:0}/></mesh>
  {own&&<mesh position={[0,.035,.05]} rotation={[-Math.PI/2,0,0]}><ringGeometry args={[.49,.61,32]}/><meshBasicMaterial color="#f4ca70" transparent opacity={.95}/></mesh>}{selected&&<mesh position={[0,.04,.05]} rotation={[-Math.PI/2,0,0]}><ringGeometry args={[.64,.7,32]}/><meshBasicMaterial color="#ffffff" transparent opacity={.9}/></mesh>}
  <Text position={[0,.78,.015]} fontSize={.11} color="#f4f8fc" anchorX="center" anchorY="middle">{String(seat.seatNumber).padStart(2,"0")}</Text>
  {speaking&&<Text position={[0,1.28,0]} fontSize={.16} color="#9affc8" outlineWidth={.012} outlineColor="#063d2b" anchorX="center">{formatTime(member.seconds_remaining)}</Text>}
 </group>;
}
function ChamberScene({seats,selected,onSelect,view,visitors=[],divisionOpen=false,seatVoteStatuses={},ownHasVoted=false,displayLines=[],broadcast=false,publicView=false}){
 const top=view==="top";
 return <Canvas fallback={<div className="kca-chamber3d-fallback"><strong>3D view is unavailable on this device.</strong><span>Showing the live 100-seat chamber layout instead.</span><div className="kca-fallback-seats">{ROWS.map((count,row)=><div key={row}>{seats.filter(seat=>seat.row===row).map(seat=><i key={seat.seatNumber} className={seat.member?.is_speaking?"speaking":seat.member?"occupied":""} title={"Seat "+seat.seatNumber}/>)}</div>)}</div></div>} shadows dpr={[1,1.4]} camera={{position:broadcast?[0,24,33]:top?[0,33,.1]:[0,22,30],fov:broadcast?50:46}} gl={{antialias:true,alpha:false,powerPreference:"high-performance"}}>
  <color attach="background" args={["#091b2d"]}/>
  <fog attach="fog" args={["#091b2d",24,48]}/>
  <ambientLight intensity={.75}/>
  <directionalLight position={[-8,16,9]} intensity={2.1} castShadow shadow-mapSize-width={1024} shadow-mapSize-height={1024}/>
  <pointLight position={[0,8,-9]} color="#b6eaff" intensity={85} distance={22}/>
  <pointLight position={[0,5,5]} color="#d9b56d" intensity={35} distance={18}/>
  <mesh rotation={[-Math.PI/2,0,0]} position={[0,-.12,0]} receiveShadow><planeGeometry args={[40,40]}/><meshStandardMaterial color="#102b43" roughness={.48} metalness={.28}/></mesh>
  <mesh rotation={[-Math.PI/2,0,0]} position={[0,-.055,0]}><ringGeometry args={[11.2,11.35,96]}/><meshStandardMaterial color={gold} metalness={.7} roughness={.3}/></mesh>
  <mesh position={[0,2.1,-12.2]}><boxGeometry args={[25,4.2,.55]}/><meshStandardMaterial color="#163654" metalness={.28} roughness={.42}/></mesh>
  <mesh position={[0,2.2,-11.88]}><boxGeometry args={[15,.045,.035]}/><meshStandardMaterial color={gold} emissive={gold} emissiveIntensity={.35}/></mesh>
  <Text position={[0,2.65,-11.82]} fontSize={.34} maxWidth={23} color="#f1d99d" anchorX="center">MOMBASA COUNTY CHILDREN'S ASSEMBLY</Text>
  <mesh position={[0,4.35,-11.72]}><boxGeometry args={[10.8,2.85,.28]}/><meshStandardMaterial color="#061522" emissive="#0b2940" emissiveIntensity={.65} metalness={.35} roughness={.25}/></mesh>
  <mesh position={[0,4.35,-11.55]}><boxGeometry args={[10.5,2.58,.035]}/><meshBasicMaterial color="#0b2336"/></mesh>
  <Text position={[0,5.48,-11.5]} fontSize={.22} color="#e7c783" anchorX="center">HOUSE INFORMATION DISPLAY</Text>
  {displayLines.slice(0,5).map((line,index)=><Text key={index} position={[0,5.08-index*.39,-11.49]} fontSize={index===0?.16:index===1?.17:.135} maxWidth={9.9} color={index===0?"#e7c783":index===1?"#ffffff":index===2?"#a8dcff":index===3?"#9affc8":"#e7c783"} anchorX="center" anchorY="middle">{line}</Text>)}
  <Text position={[0,2.05,-11.82]} fontSize={.19} color="#c0d3e4" anchorX="center">SAUTI YETU · YOUR VOICE MATTERS</Text>
  {[-1,1].map(side=><group key={side} position={[side*12.1,0,1]}>
   <mesh position={[0,2.2,0]}><boxGeometry args={[.22,4.4,26]}/><meshStandardMaterial color="#a9d9ec" transparent opacity={.22} metalness={.5} roughness={.15}/></mesh>
   {[-11,-6,-1,4,9,12].map(z=><mesh key={z} position={[0,2.2,z]}><boxGeometry args={[.07,4.4,.07]}/><meshStandardMaterial color="#c9eafa" metalness={.65} roughness={.2}/></mesh>)}
   <mesh position={[0,4.45,0]}><boxGeometry args={[.42,.18,26.3]}/><meshStandardMaterial color={gold} metalness={.7} roughness={.3}/></mesh>
  </group>)}
  {[-8,-4,0,4,8].map(x=><mesh key={x} position={[x,6,1]}><boxGeometry args={[.07,.08,25]}/><meshStandardMaterial color="#c5a96e" emissive="#c5a96e" emissiveIntensity={.35}/></mesh>)}
  <mesh position={[0,.2,-8.4]} castShadow><boxGeometry args={[7,.4,3.2]}/><meshStandardMaterial color="#72552d" metalness={.42} roughness={.34}/></mesh>
  <mesh position={[0,.48,-8.4]} castShadow><boxGeometry args={[6.6,.18,2.9]}/><meshStandardMaterial color="#d1ad67" metalness={.55} roughness={.3}/></mesh>
  <mesh position={[0,1.02,-9.2]} castShadow><boxGeometry args={[3.2,1.05,1.05]}/><meshStandardMaterial color="#193a58" metalness={.3} roughness={.3}/></mesh>
  <Text position={[0,1.62,-9.18]} fontSize={.28} color="#f1d99d" anchorX="center">THE SPEAKER</Text>
  <mesh position={[3.15,.52,-8.4]} castShadow><boxGeometry args={[1.65,.72,1.2]}/><meshStandardMaterial color="#284967" metalness={.4} roughness={.35}/></mesh>
  <Text position={[3.15,1.02,-8.35]} fontSize={.15} color="#d9e8f5" anchorX="center">CLERK</Text>
  <mesh position={[0,.02,-1.5]} rotation={[-Math.PI/2,0,0]}><planeGeometry args={[1.7,12]}/><meshStandardMaterial color="#b58c4b" transparent opacity={.14}/></mesh>
  {[-1,1].map(side=><group key={"gallery-"+side}>
   <mesh position={[side*10.85,1.18,0]}><boxGeometry args={[2.15,.28,12.2]}/><meshStandardMaterial color="#24445d" metalness={.35} roughness={.4}/></mesh>
   {Array.from({length:8},(_,i)=>{const seatNumber=i+1+(side===1?8:0),occupied=visitors.includes(seatNumber);return <group key={seatNumber} position={[side*10.85,1.34,-5+i*1.42]} rotation={[0,-side*Math.PI/2,0]}>
    <mesh position={[0,.35,-.12]}><boxGeometry args={[.52,.68,.12]}/><meshStandardMaterial color={occupied?"#167b60":"#647f91"} emissive={occupied?"#07533c":"#000000"} emissiveIntensity={occupied ? .45 : 0} roughness={.42}/></mesh>
    <mesh position={[0,.12,.08]}><boxGeometry args={[.52,.12,.48]}/><meshStandardMaterial color={occupied?"#239b70":"#8299a7"} roughness={.42}/></mesh>
    <Text position={[0,.53,.34]} fontSize={.075} color={occupied?"#a8ffd4":"#e1edf5"} anchorX="center" anchorY="middle">{occupied?"IN USE":"V-"+String(seatNumber).padStart(2,"0")}</Text>
   </group>;})}
   <Text position={[side*10.85,1.85,0]} rotation={[0,-side*Math.PI/2,0]} fontSize={.22} color="#d9e8f5" anchorX="center">PUBLIC GALLERY</Text>
   <mesh position={[side*10.85,1.65,6.05]}><boxGeometry args={[2.15,.08,.08]}/><meshStandardMaterial color={gold} metalness={.7}/></mesh>
  </group>)}
  {seats.map(seat=><Seat key={seat.seatNumber} seat={seat} selected={selected===seat.seatNumber} onSelect={onSelect} voteStatus={seatVoteStatuses[seat.seatNumber]} divisionOpen={divisionOpen} ownHasVoted={ownHasVoted} publicView={publicView}/>) }
  <ContactShadows position={[0,-.09,0]} opacity={.35} scale={34} blur={2.4} far={12}/>
  <Suspense fallback={null}><Environment preset="city"/></Suspense>
  <OrbitControls makeDefault enabled={!broadcast} enablePan={false} minDistance={12} maxDistance={40} maxPolarAngle={Math.PI/2.05} minPolarAngle={.25} target={[0,1,0]} enableDamping dampingFactor={.08}/>
 </Canvas>;
}

export default function AssemblyChamber3D({attendance=[],visitors=[],floorStatus,agenda=[],motions=[],debateQueue=[],sittingTitle="",preview=false,status="in_progress",onCheckIn,canCheckIn=false,busy=false}){
 const [view,setView]=useState("perspective"),[selected,setSelected]=useState(null),[broadcast,setBroadcast]=useState(false);
 const chamberRef=useRef(null);
 useEffect(()=>{const sync=()=>setBroadcast(document.fullscreenElement===chamberRef.current);document.addEventListener("fullscreenchange",sync);return()=>document.removeEventListener("fullscreenchange",sync);},[]);
 const toggleBroadcast=async()=>{if(broadcast){if(document.fullscreenElement===chamberRef.current){await document.exitFullscreen();}else setBroadcast(false);return;}if(chamberRef.current?.requestFullscreen){try{setView("perspective");setSelected(null);await chamberRef.current.requestFullscreen();}catch{setBroadcast(true);}}else setBroadcast(true);};
 const seats=useMemo(()=>{
  const bySeat=new Map((attendance||[]).filter(a=>a.seat_number).map(a=>[Number(a.seat_number),a]));
  let number=0;
  return ROWS.flatMap((count,row)=>Array.from({length:count},(_,column)=>{
   const seatNumber=++number,spread=7+row*2;
   const x=count===1?0:(column-(count-1)/2)*(spread/(count-1));
   const z=1.2+row*1.5+Math.abs(x)*.045;
   return {seatNumber,row,column,member:bySeat.get(seatNumber)||null,position:[x,0,z],rotation:Math.atan2(-x,-(z+8.4))};
  }));
 },[attendance]);
 const checkedIn=(attendance||[]).filter(a=>a.seat_number),active=checkedIn.find(a=>a.is_speaking),selectedSeat=seats.find(s=>s.seatNumber===selected);
 const division=floorStatus?.division,seatVoteStatuses=Object.fromEntries((floorStatus?.seatStatuses||[]).map(item=>[item.seatNumber,item]));
 const activeMotion=motions.find(m=>m.status==="under_debate")||motions.find(m=>m.vote_opened_at&&!m.vote_closed_at)||motions.find(m=>m.status==="committee_review");
 const activeAgenda=agenda.find(a=>a.status==="in_progress")||agenda.find(a=>a.status==="published");
 const nextSpeakers=debateQueue.filter(q=>!q.speaking_ended_at&&["approved","pending"].includes(q.status)).sort((a,b)=>(a.status==="approved"?0:1)-(b.status==="approved"?0:1)).slice(0,2);
 const agendaPosition=activeAgenda?("ITEM "+(activeAgenda.item_number||"—")+" · "+activeAgenda.title):"Order paper awaiting publication";
 const motionStatus=activeMotion?(activeMotion.vote_opened_at&&!activeMotion.vote_closed_at?"DIVISION OPEN":activeMotion.status==="under_debate"?"DEBATE IN PROGRESS":labelStatus(activeMotion.status)):"No motion currently before the House";
 const displayLines=[sittingTitle?"SITTING · "+sittingTitle:"MOMBASA COUNTY CHILDREN’S ASSEMBLY · SAUTI YETU", "ORDER PAPER · "+agendaPosition, "MOTION · "+(activeMotion?.title||"No motion before the House")+" · "+motionStatus, active?"FLOOR · "+(active.full_name||"Recognised delegate")+" · "+formatTime(active.seconds_remaining)+" remaining":"FLOOR · Open — no active speaker", division?"HOUSE DIVISION · YES "+(division.yesCount||0)+"  NO "+(division.noCount||0)+"  ABSTAIN "+(division.abstainCount||0)+" · "+(division.votesCast||0)+"/"+(division.eligibleCount||0)+" votes":nextSpeakers.length?"NEXT SPEAKERS · "+nextSpeakers.map(q=>q.speaker_name||"Delegate").join("  →  "):"NEXT SPEAKERS · No requests in queue"];
 return <section ref={chamberRef} className={"kca-chamber3d"+(broadcast?" broadcast-active":"")} aria-label="Interactive 3D KCA Assembly chamber">
  <div className="kca-chamber3d-toolbar"><div><span className="kca-chamber3d-kicker">KCA · SAUTI YETU</span><h3>{preview?"The Assembly Chamber":"Live Assembly Chamber"}</h3><p>{preview?"A 100-seat parliamentary chamber · interactive 3D model":"Live seating connected to the official sitting register"}</p></div>
   <div className="kca-chamber3d-views">{!broadcast&&<><button type="button" className={view==="perspective"?"active":""} onClick={()=>setView("perspective")}>3D view</button><button type="button" className={view==="top"?"active":""} onClick={()=>setView("top")}>Top view</button></>}<button type="button" className={broadcast?"active":"broadcast-button"} onClick={toggleBroadcast}>{broadcast?"Exit broadcast":"Broadcast mode ⛶"}</button></div>
  </div>
  <div className="kca-chamber3d-status"><span><i className={preview?"preview":""}/>{preview?"PREVIEW":status==="in_progress"?"SITTING LIVE":String(status||"").replaceAll("_"," ").toUpperCase()}</span><b>{checkedIn.length} <small>/ 100 DELEGATES SEATED</small></b>{active?<strong className="kca-active-floor">● {active.full_name||"Delegate"} · {formatTime(active.seconds_remaining)} remaining</strong>:<strong className="kca-open-floor">Floor open · no active speaker</strong>}</div>
  {division&&<div className="kca-chamber3d-division"><b>HOUSE DIVISION · {division.title}</b><span>{division.votesCast}/{division.eligibleCount} votes recorded</span><span>YES {division.yesCount} · NO {division.noCount} · ABSTAIN {division.abstainCount}</span></div>}
  <div className="kca-chamber3d-canvas"><ChamberScene seats={seats} visitors={visitors} selected={selected} onSelect={setSelected} view={view} divisionOpen={!!division} seatVoteStatuses={seatVoteStatuses} ownHasVoted={!!division?.ownHasVoted} displayLines={displayLines} broadcast={broadcast}/><div className="kca-chamber3d-hint">DRAG TO ROTATE · SCROLL TO ZOOM · SELECT A SEAT</div>{broadcast&&<><div className="kca-broadcast-top"><span>KCA · SAUTI YETU</span><b>{sittingTitle||"MOMBASA COUNTY CHILDREN’S ASSEMBLY"}</b><i>{status==="in_progress"?"LIVE SITTING":String(status||"").replaceAll("_"," ").toUpperCase()}</i></div><div className="kca-broadcast-bottom"><div><small>HOUSE FLOOR</small><strong>{active?active.full_name||"Recognised delegate":"Floor open"}</strong></div><div><small>{division?"HOUSE DIVISION":"DELEGATES SEATED"}</small><strong>{division?`${division.votesCast||0}/${division.eligibleCount||0} votes · YES ${division.yesCount||0} · NO ${division.noCount||0}`:`${checkedIn.length} / 100`}</strong></div><div><small>NEXT SPEAKERS</small><strong>{nextSpeakers.length?nextSpeakers.map(q=>q.speaker_name||"Delegate").join(" · "):"Queue clear"}</strong></div></div></>}</div>
  <div className="kca-chamber3d-legend"><span><i className="vacant"/> Available seat</span><span><i className="occupied"/> Checked in</span><span><i className="speaking"/> Speaking</span><span><i className="own"/> Your seat</span></div>
  {selectedSeat&&<div className="kca-seat-detail"><div><b>Seat {String(selectedSeat.seatNumber).padStart(2,"0")}</b><span>{selectedSeat.member?(selectedSeat.member.full_name||"Delegate"):"Available seat"}</span></div><small>{selectedSeat.member?(selectedSeat.member.is_speaking?"Currently recognised by the Speaker":selectedSeat.member.is_own?"Your assigned seat":"Checked-in delegate"):"No delegate has checked in to this seat."}</small><button type="button" onClick={()=>setSelected(null)} aria-label="Close seat details">×</button></div>}
  {canCheckIn&&<div className="kca-chamber3d-checkin"><span>Your seat is assigned automatically when you check in.</span><button type="button" disabled={busy} onClick={onCheckIn}>{busy?"Checking in…":"Check in and take my seat"}</button></div>}
  <div className="kca-chamber3d-foot">100 DELEGATE SEATS <span>•</span> PUBLIC GALLERY <span>•</span> SPEAKER’S DAIS</div>
 </section>;
}


export function PublicAssemblyChamber3D({attendanceCount=0,floor=null,agenda=[],divisions=[]}){
 const [view,setView]=useState("perspective"),[expanded,setExpanded]=useState(false);
 const chamberRef=useRef(null);
 useEffect(()=>{const sync=()=>setExpanded(document.fullscreenElement===chamberRef.current);document.addEventListener("fullscreenchange",sync);return()=>document.removeEventListener("fullscreenchange",sync);},[]);
 const seats=useMemo(()=>{
  let number=0;const occupied=Math.max(0,Math.min(100,Number(attendanceCount)||0));
  return ROWS.flatMap((count,row)=>Array.from({length:count},(_,column)=>{
   const seatNumber=++number,spread=7+row*2,x=count===1?0:(column-(count-1)/2)*(spread/(count-1)),z=1.2+row*1.5+Math.abs(x)*.045;
   return {seatNumber,row,column,member:seatNumber<=occupied?{full_name:"",is_speaking:false}:null,position:[x,0,z],rotation:Math.atan2(-x,-(z+8.4))};
  }));
 },[attendanceCount]);
 const division=divisions?.[0];
 const lines=["MOMBASA COUNTY CHILDREN'S ASSEMBLY · PUBLIC CHAMBER",agenda?.[0]?"ORDER PAPER · "+agenda[0].title:"ORDER PAPER · No published item",floor?"FLOOR · A delegate is speaking":"FLOOR · Open",division?"CLOSED DIVISION · YES "+division.yesCount+" · NO "+division.noCount+" · ABSTAIN "+division.abstainCount:"HOUSE DIVISION · No published result","PUBLIC VIEW · DELEGATE IDENTITIES AND BALLOTS HIDDEN"];
 const toggleFullscreen=async()=>{if(document.fullscreenElement===chamberRef.current){await document.exitFullscreen();return;}try{await chamberRef.current?.requestFullscreen();}catch{setExpanded(true);}};
 return <section ref={chamberRef} className={"kca-public-chamber"+(expanded?" is-expanded":"")} aria-label="Public 3D Assembly chamber">
  <div className="kca-public-chamber-head"><div><span>LIVE CHAMBER · 3D VIEW</span><b>Inside the Assembly</b><small>100 delegate seats · Speaker’s dais · public gallery</small></div><div className="kca-public-chamber-actions"><button type="button" className={view==="perspective"?"active":""} onClick={()=>setView("perspective")}>3D view</button><button type="button" className={view==="top"?"active":""} onClick={()=>setView("top")}>Top view</button><button type="button" onClick={toggleFullscreen}>{expanded?"Exit full screen":"Full screen"}</button></div></div>
  <div className="kca-public-chamber-canvas"><ChamberScene seats={seats} selected={null} onSelect={()=>{}} view={view} displayLines={lines} broadcast={expanded} publicView/><div className="kca-public-chamber-overlay"><span><i className={floor?"live":""}/>{floor?"FLOOR ACTIVE":"PUBLIC CHAMBER VIEW"}</span><b>{Math.max(0,Math.min(100,Number(attendanceCount)||0))} / 100 DELEGATES SEATED</b></div></div>
  <div className="kca-public-chamber-legend"><span><i className="occupied"/> Seated delegate</span><span><i className="vacant"/> Available seat</span><span><i className="speaking"/> Active floor status is shown separately</span></div>
 </section>;
}
