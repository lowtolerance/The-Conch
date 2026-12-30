// The S3 pin connects to the logic side of a protected, bidirectional,
// non-inverting open-drain CEC interface. No internal pull-up or driven high.
#include "cec_phy.h"
#include "driver/gpio.h"
#include "driver/gptimer.h"
#include "esp_attr.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "sdkconfig.h"

#define PIN CONFIG_CONCH_CEC_GPIO
_Static_assert(PIN >= 1 && PIN <= 18 && PIN != 3, "Choose a safe CEC GPIO");
_Static_assert(PIN != CONFIG_CONCH_IR_RX_GPIO && PIN != CONFIG_CONCH_IR_TX_GPIO,
               "CEC needs its own pin");

static portMUX_TYPE lock = portMUX_INITIALIZER_UNLOCKED;
static gptimer_handle_t timer;
static QueueHandle_t inbox, completion;
static cec_phy bus;
static bool running;

// One sample per alarm, never a delay loop. CEC 5.2 permits 350 us for a
// follower to extend ACK. The monotonic clock detects missed alarms.
static bool IRAM_ATTR sample(gptimer_handle_t handle,
                             const gptimer_alarm_event_data_t *event, void *arg) {
    (void)handle;
    (void)event;
    (void)arg;
    BaseType_t wake = pdFALSE;
    portENTER_CRITICAL_ISR(&lock);
    if (running) {
        const bool was_low = bus.drive_low;
        const bool space = xQueueIsQueueFullFromISR(inbox) == pdFALSE;
        const uint32_t now = (uint32_t)esp_timer_get_time();
        const unsigned flags = cec_phy_tick(&bus, now, !gpio_get_level(PIN), space);
        if (bus.drive_low != was_low) gpio_set_level(PIN, !bus.drive_low);
        if (flags & CEC_RX_FRAME) xQueueSendFromISR(inbox, &bus.rx, &wake);
        if (flags & CEC_TX_FINISHED) xQueueSendFromISR(completion, &bus.result, &wake);
    }
    portEXIT_CRITICAL_ISR(&lock);
    return wake == pdTRUE;
}

bool cec_wire_init(void) {
    if (timer) return true;
    const gpio_config_t pad = {
        .pin_bit_mask = 1ULL << PIN, .mode = GPIO_MODE_INPUT_OUTPUT_OD,
        .pull_up_en = GPIO_PULLUP_DISABLE, .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE
    };
    // Preload the released level before enabling open-drain output.
    if (gpio_set_level(PIN, 1) != ESP_OK || gpio_config(&pad) != ESP_OK) return false;
    const gptimer_config_t cfg = {
        .clk_src = GPTIMER_CLK_SRC_DEFAULT, .direction = GPTIMER_COUNT_UP,
        .resolution_hz = 1000000, .intr_priority = 2
    };
    const gptimer_event_callbacks_t callbacks = {.on_alarm = sample};
    const gptimer_alarm_config_t period = {
        .alarm_count = CEC_TICK_US, .flags.auto_reload_on_alarm = true
    };
    inbox = xQueueCreate(8, sizeof(cec_message));
    completion = xQueueCreate(1, sizeof(cec_tx_status));
    if (!inbox || !completion || gptimer_new_timer(&cfg, &timer) != ESP_OK ||
        gptimer_register_event_callbacks(timer, &callbacks, NULL) != ESP_OK ||
        gptimer_set_alarm_action(timer, &period) != ESP_OK) {
        if (timer) gptimer_del_timer(timer);
        if (inbox) vQueueDelete(inbox);
        if (completion) vQueueDelete(completion);
        timer = NULL;
        return false;
    }
    cec_phy_reset(&bus, (uint32_t)esp_timer_get_time());
    return true;
}

void cec_wire_set_address(uint8_t addr) {
    if (!timer) return;
    portENTER_CRITICAL(&lock);
    bool stop = running && addr >= 15;
    if (stop) running = false;
    gpio_set_level(PIN, 1);
    cec_phy_reset(&bus, (uint32_t)esp_timer_get_time());
    bus.address = addr < 15 ? addr : 15;
    portEXIT_CRITICAL(&lock);
    if (stop) {
        gptimer_stop(timer);
        gptimer_disable(timer);
    }
    xQueueReset(inbox);
}

// Start sampling only on explicit bus acquisition (the initial address
// poll). Unregistering the follower stops timer interrupts until reuse.
static bool start(void) {
    if (running) return true;
    if (gptimer_set_raw_count(timer, 0) != ESP_OK || gptimer_enable(timer) != ESP_OK)
        return false;
    if (gptimer_start(timer) != ESP_OK) {
        gptimer_disable(timer);
        return false;
    }
    portENTER_CRITICAL(&lock);
    bus.last_low = bus.last_tick = (uint32_t)esp_timer_get_time();
    running = true;
    portEXIT_CRITICAL(&lock);
    return true;
}

cec_tx_status cec_wire_send(const uint8_t *data, size_t len) {
    if (!timer || !data || !len || len > sizeof bus.tx.data || !start()) return CEC_TX_BUSY;
    xQueueReset(completion);
    portENTER_CRITICAL(&lock);
    bool queued = cec_phy_request(&bus, (uint32_t)esp_timer_get_time(), data, len);
    portEXIT_CRITICAL(&lock);
    if (!queued) return CEC_TX_BUSY;

    // Worst case is 200 ms idle wait + 16 blocks of 10 bits at 2.4 ms.
    cec_tx_status result;
    if (xQueueReceive(completion, &result, pdMS_TO_TICKS(700)) == pdTRUE) return result;
    portENTER_CRITICAL(&lock);
    const uint8_t address = bus.address;
    gpio_set_level(PIN, 1);
    cec_phy_reset(&bus, (uint32_t)esp_timer_get_time());
    bus.address = address;
    portEXIT_CRITICAL(&lock);
    return CEC_TX_UNKNOWN;
}

bool cec_wire_receive(cec_message *out, unsigned timeout_ms) {
    if (!timer || !running || !out) return false;
    TickType_t ticks = pdMS_TO_TICKS(timeout_ms);
    if (timeout_ms && !ticks) ticks = 1;
    return xQueueReceive(inbox, out, ticks) == pdTRUE;
}
