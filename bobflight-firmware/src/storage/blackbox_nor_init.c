/* SPDX-License-Identifier: Apache-2.0
 * Separate read-only discovery, exclusive storage admission and publication
 * to the existing Blackbox CLI. No board-name branches or default grants. */
#include "storage/blackbox_nor_init.h"
#include "hal/nor_probe_hw.h"
#include <string.h>

enum { CHIP_BYTES=32u*1024u*1024u, UNIT_BYTES=4096u };

static bool route_matches(const bb_nor_allocation_t *a)
{
    const board_t *b=board_get();
    if (!b || b->is_dummy || !board_mmio_permitted() || !board_pins_live() ||
        !hal_time_high_resolution() || !a->board_id[0] ||
        !memchr(a->board_id,0,sizeof a->board_id) ||
        strncmp(a->board_id,b->board_id,BOARD_ID_MAX) ||
        !a->spi || a->spi!=b->flash_spi_bus || a->spi==b->gyro_spi_bus ||
        a->spi==b->sd_spi_bus || a->cs!=b->flash_cs_pin || a->sck!=b->flash_sck_pin ||
        a->miso!=b->flash_miso_pin || a->mosi!=b->flash_mosi_pin) return false;
    return hal_pin_valid(a->cs) && hal_pin_valid(a->sck) &&
           hal_pin_valid(a->miso) && hal_pin_valid(a->mosi) &&
           a->cs!=a->sck && a->cs!=a->miso && a->cs!=a->mosi &&
           a->sck!=a->miso && a->sck!=a->mosi && a->miso!=a->mosi;
}

static bool permitted(const bb_nor_init_t *r,const nor_probe_io_t *io)
{
    return route_matches(&r->allocation) &&
           r->platform.authorize(r->platform.ctx,&r->allocation,io);
}

static bool current(void *ctx,const nor_probe_io_t *io,const log_nor_grant_t *g)
{
    const bb_nor_init_t *r=ctx;
    const log_nor_grant_t *a=&r->allocation.grant;
    return io && io->ctx && g->part==a->part && g->uid==a->uid &&
           g->offset==a->offset && g->length==a->length && g->lease==a->lease &&
           g->writable && a->writable && permitted(r,io);
}

/* The shared probe requests CS high on every cancellation, including the
 * gap between JEDEC and status where it already raised CS. Suppress only
 * redundant deselection. Keep probe timing and errors intact. */
static void discovery_select(bool on,void *ctx)
{
    bb_nor_init_t *r=ctx;
    if (!on && !r->discovery_selected) return;
    r->discovery_selected=on;
    r->discovery.select(on,r->discovery.ctx);
}

static void discovery_start(uint8_t byte,void *ctx)
{
    bb_nor_init_t *r=ctx;
    r->discovery.start(byte,r->discovery.ctx);
}

static int discovery_poll(uint8_t *byte,void *ctx)
{
    bb_nor_init_t *r=ctx;
    return r->discovery.poll(byte,r->discovery.ctx);
}

static void discovery_cancel(void *ctx)
{
    bb_nor_init_t *r=ctx;
    r->discovery.cancel(r->discovery.ctx);
}

bool bb_nor_init_begin(bb_nor_init_t *r,const bb_nor_allocation_t *a,
                       const bb_nor_platform_t *p,uint64_t now)
{
    if (!r || r->state!=BB_NOR_NEW) return false;
    r->state=BB_NOR_REFUSED;
    if (!a || !p || !p->ctx || !p->authorize || !p->acquire || !p->timeout_us) return false;
    const log_nor_grant_t *g=&a->grant;
    if (!g->writable || !g->lease || g->part!=LOG_NOR_W25Q256JV_4019 ||
        !g->uid || g->uid==UINT64_MAX || !g->length || g->offset>=CHIP_BYTES ||
        g->length>CHIP_BYTES-g->offset || g->length%UNIT_BYTES || g->offset%UNIT_BYTES)
        return false;
    r->allocation=*a;
    r->platform=*p;
    nor_probe_io_t *raw=&r->discovery;
    if (!permitted(r,NULL) || !nor_probe_hw_bind(raw)) return false;
    nor_probe_io_t io={discovery_select,discovery_start,discovery_poll,discovery_cancel,r};
    if (!raw->select || !raw->start || !raw->poll || !raw->cancel ||
        !permitted(r,NULL) || !nor_probe_begin(&r->probe,&io,now)) {
        if (raw->cancel) raw->cancel(raw->ctx);
        return false;
    }
    r->state=BB_NOR_PROBING;
    return true;
}

bb_nor_init_state_t bb_nor_init_poll(bb_nor_init_t *r,uint64_t now)
{
    if (!r) return BB_NOR_REFUSED;
    if (r->state==BB_NOR_PROBING) {
        nor_probe_t *p=&r->probe;
        if (!permitted(r,NULL)) {
            nor_probe_cancel(p,"reservation-lost");
            return r->state=BB_NOR_REFUSED;
        }
        nor_probe_poll(p,now);
        if (p->active) return r->state;
        /* nor_probe_cancel releases the discovery binding even on success.
         * Reject busy, protected, latched and unrecognized devices before
         * acquiring a distinct owner-validated storage transport. */
        r->state=BB_NOR_REFUSED;
        if (!p->complete || !p->known || p->status || p->capacity!=CHIP_BYTES ||
            p->id[0]!=0xef || p->id[1]!=0x40 || p->id[2]!=0x19 || !permitted(r,NULL))
            return r->state;
        nor_probe_io_t io={0};
        if (!r->platform.acquire(r->platform.ctx,&r->allocation,&io)) return r->state;
        /* Discovery has already released both views of this handle. Never
         * cancel a stale alias as though it were a new storage binding. */
        if (io.ctx==r->discovery.ctx || io.ctx==p->io.ctx) return r->state;
        if (!io.ctx ||
            !log_nor_open(&r->provider,&io,&r->allocation.grant,current,r,r->platform.timeout_us)) {
            if (io.cancel) io.cancel(io.ctx);
            return r->state;
        }
        return r->state=BB_NOR_VERIFYING;
    }
    if (r->state==BB_NOR_VERIFYING) {
        /* The provider independently checks SR1..3, JEDEC and the granted
         * UID on this binding. Registration exposes no ready volume yet. */
        int result=log_nor_poll(&r->provider,now);
        if (!result) return r->state;
        if (result<0) return r->state=BB_NOR_REFUSED;
        if (!bb_nor_service_init(&r->service,&r->provider) ||
            !blackbox_cli_bind_nor(&r->service)) {
            log_nor_close(&r->provider);
            return r->state=BB_NOR_REFUSED;
        }
        return r->state=BB_NOR_REGISTERED;
    }
    return r->state;
}
