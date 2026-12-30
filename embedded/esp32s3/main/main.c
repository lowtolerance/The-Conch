#include "driver/uart.h"
#include "esp_timer.h"
#include "cec_service.h"
#include "cec_control.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "ir_console.h"
#include "ir_rmt.h"
#include "ir_store.h"
#include <stdio.h>
#include "local_wifi.h"

uint32_t cec_now_ms(void) {
    return (uint32_t)(esp_timer_get_time() / 1000);
}

void app_main(void) {
    // The DevKitC-1 USB-to-UART bridge shares the default UART0 console.
    // RMT, NVS and TAF are all owned by this task. The HTTP task uses the same lock.
    if (!ir_store_init() || !ir_rmt_init() ||
        uart_driver_install(UART_NUM_0, 2048, 0, 0, NULL, 0) != ESP_OK) {
        ESP_LOGE("Conch", "IR startup failed. Check flash layout, pins and UART.");
        return;
    }
    setvbuf(stdout, NULL, _IONBF, 0);
    wifi_boot();
    puts("WIFI ON enables local phone access.");
    puts("The Conch / Enter MENU for IR or CEC for HDMI control.");
    for (;;) {
        // Do not wait to fill a chunk. A terminal may send only "N" and Enter.
        uint8_t byte;
        wifi_lock();
        cec_control_tick();
        wifi_unlock();
        if (uart_read_bytes(UART_NUM_0, &byte, 1, 1) != 1) continue;
        wifi_lock();
        const char *reply = ir_console_feed(byte);
        if (reply) puts(reply);
        wifi_unlock();
    }
}
