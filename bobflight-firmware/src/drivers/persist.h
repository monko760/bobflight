/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BOBFLIGHT_PERSIST_H
#define BOBFLIGHT_PERSIST_H
#include <stdbool.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
void persist_init(void);
bool persist_load(void);
bool persist_save(void);
/* F2: true only when persist_load() failed on a real error (invalid_record,
 * fresh_install_required, storage_io, newer_settings, invalid_settings, ...).
 * False on an empty store (fresh flash, defaults), unsupported storage, a clean
 * load, or after a verified persist_save(). Arming is blocked
 * (settings-not-loaded) and status reports settings_ok: no while true. */
bool persist_load_failed(void);
bool persist_dirty(void);
const char *persist_accel_storage(void);
/* True only when the last verified save (or boot load) record carries the
 * accelerometer calibration (`storage` line accel_cal_saved: yes|no). */
bool persist_accel_calibration_saved(void);
const char *persist_last_error(void);
const char *persist_backend(void);
uint32_t persist_generation(void);
const char *persist_state(void);
/* `storage` line stored_schema: 14 | 13 (read and migrated; rewritten as 14 on
 * the next save) | none (nothing loaded or saved). */
const char *persist_stored_schema(void);
#ifdef __cplusplus
}
#endif
#endif
