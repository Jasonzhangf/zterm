# Buffer-sync frame assembly payload facts (zero-copy WASM input)

Date: 2026-12-25
Status: Accepted

## Context

`client_buffer_frame_assembly` evaluates every incoming buffer-sync chunk through
`zterm-terminal` WASM (`terminal_frame_assemble`). The TypeScript shell previously
passed the complete `TerminalBufferPayload`, including every compact wire line
(`{ i, t, w, s }`) or legacy `cells[]`, as JSON over the WASM ABI. The Rust circuit
only needs:

- frame metadata (revision, frame/chunk window, cols/rows, cursor, timestamps),
- the line index list for the dense-line check,
- line cell contents only when comparing a duplicate chunk (`previousChunk != null`).

Passing the full payload serialized every frame chunk's terminal contents to JSON
again, after wave 9 already kept compact wire lines zero-copy through frame assembly.
`measurePayloadBytes` also materialized a full JSON string just to account retained
bytes.

## Decision

1. The TypeScript PEP constructs a metadata-only `payloadSummary` plus
   `payloadLineIndices` (reading only `line.i` / `line.index`). It sends the full
   `payload` only when `previousChunk` exists (duplicate-chunk equality path).
2. Rust `FrameAssembleRequest` accepts `payloadSummary` + `payloadLineIndices` and
   uses them for all frame decisions, state projections and complete-frame metadata
   checks. Legacy full-payload requests remain supported as a fallback path; duplicate
   equality continues to compare normalized wire lines in Rust.
3. `measurePayloadBytes` becomes an allocation-free bounded estimate of serialized
   wire bytes (per-line text UTF-8 length / legacy cell count plus metadata overhead)
   used only for the 64 MiB retained-frame resource budget.

The policy owner stays `rust/crates/zterm-terminal/src/frame_assembly.rs`; the
TypeScript shell only collects facts and applies the returned action.