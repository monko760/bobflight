/* Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 * Audit 3: deterministic CLI / parser fuzz against the real firmware CLI.
 * Links the real host firmware (app_init, cli.c and every CLI handler) and feeds
 * raw bytes through wrapped USB CDC read/write, exactly as bytes arrive on USB.
 * Fixed seed, so every run is identical. Checks:
 *  - never crashes, no hang (bounded polls), output stays bounded;
 *  - malformed / rejected input never corrupts live settings: a line that the
 *    CLI refuses (or that is not a recognised mutation) leaves the full
 *    "dump all" export byte-identical;
 *  - after the fuzz the CLI still answers status / storage / dump all, and the
 *    live configuration still exports (no invalid state).
 * Host evidence only.
 */
#include "app/init.h"
#include "drivers/cli.h"
#include "hal/hal.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>

#define REQUIRE(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); exit(1); } } while (0)

static uint8_t in_buf[4096];
static size_t in_len, in_pos;
static char out_buf[262144];
static size_t out_len;
static int out_overflow;

size_t __wrap_hal_usb_cdc_read(uint8_t *buf, size_t maxlen)
{
    size_t n = 0;
    while (n < maxlen && in_pos < in_len) buf[n++] = in_buf[in_pos++];
    return n;
}

size_t __wrap_hal_usb_cdc_write(const uint8_t *buf, size_t len)
{
    for (size_t i = 0; i < len; i++) {
        if (out_len + 1 < sizeof out_buf) out_buf[out_len++] = (char)buf[i];
        else out_overflow = 1;
    }
    out_buf[out_len] = '\0';
    return len;
}

bool __wrap_hal_usb_cdc_connected(void) { return true; }

static void feed(const uint8_t *bytes, size_t n)
{
    REQUIRE(n <= sizeof in_buf);
    memcpy(in_buf, bytes, n);
    in_len = n;
    in_pos = 0;
    out_len = 0;
    out_buf[0] = '\0';
    out_overflow = 0;
    /* Bounded: each poll reads at most 32 bytes; extra polls drain async replies. */
    for (int i = 0; i < 64 + (int)(n / 16); i++) cli_poll();
    REQUIRE(!out_overflow);
    REQUIRE(strlen(out_buf) == out_len);
    REQUIRE(in_pos == in_len || cli_reboot_requested());
}

static void feed_line(const char *s)
{
    size_t n = strlen(s);
    uint8_t tmp[1024];
    REQUIRE(n + 1 < sizeof tmp);
    memcpy(tmp, s, n);
    tmp[n] = '\n';
    feed(tmp, n + 1);
}

static void snapshot(char *dst, size_t cap)
{
    feed_line("dump all");
    REQUIRE(strstr(out_buf, "# config_end: 1") != NULL);
    REQUIRE(strlen(out_buf) < cap);
    strcpy(dst, out_buf);
}

/* xorshift32, fixed seed. */
static uint32_t rng_state = 0x5EED1234u;
static uint32_t rnd(void) { uint32_t x = rng_state; x ^= x << 13; x ^= x >> 17; x ^= x << 5; return rng_state = x; }
static uint32_t rnd_below(uint32_t n) { return rnd() % n; }

static const char *const verbs[] = {
    "set", "get", "dump", "diff", "defaults", "save", "profile", "pid_profile", "rate_profile", "motor",
    "motor_direction", "motor_output_limit", "sd", "blackbox", "failsafe", "beacon", "status", "arm", "disarm",
    "help", "version", "storage", "receiver", "calibration", "reboot", "bl", "frobnicate", "",
};
static const char *const keys[] = {
    "motor_output_limit", "motor_direction", "pid_profile", "rate_profile", "failsafe_procedure", "failsafe_delay_ms",
    "dshot_beacon_tone", "min_throttle", "pid_roll_p", "rate_max_roll", "loop_rate_hz", "gyro_lpf_hz", "airmode",
    "throttle_mid", "antigravity_gain", "d_min_roll", "align_board_roll", "no_such_key", "",
};
static const char *const values[] = {
    "0", "1", "25", "66", "100", "101", "24", "-1", "-0", "+1", "-2147483648", "2147483647", "2147483648",
    "99999999999999999999", "-99999999999999999999", "1.5", "0.5", ".5", "1e3", "nan", "inf", "0x10", "66abc",
    "props-in", "props-out", "normal", "reversed", "drop", "land", "on", "off", " 66", "66 ", "all", "pid", "rates",
};

static size_t random_line(uint8_t *b, size_t cap)
{
    size_t n = 0;
    const char *v = verbs[rnd_below(sizeof verbs / sizeof verbs[0])];
    n += (size_t)snprintf((char *)b + n, cap - n, "%s", v);
    unsigned parts = rnd_below(4);
    for (unsigned i = 0; i < parts && n + 64 < cap; i++) {
        unsigned sep = rnd_below(4);
        b[n++] = sep == 0 ? '\t' : ' ';
        if (sep == 3) b[n++] = ' ';
        unsigned pick = rnd_below(3);
        const char *t = pick == 0 ? keys[rnd_below(sizeof keys / sizeof keys[0])]
                      : pick == 1 ? values[rnd_below(sizeof values / sizeof values[0])]
                      : verbs[rnd_below(sizeof verbs / sizeof verbs[0])];
        n += (size_t)snprintf((char *)b + n, cap - n, "%s", t);
    }
    /* Occasional random byte corruption. */
    if (rnd_below(4) == 0 && n > 0) {
        size_t at = rnd_below((uint32_t)n);
        static const uint8_t junk[] = {0x00, 0x01, 0x07, 0x08, 0x1b, 0x1f, 0x7f, 0x80, 0xa5, 0xfe, 0xff};
        b[at] = junk[rnd_below(sizeof junk)];
    }
    unsigned end = rnd_below(4);
    if (end == 0) { b[n++] = '\r'; b[n++] = '\n'; }
    else if (end == 1) { b[n++] = '\r'; }
    else b[n++] = '\n';
    return n;
}

static unsigned lines_sent, refused_kept, accepted_changes, warm_starts;

static char before[16384], after[16384];

static void run_case_checked(const uint8_t *bytes, size_t n)
{
    snapshot(before, sizeof before);
    feed(bytes, n);
    lines_sent++;
    static char reply[262144];
    strcpy(reply, out_buf);
    bool refused = strstr(reply, "unknown") || strstr(reply, "failed") || strstr(reply, "refused") ||
                   strstr(reply, "invalid") || strstr(reply, "Invalid");
    /* This harness omits main.c. Honor a confirmed request the way its
     * host warm-start path does before asking the next CLI for a snapshot. */
    bool restarting = cli_reboot_requested();
    if (restarting) {
        REQUIRE(!refused && strstr(reply, "reboot...\r\n") != NULL);
        REQUIRE(in_pos == in_len);
        feed_line("version");
        REQUIRE(in_pos == 0 && out_len == 0); /* pending input fence */
        REQUIRE(app_init());
        REQUIRE(!cli_reboot_requested());
        warm_starts++;
    }
    snapshot(after, sizeof after);
    if (restarting) REQUIRE(strcmp(before, after) == 0);
    if (refused) {
        if (strcmp(before, after) != 0) {
            fprintf(stderr, "FAIL refused input changed settings. input(%zu):", n);
            for (size_t i = 0; i < n; i++) fprintf(stderr, " %02x", bytes[i]);
            fprintf(stderr, "\nreply: %s\n", reply);
            exit(1);
        }
        refused_kept++;
    } else if (strcmp(before, after) != 0) {
        accepted_changes++;
    }
}

int main(void)
{
    REQUIRE(app_init());
    cli_init();

    /* Targeted edge cases. */
    static const char *const edges[] = {
        "", " ", "\t", "   \t  ", "set", "get", "set ", "get ", "set motor_output_limit", "set motor_output_limit ",
        "set motor_output_limit 24", "set motor_output_limit 101", "set motor_output_limit 66.0", "set motor_output_limit -2147483648",
        "set motor_output_limit 2147483647", "set motor_output_limit 99999999999999999999", "set motor_output_limit -0",
        "set motor_output_limit +66", "set motor_output_limit 066", "set motor_output_limit 66x", "set motor_output_limit 0x42",
        "set pid_profile 0", "set pid_profile 4", "set rate_profile -1", "set pid_profile 2147483647",
        "get motor_output_limit extra", "dump", "dump all extra", "diff", "diff all", "defaults", "defaults all", "defaults pid extra",
        "profile", "profile 2", "motor", "motor 1", "motor_direction", "set motor_direction reversed", "set motor_direction normal",
        "sd", "sd read", "sd read -1", "sd read 99999999999999999999", "sd read 0 extra", "blackbox", "blackbox bogus",
        "failsafe", "beacon", "beacon test 0", "beacon test 6", "beacon test -1", "status extra", "arm extra", "disarm extra",
        "set failsafe_procedure hover", "set failsafe_delay_ms -5", "set dshot_beacon_tone 99", "unknown", "\x01\x02",
        "SET MOTOR_OUTPUT_LIMIT 50", "get  motor_output_limit", "\tget\tmotor_output_limit",
    };
    for (size_t i = 0; i < sizeof edges / sizeof edges[0]; i++) {
        uint8_t b[256];
        size_t n = strlen(edges[i]);
        memcpy(b, edges[i], n);
        b[n++] = '\n';
        run_case_checked(b, n);
    }

    /* Embedded NUL, control bytes, CRLF variations. */
    {
        static const uint8_t nul[] = {'s','e','t',' ','m','o','t','o','r','_','o','u','t','p','u','t','_','l','i','m','i','t',' ','2','5',0,'x','\n'};
        run_case_checked(nul, sizeof nul);
        static const uint8_t ctl[] = {0x01, 0x1f, 0x7f, 0x80, 0xff, '\r', '\n', '\r', '\n'};
        run_case_checked(ctl, sizeof ctl);
        static const uint8_t crlf[] = {'s','t','a','t','u','s','\r','\n'};
        run_case_checked(crlf, sizeof crlf);
    }

    /* Over-length lines: exactly at and beyond the 128-byte CLI line buffer. */
    for (size_t len = 120; len <= 600; len += 7) {
        uint8_t b[700];
        memcpy(b, "set motor_output_limit ", 23);
        for (size_t i = 23; i < len; i++) b[i] = (uint8_t)('0' + (i % 10));
        b[len] = '\n';
        run_case_checked(b, len + 1);
        for (size_t i = 0; i < len; i++) b[i] = (uint8_t)('a' + (i % 26));
        run_case_checked(b, len + 1);
    }

    /* Truncated tokens. */
    {
        static const char *const full[] = {"set motor_output_limit 66", "get motor_direction", "dump all", "defaults filters", "blackbox status", "sd status"};
        for (size_t i = 0; i < sizeof full / sizeof full[0]; i++)
            for (size_t k = 1; k < strlen(full[i]); k++) {
                uint8_t b[64];
                memcpy(b, full[i], k);
                b[k] = '\n';
                run_case_checked(b, k + 1);
            }
    }

    /* Deterministic pseudo-random lines. */
    for (unsigned i = 0; i < 8000; i++) {
        uint8_t b[512];
        size_t n = random_line(b, sizeof b - 2);
        run_case_checked(b, n);
    }

    /* Random raw byte streams (no guaranteed newline structure). */
    for (unsigned i = 0; i < 1500; i++) {
        uint8_t b[300];
        size_t n = 1 + rnd_below(200);
        for (size_t k = 0; k < n; k++) b[k] = (uint8_t)rnd();
        b[n++] = '\n';
        run_case_checked(b, n);
    }
    /* Known valid mutations, each followed by its inverse, so the fuzzer provably reaches accepted writes. */
    {
        static const char *const valid[] = {"set motor_output_limit 66", "set motor_output_limit 100", "set motor_direction props-in",
                                            "set motor_direction props-out", "set pid_roll_p 0.05", "defaults pid", "set failsafe_procedure land",
                                            "set failsafe_procedure drop", "set dshot_beacon_tone 3", "set dshot_beacon_tone 0"};
        for (size_t i = 0; i < sizeof valid / sizeof valid[0]; i++) {
            uint8_t b[64];
            size_t n = strlen(valid[i]);
            memcpy(b, valid[i], n);
            b[n++] = '\n';
            run_case_checked(b, n);
        }
    }

    /* Leave the line state clean. */
    feed_line("");

    /* CLI still alive and configuration still valid. */
    feed_line("status");
    REQUIRE(strstr(out_buf, "board:") != NULL);
    feed_line("storage");
    REQUIRE(strstr(out_buf, "storage_end: 1") != NULL);
    feed_line("dump all");
    REQUIRE(strstr(out_buf, "# config_end: 1") != NULL);
    REQUIRE(strstr(out_buf, "config export failed") == NULL);
    feed_line("get motor_output_limit");
    REQUIRE(strstr(out_buf, "motor_output_limit=") != NULL);

    REQUIRE(lines_sent >= 9000);
    REQUIRE(warm_starts > 0);
    printf("PASS pending input fenced and host reinitialized %u times\n", warm_starts);
    REQUIRE(accepted_changes > 0); /* the fuzzer really reached valid mutations */
    printf("PASS audit3 CLI fuzz: %u inputs (%u refused without settings change, %u accepted changes), seed 0x5EED1234\n",
           lines_sent, refused_kept, accepted_changes);
    return 0;
}
