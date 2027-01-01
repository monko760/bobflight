/* SPDX-License-Identifier: Apache-2.0
 * Included by blackbox_cli.h. One foreground owner. Selection is volatile,
 * initially SD. No platform registers a writable device by default. */
#ifndef BOBFLIGHT_BLACKBOX_LOG_CLI_H
#define BOBFLIGHT_BLACKBOX_LOG_CLI_H
#include "storage/blackbox_nor.h"

static bb_nor_service_t *bbn;
static bool bbn_selected,bbn_cancel,bbn_chunk,bbn_open;
static uint32_t bbn_token,bbn_offset,bbn_record;
static uint64_t bbn_contact;

bool blackbox_cli_bind_nor(bb_nor_service_t *p)
{
    if (bbn || !p || bbl_file_busy() || sd_read_busy() || sd_probe_busy(&cli_sd) ||
        !p->sink.start || !p->sink.poll || !p->sink.write || !p->sink.rewrite || !p->sink.close ||
        !p->status || !p->prepare || !p->fetch || !p->poll || !p->cancel_read ||
        p->sink.ctx!=&p->store || p->store.route.region!=&p->region ||
        p->store.route.selected!=LOG_PRIVATE_REGION || p->store.op!=BB_STORE_IDLE ||
        !p->status(&p->store).region.retrieve) return false;
    bbn=p;
    return true;
}

static bool bbn_busy(void)
{
    return bbn && (bbn_open || bbn->store.op!=BB_STORE_IDLE);
}

static bool bbn_available(void)
{
    return bbn && bbn->status(&bbn->store).region.retrieve;
}

static bool bbn_prepared(void)
{
    log_result_t r=bbn->store.inventory;
    /* Header admission can find too little space for a new session.
     * An earlier sealed prefix remains readable even in that case. */
    return r==LOG_OK || r==LOG_HELD || r==LOG_FULL || r==LOG_TOO_LARGE;
}

static bool bbn_can_start(void)
{
    return bbn && bbn->store.inventory==LOG_OK && !bbn_busy() &&
           bbn->status(&bbn->store).region.record;
}

static const char *bbn_state(bool bound)
{
    if (!bbn) return "unbound";
    if (!bound) return "unavailable";
    if (bbn_cancel) return "cancelling";
    if (bbn_open) return "reading";
    if (bbn->store.op==BB_STORE_FILE) return "file";
    switch (bbn->store.inventory) {
    case LOG_IDLE: return "unprepared";
    case LOG_BUSY: return "scanning";
    case LOG_TOO_LARGE:
    case LOG_FULL: return "full";
    case LOG_HELD: return "held";
    case LOG_OK: return bbn->region.blocks.write ? "ready" : "read-only";
    default: return "error";
    }
}

static void bbn_status(void)
{
    const board_t *board=board_get();
    char out[512],count[16]="unknown";
    bool bound=bbn_available();
    const char *state=bbn_state(bound);
    if (bound && bbn_prepared())
        snprintf(count,sizeof count,"%lu",(unsigned long)bbn->store.writer.records);
    snprintf(out,sizeof out,"blackbox_dest_api: 1\r\nblackbox_selected: %s\r\n"
        "blackbox_destination_active: %s\r\nblackbox_sd_declared: %s\r\n"
        "blackbox_nor_bound: %s\r\nblackbox_nor_write_grant: %s\r\n"
        "blackbox_nor_state: %s\r\nblackbox_nor_records: %s\r\n"
        "blackbox_nor_region_bytes: %lu\r\nblackbox_end: 1\r\n",
        bbn_selected?"nor":"sd",bbl_file_busy()?(bbn_selected?"nor":"sd"):"none",
        board && board->sd_spi_bus?"yes":"no",bound?"yes":"no",
        bound && bbn->region.blocks.write?"yes":"no",state,count,
        bound?(unsigned long)(bbn->region.blocks.sectors*FATLOG_SECTOR_SIZE):0ul);
    cli_write_str(out);
}

static void bbn_abort(void)
{
    bbn_open=bbn_chunk=false;
    bbn_cancel=bbn && (bbn->store.op==BB_STORE_SCAN || bbn->store.op==BB_STORE_EXPORT);
}

static bool bbn_guard(uint64_t now)
{
    /* Inactivity limit applies to a pull, not the initial inventory. */
    return !bbn_cancel && sd_cli_guard() && !persist_dirty() && bbn_available() &&
           (!bbn_open || (now>=bbn_contact && now-bbn_contact<=3000000u));
}

static void bbn_poll(uint64_t now)
{
    bb_store_t *b=&bbn->store;
    if (b->op==BB_STORE_FILE) { /* retire a failed producer */
        bbn->poll(b,now);
        return;
    }
    if (!bbn_guard(now)) {
        bbn_abort();
        if (bbn_cancel) bbn->cancel_read(b,now);
        if (b->op==BB_STORE_IDLE) bbn_cancel=false;
        return;
    }
    if (bbn_chunk || b->op==BB_STORE_IDLE) return;
    bool scan=b->op==BB_STORE_SCAN;
    log_result_t r=bbn->poll(b,now);
    if (scan) {
        if (r==LOG_HELD) b->writer.records=b->writer.io.records;
    } else if (r==LOG_BUSY && b->reader.chunk) bbn_chunk=true;
    else if (r!=LOG_BUSY && r!=LOG_OK) {
        /* Do not keep advertising an ordinal the reader just disproved. */
        if (r==LOG_HELD || r==LOG_NOT_FOUND) {
            b->inventory=LOG_HELD;
            b->writer.records=b->reader.io.records;
        }
        bbn_abort();
    }
}

static bool bbn_refuse(void)
{
    cli_write_str("blackbox refused: invalid, unavailable, unsafe or busy log request\r\nblackbox_end: 1\r\n");
    return true;
}

/* Never release provisional bytes as a file without verified + exact total,
 * ordered offset/length, token, ordinal, per-chunk CRC and LL02 record CRC.
 * Tokens are scoped to one connection/boot. No transport acknowledgement. */
static void bbn_reply(const char *state)
{
    char out[200];
    snprintf(out,sizeof out,"blackbox_data_api: 1\r\nblackbox_data_state: %s\r\n"
        "blackbox_token: %lu\r\nblackbox_record: %lu\r\nblackbox_offset: %lu\r\n",
        state,(unsigned long)bbn_token,(unsigned long)bbn_record,(unsigned long)bbn_offset);
    cli_write_str(out);
}

static bool bbn_next(const char *args)
{
    char token[11],out[128];
    const char *space=strchr(args,' ');
    uint32_t id,offset;
    if (!bbn_open || !space || space-args>10) return bbn_refuse();
    memcpy(token,args,space-args);
    token[space-args]=0;
    uint64_t now=hal_micros();
    if (!bbn_guard(now)) { bbn_abort();return bbn_refuse(); }
    if (!sd_parse_sector(token,&id) || id!=bbn_token ||
        !sd_parse_sector(space+1,&offset) || offset!=bbn_offset) return bbn_refuse();
    bbn_contact=now;
    bb_store_t *b=&bbn->store;
    if (bbn_chunk) {
        const uint8_t *p=b->reader.data;
        uint32_t n=b->reader.chunk;
        if (!p || !n || n>512 || n>UINT32_MAX-offset) { bbn_abort();return bbn_refuse(); }
        bbn_reply("provisional");
        snprintf(out,sizeof out,"blackbox_length: %lu\r\nblackbox_data_crc32: %08X\r\nblackbox_data_hex: ",
            (unsigned long)n,(unsigned)sd_cli_crc32(p,n));
        cli_write_str(out);
        static const char digits[]="0123456789ABCDEF";
        char hex[1025];
        for (unsigned i=0;i<n;i++) { hex[2*i]=digits[p[i]>>4];hex[2*i+1]=digits[p[i]&15]; }
        hex[2*n]=0;
        cli_write_str(hex);
        cli_write_str("\r\n");
        bbn_offset+=n;
        bbn_chunk=false;
    } else if (b->op==BB_STORE_EXPORT) bbn_reply("pending");
    else {
        bbn_open=false;
        if (b->route.result!=LOG_OK || b->route.completed.number!=bbn_record ||
            b->route.completed.lease!=bbn->region.lease || !offset ||
            b->route.received!=offset) return bbn_refuse();
        bbn_reply("verified");
        snprintf(out,sizeof out,"blackbox_record_crc32: %08X\r\n",(unsigned)~b->reader.io.crc);
        cli_write_str(out);
    }
    cli_write_str("blackbox_end: 1\r\n");
    return true;
}

static bool bbn_family(const char *line)
{
    return !strncmp(line,"blackbox nor ",13) || !strncmp(line,"blackbox destination",20);
}

static bool bbn_command(const char *line)
{
    if (!bbn_family(line)) return false;
    if (!strcmp(line,"blackbox destination")) { bbn_status();return true; }
    if (!strcmp(line,"blackbox nor cancel")) {
        if (!bbn_busy() || bbn->store.op==BB_STORE_FILE) return bbn_refuse();
        bbn_abort();
        cli_write_str("blackbox_data_state: discarded\r\nblackbox_end: 1\r\n");
        return true;
    }
    if (!strncmp(line,"blackbox nor next ",18)) return bbn_next(line+18);
    if (bbl_file_busy() || bbn_busy() || sd_read_busy() || sd_probe_busy(&cli_sd) ||
        !sd_cli_guard() || persist_dirty()) return bbn_refuse();
    if (!strcmp(line,"blackbox destination sd")) bbn_selected=false;
    else if (!bbn_available()) return bbn_refuse();
    else if (!strcmp(line,"blackbox destination nor")) bbn_selected=true;
    else if (!bbn_selected) return bbn_refuse();
    else if (!strcmp(line,"blackbox nor prepare")) {
        if (bbn->store.inventory!=LOG_IDLE || bbn->prepare(&bbn->store)!=LOG_BUSY)
            return bbn_refuse();
    } else if (!strncmp(line,"blackbox nor open ",18)) {
        uint32_t id;
        if (!bbn_prepared() || !sd_parse_sector(line+18,&id) || !id ||
            id>bbn->store.writer.records || bbn_token==UINT32_MAX ||
            bbn->fetch(&bbn->store,(log_ref_t){LOG_PRIVATE_REGION,id,bbn->region.lease},NULL,0)!=LOG_BUSY)
            return bbn_refuse();
        bbn_contact=hal_micros();
        ++bbn_token;
        bbn_record=id;
        bbn_offset=0;
        bbn_open=true;
        bbn_reply("pending");
        cli_write_str("blackbox_end: 1\r\n");
        return true;
    } else return bbn_refuse();
    bbn_status();
    return true;
}
#endif
