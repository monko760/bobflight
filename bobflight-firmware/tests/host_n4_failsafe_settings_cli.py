# Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
"""Actual host firmware CLI: N4 adjustable failsafe settings (schema 14, append-only).
get/set for failsafe_procedure, failsafe_delay_ms, failsafe_off_delay_ms and
failsafe_throttle; bounds and token rejection (hold, negative, out of range,
nan/inf, junk); diff/dump lines; `defaults pid|rates|filters` leave them alone;
storage scope and export `# scope:` end in ,failsafe,beacon; save + reboot round trip."""
import os,subprocess,sys
exe,board=sys.argv[1],sys.argv[2]
def run(cmds,reinit=False):
    env=dict(os.environ)
    if reinit: env['BOBFLIGHT_HOST_REBOOT_REINIT']='1'
    out=subprocess.run([exe],input=('\n'.join(cmds)+'\n').encode(),stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE,timeout=30,check=True,env=env).stdout.decode()
    return out.split('\r\n')
def values(lines,key):
    return [l[len(key)+2:] for l in lines if l.startswith(key+': ')]
KEYS=['failsafe_procedure','failsafe_delay_ms','failsafe_off_delay_ms','failsafe_throttle']
GETALL=[f'get {k}' for k in KEYS]
DEFAULTS=['failsafe_procedure=drop','failsafe_delay_ms=0','failsafe_off_delay_ms=3000','failsafe_throttle=0.35']
def rb(lines):
    return [l for l in lines if l.split('=')[0] in KEYS]

# Defaults.
lines=run(GETALL)
assert rb(lines)==DEFAULTS,lines

# Accepted sets, boundaries included; read back.
lines=run(['set failsafe_procedure land','set failsafe_delay_ms 5000','set failsafe_off_delay_ms 10000','set failsafe_throttle 0.8']+GETALL+
          ['set failsafe_delay_ms 0','set failsafe_off_delay_ms 0','set failsafe_throttle 0']+GETALL+
          ['set failsafe_procedure drop','set failsafe_throttle 0.35','get failsafe_procedure'])
oks=[l for l in lines if l.startswith('ok failsafe_')]
assert oks==['ok failsafe_procedure=land','ok failsafe_delay_ms=5000','ok failsafe_off_delay_ms=10000','ok failsafe_throttle=0.8',
             'ok failsafe_delay_ms=0','ok failsafe_off_delay_ms=0','ok failsafe_throttle=0','ok failsafe_procedure=drop','ok failsafe_throttle=0.35'],oks
assert rb(lines)==['failsafe_procedure=land','failsafe_delay_ms=5000','failsafe_off_delay_ms=10000','failsafe_throttle=0.8',
            'failsafe_procedure=land','failsafe_delay_ms=0','failsafe_off_delay_ms=0','failsafe_throttle=0','failsafe_procedure=drop'],rb(lines)

# Rejections leave every value unchanged.
bad=['set failsafe_procedure hold','set failsafe_procedure HOLD','set failsafe_procedure Land','set failsafe_procedure gps',
     'set failsafe_procedure','set failsafe_delay_ms -1','set failsafe_delay_ms 5001','set failsafe_delay_ms 1.5',
     'set failsafe_delay_ms nan','set failsafe_delay_ms inf','set failsafe_delay_ms 1e3','set failsafe_delay_ms abc',
     'set failsafe_delay_ms +5','set failsafe_delay_ms','set failsafe_off_delay_ms -1','set failsafe_off_delay_ms 10001',
     'set failsafe_off_delay_ms 0.5','set failsafe_off_delay_ms nan','set failsafe_throttle -0.1','set failsafe_throttle 0.81',
     'set failsafe_throttle 1','set failsafe_throttle nan','set failsafe_throttle inf','set failsafe_throttle -inf',
     'set failsafe_throttle 3.5e-1x','set failsafe_throttle']
lines=run(['set failsafe_procedure land','set failsafe_delay_ms 700','set failsafe_off_delay_ms 4200','set failsafe_throttle 0.5']+bad+GETALL)
fails=[l for l in lines if l.startswith('set failed') or l=='unknown key']
assert len(fails)==len(bad),(len(fails),fails)
assert rb(lines)==['failsafe_procedure=land','failsafe_delay_ms=700','failsafe_off_delay_ms=4200','failsafe_throttle=0.5'],rb(lines)

# diff lists only non-default keys; dump lists all four.
lines=run(['diff','dump'])
assert [l for l in lines if l.startswith('set failsafe_')]==['set failsafe_procedure drop','set failsafe_delay_ms 0','set failsafe_off_delay_ms 3000','set failsafe_throttle 0.349999994'],lines
lines=run(['set failsafe_off_delay_ms 1500','set failsafe_throttle 0.2','diff','dump'])
fs=[l for l in lines if l.startswith('set failsafe_')]
assert fs==['set failsafe_off_delay_ms 1500','set failsafe_throttle 0.200000003',
            'set failsafe_procedure drop','set failsafe_delay_ms 0','set failsafe_off_delay_ms 1500','set failsafe_throttle 0.200000003'],fs
lines=run(['storage','diff','dump'])
scopes=values(lines,'scope')+values(lines,'# scope')
assert len(scopes)==3 and all(s.endswith(',actual_rates,failsafe,beacon,modes_aux,level_tuning,crsf_telemetry,pid_extras,profiles,antigravity_dmin,throttle_shaping,motor_output_limit') for s in scopes),scopes
assert values(lines,'schema')==['14'] and values(lines,'# schema')==['14']*2,lines

# QA PR #120: dump/diff print binary32 0.8f as 0.800000012 (%.9g); re-applying that dumped
# line (backup restore) must succeed and keep the stored value.
lines=run(['set failsafe_throttle 0.8','dump all','diff all'])
dumped=[l for l in lines if l.startswith('set failsafe_throttle ')]
assert dumped==['set failsafe_throttle 0.800000012']*2,dumped
lines=run(['set failsafe_throttle 0.8','set failsafe_throttle 0.35',dumped[0],'get failsafe_throttle','dump all',
           'set failsafe_throttle 0.80000003','get failsafe_throttle','set failsafe_throttle 0.8000001','get failsafe_throttle'])
assert 'ok failsafe_throttle=0.8' in lines,lines
assert rb(lines)==['failsafe_throttle=0.8','failsafe_throttle=0.8','failsafe_throttle=0.8'],rb(lines)
assert 'set failed' in lines and [l for l in lines if l.startswith('set failsafe_throttle ')][-1]=='set failsafe_throttle 0.800000012',lines

# defaults pid|rates|filters never touch failsafe; `defaults failsafe` is an unknown group.
lines=run(['set failsafe_procedure land','set failsafe_delay_ms 700','set failsafe_off_delay_ms 4200','set failsafe_throttle 0.5',
           'defaults pid','defaults rates','defaults filters','defaults failsafe']+GETALL)
assert 'defaults_error: unknown_group' in lines,lines
assert rb(lines)==['failsafe_procedure=land','failsafe_delay_ms=700','failsafe_off_delay_ms=4200','failsafe_throttle=0.5'],rb(lines)

# An accepted set makes storage dirty; save + reboot keeps all four.
lines=run(['save','storage','set failsafe_delay_ms 250','storage'])
assert values(lines,'state')==['saved','dirty'],values(lines,'state')
PAD=' '*64
lines=run(['set failsafe_procedure land','set failsafe_delay_ms 1250','set failsafe_off_delay_ms 8000','set failsafe_throttle 0.6',
           'save','reboot',PAD]+GETALL+['storage','dump'],reinit=True)
assert rb(lines)==['failsafe_procedure=land','failsafe_delay_ms=1250','failsafe_off_delay_ms=8000','failsafe_throttle=0.6'],rb(lines)
assert values(lines,'state')[-1]=='saved',lines
assert [l for l in lines if l.startswith('set failsafe_')]==['set failsafe_procedure land','set failsafe_delay_ms 1250','set failsafe_off_delay_ms 8000','set failsafe_throttle 0.600000024'],lines
print(f'PASS N4 failsafe settings CLI ({board}): defaults, set/get, bounds + hold/nan/inf rejection, diff/dump, binary32 0.8f dump re-apply, scope ,failsafe, defaults groups untouched, save+reboot')
