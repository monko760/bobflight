/* SPDX-License-Identifier: Apache-2.0 */
import {useId} from 'react';
import {aircraftProjection, QUADX_MOTORS} from '../sensors/aircraftView';

type Props={roll:number;pitch:number;yaw:number;ready:boolean};
export function AircraftAttitudeView({roll,pitch,yaw,ready}:Props){
  const valid=ready&&[roll,pitch,yaw].every(Number.isFinite);
  const project=aircraftProjection(valid?roll:0,valid?pitch:0,valid?yaw:0);
  const front=project(145,0),back=project(-145,0);
  // Signed area of the projected forward/right axes identifies the visible face.
  // This describes the angled drawing, not whether the aircraft is physically upright.
  const [cx,cy]=project(0,0);
  const [rx,ry]=project(0,145);
  const area=(front[0]-cx)*(ry-cy)-(front[1]-cy)*(rx-cx);
  const face=Math.abs(area)<1 ? 'Edge-on view' : area>0 ? 'Top visible' : 'Underside visible';
  const stripeId=useId();
  const underside=face==='Underside visible';
  const marking=underside ? 'UNDERSIDE' : face==='Top visible' ? 'TOP' : 'EDGE-ON';
  const color=underside ? '#fbbf24' : face==='Top visible' ? '#67e8f9' : '#cbd5e1';
  const surface=underside ? `url(#${stripeId})` : color;
  const pose=valid ? `Reported roll ${roll.toFixed(1)}° · Preview heading ${yaw.toFixed(1)}°` : '';
  const camera=`Preview camera · ${face}`;
  const explanation=underside ? 'Pitch alone can bring the underside into view, even at 0° roll.' : '';
  const sides='Aircraft right • M1 back right, M2 front right. Aircraft left • M3 back left, M4 front left.';
  const motors=QUADX_MOTORS.map(m=>({...m,point:project(m.x,m.y)}));
  const points=(p:[number,number][])=>p.map(v=>v.join(',')).join(' ');
  // Keep all six labels upright and separate even in an edge-on view.
  const used:[number,number][]=[];
  const place=([x,y]:[number,number]):[number,number]=>{
    for(const [dx,dy] of [[0,0],[0,-32],[0,32],[-64,0],[64,0],[-64,-32],[64,32],[0,-64],[0,64]]){
      const q:[number,number]=[Math.max(34,Math.min(446,x+dx)),Math.max(18,Math.min(302,y+dy))];
      if(used.every(p=>Math.abs(p[0]-q[0])>=64||Math.abs(p[1]-q[1])>=30)){used.push(q);return q;}
    }
    const q:[number,number]=[34+used.length*64,302];used.push(q);return q;
  };
  const labels=[{text:'FRONT',point:front,key:'front',accent:true},{text:'BACK',point:back,key:'back',accent:false},
    ...motors.map(m=>({text:`M${m.number}`,point:m.point,key:`motor-${m.number}`,accent:m.front}))]
    .map(label=>({...label,label:place(label.point)}));
  return <>
    {valid && <div data-testid="aircraft-pose" style={{marginTop:'.8rem'}}>
      <strong>{pose}</strong>
      <div>{camera}</div>
      {explanation && <div>{explanation}</div>}
      <div>{sides}</div>
      <div>Track FRONT for heading. Roll or heading can swap the sides on screen.</div>
    </div>}
    <svg viewBox="0 -48 480 368" role="img"
    aria-label={valid ? `Aircraft orientation. ${pose}. ${camera}. ${explanation ? explanation+' ' : ''}${sides}` : 'Orientation unavailable. Waiting for fresh telemetry.'}
    data-aircraft-view="true" data-attitude-ready={valid} style={{width:'100%',background:'#101923',borderRadius:10,border:'1px solid #334155'}}>
    <title>Aircraft orientation. M1 rear-right, M2 front-right, M3 rear-left, M4 front-left.</title>
    {!valid?<text x="240" y="160" textAnchor="middle" fill="#cbd5e1" fontSize="13">Orientation unavailable. Waiting for fresh telemetry.</text>:<g>
      {underside && <defs>
        <pattern id={stripeId} width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
          <rect width="12" height="12" fill={color}/>
          <rect width="4" height="12" fill="#78350f"/>
        </pattern>
      </defs>}
      {/* Reserve a strip outside the projected scene so labels never cover the face marking. */}
      <rect x="0" y="-48" width="480" height="44" fill={surface}/>
      <rect x="134" y="-48" width="212" height="44" fill={color} data-testid="face-background"/>
      <text x="240" y="-34" textAnchor="middle" fontWeight="700" fontSize="14"
        fill="#101923">PREVIEW CAMERA</text>
      <text x="240" y="-10" textAnchor="middle" fontWeight="800" fontSize="24"
        fill="#101923" data-testid="face-marking">{marking}</text>
      {motors.map(m=><g key={m.number} data-motor={m.number} data-position={m.position}>
        <line x1="240" y1="160" x2={m.point[0]} y2={m.point[1]} stroke={surface} strokeWidth="10" strokeLinecap="round"/>
        <ellipse cx={m.point[0]} cy={m.point[1]} rx="27" ry="20" fill="#172c40" stroke={m.front?'#38bdf8':'#94a3b8'} strokeWidth="3"/>
      </g>)}
      <polygon points={points([project(45,0),project(18,-23),project(-30,-23),project(-30,23),project(18,23)])} fill={surface} data-testid="aircraft-surface" stroke="#0f172a" strokeWidth="2"/>
      <line x1="240" y1="160" x2={front[0]} y2={front[1]} stroke="#38bdf8" strokeWidth="4"/>
      <polygon points={points([project(122,0),project(100,-12),project(100,12)])} fill="#38bdf8"/>
      <line x1="240" y1="160" x2={back[0]} y2={back[1]} stroke="#94a3b8" strokeWidth="3" strokeDasharray="5 4"/>
      {labels.map(l=><g key={l.key} data-label={l.key}>
        <line x1={l.point[0]} y1={l.point[1]} x2={l.label[0]} y2={l.label[1]} stroke={l.accent?'#38bdf8':'#94a3b8'} strokeWidth="1.5"/>
        <rect x={l.label[0]-30} y={l.label[1]-12} width="60" height="24" rx="5" fill="#101923" stroke={l.accent?'#38bdf8':'#94a3b8'}/>
        <text x={l.label[0]} y={l.label[1]+5} fill="#f1f5f9" textAnchor="middle" fontSize="14" fontWeight="700">{l.text}</text>
      </g>)}
    </g>}
    </svg>
  </>;
}
