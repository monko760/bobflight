/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BOBFLIGHT_OSD_H
#define BOBFLIGHT_OSD_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define OSD_COLUMNS 30u
#define OSD_ROWS 16u
#define OSD_CELLS (OSD_COLUMNS * OSD_ROWS)
#define OSD_MAX_PACKET 64u

typedef enum {
    OSD_ITEM_ARM = 0, OSD_ITEM_MODE, OSD_ITEM_FLIGHT_TIME,
    OSD_ITEM_BATTERY, OSD_ITEM_CURRENT, OSD_ITEM_CONSUMPTION,
    OSD_ITEM_LINK, OSD_ITEM_GPS, OSD_ITEM_GROUND_SPEED,
    OSD_ITEM_ALTITUDE, OSD_ITEM_VARIO, OSD_ITEM_HEADING,
    OSD_ITEM_HOME, OSD_ITEM_THROTTLE, OSD_ITEM_HORIZON,
    OSD_ITEM_WARNINGS, OSD_ITEM_COUNT
} osd_item_t;

typedef struct { uint8_t row, column; bool enabled; } osd_placement_t;

/* Valid bits are explicit: stale or unavailable measurements are never shown as zero. */
typedef struct {
    uint32_t now_ms, armed_since_ms;
    bool armed, failsafe, gyro_ready;
    const char *mode;
    bool battery_valid, battery_low, current_valid, consumption_valid;
    float battery_v, current_a, consumed_mah;
    bool link_valid;
    uint8_t link_quality;
    int16_t rssi_dbm;
    bool gps_valid, ground_speed_valid, altitude_valid, vario_valid, heading_valid;
    uint8_t gps_satellites;
    float ground_speed_kmh, altitude_m, vario_mps, heading_deg;
    bool home_valid;
    float home_distance_m, home_bearing_deg;
    float throttle; /* 0..1 */
    bool attitude_valid;
    float roll_deg, pitch_deg;
} osd_telemetry_t;

typedef struct {
    char cells[OSD_CELLS];
    osd_placement_t layout[OSD_ITEM_COUNT];
    uint16_t warning_mask;
} osd_screen_t;

typedef bool (*osd_write_fn)(void *context, const uint8_t *bytes, size_t length);
typedef bool (*osd_register_write_fn)(void *context, uint8_t reg, uint8_t value);

void osd_init(osd_screen_t *screen);
bool osd_set_placement(osd_screen_t *screen, osd_item_t item, uint8_t row,
                       uint8_t column, bool enabled);
void osd_render(osd_screen_t *screen, const osd_telemetry_t *telemetry);

/* MSPv1 DisplayPort (command 182): emits only changed spans as WRITE_STRING. */
typedef struct { char previous[OSD_CELLS]; bool initialized; } osd_digital_t;
void osd_digital_init(osd_digital_t *digital);
bool osd_digital_flush(osd_digital_t *digital, const osd_screen_t *screen,
                       osd_write_fn write, void *context);
bool osd_msp_encode(uint8_t command, const uint8_t *payload, uint8_t payload_length,
                    uint8_t *packet, size_t capacity, size_t *packet_length);

/* MAX7456/AT7456E register writer. SPI chip select and bus ownership stay in the board HAL. */
typedef struct {
    char previous[OSD_CELLS];
    uint8_t visible_rows;
    bool configured, initialized;
} osd_analog_t;
void osd_analog_init(osd_analog_t *analog);
bool osd_analog_configure(osd_analog_t *analog, osd_register_write_fn write,
                          void *context, bool pal);
bool osd_analog_flush(osd_analog_t *analog, const osd_screen_t *screen,
                      osd_register_write_fn write, void *context);

#ifdef __cplusplus
}
#endif
#endif
