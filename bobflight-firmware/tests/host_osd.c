/* SPDX-License-Identifier: Apache-2.0 */
#include "drivers/osd.h"

#include <assert.h>
#include <string.h>

typedef struct {
    unsigned packets, bytes, fail_after;
    uint8_t first[OSD_MAX_PACKET], last[OSD_MAX_PACKET];
    size_t first_len, last_len;
} wire_t;
typedef struct { unsigned count, fail_after; uint8_t reg[3000], value[3000]; } regs_t;
static bool packet_write(void *ctx, const uint8_t *p, size_t n)
{
    wire_t *w = ctx;
    if (w->fail_after && w->packets + 1u >= w->fail_after) return false;
    assert(n <= sizeof(w->last));
    if (!w->packets) { memcpy(w->first, p, n); w->first_len = n; }
    memcpy(w->last, p, n); w->last_len = n;
    w->packets++; w->bytes += (unsigned)n; return true;
}
static unsigned max_dma_address(const regs_t *r)
{
    unsigned max = 0; uint8_t high = 0;
    for (unsigned i = 0; i < r->count; i++) {
        if (r->reg[i] == 0x05u) high = r->value[i];
        else if (r->reg[i] == 0x06u) {
            unsigned address = ((unsigned)high << 8) | r->value[i];
            if (address > max) max = address;
        }
    }
    return max;
}
static bool reg_write(void *ctx, uint8_t reg, uint8_t value)
{
    regs_t *r = ctx;
    if (r->fail_after && r->count + 1u >= r->fail_after) return false;
    assert(r->count < 3000u); r->reg[r->count] = reg; r->value[r->count++] = value; return true;
}
static bool has(const char *cells, const char *needle)
{
    char row[OSD_COLUMNS + 1u];
    for (unsigned r = 0; r < OSD_ROWS; r++) {
        memcpy(row, cells + r * OSD_COLUMNS, OSD_COLUMNS); row[OSD_COLUMNS] = 0;
        if (strstr(row, needle)) return true;
    }
    return false;
}
int main(void)
{
    osd_screen_t screen; osd_telemetry_t t = {0}; osd_digital_t digital; osd_analog_t analog;
    wire_t wire = {0}; regs_t regs = {0}; uint8_t packet[OSD_MAX_PACKET]; size_t length = 0;
    osd_init(&screen);
    assert(!osd_set_placement(&screen, OSD_ITEM_BATTERY, OSD_ROWS, 0, true));
    assert(osd_set_placement(&screen, OSD_ITEM_BATTERY, 1, 0, true));
    t.now_ms = 123456; t.armed_since_ms = 1000; t.armed = true; t.mode = "ACRO";
    t.battery_valid = true; t.battery_v = 14.82f; t.current_valid = true; t.current_a = 7.25f;
    t.consumption_valid = true; t.consumed_mah = 123.0f; t.link_valid = true; t.link_quality = 88; t.rssi_dbm = -61;
    t.gps_valid = true; t.gps_satellites = 12; t.ground_speed_valid = true; t.ground_speed_kmh = 42.5f;
    t.altitude_valid = true; t.altitude_m = 102.3f; t.vario_valid = true; t.vario_mps = -1.2f;
    t.heading_valid = true; t.heading_deg = 359.6f; t.home_valid = true; t.home_distance_m = 1234;
    t.home_bearing_deg = 359; t.throttle = .57f; t.attitude_valid = true; t.roll_deg = 30; t.pitch_deg = -10;
    t.link_quality = 100; t.rssi_dbm = -128;
    t.gyro_ready = true;
    osd_render(&screen, &t);
    assert(has(screen.cells, "ARMED") && has(screen.cells, "ACRO") && has(screen.cells, "TIME 02:02"));
    assert(has(screen.cells, "BAT 14.82V") && has(screen.cells, "LQ 100% -128dBm"));
    assert(has(screen.cells, "GPS 12s") && has(screen.cells, "HDG 000") && has(screen.cells, "HOME 1234m 359"));
    assert(strncmp(screen.cells + 2u * OSD_COLUMNS + 20u, "GPS 12s", 7u) == 0);
    assert(strncmp(screen.cells + 11u * OSD_COLUMNS, "HOME 1234m 359", 14u) == 0);
    assert(has(screen.cells, "LQ 100% -128dBm"));
    assert(has(screen.cells, "THR 57%") && screen.warning_mask == 0u);
    t.failsafe = true; t.battery_v = 10.2f; t.battery_low = true; t.link_quality = 10; t.gps_satellites = 4;
    osd_render(&screen, &t);
    assert((screen.warning_mask & 0x17u) == 0x17u && has(screen.cells, "FAILSAFE"));
    assert(osd_msp_encode(182u, (const uint8_t *)"abc", 3u, packet, sizeof(packet), &length));
    assert(length == 9u && packet[0] == '$' && packet[1] == 'M' && packet[2] == '<' && packet[4] == 182u);
    { uint8_t x = 0; for (size_t i = 3; i < length; i++) x ^= packet[i]; assert(x == 0u); }
    assert(!osd_msp_encode(182u, (const uint8_t *)"abc", 3u, packet, 8u, &length));
    osd_digital_init(&digital);
    assert(osd_digital_flush(&digital, &screen, packet_write, &wire));
    assert(wire.packets > OSD_ROWS && wire.last[4] == 182u);
    assert(wire.first_len == OSD_COLUMNS + 10u && wire.first[3] == OSD_COLUMNS + 4u && wire.first[4] == 182u);
    assert(wire.first[5] == 3u && wire.first[6] == 0u && wire.first[7] == 0u && wire.first[8] == 0u);
    assert(wire.first[9] == 'A');
    { unsigned prior = wire.packets; assert(osd_digital_flush(&digital, &screen, packet_write, &wire)); assert(wire.packets == prior); }
    t.mode = "ANGLE"; osd_render(&screen, &t);
    assert(osd_digital_flush(&digital, &screen, packet_write, &wire));
    assert(wire.packets > OSD_ROWS);
    { wire_t retry = {0}; osd_digital_t retry_state; osd_digital_init(&retry_state); retry.fail_after = 2u;
      assert(!osd_digital_flush(&retry_state, &screen, packet_write, &retry)); assert(retry.packets == 1u);
      retry.fail_after = 0u; assert(osd_digital_flush(&retry_state, &screen, packet_write, &retry));
      assert(retry.packets > OSD_ROWS); }
    osd_analog_init(&analog);
    assert(!analog.configured && !analog.initialized && analog.visible_rows == 0u);
    assert(!osd_analog_flush(&analog, &screen, reg_write, &regs));
    regs.fail_after = 2u;
    assert(!osd_analog_configure(&analog, reg_write, &regs, true));
    assert(!analog.configured && !analog.initialized && regs.count == 1u);
    regs.fail_after = 0u; regs.count = 0u;
    assert(osd_analog_configure(&analog, reg_write, &regs, true));
    assert(regs.count == 2u && regs.reg[0] == 0u && regs.value[0] == 0x48u);
    regs.count = 0u; regs.fail_after = 10u;
    assert(!osd_analog_flush(&analog, &screen, reg_write, &regs));
    assert(!analog.initialized && regs.count == 9u);
    regs.count = 0u; regs.fail_after = 0u;
    assert(osd_analog_flush(&analog, &screen, reg_write, &regs));
    assert(regs.count > OSD_CELLS && analog.visible_rows == OSD_ROWS);
    assert(max_dma_address(&regs) == 15u * OSD_COLUMNS);
    { unsigned prior = regs.count; assert(osd_analog_flush(&analog, &screen, reg_write, &regs)); assert(regs.count == prior); }
    regs.count = 0u;
    assert(osd_analog_configure(&analog, reg_write, &regs, false));
    assert(analog.visible_rows == 13u);
    regs.count = 0u;
    assert(osd_analog_flush(&analog, &screen, reg_write, &regs));
    assert(max_dma_address(&regs) == 12u * OSD_COLUMNS);
    t.home_bearing_deg = 1.0e30f; osd_render(&screen, &t);
    assert(has(screen.cells, "HOME "));
    t.home_bearing_deg = 359.9f; osd_render(&screen, &t);
    assert(has(screen.cells, "HOME 1234m 000"));
    assert(!osd_set_placement(&screen, (osd_item_t)-1, 0u, 0u, true));
    return 0;
}
