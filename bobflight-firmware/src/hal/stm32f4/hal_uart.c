/*
 * Copyright 2026 Robert Leclercq
 * SPDX-License-Identifier: Apache-2.0
 *
 * STM32F405 serial receiver (RM0090 section 30). SR/DR peripheral, not the F7
 * ISR/ICR/RDR/TDR one: reading SR then DR is what clears PE/FE/NF/ORE.
 * IRQ RX ring keeps CRSF bytes across USB work; TX is a TXE-interrupt ring.
 */
#include "hal_f4_priv.h"
#include "board/board.h"

typedef struct { volatile uint32_t SR, DR, BRR, CR1, CR2, CR3, GTPR; } uart_regs_t;
_Static_assert(offsetof(uart_regs_t, CR1) == 0x0Cu, "USART CR1 offset");

#define SR_ERRORS 0x0Fu       /* PE, FE, NF, ORE */
#define SR_RXNE   (1u << 5)
#define SR_TXE    (1u << 7)
#define CR1_RE    (1u << 2)
#define CR1_TE    (1u << 3)
#define CR1_RXNEIE (1u << 5)
#define CR1_TXEIE (1u << 7)
#define CR1_UE    (1u << 13)
#define RX_MASK   511u
#define TX_MASK   63u

struct hal_uart {
    uart_regs_t *r;
    volatile uint16_t head, tail;
    volatile uint32_t errors;
    uint8_t ring[RX_MASK + 1u];
    volatile uint16_t txhead, txtail;
    uint8_t txring[TX_MASK + 1u];
    IRQn_Type irq;
    bool open;
};
static hal_uart_t port;

/* DS8626 table 9. scripts/board_def.py F405_UART_ROUTES mirrors this table. */
#define PIN(p, n) HAL_PIN_PACK(p##u, n##u)
static const struct { uint8_t uart; hal_pin_t tx, rx; } k_uart_pins[] = {
    {1, PIN(0, 9), PIN(0, 10)},  {1, PIN(1, 6), PIN(1, 7)},
    {2, PIN(0, 2), PIN(0, 3)},   {2, PIN(3, 5), PIN(3, 6)},
    {3, PIN(1, 10), PIN(1, 11)}, {3, PIN(2, 10), PIN(2, 11)}, {3, PIN(3, 8), PIN(3, 9)},
    {4, PIN(0, 0), PIN(0, 1)},   {4, PIN(2, 10), PIN(2, 11)},
    {5, PIN(2, 12), PIN(3, 2)},
    {6, PIN(2, 6), PIN(2, 7)},   {6, PIN(6, 14), PIN(6, 9)},
};
#undef PIN

static const struct { uint32_t base; uint8_t irq, bit, af; bool apb2; } k_uart[7] = {
    [1] = {0x40011000u, USART1_IRQn, 4, 7, true},
    [2] = {0x40004400u, USART2_IRQn, 17, 7, false},
    [3] = {0x40004800u, USART3_IRQn, 18, 7, false},
    [4] = {0x40004C00u, UART4_IRQn, 19, 8, false},
    [5] = {0x40005000u, UART5_IRQn, 20, 8, false},
    [6] = {0x40011400u, USART6_IRQn, 5, 8, true},
};

static bool pin_ok(unsigned uart, hal_pin_t pin, bool tx)
{
    for (unsigned i = 0; i < sizeof k_uart_pins / sizeof k_uart_pins[0]; i++) {
        if (k_uart_pins[i].uart == uart && (tx ? k_uart_pins[i].tx : k_uart_pins[i].rx) == pin) {
            return true;
        }
    }
    return false;
}

static void receiver_irq(void)
{
    if (!port.open) {
        return;
    }
    const uint32_t status = port.r->SR;
    if (status & (SR_RXNE | SR_ERRORS)) {
        const uint8_t b = (uint8_t)port.r->DR; /* completes the SR+DR error clear */
        if (status & SR_ERRORS) {
            port.errors++;
        } else {
            const uint16_t next = (port.head + 1u) & RX_MASK;
            if (next != port.tail) {
                port.ring[port.head] = b;
                __DMB();
                port.head = next;
            } else {
                port.errors++;
            }
        }
    }
    if ((status & SR_TXE) && (port.r->CR1 & CR1_TXEIE)) {
        if (port.txtail == port.txhead) {
            port.r->CR1 &= ~CR1_TXEIE;
        } else {
            port.r->DR = port.txring[port.txtail];
            port.txtail = (port.txtail + 1u) & TX_MASK;
        }
    }
}

hal_uart_t *hal_uart_open_cfg(const hal_uart_cfg_t *cfg)
{
    if (!cfg || !hal_f4_board_ok() || !cfg->baud || cfg->instance < 1u || cfg->instance > 6u ||
        !pin_ok(cfg->instance, cfg->rx, false) ||
        (hal_pin_valid(cfg->tx) && !pin_ok(cfg->instance, cfg->tx, true))) {
        return 0;
    }
    const unsigned n = cfg->instance;
    const uint32_t brr = (hal_f4_pclk(k_uart[n].apb2) + cfg->baud / 2u) / cfg->baud;
    if (brr < 16u || brr > 0xFFFFu) { /* USARTDIV >= 1 with 16x oversampling */
        return 0;
    }
    if (port.open) {
        NVIC_DisableIRQ(port.irq);
        port.open = false;
        port.r->CR1 = 0;
    }
    if (k_uart[n].apb2) {
        HAL_F4_RCC->APB2ENR |= 1u << k_uart[n].bit;
        (void)HAL_F4_RCC->APB2ENR;
    } else {
        HAL_F4_RCC->APB1ENR |= 1u << k_uart[n].bit;
        (void)HAL_F4_RCC->APB1ENR;
    }
    port.r = (uart_regs_t *)(uintptr_t)k_uart[n].base;
    port.irq = (IRQn_Type)k_uart[n].irq;
    port.r->CR1 = 0;
    const hal_gpio_cfg_t af = {HAL_GPIO_AF, HAL_GPIO_PULL_UP, HAL_GPIO_SPEED_HIGH, k_uart[n].af};
    if (!hal_gpio_configure(cfg->rx, &af) || (hal_pin_valid(cfg->tx) && !hal_gpio_configure(cfg->tx, &af))) {
        return 0;
    }
    port.r->CR2 = 0; /* 1 stop bit */
    port.r->CR3 = 0; /* no DMA, no flow control */
    port.r->BRR = brr;
    port.head = port.tail = 0;
    port.txhead = port.txtail = 0;
    port.errors = 0;
    port.r->CR1 = CR1_UE | CR1_TE | CR1_RE;
    (void)port.r->SR;
    (void)port.r->DR;
    port.open = true;
    port.r->CR1 |= CR1_RXNEIE;
    NVIC_ClearPendingIRQ(port.irq);
    NVIC_SetPriority(port.irq, 2);
    NVIC_EnableIRQ(port.irq);
    return &port;
}

hal_uart_t *hal_uart_open(unsigned instance, uint32_t baud)
{
    const board_t *b = board_get();
    const hal_uart_cfg_t cfg = {instance, baud, b->rx_pin, b->tx_pin};
    return hal_uart_open_cfg(&cfg);
}

size_t hal_uart_read(hal_uart_t *u, uint8_t *buf, size_t maxlen)
{
    size_t n = 0;
    if (!u || !u->open || !buf) {
        return 0;
    }
    while (n < maxlen && u->tail != u->head) {
        buf[n++] = u->ring[u->tail];
        __DMB();
        u->tail = (u->tail + 1u) & RX_MASK;
    }
    return n;
}

/* Never waits: queue the whole buffer or nothing; the TXE interrupt sends it. */
size_t hal_uart_write(hal_uart_t *u, const uint8_t *buf, size_t len)
{
    if (!u || !u->open || !buf || !len) {
        return 0;
    }
    uint16_t head = u->txhead;
    if (len > ((u->txtail - head - 1u) & TX_MASK)) {
        return 0;
    }
    for (size_t n = 0; n < len; n++) {
        u->txring[head] = buf[n];
        head = (head + 1u) & TX_MASK;
    }
    /* Publish and enable TXEIE together: CR1 is also modified by the interrupt. */
    const uint32_t mask = __get_PRIMASK();
    __disable_irq();
    u->txhead = head;
    u->r->CR1 |= CR1_TXEIE;
    __set_PRIMASK(mask);
    return len;
}

void USART1_IRQHandler(void) { receiver_irq(); }
void USART2_IRQHandler(void) { receiver_irq(); }
void USART3_IRQHandler(void) { receiver_irq(); }
void UART4_IRQHandler(void) { receiver_irq(); }
void UART5_IRQHandler(void) { receiver_irq(); }
void USART6_IRQHandler(void) { receiver_irq(); }
