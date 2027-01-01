/* SPDX-License-Identifier: Apache-2.0
 * Included by host_blackbox_nor_f7.c only. Synthetic allocation, never
 * a board default. Use real Blackbox foreground polling for all progress. */
#ifndef OMIT_TEST_GRANT
static const bb_f7_span_t boot_map[]={
    {0,MID,BB_F7_RESERVED},{MID,UNIT,BB_F7_BLACKBOX},{MID+UNIT,CAP-MID-UNIT,BB_F7_RESERVED}
};
const bb_f7_manifest_t bb_f7_boot_manifest={
    .allocation={.board_id="matek_f722_px",.spi=2,.cs=HAL_PIN_PACK(1,12),
                 .sck=HAL_PIN_PACK(1,13),.miso=HAL_PIN_PACK(1,14),.mosi=HAL_PIN_PACK(2,3),
                 .grant={LOG_NOR_W25Q256JV_4019,UINT64_C(0x1023456789abcdef),MID,UNIT,77,true}},
    .spans=boot_map,.count=3
};
const uint32_t bb_f7_boot_timeout_us=12000u;
#endif

static void service_tick(void)
{
    exchange();
    blackbox_cli_poll();
}

static int boot_case(const char *scenario)
{
    /* No foreground work on a guard refusal before admission. */
    g_reboot_req=true; service_tick(); g_reboot_req=false;
    load_failed=true; service_tick(); load_failed=false;
    bl_pending=true; service_tick(); bl_pending=false;
    sd_cli_read_active=true; service_tick(); sd_cli_read_active=false;
    cli_sd.phase=SD_PROBE_MBR; service_tick(); cli_sd.phase=SD_PROBE_IDLE;
    assert(!configs && !bbn && !bbl_attempted && !chip.commands);
    command("blackbox destination","blackbox_nor_state: unbound");
    assert(!bbn_selected);
    if (!strcmp(scenario,"busy")) {
        assert(nor_probe_hw_bind(&passive));
        service_tick();
        assert(bbl_attempted && !bbn && !storage_owner && hw.bound && !chip.commands);
        passive.cancel(NULL);
    } else {
        service_tick();
        assert(bbl_attempted && bbl_owner.init.state==BB_NOR_PROBING);
        assert(!bbn && !bbn_selected && chip.selected);
        if (!strcmp(scenario,"sd")) {
            sd_cli_read_active=true;
            service_tick();
            assert(sd_read_busy() && bbl_owner.init.state==BB_NOR_REFUSED && !storage_owner);
            sd_cli_read_active=false;
        } else {
            for (unsigned n=0;n<100 && bbl_owner.init.state==BB_NOR_PROBING;n++) service_tick();
            assert(bbl_owner.init.state==BB_NOR_VERIFYING && !bbn && !chip.reads);
            if (!strcmp(scenario,"guard")) {
                bl_pending=true;
                service_tick();
                bl_pending=false;
                assert(bbl_owner.init.state==BB_NOR_REFUSED && !bbn && !hw.bound);
                no_competitor();
            } else {
                for (unsigned n=0;n<500 && !bbn;n++) service_tick();
                assert(bbn==&bbl_owner.init.service && !bbn_selected && uid_reads==1);
                command("blackbox destination","blackbox_selected: sd");
                assert(strstr(reply,"blackbox_nor_state: unprepared"));
                for (unsigned i=0;i<20;i++) service_tick();
                assert(!chip.reads && uid_reads==1);
                if (!strcmp(scenario,"scan")) {
                    command("blackbox destination nor","blackbox_selected: nor");
                    command("blackbox nor prepare","scanning");
                    for (unsigned i=0;i<500 && !chip.reads;i++) service_tick();
                    assert(chip.reads==1 && chip.selected && bbn_busy());
                } else assert(!strcmp(scenario,"idle"));
                bb_f7_boot_revoke();
                bb_f7_boot_revoke();
                assert(!hw.bound && !chip.selected);
                service_tick();
                assert(!bbn_busy() && !bbn_available());
                command("blackbox destination","blackbox_nor_bound: no");
                if (bbn_selected) command("blackbox start","refused");
                no_competitor();
            }
        }
    }
    unsigned before=configs,commands=chip.commands;
    for (unsigned i=0;i<20;i++) service_tick();
    assert(!hw.bound && configs==before && commands==chip.commands && !bbn_available());
    assert(!chip.pages && !chip.enables && !chip.pending && !chip.selected);
    printf("PASS boot %s, no retries or writes, owner %zu native bytes\n",scenario,sizeof bbl_owner);
    return 0;
}
