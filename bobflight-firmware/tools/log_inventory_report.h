/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BF_HOST_LOG_INVENTORY_REPORT_H
#define BF_HOST_LOG_INVENTORY_REPORT_H
#if defined(BOBFLIGHT_MCU) || !defined(BOBFLIGHT_HOST_INVENTORY) || BOBFLIGHT_HOST_INVENTORY != 1
#error Native mock inventory only
#endif
#include "storage/log_store.h"

/* Evidence from a serialized, exclusively held simulated reader. Session,
 * capture and unit are fresh positive aliases. UID never leaves the host.
 * The lease is the existing read-only region's. No rights are issued here.
 * Snapshot at each observation, never a cached probe. Receipt serial starts
 * at zero and advances once per completed sector read. LBA is region-relative.
 * A provider must report any uncertain transfer, identity or intervening
 * handoff, even if the same medium subsequently returns. */
typedef struct {
    uint32_t session,capture,unit,lease,offset,length;
    uint64_t uid;
    uint32_t jedec,capacity;
    uint8_t status;
    bool complete;
} lli_identity_t;
typedef struct {
    uint32_t serial,lba,bytes;
} lli_receipt_t;
typedef bool (*lli_observe_t)(void *ctx,lli_identity_t *,lli_receipt_t *);

typedef enum {
    LLI_NEW, LLI_BUSY, LLI_INVALID, LLI_UNKNOWN, LLI_STALE, LLI_PARTIAL, LLI_MATCHED
} lli_state_t;
typedef struct {
    lli_state_t state;
    /* Private. Keep zero-initialized object pinned until terminal. */
    log_region_t region;
    lli_observe_t observe;
    lli_identity_t id;
    lli_receipt_t last;
    uint32_t group,lba,counts[62];
    unsigned groups;
    bool pending,second,lost,partial;
    uint8_t data[2][FATLOG_SECTOR_SIZE];
} lli_t;

/* One shot. Poll to terminal even after revocation. Each step submits or
 * polls at most one sector. Output is a historical mock summary only.
 * MATCHED covers the given range only. No evidence of ownership, reliable
 * physical reads, available space, eligibility or handoff to another boot. */
lli_state_t lli_begin(lli_t *,const log_region_t *,lli_observe_t);
lli_state_t lli_step(lli_t *,uint64_t now);
bool lli_report(const lli_t *,char *,size_t);
#endif
