/* Copyright 2026 Robert Leclercq; SPDX-License-Identifier: Apache-2.0 */
#include "drivers/osd.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

#define MSP_DISPLAYPORT 182u
#define DP_WRITE_STRING 3u
#define DP_DRAW 4u
#define MAX7456_VM0 0x00u
#define MAX7456_DMM 0x04u
#define MAX7456_DMAH 0x05u
#define MAX7456_DMAL 0x06u
#define MAX7456_DMDI 0x07u
#define MAX7456_DMM_AUTOINC 0x01u
#define MAX7456_DMDI_END 0xffu

static const osd_placement_t default_layout[OSD_ITEM_COUNT] = {
    [OSD_ITEM_ARM]          = {0, 0, true},
    [OSD_ITEM_MODE]         = {0, 13, true},
    [OSD_ITEM_FLIGHT_TIME]  = {0, 20, true},
    [OSD_ITEM_BATTERY]      = {1, 0, true},
    [OSD_ITEM_CURRENT]      = {1, 10, true},
    [OSD_ITEM_CONSUMPTION]  = {1, 19, true},
    [OSD_ITEM_LINK]         = {2, 0, true},
    [OSD_ITEM_GPS]          = {2, 20, true},
    [OSD_ITEM_GROUND_SPEED] = {3, 0, true},
    [OSD_ITEM_ALTITUDE]     = {3, 20, true},
    [OSD_ITEM_VARIO]        = {4, 20, true},
    [OSD_ITEM_HEADING]      = {10, 12, true},
    [OSD_ITEM_HOME]         = {11, 0, true},
    [OSD_ITEM_THROTTLE]     = {14, 0, true},
    [OSD_ITEM_HORIZON]      = {5, 12, true},
    [OSD_ITEM_WARNINGS]     = {13, 0, true}
};

static void put_text(char *cells, uint8_t row, uint8_t col, const char *text)
{
    size_t i;
    if (row >= OSD_ROWS || col >= OSD_COLUMNS || text == NULL) return;
    for (i = 0; text[i] && (size_t)col + i < OSD_COLUMNS; i++) {
        unsigned char c = (unsigned char)text[i];
        cells[(size_t)row * OSD_COLUMNS + col + i] = (c >= 32u && c <= 126u) ? (char)c : '?';
    }
}

static void put_item(osd_screen_t *s, osd_item_t item, const char *text)
{
    const osd_placement_t *p = &s->layout[item];
    if (p->enabled) put_text(s->cells, p->row, p->column, text);
}

static void format_float(char *out, size_t cap, const char *label, float value,
                         unsigned decimals, const char *unit)
{
    (void)snprintf(out, cap, "%s%.*f%s", label, (int)decimals, (double)value, unit);
}

void osd_init(osd_screen_t *screen)
{
    if (!screen) return;
    memset(screen, 0, sizeof(*screen));
    memcpy(screen->layout, default_layout, sizeof(default_layout));
}

bool osd_set_placement(osd_screen_t *screen, osd_item_t item, uint8_t row,
                       uint8_t column, bool enabled)
{
    if (!screen || (unsigned)item >= OSD_ITEM_COUNT || row >= OSD_ROWS || column >= OSD_COLUMNS)
        return false;
    screen->layout[item] = (osd_placement_t){row, column, enabled};
    return true;
}

void osd_render(osd_screen_t *screen, const osd_telemetry_t *t)
{
    char b[64];
    uint16_t warnings = 0;
    unsigned seconds;
    if (!screen || !t) return;
    memset(screen->cells, ' ', sizeof(screen->cells));
    if (t->armed) put_item(screen, OSD_ITEM_ARM, "ARMED");
    else put_item(screen, OSD_ITEM_ARM, "DISARM");
    put_item(screen, OSD_ITEM_MODE, t->mode ? t->mode : "MODE ?");
    if (t->armed) {
        seconds = (uint32_t)(t->now_ms - t->armed_since_ms) / 1000u;
        (void)snprintf(b, sizeof(b), "TIME %02u:%02u", (seconds / 60u) % 100u, seconds % 60u);
        put_item(screen, OSD_ITEM_FLIGHT_TIME, b);
    } else put_item(screen, OSD_ITEM_FLIGHT_TIME, "TIME --:--");
    if (t->battery_valid && isfinite(t->battery_v)) {
        format_float(b, sizeof(b), "BAT ", t->battery_v, 2, "V"); put_item(screen, OSD_ITEM_BATTERY, b);
        if (t->battery_low) warnings |= 1u << 0;
    }
    if (t->current_valid && isfinite(t->current_a)) {
        format_float(b, sizeof(b), "CUR ", t->current_a, 1, "A"); put_item(screen, OSD_ITEM_CURRENT, b);
    }
    if (t->consumption_valid && isfinite(t->consumed_mah)) {
        format_float(b, sizeof(b), "USED ", t->consumed_mah, 0, "mAh"); put_item(screen, OSD_ITEM_CONSUMPTION, b);
    }
    if (t->link_valid) {
        (void)snprintf(b, sizeof(b), "LQ %u%% %ddBm", t->link_quality, (int)t->rssi_dbm);
        put_item(screen, OSD_ITEM_LINK, b);
        if (t->link_quality < 30u) warnings |= 1u << 1;
    }
    if (t->gps_valid) {
        (void)snprintf(b, sizeof(b), "GPS %us", t->gps_satellites); put_item(screen, OSD_ITEM_GPS, b);
        if (t->gps_satellites < 6u) warnings |= 1u << 2;
    }
    if (t->ground_speed_valid && isfinite(t->ground_speed_kmh)) {
        format_float(b, sizeof(b), "SPD ", t->ground_speed_kmh, 1, "kmh"); put_item(screen, OSD_ITEM_GROUND_SPEED, b);
    }
    if (t->altitude_valid && isfinite(t->altitude_m)) {
        format_float(b, sizeof(b), "ALT ", t->altitude_m, 1, "m"); put_item(screen, OSD_ITEM_ALTITUDE, b);
    }
    if (t->vario_valid && isfinite(t->vario_mps)) {
        format_float(b, sizeof(b), "V/S ", t->vario_mps, 1, "m/s"); put_item(screen, OSD_ITEM_VARIO, b);
    }
    if (t->heading_valid && isfinite(t->heading_deg)) {
        float h = fmodf(t->heading_deg, 360.0f); if (h < 0.0f) h += 360.0f;
        (void)snprintf(b, sizeof(b), "HDG %03u", (unsigned)(h + 0.5f) % 360u); put_item(screen, OSD_ITEM_HEADING, b);
    }
    if (t->home_valid && isfinite(t->home_distance_m) && isfinite(t->home_bearing_deg)) {
        float bearing = fmodf(t->home_bearing_deg, 360.0f);
        if (bearing < 0.0f) bearing += 360.0f;
        (void)snprintf(b, sizeof(b), "HOME %.0fm %03u", (double)t->home_distance_m,
                       (unsigned)(bearing + 0.5f) % 360u);
        put_item(screen, OSD_ITEM_HOME, b);
    }
    if (isfinite(t->throttle)) {
        float thr = t->throttle < 0.0f ? 0.0f : (t->throttle > 1.0f ? 1.0f : t->throttle);
        (void)snprintf(b, sizeof(b), "THR %u%%", (unsigned)(thr * 100.0f + 0.5f));
        put_item(screen, OSD_ITEM_THROTTLE, b);
    }
    if (t->attitude_valid && isfinite(t->roll_deg) && isfinite(t->pitch_deg)) {
        float bounded_roll = fmaxf(-75.0f, fminf(75.0f, t->roll_deg));
        float bounded_pitch = fmaxf(-10.0f, fminf(10.0f, t->pitch_deg));
        int roll = (int)(bounded_roll / 15.0f + (bounded_roll >= 0.0f ? 0.5f : -0.5f));
        int pitch = (int)(bounded_pitch / 5.0f + (bounded_pitch >= 0.0f ? 0.5f : -0.5f));
        if (roll < -5) roll = -5;
        if (roll > 5) roll = 5;
        if (pitch < -2) pitch = -2;
        if (pitch > 2) pitch = 2;
        for (int y = -2; y <= 2; y++) for (int x = -5; x <= 5; x++) {
            const char glyph = (y == pitch && x == roll) ? '+' : ((y == 0 && x == 0) ? '|' : '.');
            const int row = (int)screen->layout[OSD_ITEM_HORIZON].row + y + 2;
            const int col = (int)screen->layout[OSD_ITEM_HORIZON].column + x + 5;
            if (screen->layout[OSD_ITEM_HORIZON].enabled && row >= 0 && row < (int)OSD_ROWS && col >= 0 && col < (int)OSD_COLUMNS)
                screen->cells[(size_t)row * OSD_COLUMNS + (unsigned)col] = glyph;
        }
    }
    if (!t->gyro_ready) warnings |= 1u << 3;
    if (t->failsafe) warnings |= 1u << 4;
    screen->warning_mask = warnings;
    if (warnings) {
        static const char *const labels[] = {"LOW BAT", "LINK LOW", "GPS LOW", "GYRO?", "FAILSAFE"};
        static const uint8_t priority[] = {4u, 0u, 1u, 3u, 2u};
        size_t at = 0;
        for (unsigned i = 0; i < sizeof(priority) / sizeof(priority[0]); i++) if (warnings & (1u << priority[i])) {
            int n = snprintf(b + at, sizeof(b) - at, "%s%s", at ? "  " : "", labels[priority[i]]);
            if (n < 0 || (size_t)n >= sizeof(b) - at) break;
            at += (size_t)n;
        }
        put_item(screen, OSD_ITEM_WARNINGS, b);
    }
}

bool osd_msp_encode(uint8_t command, const uint8_t *payload, uint8_t payload_length,
                    uint8_t *packet, size_t capacity, size_t *packet_length)
{
    size_t need = (size_t)payload_length + 6u;
    uint8_t checksum;
    if (!packet || !packet_length || (payload_length && !payload) || capacity < need) return false;
    packet[0] = '$'; packet[1] = 'M'; packet[2] = '<'; packet[3] = payload_length; packet[4] = command;
    checksum = (uint8_t)(payload_length ^ command);
    for (unsigned i = 0; i < payload_length; i++) { packet[5u + i] = payload[i]; checksum ^= payload[i]; }
    packet[5u + payload_length] = checksum; *packet_length = need;
    return true;
}

void osd_digital_init(osd_digital_t *digital)
{
    if (!digital) return;
    memset(digital->previous, 0, sizeof(digital->previous)); digital->initialized = false;
}

bool osd_digital_flush(osd_digital_t *digital, const osd_screen_t *screen,
                       osd_write_fn write, void *context)
{
    uint8_t payload[OSD_COLUMNS + 4u], packet[OSD_MAX_PACKET];
    size_t packet_length;
    bool changed = false;
    if (!digital || !screen || !write) return false;
    for (unsigned row = 0; row < OSD_ROWS; row++) {
        unsigned col = 0;
        while (col < OSD_COLUMNS) {
            size_t start, end;
            if (digital->initialized && digital->previous[row * OSD_COLUMNS + col] == screen->cells[row * OSD_COLUMNS + col]) { col++; continue; }
            start = col;
            while (col < OSD_COLUMNS && (!digital->initialized || digital->previous[row * OSD_COLUMNS + col] != screen->cells[row * OSD_COLUMNS + col])) col++;
            end = col;
            payload[0] = DP_WRITE_STRING; payload[1] = (uint8_t)row; payload[2] = (uint8_t)start; payload[3] = 0u;
            memcpy(payload + 4, &screen->cells[row * OSD_COLUMNS + start], end - start);
            if (!osd_msp_encode(MSP_DISPLAYPORT, payload, (uint8_t)(end - start + 4u), packet, sizeof(packet), &packet_length) || !write(context, packet, packet_length)) return false;
            changed = true;
        }
    }
    if (changed) {
        payload[0] = DP_DRAW;
        if (!osd_msp_encode(MSP_DISPLAYPORT, payload, 1u, packet, sizeof(packet), &packet_length) || !write(context, packet, packet_length)) return false;
    }
    memcpy(digital->previous, screen->cells, OSD_CELLS); digital->initialized = true;
    return true;
}

void osd_analog_init(osd_analog_t *analog)
{
    if (!analog) return;
    memset(analog->previous, 0, sizeof(analog->previous));
    analog->visible_rows = 0u;
    analog->configured = false;
    analog->initialized = false;
}

bool osd_analog_configure(osd_analog_t *analog, osd_register_write_fn write,
                          void *context, bool pal)
{
    if (!analog || !write) return false;
    analog->configured = false; analog->initialized = false;
    if (!write(context, MAX7456_VM0, pal ? 0x48u : 0x08u)) return false;
    if (!write(context, MAX7456_DMM, 0u)) return false;
    analog->visible_rows = pal ? OSD_ROWS : 13u; analog->configured = true;
    return true;
}

bool osd_analog_flush(osd_analog_t *analog, const osd_screen_t *screen,
                      osd_register_write_fn write, void *context)
{
    bool changed = false;
    if (!analog || !screen || !write || !analog->configured) return false;
    for (unsigned row = 0; row < analog->visible_rows; row++) {
        unsigned col = 0;
        while (col < OSD_COLUMNS) {
            unsigned start;
            if (analog->initialized && analog->previous[row * OSD_COLUMNS + col] == screen->cells[row * OSD_COLUMNS + col]) { col++; continue; }
            start = col;
            while (col < OSD_COLUMNS && (!analog->initialized || analog->previous[row * OSD_COLUMNS + col] != screen->cells[row * OSD_COLUMNS + col])) col++;
            const unsigned address = row * OSD_COLUMNS + start;
            if (!write(context, MAX7456_DMM, MAX7456_DMM_AUTOINC) ||
                !write(context, MAX7456_DMAH, (uint8_t)(address >> 8)) ||
                !write(context, MAX7456_DMAL, (uint8_t)address)) return false;
            for (unsigned x = start; x < col; x++) {
                unsigned char ch = (unsigned char)screen->cells[row * OSD_COLUMNS + x];
                if (!write(context, MAX7456_DMDI, ch < 32u ? ' ' : ch)) return false;
            }
            if (!write(context, MAX7456_DMDI, MAX7456_DMDI_END)) return false;
            changed = true;
        }
    }
    memcpy(analog->previous, screen->cells, OSD_CELLS); analog->initialized = true;
    return changed || analog->initialized;
}
