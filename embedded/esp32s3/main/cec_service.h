#pragma once

#include <stdbool.h>
#include <stdint.h>

// Single owner. Wire callbacks queue complete frames for this task.
uint32_t cec_now_ms(void);
const char *cec_open(uint16_t own_path, uint8_t xbox_la, uint16_t xbox_path,
                     uint8_t stream_la, uint16_t stream_path);
void cec_close(void);
bool cec_active(void);
void cec_tick(void);
const char *cec_power(const char *device);

// Only NACK and UNSUPPORTED from cec_send permit fallback. ACK reports
// link delivery, BROADCAST only reports transmission. Neither proves state.
const char *cec_send(const char *key, const char *source);
// Read-only Give Physical Address probe for room roles.
const char *cec_probe(uint8_t la);
