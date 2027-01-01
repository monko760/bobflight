/* SPDX-License-Identifier: Apache-2.0 */
#ifndef BF_F7_NOR_STORAGE_H
#define BF_F7_NOR_STORAGE_H
#include "drivers/nor_probe.h"

/* Internal to the dedicated F7 NOR owner. Called synchronously in the same
 * foreground handoff that releases discovery. The owner must first validate
 * its allocation. A successful claim excludes other clients for the rest of
 * this boot, including after an uncertain transfer. No release on cancel. */
bool nor_f7_storage_reserve(void *owner,nor_probe_io_t *discovery);
void nor_f7_storage_abandon_probe(void *owner);
bool nor_f7_storage_claim(void *owner,const nor_probe_io_t *retired,nor_probe_io_t *out);
bool nor_f7_storage_owns(void *owner,const nor_probe_io_t *io);

#if defined(BOBFLIGHT_NOR_RX_EVIDENCE) && BOBFLIGHT_NOR_RX_EVIDENCE
/* Software observations on the current dedicated storage binding only.
 * A completed pair means TX submitted to DR, RX taken from DR and BSY clear.
 * Neither the physical bus address nor chip continuity is independently sensed. */
typedef struct {
    uint64_t completed;
    uint32_t frame,position;
    uint8_t tx,rx;
    bool selected;
} nor_f7_pair_t;
/* One observer for the existing owner. No binding or bus traffic. */
bool nor_f7_storage_watch(void *owner,const nor_probe_io_t *io);
bool nor_f7_storage_pair(void *owner,const nor_probe_io_t *io,nor_f7_pair_t *out);
#endif
#endif
