#pragma once

#include <stdint.h>

// Single serial owner. Submit one line without CR/LF, or "" for a redraw.
// The returned 40 x 15 TAF cell buffer remains valid until the next call.
void ir_panel_start(void);
const uint8_t *ir_panel_line(const char *line);
