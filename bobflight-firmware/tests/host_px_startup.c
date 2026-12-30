/* SPDX-License-Identifier: Apache-2.0 */
/* Native-only clock startup fault injection. No peripheral addresses used. */
#include <stdio.h>
#include <string.h>
#include "clock_hw_mock.h"
#define BOBFLIGHT_TARGET_MCU_STM32F722 1
#define BOBFLIGHT_CLOCK_VERIFY_STARTUP 1
#undef BOBFLIGHT_HOST

test_dwt_t test_dwt;
test_debug_t test_debug;
uint32_t test_irq_mask;
bool test_running;
bool board_mmio_permitted(void) { return true; }

static hal_f7_rcc_regs_t r;
static hal_f7_pwr_regs_t power;
static hal_f7_flash_regs_t flash;
static unsigned ticks, switches;
enum fault { OK, NO_HSI, STUCK_PLL, NO_HSE, NO_LOCK, NO_SCALE,
             BAD_FLASH, BAD_DIV, NO_SWITCH, LOST_SCALE, LOST_HSI,
             OD_READY, OD_SWITCH_READY, OD_BEFORE, OD_AFTER, PWR_OFF,
             DIVIDER_BEFORE, USB_AFTER, SOURCE_AFTER, PENDING_HSE };
static enum fault fault;

static hal_f7_rcc_regs_t *observe(void)
{
    const bool external = r.CR & HAL_F7_RCC_CR_HSEON;
    const bool pll = r.CR & HAL_F7_RCC_CR_PLLON;
    const bool selected = (r.CFGR & 3u) == HAL_F7_RCC_CFGR_SW_PLL;
    r.CR &= ~(HAL_F7_RCC_CR_HSIRDY | HAL_F7_RCC_CR_HSERDY | HAL_F7_RCC_CR_PLLRDY);
    if ((r.CR & HAL_F7_RCC_CR_HSION) && fault != NO_HSI &&
        !(fault == LOST_HSI && switches)) r.CR |= HAL_F7_RCC_CR_HSIRDY;
    if (external && fault != NO_HSE && fault != PENDING_HSE) r.CR |= HAL_F7_RCC_CR_HSERDY;
    if ((pll && fault != NO_LOCK) || fault == STUCK_PLL) r.CR |= HAL_F7_RCC_CR_PLLRDY;
    if (selected && !(r.CFGR & HAL_F7_RCC_CFGR_SWS_Msk)) switches++;
    /* A pending HSE request cannot complete with HSE off. Keep the
     * previous PLL status until startup explicitly reselects HSI. */
    const bool pending = fault == PENDING_HSE && switches && !external && pll &&
        (r.CFGR & HAL_F7_RCC_CFGR_SWS_Msk) == HAL_F7_RCC_CFGR_SWS_PLL &&
        (selected || (r.CFGR & 3u) == 1u);
    r.CFGR &= ~HAL_F7_RCC_CFGR_SWS_Msk;
    if (selected && fault != NO_SWITCH) r.CFGR |= HAL_F7_RCC_CFGR_SWS_PLL;
    if (pending) r.CFGR = (r.CFGR & ~3u) | 1u | HAL_F7_RCC_CFGR_SWS_PLL;
    /* Synthetic mismatches after the initial PLLCFGR write/readback. */
    if (pll && fault == DIVIDER_BEFORE) r.PLLCFGR |= 1u << 16;
    if (selected && fault == USB_AFTER) r.PLLCFGR |= 1u << 27;
    if (selected && fault == SOURCE_AFTER)
        r.PLLCFGR = (r.PLLCFGR & ~HAL_F7_RCC_PLLCFGR_PLLSRC_HSE) |
                    (external ? 0u : HAL_F7_RCC_PLLCFGR_PLLSRC_HSE);
    if (pll && fault == BAD_DIV) r.CFGR |= 1u << 7;
    if (fault == BAD_FLASH) flash.ACR = 0;
    power.CSR1 = pll && fault != NO_SCALE &&
        !(selected && (fault == LOST_SCALE || fault == LOST_HSI)) ?
        HAL_F7_PWR_CSR1_VOSRDY : 0;
    if (fault == OD_READY || (fault == OD_BEFORE && pll && !selected))
        power.CSR1 |= HAL_F7_PWR_CSR1_ODRDY;
    if (fault == OD_SWITCH_READY || (fault == OD_AFTER && selected))
        power.CSR1 |= HAL_F7_PWR_CSR1_ODSWRDY;
    if (fault == PWR_OFF) r.APB1ENR &= ~HAL_F7_RCC_APB1ENR_PWREN;
    return &r;
}

#undef HAL_F7_RCC
#undef HAL_F7_PWR
#undef HAL_F7_FLASH
#define HAL_F7_RCC observe()
#define HAL_F7_PWR (&power)
#define HAL_F7_FLASH (&flash)
#define SysTick_Config(v) (ticks = (v))
#include "hal/stm32f7/hal_clock.c"

static int check(enum fault f, unsigned hz, const char *source, bool attempted)
{
    fault = f;
    r = (hal_f7_rcc_regs_t){ .CR = HAL_F7_RCC_CR_PLLON,
        .CFGR = HAL_F7_RCC_CFGR_SW_PLL | HAL_F7_RCC_CFGR_SWS_PLL };
    power.CR1 = flash.ACR = ticks = switches = test_irq_mask = 0;
    hal_clock_init(8);
    if (SystemCoreClock != hz || strcmp(hal_clock_usb_src(), source) ||
        ticks != hz / 1000u || test_irq_mask != 0 || hal_core_clock_hz() != hz || !!switches != attempted ||
        (hz == 16000000u && (r.CFGR & 15u || r.CR & HAL_F7_RCC_CR_PLLON))) {
        fprintf(stderr, "fault %d: %u %s ticks=%u switches=%u mask=%u\n",
                f, SystemCoreClock, hal_clock_usb_src(), ticks, switches, test_irq_mask);
        return 1;
    }
    return 0;
}

static int probe(enum fault f, uint32_t inherited, unsigned hz, unsigned attempts)
{
    fault = f;
    r = (hal_f7_rcc_regs_t){0};
    power.CR1 = inherited;
    power.CSR1 = flash.ACR = ticks = switches = test_irq_mask = 0;
    hal_clock_init(8);
    printf("probe %d inherited=%08x source=%s Hz=%u reload=%u switches=%u\n",
           f, inherited, hal_clock_usb_src(), hal_core_clock_hz(), ticks, switches);
    return hal_core_clock_hz() != hz || ticks != hz / 1000u || test_irq_mask ||
           switches != attempts || strcmp(hal_clock_usb_src(), hz ? "hse-pll" : "unknown") ||
           (power.CR1 & (HAL_F7_PWR_CR1_ODEN | HAL_F7_PWR_CR1_ODSWEN)) != inherited;
}

int main(void)
{
    int failed = check(OK, 168000000, "hse-pll", true);
    failed += check(NO_HSE, 168000000, "hsi-pll", true);
    failed += check(NO_HSI, 0, "unknown", false);
    failed += check(STUCK_PLL, 0, "unknown", false);
    failed += check(LOST_HSI, 0, "unknown", true);
    for (int f = NO_LOCK; f <= LOST_SCALE; ++f)
        failed += check(f, 16000000, "hsi-raw", f >= NO_SWITCH);
    if (!failed) puts("PASS 11 PX startup cases");
    const uint32_t both = HAL_F7_PWR_CR1_ODEN | HAL_F7_PWR_CR1_ODSWEN;
    failed += probe(OK, 0, 168000000, 1);
    failed += probe(OK, HAL_F7_PWR_CR1_ODEN, 0, 0);
    failed += probe(OK, both, 0, 0);
    failed += probe(NO_HSE, both, 0, 0);
    failed += probe(NO_LOCK, both, 0, 0);
    failed += probe(NO_HSI, both, 0, 0);
    if (!failed) puts("PASS six original probe inputs");
    failed += probe(OK, HAL_F7_PWR_CR1_ODSWEN, 0, 0);
    failed += probe(OD_READY, 0, 0, 0);
    failed += probe(OD_SWITCH_READY, 0, 0, 0);
    failed += probe(OD_BEFORE, 0, 0, 0);
    failed += probe(OD_AFTER, 0, 0, 1);
    failed += probe(PWR_OFF, 0, 0, 0);
    if (!failed) puts("PASS six additional refusal probes");
    failed += check(DIVIDER_BEFORE, 16000000, "hsi-raw", false);
    failed += check(USB_AFTER, 16000000, "hsi-raw", true);
    failed += check(SOURCE_AFTER, 16000000, "hsi-raw", true);
    if (!failed) puts("PASS three late PLL mismatches");
    failed += check(PENDING_HSE, 16000000, "hsi-raw", true);
    if (!failed) puts("PASS pending HSE request during HSI-PLL fallback");
    return failed;
}
