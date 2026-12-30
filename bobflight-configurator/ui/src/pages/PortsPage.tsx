import { PageStateHeader } from "../components/PageStateHeader";
import {StoragePanel} from "../components/StoragePanel";
import {useEffect,useState} from 'react';
import {parsePorts,type CliCommand} from '../protocol';
import {useConfigSnapshot} from './useConfigSnapshot';
export function PortsPage(){
 const q=useConfigSnapshot('ports',parsePorts),s=q.snapshot;const [uart,setUart]=useState<number|null>(null),[reply,setReply]=useState('');
 useEffect(()=>{setUart(s?.receiverUart??null);},[s]);
 const editable=q.connected&&!!s&&!s.armed&&!s.benchActive&&!q.pending;
 async function apply(){if(!editable||uart===null||!s?.ports.some(p=>p.id===uart&&p.selectable))return;const next=await q.execute(`receiver_uart ${uart}` as CliCommand,v=>{if(v.receiverUart!==uart)throw Error('UART readback does not match request');});if(next)setReply('UART applied and read back. Verify receiver controls. Use Save to controller to retain this change after power-off.');}
 const status = !q.connected ? "Disconnected or blocked · Ports unavailable"
   : q.error ? "Connected · Ports request failed"
   : q.pending ? (s?.source === "mock" ? "Demo · Ports request in progress" : "Connected · Ports request in progress")
   : !s ? "Connected · Waiting for ports"
   : [
       s.source === "mock" ? "Demo" : "Connected",
       "Ports loaded",
       uart === null ? "No UART selected"
         : uart !== s.receiverUart ? "UART selection not applied · Save excludes this selection"
         : "No local UART changes",
     ].join(" · ");
 return <div className="panel">
  <PageStateHeader title="Ports" status={status} actions={<button disabled={!q.connected||q.pending} onClick={()=>void q.execute()}>Refresh ports</button>}/>
  <StoragePanel revision={q.loadedAt} blocked={q.pending} onRestored={()=>void q.execute()}/><p>Remove propellers. USB remains the CLI connection; this version supports only the advertised CRSF receiver UARTs.</p>
 {!q.connected&&<p className="banner-warn">Connect your board first.</p>}{q.error&&<p role="alert" className="fail">{q.error}</p>}
 {s&&<><p>{s.board} {s.source==='mock'?'— DEMO, no physical UARTs':''}</p><p>Last snapshot: {new Date(q.loadedAt).toLocaleTimeString()}. Armed: {s.armed?'yes':'no'}; motor bench: {s.benchActive?'active':'inactive'}.</p>
 <table><thead><tr><th>Port</th><th>TX pin</th><th>RX pin</th><th>Role</th></tr></thead><tbody>{s.ports.map(p=><tr key={p.id}><td>{p.label}</td><td>{p.txPin}</td><td>{p.rxPin}</td><td>{p.role}</td></tr>)}</tbody></table>
 <p><label>CRSF receiver UART <select aria-label="CRSF receiver UART" disabled={!editable} value={uart??0} onChange={e=>setUart(Number(e.target.value))}><option value={0} disabled>No receiver UART</option>{s.ports.filter(p=>p.id!==0).map(p=><option key={p.id} value={p.id} disabled={!p.selectable}>{p.label}</option>)}</select></label>{' '}<button disabled={!editable||uart===null||!s.ports.some(p=>p.id===uart&&p.selectable)} onClick={()=>void apply()}>Apply UART</button></p></>}
 <section data-testid="ports-unsupported-roles">
  <h3>Unsupported roles</h3>
  <p>GPS, MSP, VTX and telemetry roles are not in this firmware. The table lists only roles the controller reports: cli, crsf, or none. There is no control on this page for the unsupported roles.</p>
 </section>
 <p>The CRSF receiver UART edit applies immediately. Save to controller makes that supported setting persistent.</p>{reply&&<p role="status">{reply}</p>}</div>;
}
