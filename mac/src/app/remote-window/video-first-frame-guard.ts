export function isYuvZeroGreenRgbaSample(rgba: Uint8ClampedArray): boolean {
  if (rgba.length < 4) return false;
  let opaqueCount = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const a = rgba[i + 3] ?? 0;
    if (a < 200) continue;
    const r = rgba[i] ?? 0;
    const g = rgba[i + 1] ?? 0;
    const b = rgba[i + 2] ?? 0;
    opaqueCount += 1;
    if (g < 80 || r > 32 || b > 32 || (g - r) < 55 || (g - b) < 55) {
      return false;
    }
  }
  return opaqueCount > 0;
}
