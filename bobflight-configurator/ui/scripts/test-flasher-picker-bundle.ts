// Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0
// Wave 3 Step 6: Flasher MCU-family/search picker and release HEX bundle loader.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { BOARD_OPTIONS } from '../src/flasher/types';
import {
  boardMatchesSearch, emptyPickerMessage, familyCounts, filterBoards, manufacturerOf, mcuFamilyOf, pickerOptions,
} from '../src/flasher/boardPicker';
import { loadReleaseBundleHex, parseReleaseManifest, reduceBundleStatus, type BundleStatus, sha256Hex, sha256HexPure, type BundleFile } from '../src/flasher/releaseBundle';
import { validateFirmwareForBoard } from '../src/flasher/firmwareValidation';

let checks = 0;
const ok = (cond: unknown, msg: string) => { checks++; assert(cond, msg); };

// ---- picker ----
ok(mcuFamilyOf('F405') === 'F4', 'F405 is F4');
ok(mcuFamilyOf('STM32F745') === 'F7', 'STM32F745 is F7');
ok(mcuFamilyOf('F722') === 'F7', 'F722 is F7');
ok(mcuFamilyOf('stm32h743') === 'H7', 'h743 is H7');
ok(mcuFamilyOf('nope') === null, 'unknown mcu');
const counts = familyCounts(BOARD_OPTIONS);
ok(counts.All === BOARD_OPTIONS.length, 'All count');
ok(counts.F4 + counts.F7 + counts.H7 === counts.All, 'families partition the list');
ok(counts.F4 === BOARD_OPTIONS.filter(b => b.mcu === 'F405').length && counts.F4 >= 4, 'F4 count');
ok(counts.H7 === 0, 'no flashable H7 boards yet');
ok(filterBoards(BOARD_OPTIONS, 'F4', '').every(b => b.mcu === 'F405'), 'F4 filter');
ok(filterBoards(BOARD_OPTIONS, 'F7', '').every(b => b.mcu !== 'F405'), 'F7 filter');
ok(filterBoards(BOARD_OPTIONS, 'H7', '').length === 0, 'H7 filter empty');
ok(filterBoards(BOARD_OPTIONS, 'All', '').length === BOARD_OPTIONS.length, 'All keeps everything');
ok(manufacturerOf('kakute_f7_hdv') === 'Holybro', 'manufacturer from catalog');
ok(filterBoards(BOARD_OPTIONS, 'All', 'holybro').length === 3, 'search by manufacturer');
ok(filterBoards(BOARD_OPTIONS, 'All', 'matek').every(b => b.boardId.startsWith('matek')), 'search matek');
ok(filterBoards(BOARD_OPTIONS, 'F4', 'matek').map(b => b.boardId).sort().join() === 'matek_f405_ctr,matek_f405_se', 'family + search');
ok(filterBoards(BOARD_OPTIONS, 'All', 'speedybee_f405_v4').length === 1, 'search by board id');
ok(filterBoards(BOARD_OPTIONS, 'All', 'F722').every(b => b.mcu === 'F722'), 'search by MCU');
ok(filterBoards(BOARD_OPTIONS, 'All', 'stm32f405').every(b => b.mcu === 'F405'), 'search by STM32 MCU');
ok(filterBoards(BOARD_OPTIONS, 'All', 'f405-ctr').length === 1, 'dash-insensitive search');
ok(filterBoards(BOARD_OPTIONS, 'All', '  KAKUTE   hdv ').map(b => b.boardId).join() === 'kakute_f7_hdv', 'multi-word case-insensitive');
ok(filterBoards(BOARD_OPTIONS, 'All', 'zzzz').length === 0, 'no match');
ok(boardMatchesSearch(BOARD_OPTIONS[0], ''), 'empty query matches');
ok(/STM32H7/.test(emptyPickerMessage('H7', '')) && /scaffold/.test(emptyPickerMessage('H7', '')), 'H7 empty state');
ok(emptyPickerMessage('All', 'zzzz').includes('"zzzz"'), 'search empty state names query');
{
  const kept = pickerOptions(BOARD_OPTIONS, 'H7', '', 'kakute_f7_hdv');
  ok(kept.selectedHidden && kept.visible.length === 1 && kept.visible[0].boardId === 'kakute_f7_hdv', 'selected board stays listed when filtered out');
  const none = pickerOptions(BOARD_OPTIONS, 'H7', '', '');
  ok(!none.selectedHidden && none.visible.length === 0, 'no selection, empty H7');
  const shown = pickerOptions(BOARD_OPTIONS, 'F7', '', 'kakute_f7_hdv');
  ok(!shown.selectedHidden && shown.visible.some(b => b.boardId === 'kakute_f7_hdv'), 'selected visible');
}

// ---- sha256 ----
{
  const enc = new TextEncoder();
  for (const s of ['', 'abc', 'The quick brown fox jumps over the lazy dog', 'x'.repeat(1000)]) {
    const want = createHash('sha256').update(s).digest('hex');
    ok(sha256HexPure(enc.encode(s)) === want, 'pure sha256 ' + s.length);
    ok((await sha256Hex(enc.encode(s))) === want, 'sha256 ' + s.length);
  }
}

// ---- manifest validation ----
const manifest = (over: Record<string, unknown> = {}) => JSON.stringify({
  schema_version: 1, ok: true,
  flashable: [{ board_id: 'kakute_f7_hdv', image_profile: 'main', hex: 'hex/kakute_f7_hdv/bobflight-kakute_f7_hdv-main.hex', sha256: 'a'.repeat(64) }],
  boards: [],
  ...over,
});
ok(parseReleaseManifest(manifest()).ok, 'valid manifest');
ok(!parseReleaseManifest('{').ok, 'bad json');
ok(!parseReleaseManifest(manifest({ schema_version: 2 })).ok, 'schema 2 rejected');
ok(!parseReleaseManifest(manifest({ schema_version: '1' })).ok, 'string schema rejected');
ok(!parseReleaseManifest(manifest({ ok: false })).ok, 'failed build rejected');
ok(!parseReleaseManifest(manifest({ flashable: {} })).ok, 'flashable must be a list');
ok(!parseReleaseManifest(manifest({ flashable: [{ board_id: 'kakute_f7_hdv', image_profile: 'main', hex: 'a.hex', sha256: 'xyz' }] })).ok, 'bad sha');
ok(!parseReleaseManifest(manifest({ flashable: [{ board_id: 'kakute_f7_hdv', image_profile: 'main', hex: '../a.hex', sha256: 'a'.repeat(64) }] })).ok, 'path traversal');

// ---- release bundle status clearing (W4-003) ----
{
  const initialStatuses: BundleStatus[] = [
    { ok: true, text: 'Release bundle HEX verified' },
    { ok: false, text: 'Release bundle verification failed' },
    null,
  ];
  for (const status of initialStatuses) {
    ok(reduceBundleStatus(status, { type: 'board-change', previous: 'kakute_f7_hdv', next: 'matek_f405_ctr' }) === null, 'board change clears bundle status');
    ok(reduceBundleStatus(status, { type: 'board-change', previous: '', next: 'kakute_f7_hdv' }) === null, 'auto-detected board clears bundle status');
    ok(reduceBundleStatus(status, { type: 'board-change', previous: 'kakute_f7_hdv', next: 'kakute_f7_hdv' }) === status, 'unchanged board preserves bundle status');
    ok(reduceBundleStatus(status, { type: 'file-pick', fromBundle: false }) === null, 'standalone file pick clears bundle status');
    ok(reduceBundleStatus(status, { type: 'file-pick', fromBundle: true }) === status, 'bundle file pick preserves bundle status');
  }
  const flasher = readFileSync(join('src', 'pages', 'FlasherPage.tsx'), 'utf8');
  ok(/useEffect\(\(\) => \{\s*const previous = bundleBoardRef\.current;[\s\S]*?reduceBundleStatus\(s, \{ type: "board-change", previous, next: boardId \}\)[\s\S]*?\}, \[boardId\]\);/.test(flasher), 'Flasher clears bundle status whenever boardId changes');
  ok(flasher.includes('setBundleStatus((s) => reduceBundleStatus(s, { type: "file-pick", fromBundle }));'), 'Flasher file picker applies bundle status reducer');
  ok(flasher.includes('void onPickFile(f);'), 'user standalone input calls default onPickFile');
  ok(flasher.includes('await onPickFile(new File([result.text], result.fileName, { type: "text/plain" }), false, true);'), 'bundle path identifies itself to onPickFile');
}

// ---- #239 QA follow-up: standalone pick supersedes an in-flight bundle load ----
{
  const flasher = readFileSync(join('src', 'pages', 'FlasherPage.tsx'), 'utf8');
  const pick = flasher.slice(flasher.indexOf('const onPickFile = useCallback('), flasher.indexOf('const onPickBundle ='));
  ok(pick.length > 0, 'onPickFile body found');
  const guard = pick.indexOf('if (flashing || diagnosticConsoleActive');
  const bump = pick.indexOf('if (!fromBundle) bundleSeqRef.current++;');
  const read = pick.indexOf('await file.text()');
  ok(bump > guard && guard >= 0, 'onPickFile bumps bundleSeqRef for a non-bundle pick after its busy guard');
  ok(read < 0 || bump < read, 'bundleSeqRef bump happens before the picked file is read');
  ok((pick.match(/bundleSeqRef\.current\+\+/g) ?? []).length === 1, 'bundle-originated onPickFile does not bump bundleSeqRef (only the !fromBundle branch)');
  // Model of the sequence check in onPickBundle: seq captured at start; a later standalone pick bumps it.
  let bundleSeq = 0;
  const startBundle = () => ++bundleSeq;
  const standalonePick = (fromBundle: boolean) => { if (!fromBundle) bundleSeq++; };
  const seqA = startBundle();
  standalonePick(false);
  ok(bundleSeq !== seqA, 'in-flight bundle load is discarded after a later standalone pick');
  const seqB = startBundle();
  standalonePick(true);
  ok(bundleSeq === seqB, 'bundle load that applies its own HEX stays current');
  const seqC = startBundle();
  const seqD = startBundle();
  ok(bundleSeq !== seqC && bundleSeq === seqD, 'newer bundle load still supersedes an older one');
}

// ---- real bundle from build_all_boards.py, when available ----
const candidates = [process.env.BOBFLIGHT_ALL_BOARDS_HEX, join('..', '..', 'bobflight-firmware', 'build-all-boards')]
  .filter((p): p is string => !!p && existsSync(join(p, 'boards.json')));
if (candidates.length === 0) {
  console.log('release bundle: no build_all_boards output found; real-bundle checks skipped');
} else {
  const root = candidates[0];
  const walk = (dir: string): BundleFile[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === 'work' || n === 'logs' ? [] : walk(p);
    return [{ name: relative(root, p), bytes: new Uint8Array(readFileSync(p)) }];
  });
  const files = walk(root);
  const target = (id: string) => { const b = BOARD_OPTIONS.find(o => o.boardId === id); assert(b, id); return { boardId: b!.boardId, mcu: b!.mcu, imageProfile: b!.imageProfile ?? 'main' }; };
  for (const id of ['kakute_f7_hdv', 'matek_f405_ctr', 'speedybee_f405_v4', 'mltempf4']) {
    const r = await loadReleaseBundleHex(files, target(id));
    ok(r.ok, id + ' loads: ' + (r.ok ? '' : r.error));
    if (r.ok) {
      ok(validateFirmwareForBoard(r.parsed, id, r.fileName) === null, id + ' passes existing firmware validation');
      ok(r.stamp.boardId === id, id + ' stamp');
    }
  }
  const hexOf = (id: string) => files.find(f => f.name.endsWith('bobflight-' + id + '-main.hex'))!;
  // tampered bytes
  {
    const tampered = files.map(f => f === hexOf('kakute_f7_hdv') ? { ...f, bytes: (() => { const b = f.bytes.slice(); const i = b.length - 20; b[i] = b[i] === 0x41 ? 0x42 : 0x41; return b; })() } : f);
    const r = await loadReleaseBundleHex(tampered, target('kakute_f7_hdv'));
    ok(!r.ok && /SHA-256 mismatch/.test(r.error), 'tampered hex rejected: ' + (r.ok ? 'accepted' : r.error));
  }
  // missing hex
  {
    const r = await loadReleaseBundleHex(files.filter(f => f !== hexOf('kakute_f7_hdv')), target('kakute_f7_hdv'));
    ok(!r.ok && /missing/.test(r.error), 'missing hex: ' + (r.ok ? '' : r.error));
  }
  // missing manifest
  {
    const r = await loadReleaseBundleHex(files.filter(f => !f.name.endsWith('boards.json')), target('kakute_f7_hdv'));
    ok(!r.ok && /No boards.json/.test(r.error), 'missing manifest');
  }
  // schema version
  {
    const m = files.find(f => f.name.endsWith('boards.json'))!;
    const changed = { name: m.name, bytes: new TextEncoder().encode(new TextDecoder().decode(m.bytes).replace('"schema_version": 1', '"schema_version": 2')) };
    const r = await loadReleaseBundleHex(files.map(f => f === m ? changed : f), target('kakute_f7_hdv'));
    ok(!r.ok && /schema_version 2/.test(r.error), 'schema mismatch: ' + (r.ok ? '' : r.error));
  }
  // wrong selected board: Kakute HEX renamed to the Matek path, with the manifest sha recomputed so only the stamp can catch it
  {
    const kakute = hexOf('kakute_f7_hdv');
    const matek = hexOf('matek_f722_px');
    const m = files.find(f => f.name.endsWith('boards.json'))!;
    const doc = JSON.parse(new TextDecoder().decode(m.bytes));
    const sha = createHash('sha256').update(kakute.bytes).digest('hex');
    for (const e of doc.flashable) if (e.board_id === 'matek_f722_px') e.sha256 = sha;
    for (const e of doc.boards) if (e.board_id === 'matek_f722_px') { e.sha256 = sha; if (e.board_stamp) e.board_stamp = { board_id: 'matek_f722_px', mcu: e.mcu, image_profile: 'main' }; }
    const swapped = files.map(f => f === matek ? { ...f, bytes: kakute.bytes } : f === m ? { name: m.name, bytes: new TextEncoder().encode(JSON.stringify(doc)) } : f);
    const r = await loadReleaseBundleHex(swapped, target('matek_f722_px'));
    ok(!r.ok && /BFBID01 stamp mismatch/.test(r.error), 'wrong-board stamp rejected: ' + (r.ok ? 'accepted' : r.error));
  }
  // board not in bundle
  {
    const r = await loadReleaseBundleHex(files, { boardId: 'not_a_board', mcu: 'F745' });
    ok(!r.ok && /no flashable HEX/.test(r.error), 'unknown board');
  }
  const none = await loadReleaseBundleHex(files, null);
  ok(!none.ok && /Select a target board/.test(none.error), 'no target selected');
  console.log('release bundle: real build_all_boards output checked from ' + root);
}
console.log('PASS flasher picker + release bundle: ' + checks + ' checks');
