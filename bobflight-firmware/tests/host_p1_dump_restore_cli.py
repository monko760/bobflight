# Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
"""Actual host firmware CLI: full `dump all` round trip through restore, per board.

P1 QA hardening: tmotor_f7_v2 has a fixed receiver UART (boards/tmotor_f7_v2.yaml
`uarts: []`) but `dump all` exports `receiver_uart 2`; replaying that line used to
answer `receiver UART refused`, so a full dump could not be restored.

For every board: export `dump all`, replay every exported command line into a fresh
host session, and require that no line is refused and that the re-exported dump is
byte-identical. Also checks receiver_uart selection rules are unchanged:
  dummy        : rx_uart 0, every receiver_uart refused
  kakute_f7_hdv: 1,2,3,4,6,7 selectable
  matek_f722_px: 1..4 selectable, 6 refused
  tmotor_f7_v2 : only the fixed UART 2 accepted (no-op); 1, 3, 4, 6, 7 refused
"""
import os
import subprocess
import sys

exe, board = sys.argv[1], sys.argv[2]


def run(cmds):
    p = subprocess.run([exe], input=("\n".join(cmds) + "\n").encode(), stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, timeout=60, check=True, env=dict(os.environ))
    return p.stdout.decode().replace("\r", "").split("\n")


def dump_lines(lines):
    start = lines.index(next(l for l in lines if l.startswith("# bobflight_config:")))
    end = lines.index("# config_end: 1", start)
    return lines[start:end + 1]


def commands(dump):
    return [l for l in dump if l and not l.startswith("#")]


def rx_uart(lines):
    vals = [l.split(":", 1)[1].strip() for l in lines if l.startswith("receiver_uart: ")]
    assert vals, lines
    return vals[-1]


# 1. Export.
dump = dump_lines(run(["dump all"]))
cmds = commands(dump)
rx_lines = [c for c in cmds if c.startswith("receiver_uart ")]
if board == "dummy":
    assert rx_lines == [], rx_lines
else:
    assert len(rx_lines) == 1, rx_lines

# 2. Restore into a fresh session: move settings away from the dump first where possible.
disturb = ["set pid_roll_p 0.003", "receiver_map TAER"]
out = run(disturb + cmds + ["dump all"])
bad = [l for l in out if "refused" in l or l.startswith("set failed") or l.startswith("unknown")]
assert not bad, (board, bad)
last = max(i for i, l in enumerate(out) if l.startswith("# bobflight_config:"))
restored = dump_lines(out[last:])
assert restored == dump, (board, [a for a, b in zip(restored, dump) if a != b], len(restored), len(dump))

# 3. receiver_uart rules per board.
APPLIED = "receiver UART applied (explicit save required)"
REFUSED = "receiver UART refused"
expect = {
    "dummy": {"1": REFUSED, "2": REFUSED, "3": REFUSED, "4": REFUSED, "6": REFUSED, "7": REFUSED},
    "kakute_f7_hdv": {"1": APPLIED, "2": APPLIED, "3": APPLIED, "4": APPLIED, "6": APPLIED, "7": APPLIED},
    "matek_f722_px": {"1": APPLIED, "2": APPLIED, "3": APPLIED, "4": APPLIED, "6": REFUSED, "7": REFUSED},
    "tmotor_f7_v2": {"1": REFUSED, "2": APPLIED, "3": REFUSED, "4": REFUSED, "6": REFUSED, "7": REFUSED},
}[board]
for uart, want in expect.items():
    lines = run(["receiver_uart " + uart, "ports"])
    got = [l for l in lines if l.startswith("receiver UART ")]
    assert got == [want], (board, uart, got, want)
    after = rx_uart(lines)
    if board == "tmotor_f7_v2":
        assert after == "2", (uart, after)
    elif want == APPLIED:
        assert after == uart, (board, uart, after)

# tmotor: the accepted fixed-UART line leaves the exported dump unchanged.
if board == "tmotor_f7_v2":
    again = dump_lines(run(["receiver_uart 2", "dump all"]))
    assert again == dump, [a for a, b in zip(again, dump) if a != b]

print("PASS dump/restore round trip + receiver_uart rules:", board)

# 4. A receiver_uart refused because the board is armed or a motor bench test is
# running must not change the receiver UART, the port pins, or storage dirty.
# The host CLI cannot arm (USB arm is refused) and cannot start a motor test
# (host DShot outputs are unavailable), so this links the already-built host
# objects with arming_state() and bench_motor_active() stubbed. The CLI, board
# and storage code are the real ones.
import glob
import shlex
import tempfile

HARNESS = r"""
/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
#include <stdio.h>
#include <string.h>
#include <stdbool.h>
#include <stdint.h>
#include "flight/arming.h"
#include "drivers/cli.h"

bool app_init(void);

static bool armed, bench;
arm_state_t arming_state(void) { return armed ? ARM_ARMED : ARM_DISARMED; }
void arming_disarm(void) { armed = false; }
const char *arming_block_reason(void) { return NULL; }
bool arming_try_arm(void) { return false; }
void arming_set_gyro_healthy(bool h) { (void)h; }
void arming_set_settings_ok(bool h) { (void)h; }
void arming_init(void) {}

static const char *script;
static size_t pos;
size_t __wrap_hal_usb_cdc_read(uint8_t *b, size_t n) {
    size_t k = 0;
    while (script && script[pos] && k < n) b[k++] = (uint8_t)script[pos++];
    return k;
}
static char out[131072];
static size_t olen;
void __wrap_hal_usb_cdc_write(const uint8_t *b, size_t n) {
    if (olen + n < sizeof out) { memcpy(out + olen, b, n); olen += n; }
}
bool __wrap_hal_usb_cdc_connected(void) { return true; }
bool __real_bench_motor_active(void);
bool __wrap_bench_motor_active(void) { return bench || __real_bench_motor_active(); }

static void run_cli(const char *s) {
    olen = 0;
    script = s;
    pos = 0;
    for (int i = 0; i < 4000; i++) cli_poll();
    out[olen] = 0;
    fputs(out, stdout);
}

int main(void) {
    if (!app_init()) return 1;
    /* One command per stdin line. "@armed", "@bench" and "@idle" only change
     * the stubbed state; they are not CLI commands. */
    char line[256];
    while (fgets(line, sizeof line, stdin)) {
        if (!strncmp(line, "@armed", 6)) { armed = true; bench = false; continue; }
        if (!strncmp(line, "@bench", 6)) { armed = false; bench = true; continue; }
        if (!strncmp(line, "@idle", 5)) { armed = false; bench = false; continue; }
        run_cli(line);
    }
    return 0;
}
"""


def build_dir_of(binary):
    d = os.path.dirname(os.path.abspath(binary))
    if not os.path.isdir(os.path.join(d, "CMakeFiles", "bobflight_host.dir")):
        raise AssertionError("host objects not found next to " + binary)
    return d


def cache_c_flags(build):
    flags = []
    cache = os.path.join(build, "CMakeCache.txt")
    if os.path.isfile(cache):
        with open(cache, encoding="utf-8", errors="replace") as f:
            for line in f:
                if line.startswith("CMAKE_C_FLAGS:"):
                    flags = shlex.split(line.split("=", 1)[1].strip())
                    break
    return flags


def build_harness(binary, work):
    build = build_dir_of(binary)
    src = os.path.join(work, "p1_armed_harness.c")
    obj = os.path.join(work, "p1_armed_harness.o")
    exe_out = os.path.join(work, "p1_armed_harness")
    with open(src, "w", encoding="utf-8") as f:
        f.write(HARNESS)
    fw = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    cc = os.environ.get("CC", "cc")
    flags = cache_c_flags(build)
    compile_cmd = [cc, "-DBOBFLIGHT_HOST=1", "-I" + os.path.join(build, "generated"),
                   "-I" + os.path.join(fw, "include"), "-I" + os.path.join(fw, "src"),
                   "-std=gnu11", *flags, "-c", src, "-o", obj]
    subprocess.run(compile_cmd, check=True)
    objs = []
    for path in glob.glob(os.path.join(build, "CMakeFiles", "bobflight_host.dir", "**", "*.o"), recursive=True):
        if path.endswith("/main.c.o") or path.endswith("/arming.c.o"):
            continue
        objs.append(path)
    assert objs, "no host objects"
    link_cmd = [cc, obj, *sorted(objs), *flags,
                "-Wl,--wrap=hal_usb_cdc_read,--wrap=hal_usb_cdc_write,--wrap=hal_usb_cdc_connected,--wrap=bench_motor_active",
                "-lm", "-o", exe_out]
    subprocess.run(link_cmd, check=True)
    return exe_out


def run_harness(harness, cmds):
    p = subprocess.run([harness], input=("\n".join(cmds) + "\n").encode(), stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, timeout=60, check=True, env=dict(os.environ))
    return p.stdout.decode().replace("\r", "").split("\n")


def dirty_of(lines):
    vals = [l.split(":", 1)[1].strip() for l in lines if l.startswith("dirty: ")]
    assert vals, lines
    return vals[-1]


def ports_view(lines):
    keep = []
    for l in lines:
        if l.startswith("receiver_uart: ") or l.startswith("port: "):
            keep.append(l)
    assert keep, lines
    return keep


with tempfile.TemporaryDirectory(prefix="p1-armed-") as work:
    harness = build_harness(exe, work)
    base = run_harness(harness, ["ports", "storage", "dump all"])
    base_ports = ports_view(base)
    base_dirty = dirty_of(base)
    base_dump = dump_lines(base)
    base_rx = rx_uart(base)
    for mode in ("@armed", "@bench"):
        for uart in ("1", "2", "3", "4", "6", "7"):
            lines = run_harness(harness, [mode, "receiver_uart " + uart, "storage", "@idle", "ports", "dump all"])
            replies = [l for l in lines if l.startswith("receiver UART ")]
            assert replies == [REFUSED], (board, mode, uart, replies)
            assert ports_view(lines) == base_ports, (board, mode, uart, "ports changed", ports_view(lines), base_ports)
            assert rx_uart(lines) == base_rx, (board, mode, uart, rx_uart(lines), base_rx)
            assert dirty_of(lines) == base_dirty, (board, mode, uart, "storage dirty changed", dirty_of(lines), base_dirty)
            assert dump_lines(lines) == base_dump, (board, mode, uart, "dump all changed")

print("PASS refused receiver_uart while armed or in a motor test leaves ports, dump all and dirty unchanged:", board)
