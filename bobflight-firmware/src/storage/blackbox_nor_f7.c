/* SPDX-License-Identifier: Apache-2.0
 * F7 Blackbox storage owner. No selection, erase, unlock or provisioning.
 * EF4019 in SPI mode is shared by at least W25Q256FV and W25Q256JV.
 * This provider requires independent identification of the supported JV
 * variant before discovery. A probe cannot create or upgrade a grant. */
#include "storage/blackbox_nor_f7.h"
#include "hal/stm32f7/nor_storage.h"
#include <string.h>

enum { BYTES=32u*1024u*1024u, ALIGNMENT=4096u };

static bool valid_map(const bb_f7_manifest_t *m)
{
    if (!m || !m->spans || !m->count || m->count>BYTES/ALIGNMENT) return false;
    const log_nor_grant_t *g=&m->allocation.grant;
    if (g->part!=LOG_NOR_W25Q256JV_4019 || !g->writable ||
        !g->uid || g->uid==UINT64_MAX || !g->lease) return false;
    uint32_t end=0;
    bool found=false;
    for (size_t i=0;i<m->count;i++) {
        const bb_f7_span_t *s=&m->spans[i];
        if (s->offset!=end || !s->length || s->length%ALIGNMENT ||
            s->length>BYTES-end) return false;
        if (s->use==BB_F7_BLACKBOX) {
            if (found || g->offset!=end || g->length!=s->length) return false;
            found=true;
        } else if (s->use!=BB_F7_RESERVED) return false;
        end+=s->length;
    }
    return found && end==BYTES;
}

/* The immutable map is checked once. Check the exact live lease, route
 * and transport identity again on each authority call. */
static bool authorize(void *ctx,const bb_nor_allocation_t *a,const nor_probe_io_t *io)
{
    bb_f7_owner_t *owner=ctx;
    if (owner->revoked || !owner->manifest) return false;
    const bb_nor_allocation_t *m=&owner->manifest->allocation;
    return !strncmp(a->board_id,m->board_id,BOARD_ID_MAX) && a->spi==m->spi &&
           a->cs==m->cs && a->sck==m->sck && a->mosi==m->mosi && a->miso==m->miso &&
           a->grant.part==m->grant.part && a->grant.uid==m->grant.uid &&
           a->grant.offset==m->grant.offset && a->grant.length==m->grant.length &&
           a->grant.lease==m->grant.lease && a->grant.writable && m->grant.writable &&
           (!io || nor_f7_storage_owns(owner,io));
}

static bool acquire(void *ctx,const bb_nor_allocation_t *a,nor_probe_io_t *io)
{
    bb_f7_owner_t *owner=ctx;
    return authorize(ctx,a,NULL) && nor_f7_storage_claim(owner,&owner->init.discovery,io);
}

bool bb_f7_begin(bb_f7_owner_t *owner,const bb_f7_manifest_t *manifest,
                 uint32_t timeout_us,uint64_t now)
{
    if (!owner || owner->init.state!=BB_NOR_NEW || owner->revoked ||
        !timeout_us || !valid_map(manifest) ||
        !nor_f7_storage_reserve(owner,&owner->init.discovery)) return false;
    owner->manifest=manifest;
    const bb_nor_platform_t platform={owner,authorize,acquire,timeout_us};
    if (bb_nor_init_begin(&owner->init,&manifest->allocation,&platform,now)) return true;
    nor_f7_storage_abandon_probe(owner);
    return false;
}

bb_nor_init_state_t bb_f7_poll(bb_f7_owner_t *owner,uint64_t now)
{
    if (!owner) return BB_NOR_REFUSED;
    bb_nor_init_state_t result=bb_nor_init_poll(&owner->init,now);
    if (result==BB_NOR_REFUSED) nor_f7_storage_abandon_probe(owner);
    return result;
}

void bb_f7_revoke(bb_f7_owner_t *owner)
{
    if (owner) owner->revoked=true;
}
