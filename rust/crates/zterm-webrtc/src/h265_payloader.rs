//! Pure RFC 7798 (H.265 / HEVC) RTP packetizer for `TrackLocalStaticRTP`.
//!
//! Handles every HEVC NALU type produced by VideoToolbox (`VPS=32`, `SPS=33`, `PPS=34`,
//! `IDR_W_RADL=19`, `IDR_N_LP=20`, `CRA=21`, `TRAIL_N/R=0/1`, `SEI=39/40`, etc.),
//! aggregates parameter sets into AP (`type=48`) when they fit within MTU, fragments
//! large NALUs into FU (`type=49`) preserving `layer_id` and `tid` and setting `E` on
//! exact MTU multiples, and sets the RTP `marker` bit on the final packet of each frame.

use bytes::{BufMut, Bytes, BytesMut};
use webrtc::rtp::header::Header as RtpHeader;
use webrtc::rtp::packet::Packet as RtpPacket;

pub(crate) const DEFAULT_H265_RTP_MTU: usize = 1200;
const HEVC_NALU_AP: u8 = 48;
const HEVC_NALU_FU: u8 = 49;
const HEVC_TYPE_VPS: u8 = 32;
const HEVC_TYPE_SPS: u8 = 33;
const HEVC_TYPE_PPS: u8 = 34;

/// Splits an Annex-B byte stream (4-byte or 3-byte start codes) into raw NALU slices.
pub(crate) fn split_annexb_nalus(data: &[u8]) -> Vec<&[u8]> {
    let mut starts: Vec<(usize, usize)> = Vec::new();
    let mut i = 0;
    while i + 3 <= data.len() {
        if data[i] == 0 && data[i + 1] == 0 {
            if i + 4 <= data.len() && data[i + 2] == 0 && data[i + 3] == 1 {
                starts.push((i, i + 4));
                i += 4;
                continue;
            }
            if data[i + 2] == 1 {
                starts.push((i, i + 3));
                i += 3;
                continue;
            }
        }
        i += 1;
    }
    if starts.is_empty() {
        return if data.is_empty() { Vec::new() } else { vec![data] };
    }
    let mut out = Vec::with_capacity(starts.len());
    for idx in 0..starts.len() {
        let begin = starts[idx].1;
        let end = starts.get(idx + 1).map_or(data.len(), |s| s.0);
        if begin < end {
            out.push(&data[begin..end]);
        }
    }
    out
}

#[inline]
fn hevc_nalu_type(nalu: &[u8]) -> Option<u8> {
    if nalu.len() < 2 {
        return None;
    }
    Some((nalu[0] >> 1) & 0x3f)
}

#[inline]
fn is_param_set(nalu: &[u8]) -> bool {
    matches!(hevc_nalu_type(nalu), Some(HEVC_TYPE_VPS | HEVC_TYPE_SPS | HEVC_TYPE_PPS))
}

pub(crate) struct H265RtpPacketizer {
    mtu: usize,
    seq: u16,
    timestamp: u32,
}

impl H265RtpPacketizer {
    pub(crate) fn new(mtu: usize) -> Self {
        Self {
            mtu: mtu.max(256),
            seq: 1,
            timestamp: 0,
        }
    }

    /// Packetizes one Annex-B HEVC access unit and advances the 90 kHz RTP timestamp.
    pub(crate) fn packetize_frame(&mut self, annexb: &[u8], samples_90khz: u32) -> Vec<RtpPacket> {
        let nalus = split_annexb_nalus(annexb);
        if nalus.is_empty() {
            self.timestamp = self.timestamp.wrapping_add(samples_90khz);
            return Vec::new();
        }
        let mut payloads: Vec<Bytes> = Vec::with_capacity(nalus.len());
        let mut i = 0;
        while i < nalus.len() {
            if is_param_set(nalus[i]) {
                let start = i;
                let mut agg_len = 2usize; // AP PayloadHdr (2 bytes)
                let mut can_agg = true;
                let mut end = start;
                while end < nalus.len() && is_param_set(nalus[end]) {
                    let needed = 2 + nalus[end].len();
                    if nalus[end].len() > u16::MAX as usize || agg_len + needed > self.mtu {
                        can_agg = false;
                        break;
                    }
                    agg_len += needed;
                    end += 1;
                }
                if can_agg && end - start >= 2 {
                    let mut buf = BytesMut::with_capacity(agg_len);
                    let mut layer_tid_hdr0 = 0u8;
                    let mut min_tid = 7u8;
                    for nalu in &nalus[start..end] {
                        layer_tid_hdr0 |= nalu[0] & 0x01;
                        min_tid = min_tid.min(nalu[1] & 0x07);
                    }
                    buf.put_u8((HEVC_NALU_AP << 1) | layer_tid_hdr0);
                    buf.put_u8((nalus[start][1] & 0xf8) | min_tid.max(1));
                    for nalu in &nalus[start..end] {
                        buf.put_u16(nalu.len() as u16);
                        buf.extend_from_slice(nalu);
                    }
                    payloads.push(buf.freeze());
                    i = end;
                    continue;
                }
            }
            self.push_single_or_fu(nalus[i], &mut payloads);
            i += 1;
        }

        let last_idx = payloads.len().saturating_sub(1);
        let ts = self.timestamp;
        let packets = payloads
            .into_iter()
            .enumerate()
            .map(|(idx, payload)| {
                let seq = self.seq;
                self.seq = self.seq.wrapping_add(1);
                RtpPacket {
                    header: RtpHeader {
                        version: 2,
                        marker: idx == last_idx,
                        sequence_number: seq,
                        timestamp: ts,
                        ..Default::default()
                    },
                    payload,
                }
            })
            .collect();
        self.timestamp = self.timestamp.wrapping_add(samples_90khz);
        packets
    }

    fn push_single_or_fu(&self, nalu: &[u8], out: &mut Vec<Bytes>) {
        if nalu.len() < 2 {
            return;
        }
        if nalu.len() <= self.mtu {
            out.push(Bytes::copy_from_slice(nalu));
            return;
        }
        let nalu_type = (nalu[0] >> 1) & 0x3f;
        let fu_hdr0 = (HEVC_NALU_FU << 1) | (nalu[0] & 0x01);
        let fu_hdr1 = nalu[1];
        let body = &nalu[2..];
        let max_chunk = self.mtu.saturating_sub(3);
        let mut offset = 0usize;
        while offset < body.len() {
            let chunk_len = max_chunk.min(body.len() - offset);
            let is_first = offset == 0;
            let is_last = offset + chunk_len == body.len();
            let mut fu_header = nalu_type;
            if is_first {
                fu_header |= 0x80;
            }
            if is_last {
                fu_header |= 0x40;
            }
            let mut buf = BytesMut::with_capacity(3 + chunk_len);
            buf.put_u8(fu_hdr0);
            buf.put_u8(fu_hdr1);
            buf.put_u8(fu_header);
            buf.extend_from_slice(&body[offset..offset + chunk_len]);
            out.push(buf.freeze());
            offset += chunk_len;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_nalu(nalu_type: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(6 + payload.len());
        out.extend_from_slice(&[0, 0, 0, 1]);
        out.push(nalu_type << 1);
        out.push(1);
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn aggregates_param_sets_and_fragments_idr_n_lp_20() {
        let mut frame = Vec::new();
        frame.extend_from_slice(&make_nalu(32, &[1, 2, 3, 4])); // VPS
        frame.extend_from_slice(&make_nalu(33, &[5, 6, 7, 8, 9])); // SPS
        frame.extend_from_slice(&make_nalu(34, &[10, 11])); // PPS
        // Exact multiple of FU payload size (256 - 3 = 253) * 3 = 759 bytes body.
        let idr_body = vec![0xAB; 253 * 3];
        frame.extend_from_slice(&make_nalu(20, &idr_body)); // IDR_N_LP

        let mut pkt = H265RtpPacketizer::new(256);
        let packets = pkt.packetize_frame(&frame, 3000);
        assert_eq!(packets.len(), 4); // 1 AP + 3 FUs

        // First packet: RFC 7798 AP (type=48)
        assert_eq!((packets[0].payload[0] >> 1) & 0x3f, 48);
        assert!(!packets[0].header.marker);

        // Next 3 packets: RFC 7798 FU (type=49) with FuType=20
        for (idx, p) in packets[1..].iter().enumerate() {
            assert_eq!((p.payload[0] >> 1) & 0x3f, 49);
            assert_eq!(p.payload[2] & 0x3f, 20);
            let s_bit = (p.payload[2] & 0x80) != 0;
            let e_bit = (p.payload[2] & 0x40) != 0;
            assert_eq!(s_bit, idx == 0);
            assert_eq!(e_bit, idx == 2);
            assert_eq!(p.header.marker, idx == 2);
            assert_eq!(p.header.timestamp, 0);
            assert_eq!(p.header.sequence_number, (idx + 2) as u16);
        }

        // Next frame advances timestamp by 3000 and handles TRAIL_R (type=1).
        let p_frame = make_nalu(1, &[0x11, 0x22, 0x33]);
        let p_packets = pkt.packetize_frame(&p_frame, 3000);
        assert_eq!(p_packets.len(), 1);
        assert_eq!(p_packets[0].header.timestamp, 3000);
        assert!(p_packets[0].header.marker);
        assert_eq!((p_packets[0].payload[0] >> 1) & 0x3f, 1);
    }

    #[test]
    fn parses_mixed_3_and_4_byte_start_codes() {
        let mut frame = vec![0, 0, 1, 32 << 1, 1, 0xAA];
        frame.extend_from_slice(&[0, 0, 0, 1, 1 << 1, 1, 0xBB, 0xCC]);
        let nalus = split_annexb_nalus(&frame);
        assert_eq!(nalus.len(), 2);
        assert_eq!((nalus[0][0] >> 1) & 0x3f, 32);
        assert_eq!((nalus[1][0] >> 1) & 0x3f, 1);
    }
}
