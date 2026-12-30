set(TAF_NATIVE "${CMAKE_CURRENT_LIST_DIR}/../../../../TAF/embedded/esp32s3/main")
idf_component_register(
    SRCS "main.c" "ir_signal.c" "ir_store.c" "ir_service.c" "ir_console.c"
         "ir_panel.c" "ir_rmt.c" "${TAF_NATIVE}/taf_native.c"
    INCLUDE_DIRS "." "${TAF_NATIVE}"
    PRIV_REQUIRES esp_driver_rmt esp_driver_gpio esp_driver_uart nvs_flash
)
