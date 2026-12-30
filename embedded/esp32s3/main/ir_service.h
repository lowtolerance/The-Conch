#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

extern const char *const ir_keys[];
extern const size_t ir_key_count;
bool ir_has(size_t slot);
const char *ir_capture(size_t slot, uint32_t hz, uint16_t *count);
const char *ir_replay(size_t slot);
const char *ir_forget(size_t slot);
