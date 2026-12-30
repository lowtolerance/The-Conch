#include "ir_signal.h"
#include <string.h>

bool ir_carrier(uint32_t hz) {
    return hz == 36000 || hz == 38000 || hz == 40000 || hz == 56000;
}

bool ir_valid(const ir_signal *s) {
    if (!s || !ir_carrier(s->carrier_hz) ||
        s->count < 7 || s->count > IR_MAX_PULSES || !(s->count & 1)) return false;
    uint32_t total = 0, marks = 0;
    for (size_t i = 0; i < s->count; ++i) {
        unsigned us = s->us[i];
        if (us < 100 || us >= 15000) return false;
        total += us;
        if (!(i & 1)) marks += us;
    }
    return total >= 4000 && total <= 250000 && marks <= 100000;
}

static void put(uint8_t *p, unsigned v) {
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
}

static uint16_t get(const uint8_t *p) {
    return p[0] | ((uint16_t)p[1] << 8);
}

// Fletcher-16 detects accidental record damage before any LED output.
static uint16_t checksum(const uint8_t *p, size_t n) {
    unsigned a = 0, b = 0;
    while (n--) {
        a = (a + *p++) % 255;
        b = (b + a) % 255;
    }
    return (uint16_t)((b << 8) | a);
}

size_t ir_pack(const ir_signal *s, uint8_t *record) {
    if (!record || !ir_valid(s)) return 0;
    memcpy(record, "C5IR", 4);
    record[4] = 1;
    record[5] = (uint8_t)s->count;
    put(record + 6, s->carrier_hz);
    for (size_t i = 0; i < s->count; ++i) put(record + 8 + i * 2, s->us[i]);
    size_t n = 8 + s->count * 2;
    put(record + n, checksum(record, n));
    return n + 2;
}

bool ir_unpack(ir_signal *out, const uint8_t *record, size_t n) {
    if (!out || !record || n < 10 || n > IR_RECORD_SIZE ||
        memcmp(record, "C5IR", 4) || record[4] != 1 || (size_t)record[5] * 2 + 10 != n ||
        get(record + n - 2) != checksum(record, n - 2)) return false;
    ir_signal signal = {.count = record[5], .carrier_hz = get(record + 6)};
    for (size_t i = 0; i < signal.count; ++i) signal.us[i] = get(record + 8 + i * 2);
    if (!ir_valid(&signal)) return false;
    *out = signal;
    return true;
}
