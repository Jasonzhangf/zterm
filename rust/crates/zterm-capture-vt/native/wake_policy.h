#include <stdbool.h>
#include <stdint.h>

enum ZtermWakeAction : uint32_t {
    ZtermOpenDisplay = 1,
    ZtermOpenWindow = 2,
    ZtermWakeAndRetry = 3,
    ZtermOpenHeadlessWindow = 4,
    ZtermRejectSource = 5,
};

enum ZtermWakeAction zterm_capture_wake_plan(bool explicit_display, bool crop,
    bool window_requested, bool display_ready, bool window_present,
    bool host_awake, uint32_t attempt);
