// HDMI 1.4 CEC supplement, sections 5, 6 and 9. Each unit is timed from
// its actual falling edge, not from a count of potentially missed alarms.
#include "cec_phy.h"
#include <string.h>
#ifdef ESP_PLATFORM
#include "esp_attr.h"
#else
#define IRAM_ATTR
#endif

enum {
    IDLE = -2, START = -1, EOM = 8, ACK = 9, BROADCAST = 15,
    START_LOW = 3700, START_TOTAL = 4500, ONE_LOW = 600, ZERO_LOW = 1500,
    SAMPLE = 1050, BIT_TOTAL = 2400, WAIT_US = 200000
};

void cec_phy_reset(cec_phy *p, uint32_t now) {
    *p = (cec_phy){.bit = IDLE, .address = BROADCAST, .last_low = now, .last_tick = now};
}

bool cec_phy_request(cec_phy *p, uint32_t now, const uint8_t *data, size_t len) {
    if (!data || len < 1 || len > sizeof p->tx.data || p->waiting || p->sending) return false;
    memcpy(p->tx.data, data, len);
    p->tx.len = len;
    p->requested_at = now;
    p->waiting = true;
    return true;
}

static void IRAM_ATTR begin_rx(cec_phy *p, uint32_t now) {
    p->edge = now;
    p->bit = START;
    p->raised = false;
    p->rx.len = 0;
}

// Validate both low pulse and bit period. Allow one sample of edge
// quantization at each boundary. Only ACK a whole, storable directed block.
static unsigned IRAM_ATTR receive(cec_phy *p, uint32_t now, bool low, bool space) {
    const bool fall = low && !p->line_low;
    const uint32_t t = now - p->edge;
    if (p->bit == IDLE) {
        if (fall) begin_rx(p, now);
        return 0;
    }
    const bool start = p->bit == START;
    // A disconnected sink can report high even during our ACK. Always
    // release the pad in that case, rather than carrying a stale ACK to idle.
    if (p->drive_low && !low) {
        p->drive_low = false;
        p->bit = IDLE;
        return 0;
    }
    if (p->drive_low && t >= ZERO_LOW) p->drive_low = false;
    if (fall) {
        if (!p->raised || (start ? t < 4250 || t > 4750 : t < 2000 || t > 2800)) {
            begin_rx(p, now); // resynchronize only on a fresh, valid start
            return 0;
        }
        p->edge = now;
        p->raised = false;
        if (start || p->bit == ACK) {
            p->bit = 0;
            p->rx.data[p->rx.len] = 0;
        } else if (++p->bit == ACK) {
            const unsigned dst = p->rx.data[0] & 15;
            const bool poll = p->rx.len == 0 && p->eom;
            const bool overflow = p->rx.len == sizeof p->rx.data - 1 && !p->eom;
            if (overflow || (!space && !poll) || (dst != BROADCAST && dst != p->address))
                p->bit = IDLE;
            else if (dst != BROADCAST)
                p->drive_low = true; // within 350 us of the initiator's falling edge
        }
    } else if (!low && !p->raised) {
        p->raised = true;
        const bool one = t >= 350 && t <= 850;
        const bool zero = t >= 1250 && t <= 1750;
        if (start ? t < 3450 || t > 3950 : !one && !zero) {
            p->bit = IDLE;
            p->drive_low = false;
        } else if (p->bit == ACK) {
            if (one != ((p->rx.data[0] & 15) == BROADCAST)) {
                p->bit = IDLE; // broadcast veto or missed ACK
            } else {
                ++p->rx.len;
                if (p->eom) {
                    p->bit = IDLE;
                    return p->rx.len > 1 ? CEC_RX_FRAME : 0; // a poll has no opcode
                }
            }
        } else if (p->bit == EOM) {
            p->eom = one;
        } else if (!start) {
            uint8_t *byte = &p->rx.data[p->rx.len];
            *byte = (uint8_t)((*byte << 1) | one);
        }
    } else if (t > (start ? 4750u : 2800u)) {
        p->bit = IDLE;
        p->drive_low = false;
    }
    return 0;
}

static unsigned IRAM_ATTR finish(cec_phy *p, cec_tx_status result) {
    p->sending = p->drive_low = false;
    p->result = result;
    p->bit = IDLE;
    return CEC_TX_FINISHED;
}

static unsigned IRAM_ATTR transmit(cec_phy *p, uint32_t now, bool low) {
    const uint32_t t = now - p->edge;
    const bool final = p->index + 1u == p->tx.len;
    const bool start = p->bit == START;
    const bool one = !start && (p->bit == ACK || (p->bit == EOM ? final :
                     !!(p->tx.data[p->index] & (0x80u >> p->bit))));
    if (p->drive_low && !low && t >= 150) return finish(p, CEC_TX_UNKNOWN);
    if (t >= (start ? START_LOW : one ? ONE_LOW : ZERO_LOW)) p->drive_low = false;

    if (!start && t >= SAMPLE && !p->sampled) {
        if (t > 1250) return finish(p, CEC_TX_UNKNOWN);
        p->sampled = true;
        if (p->bit == ACK) {
            const bool broadcast = (p->tx.data[0] & 15) == BROADCAST;
            if (low == broadcast) {
                // A later NACK can mean an opcode already reached the target.
                p->result = !broadcast && !p->index ? CEC_TX_NACK : CEC_TX_UNKNOWN;
            }
        } else if (one && low) {
            if (p->index || p->bit >= 4) return finish(p, CEC_TX_UNKNOWN);
            // Another initiator won. Keep the shared address prefix and
            // follow its frame, including ACK if we are the destination.
            p->rx.len = 0;
            p->rx.data[0] = (uint8_t)(p->tx.data[0] >> (8 - p->bit));
            p->sending = p->raised = false;
            p->result = CEC_TX_LOST;
            return CEC_TX_FINISHED;
        }
    }
    if (low && t >= (start ? 3950u : 1800u)) return finish(p, CEC_TX_UNKNOWN);
    if (t < (start ? START_TOTAL : BIT_TOTAL)) return 0;
    if (p->bit == ACK) {
        if (p->result != CEC_TX_OK || final) return finish(p, p->result);
        ++p->index;
        p->bit = 0;
    } else {
        ++p->bit;
    }
    p->edge = now;
    p->sampled = false;
    p->drive_low = true;
    return 0;
}

unsigned IRAM_ATTR cec_phy_tick(cec_phy *p, uint32_t now, bool low, bool rx_space) {
    const bool late = now - p->last_tick > 150;
    p->last_tick = now;
    if (low || late) p->last_low = now;
    unsigned events = 0;
    if (late) {
        // Never continue from an unsampled interval or leave the bus clamped.
        if (p->sending) events = finish(p, CEC_TX_UNKNOWN);
        p->drive_low = false;
        p->bit = IDLE;
    } else if (p->sending) {
        events = transmit(p, now, low);
    } else {
        events = receive(p, now, low, rx_space);
    }
    p->line_low = low;
    if (p->waiting) {
        if (now - p->requested_at >= WAIT_US) {
            p->waiting = false;
            p->result = CEC_TX_BUSY;
            events |= CEC_TX_FINISHED;
        } else if (p->bit == IDLE && now - p->last_low >= 7 * BIT_TOTAL) {
            // The longest specified signal-free interval covers all cases.
            p->waiting = false;
            p->sending = p->drive_low = true;
            p->bit = START;
            p->edge = now;
            p->index = 0;
            p->result = CEC_TX_OK;
        }
    }
    return events;
}
