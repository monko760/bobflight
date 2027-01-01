/* SPDX-License-Identifier: Apache-2.0 */
#include "storage/log_nor_rx_f7.h"
#if defined(BOBFLIGHT_NOR_RX_EVIDENCE) && BOBFLIGHT_NOR_RX_EVIDENCE
/* Decode only the existing log_nor.c read path, one observed byte at
 * a time. Never use its expected address, receive buffer or position
 * to assemble a receipt. */
enum { S1, S2, S3, ID, UID, DATA, END_ID, COMMANDS };
static const uint8_t opcode[COMMANDS]={0x05,0x35,0x15,0x9f,0x4b,0x13,0x9f};
static const unsigned length[COMMANDS]={2,2,2,4,13,5+FATLOG_SECTOR_SIZE,4};

bool nor_rx_begin(nor_rx_t *s,void *owner,log_nor_t *n)
{
    if (!s || s->source || s->lost) return false;
    s->lost=true;
    log_region_t view;
    if (!n || n->grant.writable || n->grant.part!=LOG_NOR_W25Q256JV_4019 ||
        n->uid!=n->grant.uid || !nor_f7_storage_owns(owner,&n->io) ||
        !log_nor_region(n,&view) || view.blocks.write ||
        !nor_f7_storage_watch(owner,&n->io)) return false;
    s->source=n;
    s->owner=owner;
    s->scope=n->grant;
    s->lost=false;
    return true;
}

static bool sample_pair(nor_rx_t *s,nor_f7_pair_t *p)
{
    const log_nor_t *n=s->source;
    const log_nor_grant_t *a=&s->scope,*b=&n->grant;
    return n->fault==LOG_NOR_OK && !b->writable && a->part==b->part &&
        a->uid==b->uid && a->offset==b->offset && a->length==b->length &&
        a->lease==b->lease && nor_f7_storage_pair(s->owner,&n->io,p);
}

static bool collect(nor_rx_t *s,const nor_f7_pair_t *p)
{
    unsigned cmd=s->command,pos=p->position;
    if (!s->last.selected || p->frame!=s->last.frame ||
        p->completed!=s->last.completed+1 || pos!=s->last.position+1 ||
        pos>length[cmd] || p->selected!=(pos<length[cmd])) return false;
    if (pos==1) return p->tx==opcode[cmd];
    nor_rx_record_t *r=&s->record;
    if (cmd==DATA && pos<=5) {
        r->address=r->address<<8 | p->tx;
        return true;
    }
    if (p->tx!=0xff) return false;
    switch (cmd) {
    case S1: case S2: case S3: r->status[cmd]=p->rx;break;
    case ID: r->before=r->before<<8 | p->rx;break;
    case UID: if (pos>5) r->uid=r->uid<<8 | p->rx;break;
    case DATA: r->data[r->bytes++]=p->rx;break;
    case END_ID: r->after=r->after<<8 | p->rx;break;
    default: return false;
    }
    return true;
}

int nor_rx_poll(nor_rx_t *s,uint64_t now,const nor_rx_record_t **out)
{
    if (out) *out=NULL;
    if (!s || !s->source) return -1;
    if (s->source->grant.writable || s->source->in) {
        s->lost=true;
        return -1;
    }
    int result=log_nor_poll(s->source,now);
    if (s->lost) return result;
    nor_f7_pair_t p;
    if (!out || (result!=0 && result!=1) || !sample_pair(s,&p)) goto lost;
    if (p.completed==s->last.completed) {
        /* Select is issued separately from byte completion. Waits for
         * TXE, RXNE and BSY are not additional observations. */
        if (result) goto lost;
        if (!s->last.selected) {
            if (!p.selected || p.position || p.frame!=s->last.frame+1) goto lost;
            if (s->command==S1) s->record=(nor_rx_record_t){0};
        } else if (!p.selected || p.position!=s->last.position || p.frame!=s->last.frame)
            goto lost;
    } else {
        if (!collect(s,&p)) goto lost;
        if (!p.selected) s->command++;
        if ((s->command==COMMANDS)!=(result==1)) goto lost;
    }
    s->last=p;
    if (s->command!=COMMANDS) return 0;
    nor_rx_record_t *r=&s->record;
    if (r->before!=0xef4019u || r->after!=r->before || r->uid!=s->scope.uid ||
        r->bytes!=sizeof r->data || r->address%sizeof r->data ||
        r->address<s->scope.offset ||
        r->address-s->scope.offset>s->scope.length-sizeof r->data ||
        s->retired==UINT32_MAX) goto lost;
    r->serial=++s->retired;
    s->command=S1;
    *out=r;
    return result;
lost:
    s->lost=true;
    s->record=(nor_rx_record_t){0};
    return result;
}
#endif
