/* SPDX-License-Identifier: Apache-2.0
 * Simulated read-only sector transport and an independently faultable
 * observer. No SPI binding, discovery, allocation or real device. */
#ifdef NDEBUG
#error Native assertions required
#endif
#include "log_read_evidence.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

enum { BASE=16777216, SIZE=8192, B=FATLOG_SECTOR_SIZE, SPLIT=137, READS=2*SIZE/B };
enum mode {
    GOOD, DIFFER, NO_SOURCE, STALE_START, NO_EPOCH, NO_FRAGMENT, NO_FINAL, ZERO,
    SHORT, LONG, GAP, REPEAT, EARLY, DOUBLE, BAD_LBA, BAD_SEQUENCE, OLD_UID,
    OLD_EPOCH, DIFFERENT_BYTES, ECHO, BAD_TOTAL, MISSING_LINK, HANDOFF,
    LOST_THEN_BACK, LEASE_LOSS, CLOSE_CHANGE, FAILED, DECLINED, END
};
static uint8_t media[SIZE];
static llr_t reader;
static llr_link_t live;
static struct {
    enum mode mode;
    unsigned submitted,completed,polls,successes,terminal_checks;
    uint32_t lba;
    uint8_t *dst;
    bool lost,second;
} transport;

static bool reserved(void *ctx,uint32_t lease,uint64_t sectors)
{
    return ctx==&transport && lease==61 && sectors==SIZE/B && !transport.lost;
}

static bool witness(void *ctx,llr_link_t *out)
{
    assert(ctx==&live);
    if (transport.mode==MISSING_LINK && live.completed==2) return false;
    *out=live;
    if (transport.mode==CLOSE_CHANGE && live.completed==READS &&
        ++transport.terminal_checks==2) out->id.capture++;
    if (transport.mode==LOST_THEN_BACK && !live.continuous) live.continuous=true;
    return true;
}

static bool read_sector(void *ctx,uint32_t lba,uint8_t *data)
{
    assert(ctx==&transport && lba==transport.submitted/2 && lba<SIZE/B && !transport.dst);
    assert(reader.fault==LLR_OK);
    if (transport.mode==DECLINED) return false;
    transport.lba=lba;
    transport.dst=data;
    transport.submitted++;
    return true;
}

static int poll_sector(void *ctx,uint64_t now)
{
    assert(ctx==&transport && transport.dst && now);
    ++transport.polls;
    unsigned pos=transport.second ? SPLIT : 0;
    unsigned n=transport.second ? B-SPLIT : SPLIT;
    unsigned address=transport.lba*B+pos;
    enum mode m=transport.submitted==2 ? transport.mode : GOOD;
    uint8_t observed[B];
    memcpy(observed,media+address,n);
    memcpy(transport.dst+pos,media+address,n);
    if (m==DIFFER && !pos) { observed[0]^=1; transport.dst[pos]^=1; }
    llr_fragment_t f={live.epoch,live.id.uid,transport.completed+1,
                      BASE+address,observed,n,transport.second};
    if (!pos) {
        if (m==BAD_LBA) f.address+=B;
        if (m==BAD_SEQUENCE) f.serial--;
        if (m==OLD_EPOCH) f.epoch--;
        if (m==OLD_UID) f.uid++;
        if (m==EARLY) f.final=true;
        if (m==ECHO) f.data=transport.dst;
        if (m==ZERO) f.count=0;
    } else {
        if (m==NO_FINAL) f.final=false;
        if (m==SHORT) f.count--;
        if (m==LONG) f.count=SIZE_MAX;
        if (m==GAP) f.address++;
        if (m==REPEAT) f.address-=SPLIT;
        if (m==DIFFERENT_BYTES) observed[n-1]^=1;
    }
    if (m!=NO_FRAGMENT) {
        bool accepted=llr_note(&reader,&f);
        if (m==GOOD || m==DIFFER) assert(accepted);
        if (m==DOUBLE && pos) assert(!llr_note(&reader,&f));
    }
    if (!pos) {
        if (m==HANDOFF) live.epoch++; /* same UID after intervening handoff */
        if (m==LOST_THEN_BACK) live.continuous=false;
        if (m==LEASE_LOSS) transport.lost=true;
        transport.second=true;
        return 0;
    }
    transport.second=false;
    transport.dst=NULL;
    ++transport.completed;
    if (m!=BAD_TOTAL) live.completed=transport.completed;
    if (m==FAILED) return -1;
    ++transport.successes;
    return 1;
}

static void exercise(enum mode mode,llr_fault_t expected)
{
    static char text[8192];
    memset(&transport,0,sizeof transport);
    transport.mode=mode;
    reader=(llr_t){0};
    const log_region_t source={{&transport,SIZE/B,read_sector,NULL,poll_sector},61,reserved};
    const llr_link_t pin={
        .id={.session=3,.capture=1u+mode,.unit=7,.lease=61,.offset=BASE,.length=SIZE,
             .uid=UINT64_C(0x1122334455667788),.jedec=0xef4019,.capacity=33554432,.complete=true},
        .epoch=123,.continuous=true
    };
    live=pin;
    if (mode==STALE_START) live.id.session++;
    if (mode==NO_EPOCH) live.epoch=0;
    lli_state_t state=llr_begin(&reader,&source,&pin,mode==NO_SOURCE ? NULL : witness,&live);
    for (uint64_t now=1;state==LLI_BUSY;++now) {
        assert(now<256);
        assert(!lli_report(&reader.scan,text,sizeof text) && !text[0]);
        state=lli_step(&reader.scan,now);
    }
    assert(!transport.dst && transport.completed==transport.submitted);
    assert(transport.polls==2*transport.completed && reader.fault==expected);
    if (expected==LLR_OK) {
        assert(state==(mode==GOOD ? LLI_MATCHED : LLI_PARTIAL));
        assert(reader.retired.serial==READS && reader.retired.lba==SIZE/B-1 &&
               reader.retired.bytes==B && live.completed==READS);
        assert(lli_report(&reader.scan,text,sizeof text));
        assert(strstr(text," 0 16777216 unread\n") && strstr(text," 16781312 4096 1\n"));
        assert(strstr(text,mode==GOOD ? " 16777216 4096 1\n" : " 16777216 4096 conflict\n"));
        if (mode==DIFFER) putchar('\f');
        fputs(text,stdout);
    } else {
        assert(state==LLI_UNKNOWN || state==LLI_STALE);
        strcpy(text,"stale");
        assert(!lli_report(&reader.scan,text,sizeof text) && !*text);
        if (mode==CLOSE_CHANGE) assert(transport.successes==READS);
        else if (mode<=NO_EPOCH || mode==DECLINED) assert(!transport.submitted);
        else assert(transport.successes==(mode==FAILED ? 1u : 2u));
    }
}

int main(void)
{
    memset(media,0xff,sizeof media);
    media[0]=0; media[SIZE-1]=0;
    for (enum mode m=GOOD;m<END;m++) {
        llr_fault_t fault=LLR_CONFLICT;
        switch (m) {
        case GOOD: case DIFFER: fault=LLR_OK;break;
        case NO_SOURCE: case NO_FRAGMENT: case NO_FINAL: case ZERO: case MISSING_LINK:
            fault=LLR_UNAVAILABLE;break;
        case STALE_START: case NO_EPOCH: case OLD_EPOCH: case OLD_UID: case HANDOFF:
        case LEASE_LOSS: case LOST_THEN_BACK: case CLOSE_CHANGE:
            fault=LLR_DISCONTINUITY;break;
        case FAILED: case DECLINED: fault=LLR_IO;break;
        default: break;
        }
        exercise(m,fault);
    }
    assert(!fflush(stdout));
    fprintf(stderr,"PASS %d scenarios, two mock reports, %zu host bytes\n",END,sizeof reader);
    return 0;
}
