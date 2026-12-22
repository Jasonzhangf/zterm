// @policy-table
export const TERMINAL_INPUT_CHUNK_BYTES = 64 * 1024;
export const TERMINAL_INPUT_DAEMON_FRAME_MAX_BYTES = 256 * 1024;
export const TERMINAL_INPUT_TMUX_WRITE_CHUNK_BYTES = 256;
export const TERMINAL_INPUT_TMUX_WRITE_SETTLE_MS = 2;

export function getTerminalInputUtf8ByteLength(input: string) {
  return new TextEncoder().encode(input).byteLength;
}

function getCodePointUtf8ByteLength(codePoint: number) {
return (codePoint <= 0x7f) ? (() => { return 1; })() : (codePoint <= 0x7ff) ? (() => { return 2; })() : (codePoint <= 0xffff) ? (() => { return 3; })() : (() => {
return 4;
})();
}

export function splitTerminalInputUtf8Chunks(
  input: string,
  maxChunkBytes = TERMINAL_INPUT_CHUNK_BYTES,
) {
return (!Number.isFinite(maxChunkBytes) || maxChunkBytes < 4) ? (() => {
    throw new Error('terminal input chunk size must be at least 4 UTF-8 bytes');
  })() : (!input) ? (() => {
    return [] as string[];
  })() : (() => {
const chunks: string[] = [];
let current = '';
let currentBytes = 0;
__policyT1: for (let index = 0; index < input.length;) {
    const codePoint = input.codePointAt(index);
    for (let __policyOnce1 = (codePoint === undefined) ? 1 : 0; __policyOnce1-- > 0;) {
      break __policyT1;
    }
    const liveCodePoint = codePoint!;
    const text = String.fromCodePoint(liveCodePoint);
    const bytes = getCodePointUtf8ByteLength(liveCodePoint);
    ((currentBytes > 0 && currentBytes + bytes > maxChunkBytes) ? (() => {
      chunks.push(current);
      current = '';
      currentBytes = 0;
    })() : undefined);
    current += text;
    currentBytes += bytes;
    index += text.length;
  }
((current) ? (() => {
    chunks.push(current);
  })() : undefined);
return chunks;
})();
}
