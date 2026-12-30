#include "ir_store.h"
#include "nvs_flash.h"
#include "nvs.h"

static nvs_handle_t handle;

bool ir_store_init(void) {
    // A storage error must never silently erase this or any other partition.
    return nvs_flash_init_partition("conch_ir") == ESP_OK &&
           nvs_open_from_partition("conch_ir", "signals", NVS_READWRITE, &handle) == ESP_OK;
}

const char *ir_load(const char *key, uint8_t *record, size_t *size) {
    esp_err_t err = nvs_get_blob(handle, key, record, size);
    if (err == ESP_ERR_NVS_NOT_FOUND) return "MISSING";
    return err == ESP_OK ? NULL : "STORAGE";
}

const char *ir_save(const char *key, const uint8_t *record, size_t size) {
    // Replace with a single committed blob only after validation.
    if (nvs_set_blob(handle, key, record, size) != ESP_OK || nvs_commit(handle) != ESP_OK)
        return "STORAGE";
    return NULL;
}

const char *ir_erase(const char *key) {
    esp_err_t err = nvs_erase_key(handle, key);
    if (err == ESP_ERR_NVS_NOT_FOUND) return NULL;
    return err == ESP_OK && nvs_commit(handle) == ESP_OK ? NULL : "STORAGE";
}
