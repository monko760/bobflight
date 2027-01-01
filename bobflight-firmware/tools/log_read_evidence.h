/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BF_HOST_LOG_READ_EVIDENCE_H
#define BF_HOST_LOG_READ_EVIDENCE_H
#include "log_inventory_report.h" /* includes native-only guard */

/* A separately pinned capture. The observer must supply a non-recycled
 * epoch covering this UID, route, lease and capture, permanently broken
 * on ANY handoff, reset or unobserved interval, even on return to same UID.
 * completed is the last retired transfer serial, initially zero. */
typedef struct {
    lli_identity_t id;
    uint64_t epoch;
    uint32_t completed;
    bool continuous;
} llr_link_t;
typedef bool (*llr_snapshot_fn)(void *,llr_link_t *);

/* Independent payload observations in wire order, excluding protocol
 * overhead. Never copy these from the requested length, request address,
 * sector buffer or poll result. Final fragment must coincide with retirement.
 * Absolute device byte addresses. Serial increases once per transaction.
 * Feed synchronously within the corresponding poll, on one serialized owner.
 * No concurrent calls or callbacks from interrupts. */
typedef struct {
    uint64_t epoch,uid;
    uint32_t serial,address;
    const uint8_t *data;
    size_t count;
    bool final;
} llr_fragment_t;

typedef enum {
    LLR_OK, LLR_UNAVAILABLE, LLR_DISCONTINUITY, LLR_CONFLICT, LLR_IO
} llr_fault_t;

typedef struct {
    lli_t scan;
    llr_fault_t fault;
    /* Private. Keep pinned and zero-initialize once per capture. */
    log_region_t source;
    llr_link_t pin;
    void *observer;
    llr_snapshot_fn snapshot;
    lli_receipt_t retired;
    uint8_t observed[FATLOG_SECTOR_SIZE];
    const uint8_t *target;
    uint32_t requested,serial,address,bytes;
    bool polling,final;
} llr_t;

/* The source must already be a held, dedicated read-only view. No default
 * observer or fallback. Call lli_step(&reader.scan, now) until terminal,
 * including after denial. A report is historical and only valid through
 * lli_report. No permission to reuse these observations on another reader. */
lli_state_t llr_begin(llr_t *,const log_region_t *,const llr_link_t *,
                      llr_snapshot_fn,void *observer);
bool llr_note(llr_t *,const llr_fragment_t *);
#endif
