/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* F5 bench safety: reboot is refused while armed.
 * Links the real firmware (app_init, cli.c, arming) on the host HAL. USB CDC
 * read/write and the bootloader reset are wrapped so the test feeds CLI lines,
 * captures replies and counts bootloader resets. The armed state is reached
 * through the arming module's own gate (healthy gyro, fresh RX, low throttle).
 * One case per fresh process: disarmed | armed. */
#include "app/init.h"
#include "drivers/cli.h"
#include "drivers/gyro.h"
#include "drivers/rx_internal.h"
#include "flight/arming.h"
#include "flight/failsafe.h"
#include "hal/hal.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <stddef.h>

#define REQUIRE(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); exit(1); } } while (0)

static char in_buf[512];
static size_t in_len, in_pos;
static char out_buf[8192];
static size_t out_len;
static int bl_requests;

size_t __wrap_hal_usb_cdc_read(uint8_t *buf, size_t maxlen)
{
    size_t n = 0;
    while (n < maxlen && in_pos < in_len) buf[n++] = (uint8_t)in_buf[in_pos++];
    return n;
}

size_t __wrap_hal_usb_cdc_write(const uint8_t *buf, size_t len)
{
    for (size_t i = 0; i < len && out_len + 1 < sizeof(out_buf); i++) out_buf[out_len++] = (char)buf[i];
    out_buf[out_len] = '\0';
    return len;
}

bool __real_hal_bootloader_request(void);
bool __wrap_hal_bootloader_request(void)
{
    bl_requests++;
    return __real_hal_bootloader_request();
}

/* Run one CLI line and return the captured reply. */
static const char *cmd(const char *line)
{
    snprintf(in_buf, sizeof(in_buf), "%s\n", line);
    in_len = strlen(in_buf);
    in_pos = 0;
    out_len = 0;
    out_buf[0] = '\0';
    cli_poll();
    return out_buf;
}

static void arm_for_test(void)
{
    const float still[3] = {0.f, 0.f, 0.f};
    gyro_host_inject_dps(still, true);
    arming_set_gyro_healthy(true);
    float ch[16] = {0};
    rx_stub_set_channels(ch, 16, true);
    failsafe_note_rx_frame(hal_millis());
    REQUIRE(arming_try_arm());
    REQUIRE(arming_state() == ARM_ARMED);
}

int main(int argc, char **argv)
{
    const char *which = argc > 1 ? argv[1] : "disarmed";
    REQUIRE(app_init());
    REQUIRE(arming_state() != ARM_ARMED);
    REQUIRE(!cli_reboot_requested());

    if (!strcmp(which, "disarmed")) {
        const char *r = cmd("reboot");
        REQUIRE(!strcmp(r, "reboot...\r\n"));
        REQUIRE(cli_reboot_requested());
        printf("PASS disarmed: reboot -> reboot... and cli_reboot_requested()\n");
        return 0;
    }

    REQUIRE(!strcmp(which, "armed"));
    arm_for_test();

    const char *r = cmd("reboot");
    REQUIRE(!strcmp(r, "reboot refused: armed\r\n"));
    REQUIRE(!cli_reboot_requested());
    printf("PASS armed: reboot -> reboot refused: armed, cli_reboot_requested() == false\n");

    r = cmd("bl");
    REQUIRE(!strncmp(r, "bl refused:", 11));
    REQUIRE(strstr(r, "disarm") != NULL);
    REQUIRE(bl_requests == 0);
    printf("PASS armed: bl -> %s", r);

    r = cmd("bl discard");
    REQUIRE(!strncmp(r, "bl refused:", 11));
    REQUIRE(bl_requests == 0);
    printf("PASS armed: bl discard -> %s", r);

    /* Refusals never fence the CLI: a later command still gets a reply. */
    r = cmd("version");
    REQUIRE(r[0] != '\0' && strstr(r, "unknown") == NULL);
    REQUIRE(!cli_reboot_requested() && bl_requests == 0);

    /* Once disarmed, reboot works again. */
    arming_disarm();
    r = cmd("reboot");
    REQUIRE(!strcmp(r, "reboot...\r\n"));
    REQUIRE(cli_reboot_requested());
    printf("PASS armed then disarmed: reboot -> reboot...\n");
    return 0;
}
