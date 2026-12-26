//! Stereo 48 kHz Opus encoder with exact-frame accumulator for WebRTC RTP audio.
//!
//! OS audio callbacks (`SCStream`, WASAPI loopback) deliver arbitrary frame counts
//! (e.g., 441, 480, 512, 1024 frames). `OpusStereoEncoder` buffers interleaved
//! stereo `f32` samples and slices exact 10 ms (480 frames = 960 floats) or
//! 20 ms (960 frames = 1920 floats) frames matching the active `AudioOpusProfileSpec`.

use bytes::Bytes;
use opus2::{Application, Bitrate, Channels, Encoder};
use std::time::Duration;
use zterm_network::{AudioOpusApplication, AudioOpusProfileKey, AudioOpusProfileSpec};

const MAX_OPUS_PACKET_BYTES: usize = 1500;
const OPUS_COMPLEXITY: i32 = 5;

#[derive(Debug, Clone)]
pub struct EncodedOpusPacket {
    pub payload: Bytes,
    pub duration: Duration,
    pub profile_key: AudioOpusProfileKey,
}

pub struct OpusStereoEncoder {
    encoder: Encoder,
    spec: AudioOpusProfileSpec,
    frame_samples: usize,
    frame_duration: Duration,
    accumulator: Vec<f32>,
    scratch_out: [u8; MAX_OPUS_PACKET_BYTES],
}

impl OpusStereoEncoder {
    pub fn new(spec: AudioOpusProfileSpec) -> anyhow::Result<Self> {
        let app = match spec.application {
            AudioOpusApplication::RestrictedLowDelay => Application::LowDelay,
            AudioOpusApplication::Audio => Application::Audio,
        };
        let mut encoder = Encoder::new(spec.sample_rate_hz, Channels::Stereo, app)
            .map_err(|e| anyhow::anyhow!("opus encoder init failed for {:?}: {e}", spec.key))?;
        encoder
            .set_bitrate(Bitrate::Bits(spec.bitrate_bps as i32))
            .map_err(|e| anyhow::anyhow!("opus set_bitrate failed: {e}"))?;
        encoder
            .set_complexity(OPUS_COMPLEXITY)
            .map_err(|e| anyhow::anyhow!("opus set_complexity failed: {e}"))?;
        encoder
            .set_inband_fec(spec.inband_fec)
            .map_err(|e| anyhow::anyhow!("opus set_inband_fec failed: {e}"))?;
        if spec.inband_fec {
            encoder
                .set_packet_loss_perc(i32::from(spec.expected_loss_pct))
                .map_err(|e| anyhow::anyhow!("opus set_packet_loss_perc failed: {e}"))?;
        }
        encoder
            .set_dtx(spec.dtx)
            .map_err(|e| anyhow::anyhow!("opus set_dtx failed: {e}"))?;
        let frame_samples = spec.interleaved_frame_samples();
        let frame_duration = Duration::from_millis(u64::from(spec.frame_ms));
        Ok(Self {
            encoder,
            spec,
            frame_samples,
            frame_duration,
            accumulator: Vec::with_capacity(frame_samples * 4),
            scratch_out: [0u8; MAX_OPUS_PACKET_BYTES],
        })
    }

    pub fn profile_key(&self) -> AudioOpusProfileKey {
        self.spec.key
    }

    pub fn spec(&self) -> AudioOpusProfileSpec {
        self.spec
    }

    /// Appends interleaved stereo `f32` samples (48 kHz) and encodes every
    /// complete 10 ms / 20 ms frame available in the accumulator.
    pub fn push_interleaved_f32(&mut self, samples: &[f32]) -> Vec<EncodedOpusPacket> {
        let mut out = Vec::new();
        self.push_interleaved_f32_into(samples, &mut out);
        out
    }

    /// Same as `push_interleaved_f32`, reusing caller-provided packet output storage.
    pub fn push_interleaved_f32_into(
        &mut self,
        samples: &[f32],
        out: &mut Vec<EncodedOpusPacket>,
    ) {
        let even_len = samples.len() & !1;
        if even_len == 0 {
            return;
        }
        self.accumulator.extend_from_slice(&samples[..even_len]);
        let mut consumed = 0usize;
        while self.accumulator.len() - consumed >= self.frame_samples {
            let frame = &self.accumulator[consumed..consumed + self.frame_samples];
            match self.encoder.encode_float(frame, &mut self.scratch_out) {
                Ok(len) if len > 0 => {
                    out.push(EncodedOpusPacket {
                        payload: Bytes::copy_from_slice(&self.scratch_out[..len]),
                        duration: self.frame_duration,
                        profile_key: self.spec.key,
                    });
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::warn!(
                        profile = self.spec.key.as_str(),
                        %error,
                        "opus stereo encode_float failed; skipping frame"
                    );
                }
            }
            consumed += self.frame_samples;
        }
        if consumed > 0 {
            self.accumulator.drain(..consumed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zterm_network::{
        AUDIO_PROFILE_LAN_LOW_DELAY, AUDIO_PROFILE_RELAY_FEC, AUDIO_PROFILE_WAN_FEC,
    };

    fn make_stereo_sine(frames: usize, sample_rate: u32, left_hz: f32, right_hz: f32) -> Vec<f32> {
        let mut out = Vec::with_capacity(frames * 2);
        for i in 0..frames {
            let t = i as f32 / sample_rate as f32;
            out.push((core::f32::consts::TAU * left_hz * t).sin() * 0.4);
            out.push((core::f32::consts::TAU * right_hz * t).sin() * 0.4);
        }
        out
    }

    #[test]
    fn slices_arbitrary_chunk_sizes_into_exact_10ms_and_20ms_packets() {
        let mut enc10 = OpusStereoEncoder::new(AUDIO_PROFILE_LAN_LOW_DELAY).unwrap();
        let mut enc20 = OpusStereoEncoder::new(AUDIO_PROFILE_WAN_FEC).unwrap();

        let total_frames = 48_000 / 5; // 200 ms = 9600 frames
        let signal = make_stereo_sine(total_frames, 48_000, 440.0, 660.0);

        // Feed irregular chunk sizes (512, 441, 1024 frames).
        let chunk_sizes = [512usize, 441, 1024];
        let mut idx = 0usize;
        let mut pos = 0usize;
        let mut pkts10 = Vec::new();
        let mut pkts20 = Vec::new();
        while pos < total_frames {
            let n = chunk_sizes[idx % chunk_sizes.len()].min(total_frames - pos);
            let slice = &signal[pos * 2..(pos + n) * 2];
            enc10.push_interleaved_f32_into(slice, &mut pkts10);
            enc20.push_interleaved_f32_into(slice, &mut pkts20);
            pos += n;
            idx += 1;
        }

        assert_eq!(pkts10.len(), 20);
        assert_eq!(pkts20.len(), 10);
        for p in &pkts10 {
            assert_eq!(p.duration, Duration::from_millis(10));
            assert_eq!(p.profile_key, AudioOpusProfileKey::LanLowDelay);
            assert!(!p.payload.is_empty());
        }
        for p in &pkts20 {
            assert_eq!(p.duration, Duration::from_millis(20));
            assert_eq!(p.profile_key, AudioOpusProfileKey::WanFec);
            assert!(!p.payload.is_empty());
        }
    }

    #[test]
    fn all_three_profiles_encode_within_expected_bitrate_ranges() {
        for spec in [
            AUDIO_PROFILE_LAN_LOW_DELAY,
            AUDIO_PROFILE_WAN_FEC,
            AUDIO_PROFILE_RELAY_FEC,
        ] {
            let mut enc = OpusStereoEncoder::new(spec).unwrap();
            // 1 second stereo test tone
            let signal = make_stereo_sine(48_000, 48_000, 320.0, 960.0);
            let packets = enc.push_interleaved_f32(&signal);
            let expected_packets = (1000 / spec.frame_ms) as usize;
            assert_eq!(packets.len(), expected_packets, "profile {:?}", spec.key);
            let total_bytes: usize = packets.iter().map(|p| p.payload.len()).sum();
            let actual_bps = (total_bytes * 8) as u32;
            // Allow generous VBR headroom while proving real compression vs 1.54 Mbps raw PCM.
            assert!(
                actual_bps > 16_000 && actual_bps < spec.bitrate_bps * 2,
                "profile {:?}: actual_bps={actual_bps}, target={}",
                spec.key,
                spec.bitrate_bps
            );
        }
    }
}
