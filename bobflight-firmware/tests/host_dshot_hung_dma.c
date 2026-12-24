/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0
 * F1 hung-DMA latch on the real timer/DMA register model: real dshot.c +
 * arming.c + real hal_tim_dma.c (included below with host MMIO accessors).
 * A burst is started and left mid-frame with the TX DMA never completing.
 *  - busy-dropped writes 1..15 are transient: the burst in flight is left
 *    alone (streams enabled, timers running), DShot stays healthy and armed;
 *  - the 16th consecutive busy-dropped write latches dshot unhealthy, disarms
 *    AND drives the outputs idle: DMA streams disabled (EN=0), timers
 *    disabled (CEN=0), every motor CCR preload and active compare 0;
 *  - later writes (zero commands once latched) leave the outputs idle.
 * Also: a transient run that ends before 16 never stops the outputs, and a
 * DMA error flag (hard fault) still stops on the first frame.
 */
#include "hal/hal.h"
#include "board/board.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <assert.h>
#include "drivers/dshot.h"
#include "flight/arming.h"
static uint32_t tr[2][32], dr[2][64], active[2][4];
static uint32_t *previous;
static unsigned early_high;
static uint32_t core_hz=168000000u;
static struct {uint32_t AHB1ENR,APB1ENR,APB2ENR;} fake_rcc;
static void flush_io(void);
static uint32_t *test_register(uintptr_t base,unsigned offset);
/* Avoid native MMIO and ARM CMSIS in this host-only inclusion of the HAL. */
#define BOBFLIGHT_HAL_F7_PRIV_H
#define HAL_F7_RCC (&fake_rcc)
#define R(base,offset) (*test_register((base),(offset)))
#define __DMB() flush_io()
static uint32_t hal_f7_timclk(bool apb2){return apb2?core_hz:core_hz/2u;}
/* B2 capture coupling (hal_tim_ic.c is not linked here). */
static bool g_tc_wanted;
static unsigned g_quiesce_calls;
bool hal_f7_dshot_ic_tc_irq_wanted(unsigned group){(void)group;return g_tc_wanted;}
void hal_f7_dshot_ic_quiesce(unsigned group){(void)group;g_quiesce_calls++;}
#include "../src/hal/stm32f7/hal_tim_dma.c"

#if defined(BOBFLIGHT_TEST_MATEK_DSHOT)
static board_t board={.board_id="matek_f722_px",.motor_count=4,.motors={
 {HAL_PIN_PACK(2,8),8,3},{HAL_PIN_PACK(2,9),8,4},{HAL_PIN_PACK(1,4),3,1},{HAL_PIN_PACK(1,5),3,2}}};
#else
static board_t board={.board_id="kakute_f7_hdv",.motor_count=4,.motors={
    {HAL_PIN_PACK(1,0),3,3},{HAL_PIN_PACK(1,1),3,4},
    {HAL_PIN_PACK(4,9),1,1},{HAL_PIN_PACK(4,11),1,2}}};
#endif
const board_t *board_get(void){return &board;}
bool board_mmio_permitted(void){return true;}
bool hal_gpio_configure(hal_pin_t p,const hal_gpio_cfg_t *cfg){(void)p;(void)cfg;return true;}

static void flush_io(void){
    if(!previous)return;
    for(unsigned g=0;g<2;g++){
        if(previous==&tr[g][0x14/4] && (*previous&1u)){
            for(unsigned c=0;c<4;c++)active[g][c]=tr[g][(0x34+c*4)/4];
            tr[g][0x24/4]=0;*previous=0; /* write-only UG bit */
        }
        /* Observe any high PWM output during CPU setup, before counter start. */
        if(!(tr[g][0]&1u) && (!advanced[g] || (tr[g][0x44/4]&(1u<<15)))){
            for(unsigned c=0;c<4;c++)
                if((tr[g][0x20/4]&(1u<<(c*4))) && active[g][c]>tr[g][0x24/4])early_high++;
        }
    }
    previous=NULL;
}
static uint32_t *test_register(uintptr_t base,unsigned offset){
    flush_io();uint32_t *result=NULL;
    for(unsigned g=0;g<2;g++){
        if(base==timers[g]){assert(offset<sizeof(tr[g]));result=&tr[g][offset/4];}
        if(base>=dmas[g] && base+offset<dmas[g]+sizeof(dr[g]))result=&dr[g][(base-dmas[g]+offset)/4];
    }
    assert(result);previous=result;return result;
}
static void timed_update(unsigned g){
    for(unsigned c=0;c<4;c++)active[g][c]=tr[g][(0x34+c*4)/4];
    unsigned off=(unsigned)(stream(g)-dmas[g])/4;
    if((tr[g][0x0C/4]&(1u<<8)) && (dr[g][off]&1u)){
        assert(dr[g][off+2]==(uint32_t)(timers[g]+0x4C));
        assert(dr[g][off+1]>=4);
        uint32_t start=(uint32_t)(uintptr_t)&frames[g][0][0];
        unsigned index=(dr[g][off+3]-start)/sizeof(uint16_t);
        assert(index+4<=80);
        for(unsigned c=0;c<4;c++)tr[g][(0x34+c*4)/4]=((uint16_t*)frames[g])[index+c];
        dr[g][off+3]+=4*sizeof(uint16_t);dr[g][off+1]-=4;
        if(!dr[g][off+1])dr[g][off]&=~1u;
    }
}
static uint64_t now_us;
uint64_t hal_micros(void){return now_us;}
uint32_t hal_millis(void){return (uint32_t)(now_us/1000u);}
bool hal_usb_cdc_connected(void){return true;}
bool board_pins_live(void){return true;}
void hal_gpio_init(hal_pin_t p,hal_gpio_mode_t m){(void)p;(void)m;}
void hal_gpio_write(hal_pin_t p,bool v){(void)p;(void)v;}
bool bench_motor_active(void){return false;}
bool dshot_bidir_enabled(void){return false;}
void dshot_telem_arm_listen(unsigned m){(void)m;}
void dshot_telem_arm_listen_all(void){}
void dshot_telem_poll_all(void){}
bool failsafe_active(void){return false;}
static const float rc[16];
const float *rx_channels(void){return rc;}
bool gyro_is_healthy(void){return true;}

#define CHECK(c) do{if(!(c)){fprintf(stderr,"FAIL line %d: %s\n",__LINE__,#c);return 1;}}while(0)
static unsigned en(unsigned g){unsigned off=(unsigned)(stream(g)-dmas[g])/4;return (dr[g][off]&1u)!=0;}
static bool streams_on(void){return en(0)&&en(1);}
static bool timers_on(void){return (tr[0][0]&1u)&&(tr[1][0]&1u);}
static bool outputs_idle(void){
    flush_io();
    for(unsigned g=0;g<2;g++){
        if(en(g))return false;            /* DMA stream still enabled */
        if(tr[g][0]&1u)return false;      /* timer still counting */
        for(unsigned c=0;c<4;c++){
            if(tr[g][(0x34+c*4)/4])return false; /* CCR preload */
            if(active[g][c])return false;        /* CCR active */
        }
    }
    return true;
}
/* Latched and disarmed: commands are zero, so a freshly started burst holds
 * all active compares at 0 until a timed update (none happens while hung). */
static bool active_compares_zero(void){
    flush_io();
    for(unsigned g=0;g<2;g++)for(unsigned c=0;c<4;c++)if(active[g][c])return false;
    return true;
}
static bool compares_frozen_nonzero(void){
    return active[0][motor_cc[0]]||active[0][motor_cc[1]]||active[1][motor_cc[2]]||active[1][motor_cc[3]];
}
static void start_hung_burst(const float *m){
    dshot_write(m); flush_io();
    for(unsigned g=0;g<2;g++)for(unsigned j=0;j<5;j++)timed_update(g);
    flush_io();
}
static const float m[4]={0.5f,0.5f,0.5f,0.5f};
int main(void){
    arming_init(); arming_set_gyro_healthy(true); dshot_init();
    CHECK(dshot_bound_count()==4);
    arming_try_arm();
    CHECK(arming_state()==ARM_ARMED);

    /* Transient run: 5 busy drops, then the burst completes. */
    start_hung_burst(m);
    CHECK(streams_on()&&timers_on()&&compares_frozen_nonzero());
    for(unsigned i=1;i<=5;i++){
        dshot_write(m); flush_io();
        CHECK(streams_on()&&timers_on());
        CHECK(dshot_is_healthy()&&arming_state()==ARM_ARMED);
    }
    for(unsigned g=0;g<2;g++)for(unsigned j=0;j<20;j++)timed_update(g);
    flush_io();
    dshot_write(m); flush_io();
    CHECK(streams_on());
    CHECK(dshot_is_healthy()&&arming_state()==ARM_ARMED);
    for(unsigned g=0;g<2;g++)for(unsigned j=0;j<20;j++)timed_update(g);
    flush_io();

    /* Hung DMA: burst frozen mid-frame. */
    start_hung_burst(m);
    CHECK(streams_on()&&timers_on()&&compares_frozen_nonzero());
    for(unsigned i=1;i<=15;i++){
        dshot_write(m); flush_io();
        /* Transient drops must not tear down the burst in flight. */
        CHECK(streams_on()&&timers_on()&&compares_frozen_nonzero());
        CHECK(dshot_is_healthy()&&arming_state()==ARM_ARMED);
    }
    dshot_write(m); flush_io(); /* 16th consecutive busy drop: latch */
    CHECK(!dshot_is_healthy());
    CHECK(arming_state()!=ARM_ARMED);
    CHECK(outputs_idle());
    /* Later writes request zero (latched): once stop() freed the streams a
     * zero burst may start, as on main; its active compares stay 0. */
    for(unsigned i=17;i<=40;i++){
        dshot_write(m); flush_io();
        CHECK(!dshot_is_healthy());
        CHECK(active_compares_zero());
    }

    /* Hard fault: a DMA error flag still stops on the first frame. */
    dshot_init();
    arming_init(); arming_set_gyro_healthy(true); arming_try_arm();
    start_hung_burst(m);
    for(unsigned g=0;g<2;g++)for(unsigned j=0;j<20;j++)timed_update(g);
    flush_io();
    dshot_write(m); flush_io();
    for(unsigned g=0;g<2;g++)for(unsigned j=0;j<5;j++)timed_update(g);
    flush_io();
    CHECK(streams_on());
    {
        unsigned st=streams[0]; unsigned shift=(st%4==0?0:st%4==1?6:st%4==2?16:22);
        R(dmas[0],st<4?0:4)|=(0x08u<<shift);flush_io();
        dshot_write(m); flush_io();
        CHECK(!dshot_is_healthy());
        CHECK(outputs_idle());
        R(dmas[0],st<4?0:4)&=~(0x08u<<shift);
    }
    puts("PASS: hung DShot DMA rides through 15 busy drops untouched, 16th latches unhealthy + disarm and drives streams off, timers off, CCR=0; hard DMA error still stops");
    return 0;
}
