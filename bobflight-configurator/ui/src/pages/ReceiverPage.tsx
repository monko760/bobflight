import {StoragePanel} from "../components/StoragePanel";
import { useEffect, useRef, useState } from "react";
import { PageStateHeader } from "../components/PageStateHeader";
import { useHost } from "../hooks/useHost";
import { isGateBusy } from "../protocol/commandGate";
import { parsePorts, type CliCommand } from "../protocol";
import { parseReceiver, type ReceiverReading, type ReceiverMap } from "../protocol/receiver";
import { ReceiverLinkReadout } from "../components/ReceiverLinkReadout";
import { CrsfTelemetrySection } from "../components/CrsfTelemetrySection";


const names=["Roll","Pitch","Yaw","Throttle",...Array.from({length:12},(_,i)=>`AUX${i+1}`)];
const linkLabels={unbound:"UART unavailable",waiting:"Waiting for valid channel frames",live:"Receiver reported live channel frames",lost:"Receiver signal lost"};

export function ReceiverPage() {
  const {host,connectionStatus,postFlashGate,refreshStatus}=useHost();
  const connected=connectionStatus==="connected" && !postFlashGate;
  const [reading,setReading]=useState<ReceiverReading|null>(null);
  const [uart,setUart]=useState<number|null>(null);
  const [ports,setPorts]=useState<number[]>([]);
  const [map,setMap]=useState<ReceiverMap|null>(null);
  const [error,setError]=useState("");
  const [reply,setReply]=useState("");
  const [pending,setPending]=useState(false);
  const [receivedAt,setReceivedAt]=useState(0);
  const [clock,setClock]=useState(0);
  const epoch=useRef(0), chain=useRef<Promise<unknown>>(Promise.resolve());
  // N9: bumped after a backup restore so CrsfTelemetrySection re-reads crsf_telemetry.
  const [restoreCount,setRestoreCount]=useState(0);
  function accept(next:ReceiverReading) {
    setReading(next);setReceivedAt(performance.now());setError("");
    setUart(old=>old??next.uart);
    setMap(old=>old??next.map);
  }
  useEffect(()=>{
    const id=++epoch.current;
    let timer:ReturnType<typeof setTimeout>;
    setReading(null);setUart(null);setPorts([]);setMap(null);setReply("");setError("");setPending(false);
    if(!connected)return;
    let portsLoaded=false;
    const watchdog=setInterval(()=>setClock(performance.now()),100);
    function poll() {
      chain.current=chain.current.catch(()=>{}).then(async()=>{
        if(id!==epoch.current)return;
        try {
          if(!portsLoaded){
            try {
              const available=parsePorts(await host.sendCommand("ports"));
              if(id!==epoch.current)return;
              setPorts(available.ports.filter(p=>p.selectable && p.id!==0).map(p=>p.id));
            } catch { if(id===epoch.current)setPorts([]); }
            portsLoaded=true;
          }
          const next=parseReceiver(await host.sendCommand("receiver"));
          if(id===epoch.current)accept(next);
        } catch(e) {
          // G3: a failed poll keeps the last reading (it ages out of "responding" after 750 ms) so the
          // StoragePanel is never reset by it. A busy gate (another command, e.g. a storage save) is not an error.
          if(id===epoch.current && !isGateBusy(e))setError(String(e));
        }
      }).finally(()=>{if(id===epoch.current)timer=setTimeout(poll,200);});
    }
    poll();
    return()=>{++epoch.current;clearTimeout(timer);clearInterval(watchdog);};
  },[host,connected]);
  const responding=connected && reading!==null && clock-receivedAt<750;
  // A retained report can still be in the control grace period after a failed poll.
  const showChannels=responding && !error && reading?.link==="live";
  const reportedFailsafe=!reading ? "Unknown" : reading.failsafe ? "Active" : "Inactive";
  const editable=responding && reading?.armed===0 && reading?.bench_active===0 && !pending;
  async function apply(cmd:CliCommand) {
    if(!editable || (cmd.startsWith("receiver_uart ") && !ports.includes(Number(cmd.split(" ")[1]))))return;
    const id=epoch.current;
    setPending(true);setReply("");
    const job=chain.current.catch(()=>{}).then(async()=>{
      if(id!==epoch.current || host.getConnectionStatus()!=="connected")return;
      const response=await host.sendCommand(cmd);
      if(/refused|failed|unknown|unsupported/i.test(response))throw new Error(response.trim());
      const next=parseReceiver(await host.sendCommand("receiver"));
      if(id!==epoch.current)return;
      accept(next);
      if(cmd.startsWith("receiver_uart "))setUart(next.uart);
      if(cmd.startsWith("receiver_map "))setMap(next.map);
      setReply("Applied and read back from the board. Verify every control again. Click Save to controller to retain the applied settings after reboot.");
    });
    chain.current=job;
    try{await job;}catch(e){if(id===epoch.current)setError(String(e));}
    finally{if(id===epoch.current)setPending(false);}
  }
  const connectionLabel = {
    connected: "Connected", connecting: "Connecting", reconnecting: "Reconnecting",
    disconnected: "Disconnected", error: "Connection error",
  }[connectionStatus];
  const reportState = connectionStatus !== "connected" ? null
    : postFlashGate ? "Receiver report unavailable"
    : error ? "Receiver error"
    : pending ? "Applying receiver change…"
    : !reading ? "Waiting for receiver report"
    : !responding ? "Receiver report stale"
    : "Receiver report loaded";
  const selectionState = !responding || !reading || pending || error ? null
    : uart === null || map === null ? "Selections unavailable"
    : uart !== reading.uart && map !== reading.map ? "UART and mapping differ"
    : uart !== reading.uart ? "UART selection differs"
    : map !== reading.map ? "Mapping selection differs"
    : "UART and mapping match report";

  return <div className="panel">
    <PageStateHeader
      title="Receiver"
      status={<>
        <span className="badge">{connectionLabel}</span>
        {reportState && <span>{reportState}</span>}
        {selectionState && <strong>{selectionState}</strong>}
      </>}
    />
    <StoragePanel requiredScope="receiver_map" blocked={pending||!reading||uart!==reading.uart||map!==reading.map} onRestored={async()=>{
      setRestoreCount(c=>c+1);
      try{
        const next=parseReceiver(await host.sendCommand("receiver"));
        accept(next);setUart(next.uart);setMap(next.map);
      }catch{setUart(null);setMap(null);}
    }}/>
    <p>Remove propellers, power the receiver and turn on your transmitter. Move one control at a time and check its name and direction below.</p>
    <p role="status" className={showChannels?"":"banner-warn"}>
      {connectionStatus !== "connected" ? "Connect your board first."
        : postFlashGate ? "Receiver report unavailable."
        : !responding ? "No current receiver diagnostics."
        : error ? "Current receiver data unavailable. Packet details and link statistics are from the previous receiver report."
        : linkLabels[reading!.link]}
    </p>
    {error&&<p role="alert" className="fail">{error}</p>}
    <div style={{display:"flex",gap:"1rem",flexWrap:"wrap"}}>
      <span>Applied UART: {responding?reading!.uart:"—"}</span>
      <span>Applied order: {responding?reading!.map:"—"}</span>
      <span>Last packet age: {!responding?"Unknown":reading!.age_ms>=0?`${reading!.age_ms} ms when reported`:"No frame"}</span>
      <span>Valid frames: {responding?reading!.frames:"—"}</span>
      <span>Failsafe: {!responding ? "Unknown" : error ? `Unknown (last report: ${reportedFailsafe})` : reportedFailsafe}</span>
    </div>
    <h3>CRSF link statistics</h3>
    <ReceiverLinkReadout reading={responding?reading:null}/>
    <p className="muted" data-rx-link-help="loss">Once the receiver has sent link statistics, the firmware treats LQ 0, no statistics for more than 1 second, or a link too slow to fly (fewer than 8 channel frames per second, such as a ~4 Hz mode: <code>link-rate-low</code>) as receiver loss. The report cannot confirm physical output or response time. “absent” means none were seen since boot, so loss detection uses channel frames only.</p>
    <p className="muted" data-rx-link-help="rf-mode">The RF mode number a receiver reports is not a loss signal: ExpressLRS 4.x reports its 900 MHz 25 Hz rate as RF mode 0, which is a healthy link. Firmware before this change reported <code>rf-mode-low</code> for RF mode 0; update the firmware if you see it.</p>
    <CrsfTelemetrySection key={restoreCount} host={host} connectionStatus={connectionStatus} postFlashGate={postFlashGate} refreshStatus={refreshStatus}/>
    <h3>Receiver connection</h3>
    <p><label htmlFor="receiver-protocol">Receiver protocol</label>{" "}
      <select id="receiver-protocol" aria-describedby="receiver-protocol-help" value="CRSF" disabled={!editable}
        onChange={()=>{/* CRSF is fixed in firmware; no protocol mutation command exists yet. */}}>
        <option value="CRSF">CRSF</option>
      </select>
    </p>
    <p id="receiver-protocol-help" className="muted">CRSF is the only supported receiver protocol for now. It is fixed in firmware, so no separate protocol Apply or Save is needed. UART and channel-order changes still require Apply, then Save to controller.</p>
    <label>Receiver TX wire connects to board pad <select id="receiver-uart" value={uart??0} disabled={!editable||!ports.length} onChange={e=>setUart(Number(e.target.value))}>
      {!ports.includes(uart??0)&&<option value={uart??0} disabled>{uart===null?"Awaiting board UARTs":`Current UART${uart} (fixed)`}</option>}
      {ports.map(n=><option key={n} value={n}>R{n} / UART{n}</option>)}
    </select></label>{" "}
    <button disabled={!editable||uart===null||!ports.includes(uart)} onClick={()=>void apply(`receiver_uart ${uart}` as CliCommand)}>Apply UART</button>
    <p><label>Transmitter channel order <select value={map??"AETR"} disabled={!editable} onChange={e=>setMap(e.target.value as ReceiverMap)}>
      <option value="AETR">AETR — Roll, Pitch, Throttle, Yaw</option>
      <option value="TAER">TAER — Throttle, Roll, Pitch, Yaw</option>
    </select></label>{" "}
    <button disabled={!editable||map===null} onClick={()=>void apply(`receiver_map ${map}` as CliCommand)}>Apply mapping</button></p>
    <p className="muted">CRSF uses 420000 baud. UART choices come from the connected board; channel order defaults to AETR. Configure the receiver’s serial output as CRSF. Settings changes require disarmed motors and no active bench test. Apply each change, then Save to controller to keep it after reboot.</p>
    {reply&&<p role="status">{reply}</p>}
    <h3>Mapped controls</h3>
    {!showChannels&&<p>Channel bars are hidden until valid, recent RC frames arrive. Last-known positions are not live controls.</p>}
    <table style={{width:"100%"}}><thead><tr><th>Control</th><th>Value</th><th>Position</th></tr></thead><tbody>
      {names.map((name,i)=><tr key={name}><td>{name}{i===4?" · Arm switch":""}</td>
        <td>{showChannels?`${(reading!.channels[i]*100).toFixed(1)}%`:"—"}</td>
        <td>{showChannels&&<meter aria-label={name} style={{width:"100%",minWidth:"120px"}} min={i===3?0:-1} max={1} value={reading!.channels[i]}/>}</td></tr>)}
    </tbody></table>
    <p className="muted">Roll, pitch and yaw should center near 0%. Throttle should span 0–100%. AUX1 is the arm switch; verify its low/high positions with props removed. This page never sends an arm command.</p>
    <details><summary>Connection troubleshooting</summary>
      <p>CRC errors: {responding?reading!.crc_errors:"—"} · Stream resets: {responding?reading!.stream_resets:"—"}</p>
      <p>Waiting: check receiver power, transmitter binding, CRSF output and the selected RX pad. Increasing CRC errors: check wiring, common ground and the receiver’s baud setting. A frame is stale after 250 ms without valid channel data.</p>
      <p>Frame count and counters restart after a UART or mapping change. Uplink link quality (RSSI/LQ) comes from CRSF link statistics when the receiver sends them. On firmware with CRSF telemetry (storage scope crsf_telemetry), the flight controller can send Battery (0x08), Attitude (0x1E) and Flight Mode (0x21) telemetry back to the radio; see CRSF telemetry above.</p>
    </details>
  </div>;
}
