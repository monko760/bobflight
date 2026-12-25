# Copyright 2026 Robert Leclercq
# SPDX-License-Identifier: Apache-2.0
"""Shared by the P1 and P2 CLI tests: the real host CLI with a stubbed armed / motor-test state.

The host CLI cannot arm (USB arm is refused) and cannot start a motor test (host
DShot outputs are unavailable), so this links the already-built host objects with
arming_state() and bench_motor_active() stubbed. The CLI, board and storage code are
the real ones. Script lines "@armed", "@bench" and "@idle" change only that state.
"""
import glob
import os
import shlex
import subprocess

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
    /* Read the whole script before app_init(): the host HAL makes stdin non-blocking,
     * so a later read could return "nothing" before the test has written its lines. */
    static char input[131072];
    size_t input_len = fread(input, 1, sizeof input - 1, stdin);
    input[input_len] = 0;
    if (!app_init()) return 1;
    /* One command per stdin line. "@armed", "@bench" and "@idle" only change
     * the stubbed state; they are not CLI commands. */
    char line[256];
    for (char *next = input; *next;) {
        size_t len = strcspn(next, "\n");
        if (next[len]) len++;
        if (len >= sizeof line) return 2;
        memcpy(line, next, len);
        line[len] = 0;
        next += len;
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
