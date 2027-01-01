/* SPDX-License-Identifier: Apache-2.0
 * Host-only binding of the five file calls in the unchanged recorder session.
 * The actual queue, encoder, session ring, FAT, LL02 and SPI provider run.
 * No task, device configuration, PID implementation, controller or transport. */
#define main old_nor_suite
#define drain old_nor_drain
#include "host_log_nor.c"
#undef main
#undef drain
#define main old_fat_suite
#include "host_fat32_log.c"
#undef main
#include "storage/blackbox_storage.h"
#include "flight/blackbox_capture.h"
static bb_store_t owner;
static bb_session_t session;
static fatlog_io_t sd;

#define fatlog_start(f,io,t) bb_store_start(&owner,&session,t)
#define fatlog_poll(f,t) bb_store_poll(&owner,t)
#define fatlog_write(f,p,n,t) bb_store_write(&owner,p,n,t)
#define fatlog_rewrite_first_sector(f,p,t) bb_store_rewrite(&owner,p,t)
#define fatlog_close(f,t) bb_store_close(&owner,t)
#include "flight/blackbox_session.c"
#undef fatlog_start
#undef fatlog_poll
#undef fatlog_write
#undef fatlog_rewrite_first_sector
#undef fatlog_close

/* No hardware capture. Feed fabricated queue samples directly. */
bool bb_capture_begin(uint32_t rate,uint64_t epoch)
{
    (void)epoch;
    return recorder_start(rate);
}
void bb_capture_end(void) { recorder_stop(); }

enum { SIZE=8*UNIT };
static uint8_t output[SIZE], reference[SIZE];
static const log_ref_t key={LOG_PRIVATE_REGION,1,77};
static blackbox_metadata_t meta;
static log_result_t complete_io(log_result_t result)
{
    for (unsigned i=0;result==LOG_BUSY && i<2000000;i++) result=bb_store_poll(&owner,++tick);
    assert(result!=LOG_BUSY && owner.op==BB_STORE_IDLE && owner.route.active==LOG_NONE);
    return result;
}

static void bind_region(unsigned size,bool fresh,bool writable)
{
    if (fresh) memset(media+MID,0xff,size);
    bind_fake(MID,size,writable);
    assert(open_fake());
    owner=(bb_store_t){.route={.sd=&sd,.region=&region}};
    assert(bb_store_select(&owner,LOG_PRIVATE_REGION));
    if (writable) {
        assert(bb_store_status(&owner).inventory==LOG_IDLE);
        assert(bb_store_prepare(&owner)==LOG_BUSY && owner.op==BB_STORE_SCAN);
        assert(!bb_store_status(&owner).active_file);
        assert(!bb_store_select(&owner,LOG_SD_FILE));
        assert(complete_io(LOG_BUSY)==LOG_OK);
    }
}

static void start_session(void)
{
    const fatlog_io_t *io=owner.route.selected==LOG_SD_FILE ? &sd : &region.blocks;
    assert(bb_session_start(&session,io,&meta,++tick));
    assert(owner.op==BB_STORE_FILE && owner.route.active==owner.route.selected);
    assert(bb_store_status(&owner).active_file==owner.route.selected);
    assert(!bb_store_select(&owner,LOG_SD_FILE));
    assert(bb_store_export(&owner,key,NULL,0)==LOG_INVALID);
    assert(!owner.route.completed.number);
    for (unsigned i=0;i<200000 && session.phase!=BBS_RECORDING;i++)
        bb_session_poll(&session,++tick);
    assert(session.phase==BBS_RECORDING);
}

static void stop_session(bool success)
{
    bb_session_stop(&session);
    for (unsigned i=0;i<2000000 && bb_session_busy(&session);i++) {
        assert(!owner.route.completed.number);
        bb_session_poll(&session,++tick);
    }
    assert(!recorder_active() && owner.op==BB_STORE_IDLE && owner.route.active==LOG_NONE);
    if (success) {
        assert(session.phase==BBS_DONE && session.file.phase==FATLOG_DONE);
        assert(owner.route.completed.number && owner.route.result==LOG_OK);
    } else {
        assert(session.phase==BBS_ERROR && !owner.route.completed.number);
        assert(owner.route.result!=LOG_OK && owner.route.result!=LOG_BUSY);
    }
}

static void feed(unsigned n)
{
    for (unsigned i=0;i<n;i++) {
        flight_log_sample_t item={.iteration=i,.time_us=i*2000};
        assert(recorder_capture(&item));
        bb_session_poll(&session,++tick);
    }
}

static unsigned reference_bytes(unsigned count,bool lowered)
{
    blackbox_metadata_t m=meta;
    m.delta_frames=true;
    m.requested_hz=m.sample_hz;
    if (lowered) { m.sample_hz/=2; m.rate_reason=BB_RATE_REASON_CARD_SLOW; }
    unsigned n=(unsigned)blackbox_header((char *)reference,sizeof reference,&m);
    assert(n);
    blackbox_encoder_state_t enc={0};
    for (unsigned i=0;i<count;i++) {
        flight_log_sample_t item={.iteration=i,.time_us=i*2000};
        size_t used=blackbox_stream_frame(reference+n,sizeof reference-n,&item,&enc);
        assert(used);
        n+=(unsigned)used;
    }
    return n+(unsigned)blackbox_end(reference+n,sizeof reference-n);
}

static unsigned read_record(log_ref_t ref,log_result_t expected)
{
    unsigned pos=0;
    assert(bb_store_export(&owner,ref,NULL,0)==LOG_BUSY);
    assert(!bb_store_status(&owner).active_file && bb_store_status(&owner).operation==BB_STORE_EXPORT);
    assert(!bb_store_select(&owner,LOG_SD_FILE));
    log_result_t result=LOG_BUSY;
    for (unsigned i=0;i<2000000 && result==LOG_BUSY;i++) {
        result=bb_store_poll(&owner,++tick);
        if (owner.reader.chunk) {
            assert(result==LOG_BUSY && pos+owner.reader.chunk<=sizeof output);
            memcpy(output+pos,owner.reader.data,owner.reader.chunk);
            pos+=owner.reader.chunk;
            assert(!owner.route.received && !owner.route.completed.number);
        }
    }
    assert(result==expected && owner.op==BB_STORE_IDLE);
    if (expected==LOG_OK) {
        assert(owner.route.completed.number==ref.number && owner.route.received==pos);
        return pos;
    }
    assert(!owner.route.completed.number && !owner.route.received);
    return 0;
}

static void dump(const char *path,const void *data,size_t size)
{
    FILE *out=fopen(path,"wb");
    assert(out && fwrite(data,1,size,out)==size && !fclose(out));
}

static void generate(bool lowered)
{
    start_session();
    if (lowered) {
        const unsigned depth=recorder_stats()->queue_capacity;
        for (unsigned i=0;i<depth+4;i++) {
            flight_log_sample_t item={.iteration=i,.time_us=i*2000};
            assert(recorder_capture(&item)==(i<depth));
        }
        tick+=BB_RATE_WINDOW_US;
        bb_session_poll(&session,++tick);
        assert(session.rate_lowerings==1);
    } else feed(96);
    stop_session(true);
    assert(session.frames==(lowered ? recorder_stats()->queue_capacity : 96u));
    assert(session.header_hz==session.sample_hz);
    assert(session.file.bytes_written==reference_bytes(session.frames,lowered));
}

static void roundtrip(int argc,char **argv)
{
    owner=(bb_store_t){.route={.sd=&sd}};
    assert(!bb_store_select(&owner,LOG_PRIVATE_REGION) && !owner.route.selected);
    assert(bb_store_select(&owner,LOG_SD_FILE));
    assert(!bb_store_capability(&owner,LOG_SD_FILE).retrieve); /* read through external FAT reader */
    generate(false);
    assert(owner.route.completed.number==1);
    generate(true);
    assert(owner.route.completed.number==2 && !g_card.pending_op);
    int polls=g_card.current_poll_calls;
    if (argc==4) {
        FILE *out=fopen(argv[1],"wb");
        assert(out);
        for (size_t i=0;i<g_card.count;i++) {
            uint8_t lba[4];
            put32(lba,g_card.sector_num[i]);
            assert(fwrite(lba,1,4,out)==4 && fwrite(g_card.data[i],1,B,out)==B);
        }
        assert(!fclose(out));
    }
    bind_region(SIZE,true,true);
    for (unsigned i=0;i<2;i++) {
        generate(i!=0);
        assert(!session.file.filename[0] && owner.route.completed.number==i+1);
        assert(owner.route.completed.lease==77 && owner.route.completed.target==LOG_PRIVATE_REGION);
    }
    assert(chip.pages && log_nor_close(&nor));
    bind_region(SIZE,false,false);
    assert(!bb_store_capability(&owner,LOG_PRIVATE_REGION).record);
    assert(bb_store_prepare(&owner)==LOG_DENIED);
    for (unsigned i=0;i<2;i++) {
        log_ref_t ref=key;
        ref.number+=i;
        unsigned size=read_record(ref,LOG_OK);
        assert(size==reference_bytes(i ? recorder_stats()->queue_capacity : 96u,i!=0));
        assert(!memcmp(reference,output,size));
        if (argc==4) dump(argv[2+i],output,size);
    }
    assert(bb_store_export(&owner,(log_ref_t){LOG_PRIVATE_REGION,1,78},NULL,0)==LOG_INVALID);
    assert(!owner.route.completed.number && !owner.route.received);
    assert(!read_record((log_ref_t){LOG_PRIVATE_REGION,3,77},LOG_NOT_FOUND));
    assert(!chip.enables && g_card.current_poll_calls==polls);
    assert(log_nor_close(&nor));
    puts("PASS real session, FAT and corrected NOR, two records, queue pressure and rate revision, read-only reopen");
}

static void errors(void)
{
    bind_region(SIZE,true,true);
    start_session();
    assert(session.file.phase==FATLOG_WRITING);
    assert(!bb_store_write(&owner,session.sector,B,tick));
    assert(!bb_store_close(&owner,tick));
    stop_session(true);
    assert(!session.frames);
    unsigned size=read_record(key,LOG_OK);
    assert(size==reference_bytes(0,false) && !memcmp(reference,output,size));
    uint8_t saved[SIZE];
    memcpy(saved,media+MID,SIZE);
    start_session();
    feed(9);
    chip.cut=23;
    stop_session(false);
    assert(owner.route.result==LOG_UNCONFIRMED && !memcmp(saved,media+MID,size));
    bind_region(SIZE,false,false);
    assert(read_record(key,LOG_OK)==size);
    assert(!read_record((log_ref_t){LOG_PRIVATE_REGION,2,77},LOG_HELD));
    assert(log_nor_close(&nor));
    bind_region(SIZE,false,false);
    media[MID+12+1]^=1;
    assert(!read_record(key,LOG_HELD));
    assert(!chip.enables && log_nor_close(&nor));
    puts("PASS one-sector backpressure, header-only EOF, torn second record, intact first, corrupt export withheld");

    bind_region(UNIT,true,true);
    if (reference_bytes(0,false)>owner.writer.remaining) {
        assert(!bb_session_start(&session,&region.blocks,&meta,++tick));
        assert(owner.route.result==LOG_TOO_LARGE && !chip.enables && !recorder_active());
        assert(!owner.route.completed.number && log_nor_close(&nor));
        puts("PASS undersized grant refused before the first write");
        bind_region(2*UNIT,true,true);
    }
    start_session();
    feed(64);
    stop_session(false);
    assert(owner.route.result==LOG_FULL && !bb_store_capability(&owner,LOG_PRIVATE_REGION).record);
    assert(log_nor_close(&nor));
    bind_region(SIZE,true,true);
    start_session();
    assert(!bb_store_select(&owner,LOG_SD_FILE));
    chip.owned=false;
    bb_store_status_t status=bb_store_status(&owner);
    assert(!status.region.record && !status.active_file && status.selected==LOG_PRIVATE_REGION);
    chip.owned=true;
    stop_session(false);
    retired();
    puts("PASS space exhausted without false close, corrected provider revocation cannot revive");

    bind_region(SIZE,true,true);
    start_session();
    while (session.file.phase==FATLOG_WRITING) bb_session_poll(&session,++tick);
    assert(session.file.phase==FATLOG_READY);
    assert(!bb_store_close(&owner,++tick));
    bb_session_poll(&session,++tick);
    assert(session.phase==BBS_ERROR && owner.route.result==LOG_INVALID);
    assert(!owner.route.completed.number && log_nor_close(&nor));
    puts("PASS premature closure refused");

    bind_region(SIZE,true,true);
    start_session();
    while (session.file.phase==FATLOG_WRITING) bb_session_poll(&session,++tick);
    assert(session.file.phase==FATLOG_READY);
    session.header[B-1]^=1; /* already submitted suffix outside the deferred prefix */
    assert(!bb_store_rewrite(&owner,(uint8_t *)session.header,++tick));
    bb_session_poll(&session,++tick);
    assert(session.phase==BBS_ERROR && owner.route.result==LOG_INVALID);
    assert(!owner.route.completed.number && log_nor_close(&nor));
    puts("PASS out-of-prefix rewrite refused");

    bind_region(SIZE,true,true);
    start_session();
    /* Wait for an outstanding body write, then simulate external producer failure. */
    for (unsigned i=0;i<200000 && !chip.enables;i++) bb_session_poll(&session,++tick);
    assert(chip.enables && owner.writer.io.pending);
    bb_session_poll(&session,session.started_us-1);
    assert(session.phase==BBS_ERROR && !bb_store_status(&owner).active_file);
    assert(complete_io(LOG_BUSY)==LOG_UNCONFIRMED);
    assert(!owner.route.completed.number && !chip.pending && chip.pages==2);
    assert(log_nor_close(&nor));
    bind_fake(MID,SIZE,true);
    assert(open_fake());
    owner=(bb_store_t){.route={.region=&region}};
    assert(bb_store_select(&owner,LOG_PRIVATE_REGION));
    assert(complete_io(bb_store_prepare(&owner))==LOG_HELD);
    assert(!bb_store_status(&owner).region.record && !chip.enables);
    assert(log_nor_close(&nor));
    puts("PASS producer failure drains just the pending block and never seals");
}

int main(int argc,char **argv)
{
    reset_mock_card(62333952);
    format_mock_fat32_volume(0,62333952,32,2,32,16384,2);
    sd=create_mock_io();
    config_init();
    meta=(blackbox_metadata_t){.sample_hz=500,.loop_hz=1000,.dshot_kbps=300,
        .revision="storage-fixture",.config=config_get()};
    roundtrip(argc,argv);
    errors();
    return 0;
}
