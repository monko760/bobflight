/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BF_LOG_NOR_RX_F7_H
#define BF_LOG_NOR_RX_F7_H
#include "storage/log_nor.h"
#if defined(BOBFLIGHT_NOR_RX_EVIDENCE) && BOBFLIGHT_NOR_RX_EVIDENCE
#include "hal/nor_storage.h"

/* Passive observation of the existing read-only provider. No bus claim,
 * additional transaction, authority, or physical continuity assertion.
 * Address is decoded from transmitted octets. UID precedes data, and
 * only JEDEC is checked again after data. Keep payload and UID private. */
typedef struct {
    uint64_t uid;
    uint32_t serial,address,bytes,before,after;
    uint8_t status[3],data[FATLOG_SECTOR_SIZE];
} nor_rx_record_t;

typedef struct {
    /* Private, pinned and zeroed once. One serialized read-only source. */
    void *owner;
    log_nor_t *source;
    log_nor_grant_t scope;
    nor_f7_pair_t last;
    unsigned command;
    uint32_t retired;
    bool lost;
    nor_rx_record_t record;
} nor_rx_t;

/* Attach once at idle after log_nor_open and identification. For an
 * existing read, use nor_rx_poll in place of each provider poll. This
 * advances exactly one log_nor_poll with its existing checks and result.
 * A coherent completed sector also returns a borrowed record until the
 * next poll. A successful poll alone is insufficient. On evidence loss,
 * lost stays set and polling still drains pending provider work. */
bool nor_rx_begin(nor_rx_t *,void *owner,log_nor_t *);
int nor_rx_poll(nor_rx_t *,uint64_t now,const nor_rx_record_t **);
#endif
#endif
