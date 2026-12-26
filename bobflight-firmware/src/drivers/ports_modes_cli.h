/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0.
 * Private implementation included by cli.c after cli_write_str.
 * Provides bounded ports and modes CLI commands and safe receiver UART configuration.
 */
#ifndef BOBFLIGHT_PORTS_MODES_CLI_H
#define BOBFLIGHT_PORTS_MODES_CLI_H

#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include <stdbool.h>
#include <ctype.h>
#include <math.h>

#include "board/board.h"
#include "drivers/rx.h"
#include "drivers/crsf.h"
#include "drivers/bench_parse.h"
#include "flight/arming.h"
#include "flight/failsafe.h"
#include "flight/mode_range.h"
#include "flight/attitude.h"
#include "sched/tasks.h"

#include "board/pins_generated.h"
typedef struct { uint8_t uart; hal_pin_t tx, rx; } ports_uart_row_t;
#if BOARD_GENERATED_UART_COUNT > 0
static const ports_uart_row_t ports_uart_rows[BOARD_GENERATED_UART_COUNT] = { BOARD_GENERATED_UART_TABLE };
#else
static const ports_uart_row_t ports_uart_rows[1] = { { 0u, HAL_PIN_INVALID, HAL_PIN_INVALID } };
#endif

#if BOARD_GENERATED_UART_COUNT > 0
/* Pin label for a generated UART pin; "-" when the board definition says absent. */
static void ports_pin_label(hal_pin_t pin, char out[6])
{
    if (!hal_pin_valid(pin)) {
        out[0] = '-'; out[1] = '\0';
        return;
    }
    snprintf(out, 6, "P%c%u", (char)('A' + HAL_PIN_PORT(pin)), HAL_PIN_NUM(pin));
}
#endif

static void cmd_ports(void)
{
    const board_t *b = board_get();
    char buf[512];
    bool is_armed = (arming_state() == ARM_ARMED);
    bool is_bench = bench_motor_active();
    const char *board_id = (b && b->board_id[0]) ? b->board_id : "?";
    unsigned rx_uart = b ? b->rx_uart : 0;

    int n = snprintf(buf, sizeof(buf),
        "ports_api: 1\r\n"
        "board: %s\r\n"
        "receiver_uart: %u\r\n"
        "reboot_required: no\r\n"
        "persistence: %s\r\n"
        "armed: %u\r\n"
        "bench_active: %u\r\n"
        "port: 0,USB_VCP,-,-,cli,0\r\n",
        board_id, rx_uart, strcmp(persist_backend(), "flash") == 0 ? "flash" : "session", is_armed ? 1 : 0, is_bench ? 1 : 0);
    if (n < 0 || (size_t)n >= sizeof(buf)) {
        cli_write_str("ports response failed: overflow\r\n");
        return;
    }
    cli_write_str(buf);

#if BOARD_GENERATED_UART_COUNT > 0
    if (b && !b->is_dummy) {
        /* Runtime-selectable serial RX ports: the generated `uarts:` table. */
        for (unsigned i = 0; i < BOARD_GENERATED_UART_COUNT; i++) {
            unsigned u = 0; hal_pin_t tx = HAL_PIN_INVALID, rx = HAL_PIN_INVALID;
            char tx_label[6], rx_label[6];
            u = ports_uart_rows[i].uart; tx = ports_uart_rows[i].tx; rx = ports_uart_rows[i].rx;
            ports_pin_label(tx, tx_label); ports_pin_label(rx, rx_label);
            n = snprintf(buf, sizeof(buf), "port: %u,UART%u,%s,%s,%s,1\r\n",
                u, u, tx_label, rx_label, u == rx_uart ? "crsf" : "none");
            if (n > 0 && (size_t)n < sizeof(buf)) cli_write_str(buf);
        }
    } else
#endif
    if (b && !b->is_dummy && rx_uart > 0) {
        /* Other boards expose only actual IR RX nonselectable */
        n = snprintf(buf, sizeof(buf),
            "port: %u,UART%u,-,-,crsf,0\r\n",
            rx_uart, rx_uart);
        if (n > 0 && (size_t)n < sizeof(buf)) {
            cli_write_str(buf);
        }
    }
    /* dummy board: no invented RX lines */

    cli_write_str("ports_end: 1\r\n");
}

static void cmd_modes(void)
{
    char buf[640];
    unsigned flight_enabled = 0;
#if defined(BOBFLIGHT_FLIGHT_ENABLE) && BOBFLIGHT_FLIGHT_ENABLE
    flight_enabled=1;
#endif
    int n=snprintf(buf,sizeof(buf),
        "modes_api: 2\r\npersistence: %s\r\nsemantics: bench-control\r\n"
        "flight_enabled: %u\r\narmed: %u\r\nbench_active: %u\r\ncalibration_active: %u\r\nrx_fresh: %u\r\n"
        "arm_semantics: configured\r\ncontrol_source: %s\r\nrequested_mode: %s\r\neffective_mode: %s\r\nmode_conflict: %u\r\n"
        "level_fallback: %u\r\nlevel_fallback_reason: %s\r\nlevel_fallback_count: %lu\r\nattitude_state: %s\r\n",
        strcmp(persist_backend(), "flash")==0?"flash":"session",flight_enabled,arming_state()==ARM_ARMED,bench_motor_active(),gyro_manual_calibration_active(),rx_frame_fresh(),
        control_source_name(),control_requested_name(),control_effective_name(),control_mode_conflict(),
        control_level_fallback()!=LEVEL_FALLBACK_NONE,control_level_fallback_name(),
        (unsigned long)control_level_fallback_count(),attitude_state_name());
    if(n<0 || (size_t)n>=sizeof(buf)){cli_write_str("modes response failed: overflow\r\n");return;}
    cli_write_str(buf);
    for(unsigned i=0;i<MODE_COUNT;i++){
        const mode_config_t *cfg=mode_range_get((mode_id_t)i);
        n=snprintf(buf,sizeof(buf),"mode: %s,%u,%u,%u,%u,%u\r\n",mode_range_name((mode_id_t)i),cfg->enabled,
            (unsigned)cfg->aux_channel,(unsigned)cfg->min_us,(unsigned)cfg->max_us,mode_range_is_active((mode_id_t)i));
        if(n<0 || (size_t)n>=sizeof(buf)){cli_write_str("modes response failed: overflow\r\n");return;}
        cli_write_str(buf);
    }
    cli_write_str("modes_end: 1\r\n");
}

static bool parse_digits_only_u32(const char *token, uint32_t *out_val)
{
    if (!token || !*token) {
        return false;
    }
    uint64_t val = 0;
    for (size_t i = 0; token[i] != '\0'; i++) {
        if (!isdigit((unsigned char)token[i])) {
            return false;
        }
        val = val * 10u + (uint64_t)(token[i] - '0');
        if (val > 100000u) {
            return false;
        }
    }
    *out_val = (uint32_t)val;
    return true;
}

static void cmd_mode_range_handle(const char *line)
{
    char line_copy[128];
    strncpy(line_copy, line, sizeof(line_copy) - 1);
    line_copy[sizeof(line_copy) - 1] = '\0';

    char *tokens[8];
    int num_tokens = 0;
    char *p = line_copy;

    while (*p != '\0') {
        while (*p == ' ' || *p == '\t') {
            p++;
        }
        if (*p == '\0') {
            break;
        }
        if (num_tokens >= 7) {
            num_tokens = 8;
            break;
        }
        tokens[num_tokens++] = p;
        while (*p != '\0' && *p != ' ' && *p != '\t') {
            p++;
        }
        if (*p != '\0') {
            *p = '\0';
            p++;
        }
    }

    if (num_tokens != 6) {
        cli_write_str("mode_range refused: invalid parameters\r\n");
        return;
    }

    mode_id_t mode;
    if (strcmp(tokens[1], "ARM") == 0) {
        mode = MODE_ARM;
    } else if (strcmp(tokens[1], "ANGLE") == 0) {
        mode = MODE_ANGLE;
    } else if (strcmp(tokens[1], "ACRO") == 0) {
        mode = MODE_ACRO;
    } else if (strcmp(tokens[1], "HORIZON") == 0) {
        mode = MODE_HORIZON;
    } else if (strcmp(tokens[1], "BEEPER") == 0) {
        mode = MODE_BEEPER;
    } else if (strcmp(tokens[1], "PREARM") == 0) {
        mode = MODE_PREARM;
    } else if (strcmp(tokens[1], "AIRMODE") == 0) {
        mode = MODE_AIRMODE;
    } else if (strcmp(tokens[1], "FAILSAFE") == 0) {
        mode = MODE_FAILSAFE;
    } else {
        cli_write_str("mode_range refused: invalid mode\r\n");
        return;
    }

    uint32_t enabled_u32, aux_u32, min_u32, max_u32;
    if (!parse_digits_only_u32(tokens[2], &enabled_u32) || (enabled_u32 != 0 && enabled_u32 != 1)) {
        cli_write_str("mode_range refused: enabled must be 0 or 1\r\n");
        return;
    }

    if (!parse_digits_only_u32(tokens[3], &aux_u32) || aux_u32 < 1 || aux_u32 > 12) {
        cli_write_str("mode_range refused: aux must be 1..12\r\n");
        return;
    }

    if (!parse_digits_only_u32(tokens[4], &min_u32) || min_u32 < 900 || min_u32 > 2100) {
        cli_write_str("mode_range refused: min must be 900..2100\r\n");
        return;
    }

    if (!parse_digits_only_u32(tokens[5], &max_u32) || max_u32 < 900 || max_u32 > 2100) {
        cli_write_str("mode_range refused: max must be 900..2100\r\n");
        return;
    }

    if (min_u32 >= max_u32) {
        cli_write_str("mode_range refused: min must be less than max\r\n");
        return;
    }

    if (arming_state() == ARM_ARMED || bench_motor_active()) {
        cli_write_str("mode_range refused: disarmed and motors stopped required\r\n");
        return;
    }

    if (!mode_range_set(mode, enabled_u32 == 1, (uint8_t)aux_u32, (uint16_t)min_u32, (uint16_t)max_u32)) {
        cli_write_str("mode_range refused: set failed\r\n");
        return;
    }

    cmd_modes();
}

static void cmd_receiver_uart_handle(const char *line)
{
    char line_copy[128];
    strncpy(line_copy, line, sizeof(line_copy) - 1);
    line_copy[sizeof(line_copy) - 1] = '\0';

    char *tokens[4];
    int num_tokens = 0;
    char *p = line_copy;

    while (*p != '\0') {
        while (*p == ' ' || *p == '\t') {
            p++;
        }
        if (*p == '\0') {
            break;
        }
        if (num_tokens >= 3) {
            num_tokens = 4;
            break;
        }
        tokens[num_tokens++] = p;
        while (*p != '\0' && *p != ' ' && *p != '\t') {
            p++;
        }
        if (*p != '\0') {
            *p = '\0';
            p++;
        }
    }

    if (num_tokens != 2) {
        cli_write_str("receiver UART refused\r\n");
        return;
    }

    uint32_t uart_u32;
    if (!parse_digits_only_u32(tokens[1], &uart_u32)) {
        cli_write_str("receiver UART refused\r\n");
        return;
    }

    /* Boards whose definition has no runtime-selectable RX UART table (e.g.
     * tmotor_f7_v2, fixed receiver UART) still export their current
     * `receiver_uart N` in dump all. Replaying that same UART is a no-op and is
     * accepted so a full dump restores; any other UART stays refused. */
    const board_t *rx_board = board_get();
    const bool fixed_same = rx_board && rx_board->rx_uart > 0 && (unsigned)rx_board->rx_uart == (unsigned)uart_u32;
    const bool allowed = arming_state() != ARM_ARMED && !bench_motor_active();
    const bool selected = allowed && board_select_rx_uart((unsigned)uart_u32);
    if (allowed && (selected || fixed_same)) {
        if (selected) {
            failsafe_reset_rx_link();
            rx_init();
        }
        cli_write_str("receiver UART applied (explicit save required)\r\n");
    } else {
        cli_write_str("receiver UART refused\r\n");
    }
}

static bool cmd_ports_modes_command(const char *line)
{
    if (!line) {
        return false;
    }

    if (strcmp(line, "ports") == 0) {
        cmd_ports();
        return true;
    }

    if (strcmp(line, "modes") == 0) {
        cmd_modes();
        return true;
    }

    if (strncmp(line, "mode_range", 10) == 0 && (line[10] == '\0' || line[10] == ' ' || line[10] == '\t')) {
        cmd_mode_range_handle(line);
        return true;
    }

    if (strncmp(line, "receiver_uart", 13) == 0 && (line[13] == '\0' || line[13] == ' ' || line[13] == '\t')) {
        cmd_receiver_uart_handle(line);
        return true;
    }

    return false;
}

#endif /* BOBFLIGHT_PORTS_MODES_CLI_H */
