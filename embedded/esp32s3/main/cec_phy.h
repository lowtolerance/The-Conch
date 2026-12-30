#pragma once
#include "cec_wire.h"

// One deterministic CEC bus engine. Only tick reads the wire. drive_low
// requests an open-drain sink, never a driven high. Times are microseconds.
enum { CEC_TICK_US = 50, CEC_RX_FRAME = 1, CEC_TX_FINISHED = 2 };
typedef struct {
    cec_message rx, tx;
    uint32_t last_tick, last_low, edge, requested_at;
    uint8_t address, index;
    int bit;
    bool drive_low, line_low, raised, eom, sampled, waiting, sending;
    cec_tx_status result;
} cec_phy;

void cec_phy_reset(cec_phy *p, uint32_t now);
bool cec_phy_request(cec_phy *p, uint32_t now, const uint8_t *data, size_t len);
unsigned cec_phy_tick(cec_phy *p, uint32_t now, bool low, bool rx_space);
