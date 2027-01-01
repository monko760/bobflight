/* SPDX-License-Identifier: Apache-2.0
 * Winbond W25Q256JV rev K (2021-01-29), sections 7, 8.1, 8.2.11,
 * 8.2.23-24 and 8.2.40. Standard SPI only. Dedicated 32-bit address
 * instructions cover both halves without modifying address mode or registers.
 * No erase, unlock, reset, auto-allocation or write to a nonblank sector.
 */
#include "storage/log_nor.h"

enum { SIZE=32*1024*1024, UNIT=4096, PAGE=256, BLOCK=FATLOG_SECTOR_SIZE };
_Static_assert(BLOCK==2*PAGE, "two pages per logical block");
enum { NEW, READY, CLOSED, STATUS1, STATUS2, STATUS3, JEDEC, UID, READ,
       BLANK, RECHECK, ENABLE, LATCH, PROGRAM, WAIT, VERIFY, END_ID };
enum { SR1=0x05, SR2=0x35, SR3=0x15, ID=0x9f, SERIAL=0x4b, READ4=0x13,
       WREN=0x06, PP4=0x12 };

static int fail(log_nor_t *n, log_nor_fault_t fault);

/* A valid reservation check can observe revocation even between transfers. */
static bool allowed(log_nor_t *n)
{
    if (n->authorized(n->owner,&n->io,&n->grant)) return true;
    fail(n,LOG_NOR_REVOKED);
    return false;
}

static bool reserved(void *ctx, uint32_t lease, uint64_t sectors)
{
    log_nor_t *n=ctx;
    return n && n->phase!=NEW && n->phase!=CLOSED &&
           lease==n->grant.lease && sectors==n->grant.length/BLOCK && allowed(n);
}

bool log_nor_open(log_nor_t *n, const nor_probe_io_t *io, const log_nor_grant_t *g,
                  log_nor_authority_t authorized, void *owner, uint32_t timeout_us)
{
    if (!n || n->phase!=NEW || !io || !io->select || !io->start || !io->poll ||
        !io->cancel || !g || !authorized || !timeout_us || !g->lease ||
        g->part!=LOG_NOR_W25Q256JV_4019 || !g->uid || g->uid==UINT64_MAX ||
        !g->length || g->length%UNIT || g->offset%UNIT || g->offset>=SIZE ||
        g->length>SIZE-g->offset || !authorized(owner,io,g)) return false;
    *n=(log_nor_t){.io=*io,.grant=*g,.authorized=authorized,.owner=owner,
                   .timeout_us=timeout_us,.phase=STATUS1};
    return true;
}

static bool submit(log_nor_t *n, uint32_t lba, const uint8_t *in, uint8_t *out)
{
    if (!n || n->phase!=READY || lba>=n->grant.length/BLOCK || (!in && !out) ||
        (in && !n->grant.writable) || !allowed(n)) return false;
    n->address=n->grant.offset+lba*BLOCK;
    n->in=in;
    n->out=out;
    n->page=0;
    n->phase=STATUS1;
    return true;
}

static bool read_block(void *ctx, uint32_t lba, uint8_t *out)
{
    return submit(ctx,lba,NULL,out);
}

static bool write_block(void *ctx, uint32_t lba, const uint8_t *in)
{
    return submit(ctx,lba,in,NULL);
}

static int poll_block(void *ctx, uint64_t now)
{
    return log_nor_poll(ctx,now);
}

bool log_nor_region(log_nor_t *n, log_region_t *out)
{
    if (!out) return false;
    *out=(log_region_t){0};
    if (!n || n->phase!=READY || !allowed(n)) return false;
    *out=(log_region_t){{n,n->grant.length/BLOCK,read_block,
                         n->grant.writable ? write_block : NULL,poll_block},
                        n->grant.lease,reserved};
    return true;
}

bool log_nor_close(log_nor_t *n)
{
    if (!n || n->phase!=READY) return false;
    n->phase=CLOSED;
    n->io.cancel(n->io.ctx);
    return true;
}

static int fail(log_nor_t *n, log_nor_fault_t fault)
{
    n->fault=fault;
    n->phase=CLOSED;
    if (n->pending || n->pos) n->io.select(false,n->io.ctx);
    n->io.cancel(n->io.ctx);
    return -1;
}

static uint8_t tx(const log_nor_t *n)
{
    static const uint8_t op[]={ [STATUS1]=SR1,[STATUS2]=SR2,[STATUS3]=SR3,
        [JEDEC]=ID,[UID]=SERIAL,[READ]=READ4,[BLANK]=READ4,[RECHECK]=READ4,
        [ENABLE]=WREN,[LATCH]=SR1,[PROGRAM]=PP4,[WAIT]=SR1,[VERIFY]=READ4,[END_ID]=ID };
    if (!n->pos) return op[n->phase];
    if (op[n->phase]==PP4 || op[n->phase]==READ4) {
        uint32_t address=n->address+(n->phase==PROGRAM ? n->page*PAGE : 0);
        if (n->pos<=4) return (uint8_t)(address>>(8*(4-n->pos)));
        if (n->phase==PROGRAM) return n->in[n->page*PAGE+n->pos-5];
    }
    return 0xff;
}

/* One CS-delimited command per phase. WEL must assert separately for each
 * page and clear after completion. Leave protection and suspend state alone. */
static int advance(log_nor_t *n, uint8_t value)
{
    switch (n->phase) {
    case STATUS1:
        if ((value&3) || (n->grant.writable && value)) return fail(n,LOG_NOR_STATUS);
        n->phase=STATUS2;
        break;
    case STATUS2:
        if ((value&0x80) || (n->grant.writable && (value&~0x02u))) return fail(n,LOG_NOR_STATUS);
        n->phase=STATUS3;
        break;
    case STATUS3:
        /* ADS=0: four dummy bytes for UID. No individual lock mode for writes. */
        if ((value&1) || (n->grant.writable && (value&~0x60u))) return fail(n,LOG_NOR_STATUS);
        n->phase=JEDEC;
        break;
    case JEDEC:
        n->uid=0;
        n->phase=UID;
        break;
    case UID:
        if (n->uid!=n->grant.uid) return fail(n,LOG_NOR_IDENTITY);
        n->phase=n->in ? BLANK : n->out ? READ : READY;
        break;
    case BLANK: n->phase=RECHECK; break;
    case RECHECK: n->phase=ENABLE; break;
    case ENABLE: n->phase=LATCH; break;
    case LATCH:
        if (value!=2) return fail(n,LOG_NOR_STATUS);
        n->phase=PROGRAM;
        break;
    case PROGRAM: n->phase=WAIT; break;
    case WAIT:
        if (value&~3u) return fail(n,LOG_NOR_STATUS);
        if (value&1) break;
        if (value&2) return fail(n,LOG_NOR_STATUS);
        n->phase=++n->page==2 ? VERIFY : ENABLE;
        break;
    /* A floating bus can look like a blank sector. Require a final JEDEC
     * response before releasing a read or acknowledging the verified block. */
    case READ: case VERIFY: n->phase=END_ID; break;
    case END_ID: n->phase=READY; break;
    default: return fail(n,LOG_NOR_SPI_ERROR);
    }
    if (n->phase!=READY) return 0;
    n->timed=false;
    n->in=NULL;
    n->out=NULL;
    return 1;
}

static unsigned length(unsigned phase)
{
    switch (phase) {
    case JEDEC: case END_ID: return 4;
    case UID: return 13;
    case READ: case BLANK: case RECHECK: case VERIFY: return 5+BLOCK;
    case ENABLE: return 1;
    case PROGRAM: return 5+PAGE;
    default: return 2;
    }
}

/* No wait loops. Each call starts or completes at most one SPI byte. */
int log_nor_poll(log_nor_t *n, uint64_t now)
{
    static const uint8_t expected[]={0xef,0x40,0x19};
    if (!n || n->phase==NEW || n->phase==CLOSED) return -1;
    if (!allowed(n)) return -1;
    if (n->phase==READY) return 1;
    if (!n->timed) { n->started=now; n->timed=true; }
    if (now<n->last || now-n->started>=n->timeout_us) return fail(n,LOG_NOR_TIMEOUT);
    n->last=now;
    if (!n->pending) {
        if (!n->pos) n->io.select(true,n->io.ctx);
        n->io.start(tx(n),n->io.ctx);
        n->pending=true;
        return 0;
    }
    uint8_t value=0;
    int done=n->io.poll(&value,n->io.ctx);
    if (!done) return 0;
    if (done!=1) return fail(n,LOG_NOR_SPI_ERROR);
    if ((n->phase==JEDEC || n->phase==END_ID) && n->pos && value!=expected[n->pos-1])
        return fail(n,LOG_NOR_IDENTITY);
    if (n->pos>=5) {
        unsigned i=n->pos-5;
        if (n->phase==UID) n->uid=(n->uid<<8)|value;
        if (n->phase==READ) n->out[i]=value;
        if ((n->phase==BLANK || n->phase==RECHECK) && value!=0xff)
            return fail(n,LOG_NOR_OCCUPIED);
        if (n->phase==VERIFY && value!=n->in[i]) return fail(n,LOG_NOR_VERIFY);
    }
    n->pending=false;
    if (++n->pos<length(n->phase)) return 0;
    n->io.select(false,n->io.ctx);
    n->pos=0;
    return advance(n,value);
}
