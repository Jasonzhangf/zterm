#include <stdbool.h>
#include <stddef.h>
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

void *zterm_vt_frame_buf_alloc(size_t capacity, uint8_t **out_ptr);
void zterm_vt_frame_buf_abort(void *buf_handle);
void zterm_vt_frame_buf_commit(void *ctx, void *buf_handle, size_t len,
    int64_t pts_us, bool is_keyframe, uint32_t width, uint32_t height);

void zterm_vt_rate_control_plan(uint32_t bitrate_bps, bool is_atlas,
    bool game_mode, bool is_lan_direct, uint32_t *out_burst_bytes, uint32_t *out_max_qp);

uint32_t zterm_vt_effective_average_bitrate_bps(uint32_t bitrate_bps,
    uint32_t target_fps, uint32_t ceiling_fps);

uint32_t zterm_vt_window_ms(bool is_lan_direct);

void zterm_vt_compact_idr_plan(uint32_t requested_bps, uint32_t *out_avg_bps,
    uint32_t *out_window_bytes, uint32_t *out_window_ms, uint32_t *out_max_qp);
