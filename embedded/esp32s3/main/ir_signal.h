#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define IR_MAX_PULSES 255
typedef struct {
    uint32_t carrier_hz;
    uint16_t count;
    uint16_t us[IR_MAX_PULSES]; // mark, space, ..., mark. No idle delimiter.
} ir_signal;

bool ir_carrier(uint32_t hz);
bool ir_valid(const ir_signal *signal);

// Versioned little-endian record. Never persist compiler padding or pointers.
#define IR_RECORD_SIZE (10 + 2 * IR_MAX_PULSES)
size_t ir_pack(const ir_signal *signal, uint8_t *record);
bool ir_unpack(ir_signal *out, const uint8_t *record, size_t size);
