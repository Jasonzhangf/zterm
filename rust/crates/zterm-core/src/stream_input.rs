/// Convert a normalized video coordinate to a coordinate in the host screen space.
pub fn project_stream_axis(origin: f64, extent: f64, normalized: f64) -> f64 {
    if !origin.is_finite()
        || !extent.is_finite()
        || extent <= 0.0
        || !(0.0..=1.0).contains(&normalized)
    {
        return f64::NAN;
    }
    origin + extent * normalized
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_into_the_host_screen_including_the_crop_origin() {
        assert_eq!(project_stream_axis(220.0, 520.0, 0.5), 480.0);
        assert_eq!(project_stream_axis(-900.0, 400.0, 0.75), -600.0);
        assert!(project_stream_axis(100.0, 400.0, -0.01).is_nan());
    }
}
