#include "driver/uart.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "ir_console.h"
#include "ir_rmt.h"
#include "ir_store.h"
#include <stdio.h>

void app_main(void) {
    // The DevKitC-1 USB-to-UART bridge shares the default UART0 console.
    // RMT, NVS and TAF are all owned by this task. No network is initialized.
    if (!ir_store_init() || !ir_rmt_init() ||
        uart_driver_install(UART_NUM_0, 2048, 0, 0, NULL, 0) != ESP_OK) {
        ESP_LOGE("Conch", "IR startup failed. Check flash layout, pins and UART.");
        return;
    }
    setvbuf(stdout, NULL, _IONBF, 0);
    puts("The Conch / IR ready. Enter MENU for local controls.");
    for (;;) {
        // Do not wait to fill a chunk. A terminal may send only "N" and Enter.
        uint8_t byte;
        if (uart_read_bytes(UART_NUM_0, &byte, 1, portMAX_DELAY) != 1) continue;
        const char *reply = ir_console_feed(byte);
        if (reply) puts(reply);
    }
}
