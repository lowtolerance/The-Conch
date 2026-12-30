#pragma once
#include <stdint.h>

// Single UART task. The C5 wire envelope is preserved for backwards compatibility.
const char *cec_command(char *arguments);
const uint8_t *cec_panel_line(char *line, int start);
void cec_control_tick(void);
