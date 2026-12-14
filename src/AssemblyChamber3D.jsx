import React,{useMemo,useState} from "react";
import "./AssemblyChamber3D.css";

const ROWS=[6,8,10,12,12,12];
const formatTime=value=>{const seconds=Math.max(0,Number(value)||0);return Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");};

export default function AssemblyChamber3D({attendance=[],preview=false,status="in_progress",onCheckIn,canCheckIn=false,busy=false}){
 const [view,setView]=useState("perspective");
 const [rotation,setRotation]=useState(0);
 const [zoom,setZoom]=useState(0.94);
 const [selected,setSelected]=useState(null);
 const seats=useMemo(()=>{
  const bySeat=new Map((attendance||[]).filter(a=>a.seat_number).map(a=>[Number(a.seat_number),a]));
  let number=0;
  return ROWS.map((count,row)=>Array.from({length:count},(_,column)=>{
   const seatNumber=++number;
   return {seatNumber,row,column,member:bySeat.get(seatNumber)||null};
  }));
 },[attendance]);
 const checkedIn=(attendance||[]).filter(a=>a.seat_number);
 const active=checkedIn.find(a=>a.is_speaking);
 const selectedSeat=selected?seats.flat().find(s=>s.seatNumber===selected):null;
 return <section className={"kca-chamber3d "+(view==="top"?"view-top":"view-perspective")} aria-label="Interactive 3D KCA Assembly chamber">
  <div className="kca-chamber3d-toolbar">
   <div><span className="kca-chamber3d-kicker">KCA · SAUTI YETU</span><h3>{preview?"The Assembly Chamber":"Live Assembly Chamber"}</h3><p>{preview?"A 60-seat parliamentary chamber preview":"Live seating connected to the official sitting register"}</p></div>
   <div className="kca-chamber3d-views" aria-label="Chamber camera view">
    <button type="button" className={view==="perspective"?"active":""} onClick={()=>setView("perspective")}>3D view</button>
    <button type="button" className={view==="top"?"active":""} onClick={()=>setView("top")}>Top view</button><button type="button" onClick={()=>setRotation(v=>Math.max(-24,v-8))} aria-label="Rotate chamber left">↶</button><button type="button" onClick={()=>setRotation(v=>Math.min(24,v+8))} aria-label="Rotate chamber right">↷</button><button type="button" onClick={()=>setZoom(v=>Math.max(0.72,Number((v-0.08).toFixed(2))))} aria-label="Zoom out">−</button><button type="button" onClick={()=>setZoom(v=>Math.min(1.12,Number((v+0.08).toFixed(2))))} aria-label="Zoom in">+</button>
   </div>
  </div>
  <div className="kca-chamber3d-status">
   <span><i className={preview?"preview":""}/>{preview?"PREVIEW":status==="in_progress"?"SITTING LIVE":String(status||"").replaceAll("_"," ").toUpperCase()}</span>
   <b>{checkedIn.length} <small>/ 60 DELEGATES SEATED</small></b>
   {active?<strong className="kca-active-floor">● {active.full_name||"Delegate"} · {formatTime(active.seconds_remaining)} remaining</strong>:<strong className="kca-open-floor">Floor open · no active speaker</strong>}
  </div>
  <div className="kca-chamber3d-viewport" style={{"--chamber-rotation":rotation+"deg","--chamber-zoom":zoom}}>
   <div className="kca-chamber3d-world">
    <div className="kca-back-wall"><div className="kca-wall-emblem">KCA</div><span>KENYA CHILDREN’S ASSEMBLY</span><i/><small>SAUTI YETU · YOUR VOICE MATTERS</small></div>
    <div className="kca-side-wall left"/><div className="kca-side-wall right"/>
    <div className="kca-glass-gallery gallery-left"><i/><i/><i/><span>PUBLIC GALLERY</span></div><div className="kca-glass-gallery gallery-right"><i/><i/><i/><span>PUBLIC GALLERY</span></div>
    <div className="kca-ceiling-ribs"><i/><i/><i/><i/><i/></div><div className="kca-ceiling-lights"><i/><i/><i/></div>
    <div className="kca-floor-aisle"><i/><i/><span>ASSEMBLY FLOOR</span></div>
    <div className="kca-speaker-dais"><div className="kca-dais-front">THE SPEAKER</div><div className="kca-speaker-desk"><span>✦</span><b>SPEAKER</b><small>PRESIDING OFFICER</small></div><div className="kca-clerk-desk">CLERK’S DESK</div></div>
    <div className="kca-floor-inlay"><span>THE HOUSE FLOOR</span></div>
    <div className="kca-delegate-rows">
     {seats.map((row,rowIndex)=><div className={"kca-delegate-row row-"+rowIndex} key={rowIndex}>
      {row.map(seat=>{
       const a=seat.member;
       const speaking=!!a?.is_speaking;
       const classes=["kca-3d-seat",a?"occupied":"vacant",speaking?"speaking":"",a?.is_own?"own":"",selected===seat.seatNumber?"selected":""].filter(Boolean).join(" ");
       const angle=(seat.column-(row.length-1)/2)*3.1;
       return <button type="button" key={seat.seatNumber} className={classes} style={{"--seat-angle":angle+"deg"}} onClick={()=>setSelected(selected===seat.seatNumber?null:seat.seatNumber)} aria-label={a?(a.full_name||"Delegate")+", seat "+seat.seatNumber+(speaking?", speaking now":""):"Available seat "+seat.seatNumber} title={a?(a.full_name||"Delegate")+" · Seat "+seat.seatNumber+(speaking?" · Speaking now":""):"Available · Seat "+seat.seatNumber}>
        <span className="kca-seat-back"/><span className="kca-seat-cushion"/><span className="kca-seat-number">{String(seat.seatNumber).padStart(2,"0")}</span>
        {speaking&&<span className="kca-seat-timer">{formatTime(a.seconds_remaining)}</span>}
       </button>;
      })}
     </div>)}
    </div>
    <div className="kca-chamber-front-mark">UNITY · PARTICIPATION · ACCOUNTABILITY</div>
   </div>
  </div>
  <div className="kca-chamber3d-legend"><span><i className="vacant"/> Available seat</span><span><i className="occupied"/> Checked in</span><span><i className="speaking"/> Speaking</span><span><i className="own"/> Your seat</span></div>
  {selectedSeat&&<div className="kca-seat-detail"><div><b>Seat {String(selectedSeat.seatNumber).padStart(2,"0")}</b><span>{selectedSeat.member?(selectedSeat.member.full_name||"Delegate"):"Available seat"}</span></div><small>{selectedSeat.member?(selectedSeat.member.is_speaking?"Currently recognised by the Speaker":selectedSeat.member.is_own?"Your assigned seat":"Checked-in delegate"):"No delegate has checked in to this seat."}</small><button type="button" onClick={()=>setSelected(null)} aria-label="Close seat details">×</button></div>}
  {canCheckIn&&<div className="kca-chamber3d-checkin"><span>Your seat is assigned automatically when you check in.</span><button type="button" disabled={busy} onClick={onCheckIn}>{busy?"Checking in…":"Check in and take my seat"}</button></div>}
  <div className="kca-chamber3d-foot">60 DELEGATE SEATS <span>•</span> SPEAKER’S DAIS <span>•</span> OFFICIAL PARLIAMENTARY FLOOR</div>
 </section>;
}
