/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/**
 * Settings diff UI: read-only changed-vs-defaults, backup vs controller,
 * mismatch banners, invalid files, locking, and unmount/disconnect cleanup.
 */
import assert from "node:assert/strict";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installFakeDom, type FakeElement } from "./fixtures/fakeDom";
import { StoragePanel } from "../src/components/StoragePanel";
import { createHostWithTransport } from "../src/protocol/createHost";
import { parseStatus, CONFIG_EXPORT_MAX_BYTES } from "@bobflight/protocol";
import { MockStorageFirmware, StorageSimTransportFactory, type StorageSimOptions } from "../../protocol/src/storage-sim";

const { document, container } = installFakeDom();
const create = document.createElement.bind(document);
document.createElement = (tag: string) => {
  const el = create(tag);
  (el as unknown as { click: () => void }).click = () => {};
  return el;
};
(globalThis as Record<string, unknown>).document = document;
let copied = "";
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { clipboard: { writeText: async (text: string) => { copied = text; } } },
});
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 6000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred()) return true; await sleep(10); }
  return pred();
}
let passed = 0;
async function test(name: string, fn: () => Promise<void>) { await fn(); passed++; console.log(`PASS ${name}`); }

const isEl = (n: unknown): n is FakeElement => !!n && (n as FakeElement).nodeType === 1;
function visibleText(n: FakeElement): string {
  return n.childNodes.map((c) => (isEl(c) ? visibleText(c) : c.textContent)).join("");
}
const pageText = () => visibleText(container);
const byTestId = (id: string) => container.findAll((e) => e.getAttribute("data-testid") === id)[0] ?? null;
const isDisabled = (e: FakeElement) => e.disabled || e.hasAttribute("disabled");
function button(text: string): FakeElement {
  const b = container.findAll((e) => e.tagName === "BUTTON" && visibleText(e).trim() === text)[0];
  assert.ok(b, `button "${text}"`);
  return b;
}
function reactProps(e: FakeElement): Record<string, (ev: unknown) => void> {
  const k = Object.keys(e).find((x) => x.startsWith("__reactProps$"));
  assert.ok(k, "React props");
  return (e as unknown as Record<string, Record<string, (ev: unknown) => void>>)[k];
}
function click(text: string) {
  const b = button(text);
  assert.ok(!isDisabled(b), `button "${text}" enabled`);
  flushSync(() => reactProps(b).onClick({}));
}

interface Rig {
  fw: MockStorageFirmware;
  host: ReturnType<typeof createHostWithTransport>;
  ctx: Record<string, unknown>;
  sent: string[];
  render(): void;
  unmount(): void;
  done(): Promise<void>;
}

async function rig(o: StorageSimOptions = {}, ctxOver: Record<string, unknown> = {}): Promise<Rig> {
  const fw = new MockStorageFirmware(o);
  const host = createHostWithTransport(new StorageSimTransportFactory(fw));
  await host.connect({ path: "sim://bobflight-storage", transport: "serial" });
  const sent: string[] = [];
  const orig = host.sendCommand.bind(host);
  host.sendCommand = async (cmd, opts) => {
    sent.push(String(cmd));
    return orig(cmd, opts);
  };
  let root: Root | null = createRoot(container as never);
  const ctx: Record<string, unknown> = {
    host, connectionStatus: "connected", lastError: null, setLastError: () => {}, version: "BobFlight sim",
    status: parseStatus(await host.sendCommand("status")),
    cliLines: [], appendCli: () => {}, clearCli: () => {}, postFlashGate: false, setPostFlashGate: () => {},
    refreshStatus: async () => {}, pollAfterConnect: async () => {}, clearPostFlashGateAfterReconnect: async () => true,
    ...ctxOver,
  };
  (globalThis as Record<string, unknown>).__setupTestHost = ctx;
  return {
    fw, host, ctx, sent,
    render() { flushSync(() => root!.render(<StoragePanel />)); },
    unmount() { if (root) { root.unmount(); root = null; } },
    async done() { if (root) root.unmount(); root = null; await host.disconnect(); await sleep(10); },
  };
}

async function pick(raw: string, name = "backup.txt") {
  const input = byTestId("settings-diff-file");
  assert.ok(input, "file picker");
  const file = { name, text: async () => raw };
  const target = { files: [file], value: `C:\\fakepath\\${name}` };
  flushSync(() => reactProps(input).onChange({ target, currentTarget: target }));
  assert.equal(target.value, "", "file input value cleared so the same file can be re-picked");
}

function mutating(sent: string[]): string[] {
  return sent.filter((c) => /^(save|set |receiver_|power_config |dshot |mode_range |control_|defaults)/.test(c));
}

async function main() {
  for (const outcome of ["late success", "late failure", "retry"]) {
    await test(`clipboard feedback follows the current report and attempt: ${outcome}`, async () => {
      const r = await rig();
      const write = navigator.clipboard.writeText;
      try {
        r.render();
        assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
        const dump = await r.host.sendCommand("dump all");
        r.sent.length = 0;
        await pick(dump, "same.txt");
        assert.ok(await waitFor(() => !!byTestId("settings-diff-compared")));
        let finish!: () => void;
        navigator.clipboard.writeText = () => new Promise<void>((resolve, reject) => {
          finish = outcome === "late success" ? resolve : () => reject(new Error("Old copy failed"));
        });
        click("Copy report");
        if (outcome === "retry") {
          navigator.clipboard.writeText = write;
          click("Copy report");
          assert.ok(await waitFor(() => !!byTestId("settings-diff-copy-note")));
          finish();
          await sleep(50);
          assert.ok(byTestId("settings-diff-copy-note"));
          assert.equal(byTestId("settings-diff-error"), null);
          assert.deepEqual(r.sent, ["dump all"]);
          return;
        }
        await pick("", "same.txt");
        assert.ok(await waitFor(() => !!byTestId("settings-diff-error")));
        const error = visibleText(byTestId("settings-diff-error")!);
        assert.ok(error);
        finish();
        await sleep(50);
        assert.ok(!byTestId("settings-diff-copy-note"), "stale success must not annotate the replacement");
        assert.equal(visibleText(byTestId("settings-diff-error")!), error);
        assert.equal(byTestId("settings-diff-compared"), null);
        assert.deepEqual(r.sent, ["dump all"]);
      } finally {
        navigator.clipboard.writeText = write;
        await r.done();
      }
    });
  }

  await test("read-only notice, 0-change empty state, and Copy report", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    assert.match(pageText(), /Read-only comparison — never changes controller RAM or flash/);
    click("View changed settings");
    assert.ok(await waitFor(() => !!byTestId("settings-diff-empty") || /No settings differ from defaults/.test(pageText()), 4000), pageText());
    assert.match(pageText(), /No settings differ from defaults/);
    assert.equal((pageText().match(/No settings differ from defaults/g) || []).length, 1);
    copied = "";
    click("Copy report");
    assert.ok(await waitFor(() => copied.includes("No settings differ from defaults") || !!byTestId("settings-diff-copy-note"), 2000), pageText());
    assert.match(copied, /changed settings vs defaults/);
    assert.match(copied, /Read-only comparison/);
    assert.equal(mutating(r.sent).length, 0, mutating(r.sent).join(","));
    assert.ok(r.sent.includes("diff all"));
    await r.done();
  });

  await test("multi-group changed-vs-defaults table and Copy report", async () => {
    const r = await rig({ mock: { loopRateScenario: "8000/2" } });
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    await r.host.sendBackupCommand!("set pid_roll_p 0.003");
    await r.host.sendBackupCommand!("set rate_max_roll 900");
    await r.host.sendBackupCommand!("set gyro_lpf_hz 200");
    await r.host.sendBackupCommand!("receiver_map TAER");
    await r.host.sendBackupCommand!("dshot 600");
    await r.host.sendBackupCommand!("power_config 11 0 0 6 3.5 3.3 1300");
    await r.host.sendBackupCommand!("set align_board_yaw 10");
    await r.host.sendBackupCommand!("set loop_rate_hz 8000");
    r.sent.length = 0;
    click("View changed settings");
    assert.ok(await waitFor(() => !!byTestId("settings-diff-changed") && /changed setting/.test(pageText()), 4000), pageText());
    for (const group of ["PID", "Rates", "Filters/Notches/RPM", "Receiver/Modes", "Motors/DShot", "Power", "Board Alignment", "Other"]) {
      assert.ok(byTestId(`settings-diff-group-${group}`) || pageText().includes(group), group + ": " + pageText());
    }
    assert.match(pageText(), /set pid_roll_p|pid_roll_p/);
    assert.match(pageText(), /900/);
    copied = "";
    click("Copy report");
    assert.ok(await waitFor(() => copied.includes("set rate_max_roll 900"), 2000), copied);
    assert.equal(mutating(r.sent).length, 0, mutating(r.sent).join(","));
    await r.done();
  });

  await test("backup vs controller: identical dumps, diff-backup note, calibration note, Copy report", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = await r.host.sendCommand("dump all");
    r.sent.length = 0;
    await pick(dump, "same-dump.txt");
    assert.ok(await waitFor(() => !!byTestId("settings-diff-compared"), 4000), pageText());
    assert.match(pageText(), /Compared settings match. This does not verify restore compatibility/);
    assert.match(pageText(), /Unchanged:/);
    assert.match(pageText(), /Calibration lines in exports are diagnostic metadata/);
    copied = "";
    click("Copy report");
    assert.ok(await waitFor(() => copied.includes("Compared settings match. This does not verify restore compatibility"), 2000), copied);

    await r.host.sendBackupCommand!("set rate_max_roll 910");
    const diff = await r.host.sendCommand("diff all");
    r.sent.length = 0;
    await pick(diff, "changed-diff.txt");
    assert.ok(await waitFor(() => !!byTestId("settings-diff-backup-note"), 4000), pageText());
    assert.match(pageText(), /not deletions/);
    assert.match(pageText(), /Only on controller/);
    copied = "";
    click("Copy report");
    assert.ok(await waitFor(() => copied.includes("not deletions"), 2000), copied);
    assert.equal(mutating(r.sent).length, 0, mutating(r.sent).join(","));
    assert.ok(r.sent.includes("dump all"));
    await r.done();
  });

  await test("board-mismatch banner shown while still displaying the read-only diff", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = (await r.host.sendCommand("dump all")).replace("# board: mock-board", "# board: kakute_f7_hdv");
    await pick(dump, "foreign.txt");
    assert.ok(await waitFor(() => !!byTestId("settings-diff-mismatch"), 4000), pageText());
    assert.match(pageText(), /Board mismatch/);
    assert.match(pageText(), /kakute_f7_hdv/);
    assert.match(pageText(), /mock-board/);
    assert.ok(byTestId("settings-diff-compared"));
    assert.match(pageText(), /Unchanged:|Changed:/);
    assert.match(pageText(), /Compared settings match/);
    assert.doesNotMatch(pageText(), /Backup and controller exports match/);
    copied = "";
    click("Copy report");
    assert.ok(await waitFor(() => copied.includes("Board mismatch")));
    assert.match(copied, /Compared settings match/);
    assert.doesNotMatch(copied, /Backup and controller exports match/);
    await r.done();
  });

  await test("invalid and oversized files rejected without sending commands", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    r.sent.length = 0;
    await pick("not a backup", "bad.txt");
    assert.ok(await waitFor(() => !!byTestId("settings-diff-error"), 2000), pageText());
    assert.equal(r.sent.filter((c) => c === "dump all" || c === "diff all").length, 0, r.sent.join(","));
    await pick("x".repeat(CONFIG_EXPORT_MAX_BYTES + 1), "huge.txt");
    assert.ok(await waitFor(() => /bytes/.test(pageText()), 2000), pageText());
    assert.equal(r.sent.filter((c) => c === "dump all" || c === "diff all").length, 0, r.sent.join(","));
    assert.equal(mutating(r.sent).length, 0);
    await r.done();
  });

  await test("disabled while disconnected, postFlashGate, or StoragePanel/restore busy", async () => {
    const disconnected = await rig({}, { connectionStatus: "disconnected", status: null });
    disconnected.render();
    await sleep(40);
    assert.ok(isDisabled(button("View changed settings")));
    assert.ok(isDisabled(byTestId("settings-diff-file")!));
    await disconnected.done();

    const gated = await rig({}, { postFlashGate: true });
    gated.render();
    await sleep(40);
    assert.ok(isDisabled(button("View changed settings")));
    await gated.done();

    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText()) && !isDisabled(button("View changed settings"))), pageText());
    const dump = await r.host.sendCommand("dump all");
    const orig = r.host.sendBackupCommand!.bind(r.host);
    let release: (() => void) | null = null;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    let started = false;
    r.host.sendBackupCommand = async (cmd, opts) => {
      if (!started) {
        started = true;
        await hold;
      }
      return orig(cmd, opts);
    };
    const input = byTestId("backup-restore-file");
    assert.ok(input);
    const file = { name: "restore.txt", text: async () => dump };
    flushSync(() => reactProps(input).onChange({ target: { files: [file] }, currentTarget: { files: [file] } }));
    assert.ok(await waitFor(() => !!byTestId("backup-restore-preview") && !isDisabled(button("Apply backup to RAM")), 4000), pageText());
    click("Apply backup to RAM");
    assert.ok(await waitFor(() => /Applying command/.test(pageText()), 4000), pageText());
    assert.ok(isDisabled(button("View changed settings")), pageText());
    assert.ok(isDisabled(byTestId("settings-diff-file")!), pageText());
    release!();
    assert.ok(await waitFor(() => /Applied .* RAM only/.test(pageText()), 8000), pageText());
    await r.done();
  });

  await test("unmount and disconnect abort cleanly and reset state", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText()) && !isDisabled(button("View changed settings"))), pageText());
    const orig = r.host.sendCommand.bind(r.host);
    let release: (() => void) | null = null;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    r.host.sendCommand = async (cmd, opts) => {
      r.sent.push(String(cmd));
      if (cmd === "diff all") await hold;
      return orig(cmd, opts);
    };
    click("View changed settings");
    assert.ok(await waitFor(() => r.sent.includes("diff all") || /Reading controller settings/.test(pageText()), 4000), pageText());
    r.unmount();
    release!();
    await sleep(80);
    assert.equal(container.childNodes.length, 0);

    const r2 = await rig();
    r2.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    click("View changed settings");
    assert.ok(await waitFor(() => !!byTestId("settings-diff-changed") || /No settings differ from defaults/.test(pageText()), 4000), pageText());
    r2.ctx.connectionStatus = "disconnected";
    r2.render();
    assert.ok(await waitFor(() => /not connected/.test(pageText()) && !byTestId("settings-diff-changed"), 4000), pageText());
    r2.ctx.connectionStatus = "connected";
    r2.ctx.status = parseStatus(await r2.host.sendCommand("status"));
    r2.render();
    assert.ok(await waitFor(() => !isDisabled(button("View changed settings")), 4000), pageText());
    assert.ok(!byTestId("settings-diff-changed"), "reconnect starts from a cleared comparison");
    assert.equal(mutating(r2.sent).length, 0, mutating(r2.sent).join(","));
    await r.done();
    await r2.done();
  });

  await test("disconnect or unmount while file.text is pending sends no dump all and does not update state", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())), pageText());
    assert.ok(await waitFor(() => {
      const file = byTestId("settings-diff-file");
      return !!file && !isDisabled(file);
    }, 4000), pageText());
    const dump = await r.host.sendCommand("dump all");
    r.sent.length = 0;
    let release: (() => void) | null = null;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const input = byTestId("settings-diff-file");
    assert.ok(input);
    const slow = { name: "slow.txt", text: async () => { await hold; return dump; } };
    const target = { files: [slow], value: "C:\\fakepath\\slow.txt" };
    flushSync(() => reactProps(input).onChange({ target, currentTarget: target }));
    assert.equal(target.value, "");
    r.ctx.connectionStatus = "disconnected";
    r.render();
    release!();
    await sleep(80);
    assert.equal(r.sent.filter((c) => c === "dump all").length, 0, r.sent.join(","));
    assert.ok(!byTestId("settings-diff-compared"), pageText());
    assert.ok(!byTestId("settings-diff-error") || !/slow/.test(pageText()), pageText());
    await r.done();

    const r2 = await rig();
    r2.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())), pageText());
    assert.ok(await waitFor(() => {
      const file = byTestId("settings-diff-file");
      return !!file && !isDisabled(file);
    }, 4000), pageText());
    const dump2 = await r2.host.sendCommand("dump all");
    r2.sent.length = 0;
    let release2: (() => void) | null = null;
    const hold2 = new Promise<void>((resolve) => { release2 = resolve; });
    const input2 = byTestId("settings-diff-file");
    assert.ok(input2);
    const slow2 = { name: "slow-unmount.txt", text: async () => { await hold2; return dump2; } };
    flushSync(() => reactProps(input2).onChange({ target: { files: [slow2], value: "x" }, currentTarget: { files: [slow2] } }));
    r2.unmount();
    release2!();
    await sleep(80);
    assert.equal(r2.sent.filter((c) => c === "dump all").length, 0, r2.sent.join(","));
    assert.equal(container.childNodes.length, 0);
    await r2.done();

    const r3 = await rig();
    r3.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())), pageText());
    assert.ok(await waitFor(() => {
      const file = byTestId("settings-diff-file");
      return !!file && !isDisabled(file);
    }, 4000), pageText());
    r3.sent.length = 0;
    let rejectRead: ((e: Error) => void) | null = null;
    const pending = new Promise<string>((_resolve, reject) => { rejectRead = reject; });
    const input3 = byTestId("settings-diff-file");
    assert.ok(input3);
    flushSync(() => reactProps(input3).onChange({
      target: { files: [{ name: "reject.txt", text: () => pending }], value: "reject.txt" },
      currentTarget: { files: [] },
    }));
    r3.unmount();
    rejectRead!(new Error("file read failed after unmount"));
    await sleep(80);
    assert.equal(r3.sent.filter((c) => c === "dump all").length, 0, r3.sent.join(","));
    assert.equal(container.childNodes.length, 0);
    await r3.done();
  });

  await test("re-picking the same backup file re-runs the comparison after a controller change", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = await r.host.sendCommand("dump all");
    await pick(dump, "same-again.txt");
    assert.ok(await waitFor(() => !!byTestId("settings-diff-identical"), 4000), pageText());
    await r.host.sendBackupCommand!("set rate_max_roll 910");
    r.sent.length = 0;
    await pick(dump, "same-again.txt");
    assert.ok(await waitFor(() => !!byTestId("settings-diff-compared") && /Changed: 1/.test(pageText()), 4000), pageText());
    assert.ok(r.sent.includes("dump all"));
    await r.done();
  });

  await test("slow first file cannot overwrite a newer pick, and View stays disabled while reading", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())), pageText());
    assert.ok(await waitFor(() => {
      const file = byTestId("settings-diff-file");
      return !!file && !isDisabled(file);
    }, 4000), pageText());
    const dumpA = await r.host.sendCommand("dump all");
    const dumpB = dumpA.replace(/set rate_max_roll \S+/, "set rate_max_roll 910");
    assert.notEqual(dumpA, dumpB);
    assert.match(dumpB, /set rate_max_roll 910/);
    r.sent.length = 0;

    let releaseA: (() => void) | null = null;
    const holdA = new Promise<void>((resolve) => { releaseA = resolve; });
    const input = byTestId("settings-diff-file");
    assert.ok(input);
    const slowA = { name: "A-same.txt", text: async () => { await holdA; return dumpA; } };
    flushSync(() => reactProps(input).onChange({ target: { files: [slowA], value: "A-same.txt" }, currentTarget: { files: [slowA] } }));
    assert.ok(await waitFor(() => isDisabled(byTestId("settings-diff-file")!) && isDisabled(button("View changed settings")), 2000), pageText());

    const fastB = { name: "B-changed.txt", text: async () => dumpB };
    flushSync(() => reactProps(byTestId("settings-diff-file")!).onChange({ target: { files: [fastB], value: "B-changed.txt" }, currentTarget: { files: [fastB] } }));
    releaseA!();
    assert.ok(await waitFor(() => !!byTestId("settings-diff-compared") && /File: B-changed.txt/.test(pageText()), 4000), pageText());
    assert.match(pageText(), /File: B-changed.txt/);
    assert.match(pageText(), /Changed: 1/);
    assert.equal(byTestId("settings-diff-identical"), null);
    assert.doesNotMatch(pageText(), /Backup and controller exports match/);
    assert.ok(!byTestId("settings-diff-changed"), "changed-vs-defaults card must not appear with a backup comparison");
    await r.done();
  });

  await test("View changed settings during a pending file read cannot leave both result cards", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())), pageText());
    assert.ok(await waitFor(() => {
      const file = byTestId("settings-diff-file");
      return !!file && !isDisabled(file);
    }, 4000), pageText());
    const dump = await r.host.sendCommand("dump all");
    r.sent.length = 0;
    let release: (() => void) | null = null;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const input = byTestId("settings-diff-file");
    assert.ok(input);
    const slow = { name: "pending.txt", text: async () => { await hold; return dump; } };
    flushSync(() => reactProps(input).onChange({ target: { files: [slow], value: "pending.txt" }, currentTarget: { files: [slow] } }));
    assert.ok(await waitFor(() => isDisabled(button("View changed settings")) && isDisabled(byTestId("settings-diff-file")!), 2000), pageText());
    flushSync(() => reactProps(button("View changed settings")).onClick({}));
    release!();
    assert.ok(await waitFor(() => !!byTestId("settings-diff-compared") || !!byTestId("settings-diff-changed"), 4000), pageText());
    const both = !!byTestId("settings-diff-compared") && !!byTestId("settings-diff-changed");
    assert.equal(both, false, pageText());
    assert.equal(r.sent.filter((c) => c === "diff all").length, 0, r.sent.join(","));
    await r.done();
  });

  await test("zero mutating commands from the settings diff UI", async () => {
    const r = await rig();
    r.render();
    assert.ok(await waitFor(() => /Controller flash/.test(pageText())));
    const dump = await r.host.sendCommand("dump all");
    r.sent.length = 0;
    click("View changed settings");
    assert.ok(await waitFor(() => !!byTestId("settings-diff-changed") || /No settings differ/.test(pageText()), 4000), pageText());
    await pick(dump, "again.txt");
    assert.ok(await waitFor(() => !!byTestId("settings-diff-compared"), 4000), pageText());
    assert.deepEqual(mutating(r.sent), []);
    assert.ok(!r.fw.log.includes("save"));
    assert.ok(r.sent.every((c) => c === "diff all" || c === "dump all" || c === "storage" || c === "status"));
    await r.done();
  });

  console.log(`PASS settings-diff UI: ${passed} tests`);
}

main().catch((e) => { console.error(e); process.exit(1); });
