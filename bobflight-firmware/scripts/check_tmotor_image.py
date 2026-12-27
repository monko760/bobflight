#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Bounded Intel HEX validation for F4/F7 main images (legacy filename); no device access."""
import hashlib,struct,sys
from pathlib import Path

def validate(path,board='tmotor_f7_v2'):
    versions={'matek_f722_px':'0.2.0-prototype-matekf722px-bench1-crsf1-bl1-store14-cal2-mount1-actual1-dshot1-flashprobe1-bb4-baro1','tmotor_f7_v2':'0.2.0-prototype-tmotorf7v2-sensor2-bl1-calstore2-flightdev1','kakute_f7_hdv':'0.2.0-prototype-flightdev1-bl1-calstore2-piddiag2'}
    root=Path(__file__).resolve().parents[1]
    linker=None;part='STM32F7'
    if board not in versions:
        # New board: identity and settings reservation come from boards/<board_id>.yaml.
        sys.path.insert(0,str(root/'scripts'))
        import board_def
        try:
            d=board_def.load(root/'boards'/f'{board}.yaml')
        except (OSError,ValueError):
            raise ValueError('Unsupported board')
        part=d['mcu']['part']
        if part not in ('STM32F405','STM32F722','STM32F745'):raise ValueError('Unsupported board')
        versions[board]='0.2.0-prototype-flightdev1-bl1-calstore2-piddiag2'
        linker=d['mcu'].get('linker_script')
    # F405: 1 MiB flash, settings in sectors 1/2, stack at the top of 128 KiB SRAM.
    f405=part=='STM32F405'
    window_end=0x08100000 if f405 else 0x08080000
    settings_gap=f405 or board=='matek_f722_px' or linker=='cmake/stm32f722_config.ld'
    stack=0x20020000 if f405 else 0x20010000
    memory={};upper=0;eof=False
    for number,line in enumerate(Path(path).read_text().splitlines(),1):
        line=line.strip()
        if not line:continue
        if eof:raise ValueError('Records after EOF')
        if not line.startswith(':'):raise ValueError(f'Invalid HEX line {number}')
        record=bytes.fromhex(line[1:])
        if len(record)<5 or len(record)!=record[0]+5 or sum(record)&255:raise ValueError(f'Invalid size/checksum line {number}')
        count=record[0];address=int.from_bytes(record[1:3],'big');kind=record[3];data=record[4:-1]
        if kind==0:
            if address+count>0x10000:raise ValueError('HEX record crosses address page')
            for offset,value in enumerate(data):
                at=upper+address+offset
                if not 0x08000000<=at<window_end:raise ValueError(f'Data outside {(window_end-0x08000000)//1024} KiB program window / overlaps reserved configuration')
                if settings_gap and 0x08004000<=at<0x0800C000:raise ValueError('Image overlaps reserved settings sectors')
                if at in memory:raise ValueError('Duplicate/overlapping HEX data')
                memory[at]=value
        elif kind==1:
            if count or address:raise ValueError('Invalid EOF')
            eof=True
        elif kind==4:
            if count!=2 or address:raise ValueError('Invalid extended address')
            upper=int.from_bytes(data,'big')<<16
        elif kind==5:
            if count!=4 or address:raise ValueError('Invalid entry record')
            entry=int.from_bytes(data,'big')
            if not 0x08000000<=(entry&~1)<window_end:raise ValueError('Entry outside flash')
        else:raise ValueError(f'Unsupported HEX record type {kind}')
    if not eof or not memory:raise ValueError('Missing EOF or empty image')
    vector=bytes(memory[a] for a in range(0x08000000,0x08000008))
    sp,reset=struct.unpack('<II',vector)
    if sp!=stack or sp%8:raise ValueError(f'Wrong {part[5:7]} initial stack pointer')
    if not reset&1 or reset&~1 not in memory:raise ValueError('Invalid/unmapped Thumb reset vector')
    image=bytes(memory.get(a,255) for a in range(min(memory),max(memory)+1))
    for marker in [board.encode(),versions[board].encode()]:
        if marker not in image:raise ValueError('Expected target/version marker missing')
    return len(memory),max(memory)+1,hashlib.sha256(Path(path).read_bytes()).hexdigest()

if __name__=='__main__':
    try:
        board=sys.argv[2] if len(sys.argv)>2 else 'tmotor_f7_v2'
        count,end,digest=validate(sys.argv[1],board)
        print(f'PASS {board} HEX: {count} programmed bytes, end=0x{end:08x}, F7 vectors/bounds/version; SHA256={digest}')
    except (ValueError,KeyError,OSError,IndexError) as exc:
        sys.exit(f'F7 HEX rejected: {exc}')
