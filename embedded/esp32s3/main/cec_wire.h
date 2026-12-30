#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct {
    uint8_t data[16];
    size_t len;
} cec_message;

typedef enum {
    CEC_TX_OK,       // directed ACK or uncontested broadcast, not appliance confirmation
    CEC_TX_NACK,     // directed header was explicitly unacknowledged
    CEC_TX_BUSY,     // never started
    CEC_TX_LOST,     // lost initiator arbitration, before any opcode
    CEC_TX_UNKNOWN   // no reliable delivery result, including later NACK
} cec_tx_status;

// Single command-task owner. Address 15 is passive. No automatic retries.
bool cec_wire_init(void);
void cec_wire_set_address(uint8_t addr);
cec_tx_status cec_wire_send(const uint8_t *data, size_t len);
bool cec_wire_receive(cec_message *out, unsigned timeout_ms);
