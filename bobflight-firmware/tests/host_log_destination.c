/* SPDX-License-Identifier: Apache-2.0
 * Reuse the two real providers' native fixtures without changing either suite. */
#define main fatlog_suite_main
#include "host_fat32_log.c"
#undef main
#define main store_suite_main
#include "host_log_store.c"
#undef main
#include "storage/log_destination.h"

static const log_ref_t create={LOG_SD_FILE,0,0}, one={LOG_PRIVATE_REGION,1,7},
                       two={LOG_PRIVATE_REGION,2,7};
static uint8_t output[sizeof second];
static unsigned file_calls;

/* Test double limited to the first file of this specific synthetic volume. */
static log_result_t fixture_file(void *ctx, uint32_t id, uint8_t *out, uint32_t size, uint32_t *n)
{
    assert(ctx==&g_card && !g_card.pending_op);
    if (++file_calls%2) return LOG_BUSY;
    if (id==3) { *n=size+1; return LOG_OK; } /* bad provider */
    if (id!=1) return LOG_NOT_FOUND;
    uint8_t *dir=get_mock_sector(32800,false);
    assert(dir && !memcmp(dir,"BFL00001BBL",11) && dir[26]==3 && dir[27]==0);
    assert(get32(dir+28)==sizeof second);
    if (size<sizeof second) return LOG_SHORT_BUFFER;
    for (unsigned i=0;i<sizeof second;i++) out[i]=get_mock_sector(32832+i/S,false)[i%S];
    *n=sizeof second;
    return LOG_OK;
}

static log_result_t drain(log_destination_t *d, log_result_t result)
{
    assert(result==LOG_BUSY && d->active==d->selected && d->active!=LOG_NONE);
    assert(d->completed.target==LOG_NONE && !d->received);
    for (uint64_t now=1;result==LOG_BUSY;now++) {
        assert(now<5000);
        result=log_destination_poll(d,now);
    }
    assert(d->active==LOG_NONE && log_destination_poll(d,5001)==result);
    if (result!=LOG_OK && result!=LOG_ALREADY_RECORDED)
        assert(!d->received && d->completed.target==LOG_NONE);
    return result;
}

int main(void)
{
    reset_mock_card(62333952);
    format_mock_fat32_volume(0,62333952,32,2,32,16384,2);
    for (unsigned i=0;i<sizeof second;i++) second[i]=(uint8_t)(i*29+7);
    fake_t m;
    reopen(&m,NULL);
    log_region_t r=region(&m);
    fatlog_io_t io=create_mock_io();
    log_destination_t sd={.sd=&io}, d={.sd=&io,.read_file=fixture_file,.region=&r};
    assert(!log_capability(&sd,LOG_PRIVATE_REGION).record);
    assert(log_select(&sd,LOG_SD_FILE) && !log_capability(&sd,LOG_SD_FILE).retrieve);
    assert(log_retrieve(&sd,(log_ref_t){LOG_SD_FILE,1,0},output,sizeof output)==LOG_DENIED);
    assert(!log_select(&sd,LOG_PRIVATE_REGION) && sd.selected==LOG_NONE);
    assert(log_record(&sd,create,first,sizeof first,0)==LOG_INVALID);
    assert(!g_card.pending_op && !g_card.current_poll_calls);
    log_region_t alias=r;
    alias.blocks.ctx=io.ctx;
    log_destination_t conflict={.sd=&io,.region=&alias};
    assert(!log_select(&conflict,LOG_PRIVATE_REGION) && !log_select(&conflict,LOG_SD_FILE));
    puts("PASS SD-only binding, independent file reader, no implicit fallback, shared context refused");

    assert(log_select(&d,LOG_SD_FILE));
    assert(log_record(&d,create,second,sizeof second,0)==LOG_BUSY);
    assert(!log_select(&d,LOG_PRIVATE_REGION));
    assert(log_record(&d,one,first,sizeof first,0)==LOG_INVALID);
    assert(log_retrieve(&d,one,output,sizeof output)==LOG_INVALID);
    assert(d.active==LOG_SD_FILE && drain(&d,d.result)==LOG_OK);
    log_ref_t file=d.completed;
    assert(file.target==LOG_SD_FILE && file.number==1 && !file.lease && !m.writes);
    assert(!strcmp(d.work.file.fs.filename,"BFL00001.BBL"));
    assert(!get_mock_sector(32834,false)[1] && !get_mock_sector(32834,false)[511]);
    assert(drain(&d,log_record(&d,create,first,sizeof first,0))==LOG_OK);
    assert(d.completed.number==2 && file_calls==0);
    assert(drain(&d,log_retrieve(&d,file,output,sizeof output))==LOG_OK);
    assert(d.received==sizeof second && !memcmp(output,second,sizeof second));
    assert(drain(&d,log_retrieve(&d,file,output,1))==LOG_SHORT_BUFFER);
    assert(drain(&d,log_retrieve(&d,(log_ref_t){LOG_SD_FILE,3,0},output,1))==LOG_IO_ERROR);
    assert(drain(&d,log_retrieve(&d,(log_ref_t){LOG_SD_FILE,4,0},output,1))==LOG_NOT_FOUND);
    assert(log_record(&d,file,first,sizeof first,0)==LOG_INVALID);
    assert(!m.writes && !m.dest && file_calls==8);
    puts("PASS real FAT writer, short final sector, unique names, busy pin, file reader and errors");

    int sd_polls=g_card.current_poll_calls;
    assert(log_select(&d,LOG_PRIVATE_REGION));
    assert(log_record(&d,(log_ref_t){LOG_PRIVATE_REGION,1,8},first,sizeof first,0)==LOG_DENIED);
    assert(log_retrieve(&d,file,output,sizeof output)==LOG_INVALID);
    assert(drain(&d,log_record(&d,one,first,sizeof first,0))==LOG_OK);
    assert(d.completed.target==one.target && d.completed.number==1 && d.completed.lease==7);
    assert(drain(&d,log_record(&d,one,first,sizeof first,0))==LOG_ALREADY_RECORDED);
    assert(drain(&d,log_record(&d,two,second,sizeof second,0))==LOG_OK);
    assert(drain(&d,log_record(&d,(log_ref_t){LOG_PRIVATE_REGION,3,7},first,sizeof first,0))==LOG_FULL);
    assert(drain(&d,log_retrieve(&d,two,output,sizeof output))==LOG_OK);
    assert(d.received==sizeof second && !memcmp(output,second,sizeof second));
    assert(log_retrieve(&d,file,output,sizeof output)==LOG_INVALID && !d.received);
    assert(m.writes==COUNT && g_card.current_poll_calls==sd_polls && file_calls==8);
    puts("PASS lease and key separation, LL02 retry, full, exact retrieval, no SD access");

    log_region_t ro=r;
    ro.blocks.write=NULL;
    log_destination_t reader={.region=&ro};
    assert(log_select(&reader,LOG_PRIVATE_REGION));
    assert(!log_capability(&reader,LOG_PRIVATE_REGION).record);
    assert(log_record(&reader,one,first,sizeof first,0)==LOG_DENIED);
    assert(drain(&reader,log_retrieve(&reader,two,output,1))==LOG_SHORT_BUFFER);
    m.bytes[sizeof m.bytes-1]^=1;
    assert(drain(&reader,log_retrieve(&reader,two,output,sizeof output))==LOG_HELD);
    assert(drain(&reader,log_retrieve(&reader,one,output,sizeof output))==LOG_OK);
    assert(reader.received==sizeof first && !memcmp(output,first,sizeof first));
    assert(log_retrieve(&d,one,output,sizeof output)==LOG_BUSY);
    assert(log_destination_poll(&d,0)==LOG_BUSY && m.dest);
    m.owned=false;
    assert(drain(&d,d.result)==LOG_DENIED && !m.dest);
    assert(!log_capability(&d,LOG_PRIVATE_REGION).retrieve && d.selected==LOG_PRIVATE_REGION);
    assert(log_record(&d,two,second,sizeof second,0)==LOG_DENIED);
    assert(g_card.current_poll_calls==sd_polls && file_calls==8 && !g_card.pending_op);
    puts("PASS read-only, damaged suffix, prefix retained, revocation drains and refuses");

    reopen(&m,NULL);
    d=(log_destination_t){.sd=&io,.region=&r};
    assert(log_select(&d,LOG_PRIVATE_REGION));
    m.budget=S+3;
    assert(drain(&d,log_record(&d,one,first,sizeof first,0))==LOG_UNCONFIRMED);
    assert(drain(&d,log_record(&d,one,first,sizeof first,0))==LOG_HELD);
    assert(g_card.current_poll_calls==sd_polls && !g_card.pending_op);
    assert(log_select(&d,LOG_SD_FILE));
    g_card.fail_read_sector=0;
    assert(log_record(&d,create,first,sizeof first,0)==LOG_IO_ERROR);
    assert(d.active==LOG_NONE && !d.completed.number && d.sd_failed);
    assert(!log_select(&d,LOG_PRIVATE_REGION) && m.writes==2);
    puts("PASS torn region write held, SD provider failure retires session, no cross-write");
    g_card.fail_read_sector=UINT32_MAX;
    assert(log_select(&sd,LOG_SD_FILE));
    assert(log_record(&sd,create,first,sizeof first,0)==LOG_BUSY && g_card.pending_op);
    assert(log_destination_poll(&sd,3000001)==LOG_IO_ERROR && g_card.pending_op);
    assert(!log_select(&sd,LOG_SD_FILE) && !log_capability(&sd,LOG_SD_FILE).record);
    assert(mock_poll(&g_card,3000002)==1 && !g_card.pending_op); /* owner drains */
    puts("PASS FAT timeout blocks workspace reuse while the fake still owns a buffer");
    return 0;
}
