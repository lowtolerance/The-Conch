#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Only the command task may access these functions or the RMT channels.
bool ir_store_init(void);
const char *ir_load(const char *key, uint8_t *record, size_t *size);
const char *ir_save(const char *key, const uint8_t *record, size_t size);
const char *ir_erase(const char *key);
