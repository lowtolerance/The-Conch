#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "ir_signal.h"

#ifdef ESP_PLATFORM
#include "driver/rmt_types.h"
#else
// Host tests exercise the same conversion at field level, independent of
// the ESP32-S3 register layout.
typedef struct {
    uint16_t duration0, level0, duration1, level1;
} rmt_symbol_word_t;
#endif

enum {
    IR_RMT_IDLE_US = 15000,
    IR_RMT_MAX_SYMBOLS = (IR_MAX_PULSES + 1) / 2,
};

// The RX channel inverts the active-low receiver. Both directions then use
// a high mark followed by a low space at one tick per microsecond.
static inline const char *ir_rmt_decode(ir_signal *out, uint32_t hz,
                                         const rmt_symbol_word_t *symbols, size_t count)
{
    if (!out || !symbols || !count) return "INVALID";
    if (count > IR_RMT_MAX_SYMBOLS) return "OVERFLOW";
    ir_signal signal = {.carrier_hz = hz};
    for (size_t i = 0; i < count; ++i) {
        const rmt_symbol_word_t s = symbols[i];
        if (s.level0 != 1 || !s.duration0 || s.duration0 >= IR_RMT_IDLE_US) return "INVALID";
        signal.us[signal.count++] = s.duration0;
        if (s.duration1 && s.level1 != 0) return "INVALID";
        if (i + 1 == count) {
            // Zero is the RMT stop marker. Never turn idle into a code pulse,
            // or silently truncate a final data space to force an odd count.
            if (s.duration1 && s.duration1 < IR_RMT_IDLE_US) return "INVALID";
        } else {
            if (!s.duration1 || s.duration1 >= IR_RMT_IDLE_US) return "INVALID";
            signal.us[signal.count++] = s.duration1;
        }
    }
    if (!ir_valid(&signal)) return "INVALID";
    *out = signal;
    return NULL;
}

// The caller supplies IR_RMT_MAX_SYMBOLS words. End with the emitter off,
// including enough space to delimit consecutive replay requests.
static inline size_t ir_rmt_encode(const ir_signal *signal, rmt_symbol_word_t *symbols)
{
    if (!symbols || !signal || !ir_valid(signal)) return 0;
    size_t count = 0;
    for (size_t i = 0; i < signal->count; i += 2) {
        symbols[count++] = (rmt_symbol_word_t) {
            .level0 = 1, .duration0 = signal->us[i],
            .level1 = 0, .duration1 = i + 1 < signal->count ? signal->us[i + 1] : IR_RMT_IDLE_US,
        };
    }
    return count;
}

// Single owner. Learning and replay block only the calling task, with a
// bounded wait. NULL means success. A failed learn leaves *out untouched.
bool ir_rmt_init(void);
const char *ir_rmt_learn(ir_signal *out, uint32_t carrier_hz);
const char *ir_rmt_send(const ir_signal *signal);
