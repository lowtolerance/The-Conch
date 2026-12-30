#include "ir_rmt.h"

#include "driver/rmt_encoder.h"
#include "driver/rmt_rx.h"
#include "driver/rmt_tx.h"
#include "esp_attr.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "sdkconfig.h"

#define RX_PIN CONFIG_CONCH_IR_RX_GPIO
#define TX_PIN CONFIG_CONCH_IR_TX_GPIO

enum {
    RESOLUTION = 1000000,
    // Three 48-word S3 blocks leave space for the overflow sentinel and EOF.
    CHANNEL_WORDS = 144,
};
_Static_assert(RX_PIN >= 1 && RX_PIN <= 18 && RX_PIN != 3, "Invalid IR input");
_Static_assert(TX_PIN >= 1 && TX_PIN <= 18 && TX_PIN != 3, "Invalid IR output");
_Static_assert(RX_PIN != TX_PIN, "IR input and output must be separate");
_Static_assert(IR_RMT_MAX_SYMBOLS + 1 <= CHANNEL_WORDS, "IR buffer exceeds RMT allocation");

static rmt_channel_handle_t rx, tx;
static rmt_encoder_handle_t encoder;
static QueueHandle_t completion;
static bool ready;
// RMT can clip a frame to the provided buffer. One extra word distinguishes
// a valid maximum-length frame from every clipped or over-length frame.
static rmt_symbol_word_t capture[IR_RMT_MAX_SYMBOLS + 1];
static rmt_symbol_word_t playback[IR_RMT_MAX_SYMBOLS];

static bool IRAM_ATTR received(rmt_channel_handle_t channel,
                                const rmt_rx_done_event_data_t *event, void *context)
{
    (void)channel;
    const size_t count = event->flags.is_last ? event->num_symbols : IR_RMT_MAX_SYMBOLS + 1;
    BaseType_t wake = pdFALSE;
    xQueueSendFromISR((QueueHandle_t)context, &count, &wake);
    return wake == pdTRUE;
}

bool ir_rmt_init(void)
{
    if (rx || tx) return ready;
    const rmt_rx_channel_config_t input = {
        .gpio_num = RX_PIN, .clk_src = RMT_CLK_SRC_DEFAULT,
        .resolution_hz = RESOLUTION, .mem_block_symbols = CHANNEL_WORDS,
        .flags.invert_in = true,
    };
    const rmt_tx_channel_config_t output = {
        .gpio_num = TX_PIN, .clk_src = RMT_CLK_SRC_DEFAULT,
        .resolution_hz = RESOLUTION, .mem_block_symbols = CHANNEL_WORDS,
        .trans_queue_depth = 1, .flags.init_level = 0,
    };
    const rmt_rx_event_callbacks_t callbacks = {.on_recv_done = received};
    const rmt_copy_encoder_config_t copy = {};
    completion = xQueueCreate(1, sizeof(size_t));
    if (!completion) return false;
    if (rmt_new_tx_channel(&output, &tx) != ESP_OK ||
        rmt_new_rx_channel(&input, &rx) != ESP_OK ||
        rmt_rx_register_event_callbacks(rx, &callbacks, completion) != ESP_OK ||
        rmt_new_copy_encoder(&copy, &encoder) != ESP_OK) {
        if (rx) rmt_del_channel(rx);
        if (tx) rmt_del_channel(tx);
        rx = tx = NULL;
        vQueueDelete(completion);
        completion = NULL;
        return false;
    }
    ready = true;
    return true;
}

const char *ir_rmt_learn(ir_signal *out, uint32_t carrier_hz)
{
    if (!out || !ir_carrier(carrier_hz)) return "INVALID";
    if (!ready) return "RMT";
    // The hardware glitch filter counts source-clock cycles (80 MHz APB),
    // unlike durations. The software validator rejects residual short pulses.
    const rmt_receive_config_t config = {
        .signal_range_min_ns = 1250,
        .signal_range_max_ns = IR_RMT_IDLE_US * 1000,
    };
    xQueueReset(completion);
    if (rmt_enable(rx) != ESP_OK) return "RMT";
    size_t count = 0;
    const char *error = "TIMEOUT";
    TickType_t remaining = pdMS_TO_TICKS(8000);
    TimeOut_t deadline;
    vTaskSetTimeOutState(&deadline);
    do {
        if (rmt_receive(rx, capture, sizeof capture, &config) != ESP_OK) {
            error = "RMT";
            break;
        }
        if (xQueueReceive(completion, &count, remaining) != pdTRUE) break;
        // Ignore idle reports and brief glitches, without extending the window.
        if (count < 4) continue;
        error = NULL;
        break;
    } while (xTaskCheckForTimeOut(&deadline, &remaining) == pdFALSE);
    if (rmt_disable(rx) != ESP_OK) {
        ready = false;
        return "RMT";
    }
    return error ? error : ir_rmt_decode(out, carrier_hz, capture, count);
}

const char *ir_rmt_send(const ir_signal *signal)
{
    if (!ready) return "RMT";
    const size_t count = ir_rmt_encode(signal, playback);
    if (!count) return "INVALID";
    const rmt_carrier_config_t carrier = {
        .frequency_hz = signal->carrier_hz, .duty_cycle = 0.33f,
    };
    const rmt_transmit_config_t config = {
        .loop_count = 0, .flags.eot_level = 0, .flags.queue_nonblocking = true,
    };
    if (rmt_apply_carrier(tx, &carrier) != ESP_OK || rmt_enable(tx) != ESP_OK) return "RMT";
    esp_err_t result = rmt_transmit(tx, encoder, playback, count * sizeof *playback, &config);
    // The longest valid burst is 250 ms plus 15 ms idle. The RX channel
    // remains disabled for the entire burst, preventing self-capture.
    if (result == ESP_OK) result = rmt_tx_wait_all_done(tx, 500);
    if (rmt_disable(tx) != ESP_OK) {
        ready = false;
        return "RMT";
    }
    if (result == ESP_OK) return NULL;
    // On the S3, disable stops a timed-out transaction and queues its
    // descriptor for recycling. Do not reuse the encoder until reclaimed.
    if (rmt_tx_wait_all_done(tx, 20) != ESP_OK || rmt_encoder_reset(encoder) != ESP_OK) ready = false;
    return result == ESP_ERR_TIMEOUT ? "TIMEOUT" : "RMT";
}
