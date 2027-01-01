/* SPDX-License-Identifier: Apache-2.0
 * Opaque memory only. stdout contains simulated inventory frames, separated
 * by form feed, for replay against the separate offline viewer candidate. */
#if defined(NDEBUG)
#error Assertions required
#endif
#include "log_inventory_report.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

enum { CAP=33554432, UNIT=4096, B=FATLOG_SECTOR_SIZE, PER=UNIT/B };
enum fault { NORMAL, CHANGE, SHORT, FAIL, REFUSE, WRONG_LBA, DUPLICATE,
             MALFORMED, NEW_UID, CLOSE_LOSS, DIFFERENT, SILENT_SHORT, MIXED, OVERSIZE };
static uint8_t media[CAP];
static struct {
    lli_identity_t id;
    lli_receipt_t last;
    uint8_t *pending;
    uint32_t lba,reads,delayed,at;
    bool lost;
    enum fault fault;
} mock;
static log_region_t region;
static lli_t scan;
static char report[8192];
static unsigned cases,frames;

static bool held(void *ctx,uint32_t lease,uint64_t sectors)
{
    return ctx==&mock && lease==mock.id.lease && sectors==mock.id.length/B && !mock.lost;
}

static bool sample(void *ctx,lli_identity_t *id,lli_receipt_t *receipt)
{
    assert(ctx==&mock);
    *id=mock.id;
    *receipt=mock.last;
    if (mock.fault==CLOSE_LOSS && mock.last.serial==mock.at && mock.delayed++==1)
        id->capture++;
    return true;
}

static bool submit(void *ctx,uint32_t lba,uint8_t *buffer)
{
    assert(ctx==&mock && !mock.pending && !mock.lost);
    assert(lba==mock.reads/2 && lba<mock.id.length/B);
    if (++mock.reads==mock.at && mock.fault==REFUSE) return false;
    mock.pending=buffer;
    mock.lba=lba;
    return true;
}

static int poll_mock(void *ctx,uint64_t now)
{
    assert(ctx==&mock && mock.pending && now);
    if (!(mock.delayed++&1u)) return 0;
    uint8_t *dst=mock.pending;
    mock.pending=NULL;
    enum fault f=mock.reads==mock.at ? mock.fault : NORMAL;
    if (mock.fault==MIXED && mock.reads==2) f=DIFFERENT;
    if (f==FAIL || f==MIXED) return -1;
    if (f==MALFORMED) return 2;
    uint32_t bytes=f==SHORT || f==SILENT_SHORT ? B-1 : B;
    memcpy(dst,media+mock.id.offset+mock.lba*B,bytes);
    if (f==CHANGE) { dst[0]=0xff; dst[2]=0; } /* same count, different positions */
    if (f==DIFFERENT) dst[0]^=1;
    if (f==NEW_UID) mock.id.uid++;
    if (f!=DUPLICATE) mock.last.serial++;
    mock.last.lba=mock.lba+(f==WRONG_LBA);
    mock.last.bytes=f==SILENT_SHORT ? B : bytes;
    if (f==CLOSE_LOSS) mock.delayed=0;
    if (f==OVERSIZE) mock.last.bytes=B+1;
    return 1;
}

static void setup(uint32_t offset,uint32_t length,enum fault f,uint32_t at)
{
    memset(&mock,0,sizeof mock);
    mock.id=(lli_identity_t){.session=3,.capture=++cases,.unit=7,.lease=61,
        .offset=offset,.length=length,.uid=UINT64_C(0x1122334455667788),
        .jedec=0xef4019,.capacity=CAP,.complete=true};
    mock.fault=f;
    mock.at=at;
    region=(log_region_t){{&mock,length/B,submit,NULL,poll_mock},61,held};
    scan=(lli_t){0};
}

static void withheld(void)
{
    strcpy(report,"obsolete");
    assert(!lli_report(&scan,report,sizeof report) && !*report);
}

static void expect(lli_state_t state)
{
    lli_state_t r=lli_begin(&scan,&region,sample);
    if (r==LLI_BUSY) withheld();
    for (uint64_t t=1;r==LLI_BUSY;t++) {
        assert(t<1000000);
        r=lli_step(&scan,t);
    }
    if (r!=state) fprintf(stderr,"case %u expected %d got %d\n",cases,state,r);
    assert(!mock.pending && r==state && scan.state==state);
    if (r!=LLI_PARTIAL && r!=LLI_MATCHED) { withheld();return; }
    assert(lli_report(&scan,report,sizeof report));
    assert(!strstr(report,"1122334455667788") && !strstr(report,"1234605616436508552"));
    assert(strstr(report,"mock_nor_inventory_api: 1\n")==report);
    assert(strstr(report,"flash_recording_supported: no\n"));
    char retry[sizeof report];
    assert(!lli_report(&scan,retry,strlen(report)) && !*retry);
    assert(lli_report(&scan,retry,strlen(report)+1) && !strcmp(retry,report));
}

static void emit(void)
{
    if (frames++) putchar('\f');
    fputs(report,stdout);
}

int main(void)
{
    memset(media,255,CAP);
    setup(0,CAP,NORMAL,0);
    expect(LLI_MATCHED);
    assert(mock.reads==2*CAP/B && scan.groups<=62 && !strstr(report,"unread"));
    emit();

    const unsigned base=CAP/2;
    media[base]=0; media[base+B-1]=0x5a;
    media[base-1]=0x34; media[base+3*UNIT]=0x56;
    setup(base,3*UNIT,CHANGE,2);
    expect(LLI_PARTIAL);
    assert(strstr(report," 0 16777216 unread\n") && strstr(report," 16777216 4096 conflict\n"));
    assert(strstr(report," 16781312 4096 0\n") && strstr(report," 16789504 16764928 unread\n"));
    emit();
    for (enum fault f=SHORT;f<=REFUSE;f++) {
        setup(base,3*UNIT,f,2*PER+2);
        expect(LLI_PARTIAL);
        assert(mock.reads==2*PER+2 && strstr(report," 16777216 4096 2\n"));
        assert(strstr(report," 16781312 4096 error\n") && strstr(report," 16785408 4096 unread\n"));
        emit();
    }
    setup(CAP-UNIT,UNIT,DIFFERENT,2*PER);
    expect(LLI_PARTIAL);
    assert(strstr(report," 33550336 4096 conflict\n"));
    emit();
    setup(0,UNIT,SILENT_SHORT,2);
    expect(LLI_PARTIAL);
    assert(strstr(report," 0 4096 conflict\n"));
    emit();

    setup(base,3*UNIT,MIXED,4);
    expect(LLI_PARTIAL);
    assert(mock.reads==4 && strstr(report," 16777216 4096 conflict\n"));
    assert(strstr(report," 16781312 4096 unread\n"));
    setup(base,UNIT,OVERSIZE,1);
    expect(LLI_INVALID);

    for (enum fault f=WRONG_LBA;f<=CLOSE_LOSS;f++) {
        setup(base,UNIT,f,2*PER);
        expect(f>=NEW_UID ? LLI_STALE : LLI_INVALID);
    }
    for (unsigned i=0;i<12;i++) {
        setup(base,UNIT,NORMAL,0);
        switch (i) {
        case 0: mock.id.complete=false;break;
        case 1: mock.id.jedec=0x123456;break;
        case 2: mock.id.uid=0;break;
        case 3: mock.id.uid=UINT64_MAX;break;
        case 4: mock.id.status=1;break;
        case 5: mock.id.capacity=CAP/2;break;
        case 6: mock.id.capture=0;break;
        case 7: mock.id.offset++;break;
        case 8: mock.id.offset=CAP;break;
        case 9: mock.id.length=0;region.blocks.sectors=0;break;
        case 10: mock.last.serial=1;break;
        case 11: mock.id.unit=100000000;break;
        }
        expect(i<5 ? LLI_UNKNOWN : LLI_INVALID);
        assert(!mock.reads);
    }
    for (unsigned i=0;i<8;i++) {
        setup(base,UNIT,NORMAL,0);
        assert(lli_begin(&scan,&region,sample)==LLI_BUSY);
        assert(lli_step(&scan,1)==LLI_BUSY && mock.pending);
        switch (i) {
        case 0: mock.id.session++;break;
        case 1: mock.id.capture++;break;
        case 2: mock.id.unit++;break;
        case 3: mock.id.offset-=UNIT;break;
        case 4: mock.id.lease++;break;
        case 5: mock.lost=true;break;
        case 6: mock.id.status=2;break;
        case 7: mock.id.uid++;break;
        }
        assert(lli_step(&scan,2)==LLI_BUSY && mock.pending);
        withheld();
        mock.lost=false; /* even a temporary denial must stay terminal */
        assert(lli_step(&scan,3)==LLI_STALE && !mock.pending && mock.reads==1);
        withheld();
    }
    assert(media[base]==0 && media[base+B-1]==0x5a);
    assert(media[base-1]==0x34 && media[base+3*UNIT]==0x56);
    assert(!fflush(stdout));
    fprintf(stderr,"PASS %u cases, %u mock frames, %zu native state bytes\n",cases,frames,sizeof scan);
    return 0;
}
