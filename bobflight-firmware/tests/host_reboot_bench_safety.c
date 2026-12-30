/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/* F5 bench safety: reboot is refused while armed.
 * Links the real firmware (app_init, cli.c, arming) on the host HAL. USB CDC
 * read/write and the bootloader reset are wrapped so the test feeds CLI lines,
 * captures replies and counts bootloader resets. The armed state is reached
 * through the arming module's own gate (healthy gyro, fresh RX, low throttle).
 * One case per fresh process: disarmed | armed. */
#include "app/init.h"
#include "drivers/cli.h"
#include "drivers/persist.h"
#include "flight/config.h"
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

/* Faults affect only reads from the process-local host HAL. */
static bool unsupported, read_error, invalid, empty;
bool __real_hal_flash_supported(void);
bool __wrap_hal_flash_supported(void) { return !unsupported && __real_hal_flash_supported(); }
bool __real_hal_flash_read(uint32_t offset, void *dst, size_t len);
bool __wrap_hal_flash_read(uint32_t offset, void *dst, size_t len)
{
    if (read_error || !__real_hal_flash_read(offset, dst, len)) return false;
    if (invalid || empty) memset(dst, empty ? 0xff : 0, len);
    return true;
}

static void expect_refusal(const char *label)
{
    uint32_t generation = persist_generation();
    const char *r = cmd("reboot");
    bool requested = cli_reboot_requested();
    printf("%s state=%s dirty=%u error=%s requested=%u reply=%s", label,
           persist_state(), persist_dirty(), persist_last_error(), requested, r);
    REQUIRE(!strcmp(r, "reboot refused: settings not verified clean\r\n"));
    REQUIRE(!requested && !bl_requests && persist_generation() == generation);
    REQUIRE(strstr(cmd("version"), "unknown") == NULL && out_len);
}

static void test_storage(void)
{
    REQUIRE(persist_dirty());
    expect_refusal("fresh defaults");
    REQUIRE(persist_save()); /* explicit host RAM fixture setup */
    REQUIRE(!persist_dirty());
    unsupported = true;
    expect_refusal("unavailable backend");
    unsupported = false;
    read_error = true;
    REQUIRE(!persist_load() && persist_load_failed() && !persist_dirty());
    expect_refusal("failed load with prior clean RAM");
    read_error = false;
    invalid = true;
    REQUIRE(!persist_load() && persist_load_failed());
    expect_refusal("invalid record");
    invalid = false;
    empty = true;
    REQUIRE(!persist_load() && !persist_load_failed() && !persist_dirty());
    expect_refusal("empty reload after prior save");
    empty = false;
    REQUIRE(persist_load());
    /* Leave a partial line behind the request at the 32-byte read boundary. */
    REQUIRE(!strcmp(cmd("reboot\n1234567890123456789012345reboot"), "reboot...\r\n"));
    unsupported = true;
    REQUIRE(!cli_reboot_requested());
    unsupported = false;
    cli_poll();
    REQUIRE(strstr(out_buf, "invalid CLI line refused") && !cli_reboot_requested());
    REQUIRE(config_set_key("align_board_roll", 10));
    expect_refusal("unsaved edit");
    REQUIRE(persist_dirty() && persist_save());
    REQUIRE(!strcmp(cmd("reboot"), "reboot...\r\n"));
    REQUIRE(!*cmd("version") && in_pos == 0);
    REQUIRE(config_set_key("align_board_roll", 20));
    REQUIRE(!cli_reboot_requested() && persist_dirty());
    REQUIRE(strstr(out_buf, "reboot cancelled:"));
    REQUIRE(persist_save());
    REQUIRE(!strcmp(cmd("reboot"), "reboot...\r\n"));
    uint32_t generation = persist_generation();
    REQUIRE(config_set_key("align_board_roll", 30) && persist_save());
    REQUIRE(persist_generation() != generation && !persist_dirty());
    REQUIRE(!cli_reboot_requested() && !bl_requests);
    puts("PASS pending restart cancelled on dirty RAM or changed clean generation");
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
        test_storage();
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

    /* Disarming alone cannot turn fresh defaults into a verified record. */
    arming_disarm();
    expect_refusal("disarmed defaults");
    REQUIRE(persist_save());
    r = cmd("reboot");
    REQUIRE(!strcmp(r, "reboot...\r\n"));
    REQUIRE(cli_reboot_requested());
    printf("PASS armed then disarmed: reboot -> reboot...\n");
    return 0;
}
