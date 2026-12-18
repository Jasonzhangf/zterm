#include <stdbool.h>
#include <stdint.h>

enum ZtermWakeAction : uint32_t {
    ZtermOpenDisplay = 1,
    ZtermOpenWindow = 2,
    ZtermWakeAndRetry = 3,
    ZtermOpenHeadlessWindow = 4,
    ZtermRejectSource = 5,
};

enum ZtermWindowFilterMode : uint32_t {
    ZtermDisplayIncludingWindow = 1,
    ZtermDesktopIndependentWindow = 2,
};

enum ZtermWakeAction zterm_capture_wake_plan(bool explicit_display, bool crop,
    bool window_requested, bool display_ready, bool window_present,
    bool host_awake, uint32_t attempt);

enum ZtermWindowFilterMode zterm_window_capture_filter_mode(bool window_on_screen,
    bool display_available, bool window_within_display, bool display_awake);
