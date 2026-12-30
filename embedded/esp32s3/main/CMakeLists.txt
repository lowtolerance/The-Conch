set(TAF_NATIVE "${CMAKE_CURRENT_LIST_DIR}/../../../../TAF/embedded/esp32s3/main")
idf_component_register(
    SRCS "local_wifi.c" "wifi_frame.c" "cec_control.c" "cec_service.c" "cec_wire.c" "cec_phy.c"
         "main.c" "ir_signal.c" "ir_store.c" "ir_service.c" "ir_console.c"
         "ir_panel.c" "ir_rmt.c" "${TAF_NATIVE}/taf_native.c"
    INCLUDE_DIRS "." "${TAF_NATIVE}"
    EMBED_FILES "../../out/island.html.gz"
    PRIV_REQUIRES esp_http_server esp_wifi esp_netif esp_event bootloader_support esp_driver_rmt esp_driver_gpio esp_driver_uart esp_driver_gptimer esp_timer nvs_flash
)
