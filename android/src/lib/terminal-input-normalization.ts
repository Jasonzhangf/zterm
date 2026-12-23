// @policy-table
export function normalizeTerminalCommittedText(input: string) {
return (!input) ? (() => {
    return '';
  })() : (() => {
const text = input.replace(/\r\n/g, '\n');
let output = '';
__policyT1: for (const char of text) {
    const code = char.codePointAt(0) || 0;
    for (let __policyOnce1 = (code === 0x0a || code === 0x0d) ? 1 : 0; __policyOnce1-- > 0;) {
      output += ' ';
      continue __policyT1;
    }
    for (let __policyOnce2 = (code === 0x3000) ? 1 : 0; __policyOnce2-- > 0;) {
      output += ' ';
      continue __policyT1;
    }
    for (let __policyOnce3 = (code >= 0xff01 && code <= 0xff5e) ? 1 : 0; __policyOnce3-- > 0;) {
      output += String.fromCodePoint(code - 0xfee0);
      continue __policyT1;
    }
    output += char;
  }
return output;
})();
}
