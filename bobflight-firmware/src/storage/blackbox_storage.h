/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BOBFLIGHT_BLACKBOX_STORAGE_H
#define BOBFLIGHT_BLACKBOX_STORAGE_H
#include "storage/log_destination.h"
#include "storage/log_stream.h"
#include "flight/blackbox_session.h"

/* One owner. Zero-init with immutable route bindings, retain the same session
 * and exclusive lease until idle. Do not dispatch route operations separately.
 * Capability means a bound interface. No default, auto-mount or fallback. Only
 * BB_STORE_FILE is an active recording operation, including prepare/close.
 * route.completed is meaningful only on LOG_OK after DONE or export success. */
typedef enum { BB_STORE_IDLE, BB_STORE_SCAN, BB_STORE_FILE, BB_STORE_EXPORT } bb_store_op_t;
typedef struct {
    log_destination_t route;
    bb_store_op_t op;
    log_result_t inventory; /* IDLE until explicitly prepared, FULL/HELD refuse recording */
    log_stream_t writer;
    log_reader_t reader;
    bb_session_t *session;
    uint16_t used, offset;
    uint8_t end[13];
} bb_store_t;

/* File activity excludes scans, exports and failed producers. Capabilities
 * alone never imply an initialized volume, free space or hardware identity. */
typedef struct {
    log_capability_t sd, region;
    log_target_t selected, active_file;
    bb_store_op_t operation;
    log_result_t inventory, result;
} bb_store_status_t;
bb_store_status_t bb_store_status(const bb_store_t *);
log_capability_t bb_store_capability(const bb_store_t *, log_target_t);
bool bb_store_select(bb_store_t *, log_target_t);
log_result_t bb_store_prepare(bb_store_t *); /* NOR inventory before session admission */
log_result_t bb_store_poll(bb_store_t *, uint64_t now);
/* File operations corresponding to the session's existing five FAT calls.
 * Check session.file.phase. One outstanding sector, READY admits input.
 * Keep polling even after a producer failure to retire outstanding storage.
 * On SD failure retain buffers until the existing provider is quiescent. */
bool bb_store_start(bb_store_t *, bb_session_t *, uint64_t now);
bool bb_store_write(bb_store_t *, const uint8_t sector[512], uint16_t used, uint64_t now);
bool bb_store_rewrite(bb_store_t *, const uint8_t sector[512], uint64_t now);
bool bb_store_close(bb_store_t *, uint64_t now);
/* SD uses the optional verified whole-file reader and a caller buffer.
 * Private region requires NULL,0. Stage reader.data[0..chunk) after each
 * BUSY poll, before the next poll. Discard on failure. Release only on OK
 * with route.received. No transport, filesystem delivery or decode claim. */
log_result_t bb_store_export(bb_store_t *, log_ref_t, uint8_t *sd_out, uint32_t sd_capacity);
#endif
