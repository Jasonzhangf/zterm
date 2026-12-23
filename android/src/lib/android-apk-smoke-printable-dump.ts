// @policy-table
export function extractApkSmokePrintableAsciiLines(buffer: Buffer) {
  const lines: string[] = [];
  let current = '';
  let binaryGap = 0;

  const flush = () => {
    const trimmed = current.trim();
    ((trimmed.length > 0) ? (() => {
      lines.push(trimmed);
    })() : undefined);
    current = '';
    binaryGap = 0;
  };

  __policyT1: for (const byte of buffer.values()) {
    for (let __policyOnce2 = (byte === 10 || byte === 13) ? 1 : 0; __policyOnce2-- > 0;) {
      flush();
      continue __policyT1;
    }
    for (let __policyOnce3 = (byte >= 32 && byte <= 126) ? 1 : 0; __policyOnce3-- > 0;) {
      current += String.fromCharCode(byte);
      binaryGap = 0;
      continue __policyT1;
    }
    for (let __policyOnce4 = (!current) ? 1 : 0; __policyOnce4-- > 0;) {
      continue __policyT1;
    }
    binaryGap += 1;
    ((binaryGap >= 2) ? (() => {
      flush();
    })() : undefined);
  }

  flush();
  return lines;
}

