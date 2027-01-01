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
#endif
