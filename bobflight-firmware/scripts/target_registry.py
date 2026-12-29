#!/usr/bin/env python3
# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""Validated target metadata. No external Python dependencies or hardware probing."""
import argparse
import importlib.util
import json
import re
import sys
from pathlib import Path, PurePosixPath

class TargetRegistryError(ValueError):
    pass

def require(ok, message):
    if not ok:
        raise TargetRegistryError(message)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f'duplicate JSON key: {key}')
        result[key] = value
    return result

# Permanent PX storage reservations, independent of catalog membership.
# Historical records must never be reinterpreted as corrected records.
# The frame3 name is private to storage, never a public board ID.
PX_STORAGE_TAGS = {
    0xb4d7b9a2: 'matek_f722_px',
    0xc9fdeb12: 'matek_f722_px:frame3',
}

def storage_tag(name):
    value = 2166136261
    for byte in name.encode('ascii'):
        value = ((value ^ byte) * 16777619) & 0xffffffff
    return value

def frame3_storage_tag(board_id):
    """Only the registered owner of the historical identity gets frame 3."""
    return 0xc9fdeb12 if board_id == PX_STORAGE_TAGS[0xb4d7b9a2] else None

class TargetRegistry:
    def __init__(self, root=None):
        self.root = Path(root or Path(__file__).resolve().parents[1]).resolve()
        # 'foundation' is optional descriptive metadata (Wave 3 Step 6, STM32H743 scaffold).
        self.mcus = self.records('mcus', {'schema_version','id','family','part','core','toolchain','status'}, optional={'foundation'})
        self.boards, self.diagnostic_profiles = self.board_definitions()
        for tag, name in PX_STORAGE_TAGS.items():
            require(storage_tag(name) == tag, 'PX storage reservation changed')
        for board_id in (*self.boards, *self.diagnostic_profiles):
            tag = storage_tag(board_id)
            require(tag not in PX_STORAGE_TAGS or board_id == 'matek_f722_px',
                    f'{board_id}: reserved PX storage tag {tag:08x}')
        for m in self.mcus.values():
            require(m['family'] in ('F4','F7','H7'), 'unknown MCU family')
            require(m['status'] in ('implemented','planned'), 'unknown MCU status')
            require(m['part'] == m['id'].upper() and m['part'].startswith('STM32'+m['family']), 'MCU part/family mismatch')
            require(m['core'] == ('cortex-m4' if m['family']=='F4' else 'cortex-m7'), 'MCU core mismatch')
            if m['status'] == 'implemented':
                self.path(m['toolchain'])
            else:
                require(m['toolchain'] == '', 'planned MCU must not advertise a toolchain')
        for b in list(self.boards.values())+list(self.diagnostic_profiles.values()):
            require(b['mcu'] in self.mcus, 'board refers to unknown MCU')
        for b in self.diagnostic_profiles.values():
            require(self.mcus[b['mcu']]['family']=='F4', 'diagnostic profiles are F4 USB-only images')

    def board_definitions(self):
        """boards/<board_id>.yaml is the only board source (scripts/board_def.py)."""
        spec = importlib.util.spec_from_file_location('board_def', self.root/'scripts/board_def.py')
        bd = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(bd)
        self.board_def = bd
        files = bd.board_files(self.root)
        self._defs = []
        require(bool(files), 'empty boards registry')
        boards, diags = {}, {}
        for p in files:
            require(self.root in p.resolve().parents, 'definition symlink escapes root')
            rel = p.relative_to(self.root).as_posix()
            self.path(rel)
            d = bd.load(p)
            self._defs.append(d)
            require(d['board_id'] not in boards and d['board_id'] not in diags, 'duplicate identity')
            cfg = d['configurator']
            if d['support'] == 'diagnostic':
                diags[d['board_id']] = {'schema_version': 1, 'id': d['board_id'], 'display_name': d['display_name'],
                    'mcu': d['mcu']['target'], 'manufacturer': d.get('manufacturer'), 'mcu_display': cfg['mcu_display'], 'support_label': cfg['support_label'],
                    'image_profile': cfg['image_profile'], 'build_label': cfg['build_label'],
                    'artifact_name': cfg['artifact_name'], 'custom': cfg.get('custom'),
                    '_order': cfg.get('menu_order') or 0}
            else:
                boards[d['board_id']] = {'schema_version': 1, 'id': d['board_id'], 'mcu': d['mcu']['target'], 'ir': rel,
                    'support': d['support'], 'capabilities': dict(d['capabilities']),
                    'display_name': d['display_name'], 'build_label': cfg.get('build_label'),
                    'manufacturer': d.get('manufacturer')}
                require(d['mcu']['part'] == self.mcus.get(d['mcu']['target'], {}).get('part'), 'IR MCU mismatch')
        bd.check_set(self._defs)
        ordered = sorted(diags.values(), key=lambda p: (p.pop('_order'), p['id']))
        return boards, {p['id']: p for p in ordered}

    def path(self, name):
        require(isinstance(name,str) and re.fullmatch(r'[A-Za-z0-9_./-]+',name) is not None, 'invalid relative path')
        p=PurePosixPath(name)
        require(not p.is_absolute() and '..' not in p.parts, 'path traversal refused')
        resolved=(self.root/name).resolve()
        require(self.root in resolved.parents and resolved.is_file(), 'missing file or path outside firmware tree')
        return resolved

    def records(self, directory, keys, optional=frozenset()):
        files=sorted((self.root/'targets'/directory).glob('*.json'))
        require(bool(files), f'empty {directory} registry')
        result={}
        for p in files:
            require(self.root in p.resolve().parents, 'definition symlink escapes root')
            d=json.loads(p.read_text(encoding='utf-8'),object_pairs_hook=unique_object)
            require(isinstance(d,dict) and keys <= set(d) and set(d) <= keys | set(optional), f'invalid keys: {p.name}')
            if 'foundation' in d:
                f = d['foundation']
                require(isinstance(f, dict) and f.get('hal_status') == 'foundation-scaffold', f'invalid foundation metadata: {p.name}')
                require(d['status'] == 'planned' and d['toolchain'] == '', f'foundation MCU must stay planned without a toolchain: {p.name}')
            require(type(d['schema_version']) is int and d['schema_version']==1, 'unsupported schema')
            require(isinstance(d['id'],str) and re.fullmatch(r'[a-z][a-z0-9_]*',d['id']) is not None and d['id']==p.stem, 'invalid definition identity')
            require(d['id'] not in result, 'duplicate identity')
            for k,v in d.items():
                if k not in ('schema_version','capabilities','foundation'):
                    require(type(v) is str, f'{k} must be string')
            result[d['id']]=d
        return result

    def list_all(self):
        return {'schema_version':1,'mcus':list(self.mcus.values()),'boards':list(self.boards.values()),'diagnostic_profiles':list(self.diagnostic_profiles.values())}

    def resolve(self, board, hardware=False):
        require(board in self.boards, f'unknown board: {board}')
        b=self.boards[board]; m=self.mcus[b['mcu']]
        if hardware:
            require(b['support']!='host-only', 'host-only target cannot produce hardware firmware')
            require(m['status']=='implemented', f"MCU {m['id']} backend is planned, not implemented")
        return {'schema_version':1,'board':b,'mcu':m,'ir_path':b['ir'],'toolchain':m['toolchain']}

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',type=Path)
    sub=p.add_subparsers(dest='action',required=True)
    listing=sub.add_parser('list');listing.add_argument('--json',action='store_true')
    sub.add_parser('validate')
    res=sub.add_parser('resolve');res.add_argument('board');res.add_argument('--json',action='store_true');res.add_argument('--cmake',action='store_true');res.add_argument('--hardware','--require-implemented',action='store_true')
    args=p.parse_args()
    try:
        r=TargetRegistry(args.root)
        if args.action=='validate':
            print(f'PASS {len(r.mcus)} MCU definitions, {len(r.boards)} board definitions, {len(r.diagnostic_profiles)} diagnostic profiles');return 0
        if args.action=='list': data=r.list_all()
        else:
            data=r.resolve(args.board,args.hardware)
            if args.cmake:
                fields={'BOBFLIGHT_IR_RELATIVE':data['ir_path'],'BOBFLIGHT_EXPECTED_MCU':data['mcu']['part'],'BOBFLIGHT_EXPECTED_TOOLCHAIN':data['toolchain'],'BOBFLIGHT_MCU_STATUS':data['mcu']['status'],'BOBFLIGHT_BOARD_SUPPORT':data['board']['support'],
                        'BOBFLIGHT_BOARD_LINKER_SCRIPT':r.board_def.load(r.root/data['ir_path'])['mcu'].get('linker_script') or ''}
                for key,val in fields.items(): print(f'set({key} "{val}")')
                return 0
        print(json.dumps(data,indent=2));return 0
    except (ValueError,OSError,ImportError,TypeError) as e:
        print(f'target registry: {e}',file=sys.stderr);return 2
if __name__=='__main__': sys.exit(main())
