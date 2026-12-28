// Decimal inputs are converted to rational numbers once. Keep all factors
// exact until rounding the final amount of each segment to integer fen.
export function roundedProduct(factors: readonly number[], divisor = 1, places = 2) {
  let numerator = 10n ** BigInt(places);
  let denominator = BigInt(divisor);
  for (const value of factors) {
    if (!Number.isFinite(value) || value < 0) return NaN;
    const [decimal, exponent = '0'] = String(value).split('e');
    const [whole, fraction = ''] = decimal.split('.');
    const scale = fraction.length - Number(exponent);
    numerator *= BigInt(whole + fraction);
    if (scale > 0) denominator *= 10n ** BigInt(scale);
    else numerator *= 10n ** BigInt(-scale);
  }
  const rounded = (numerator + denominator / 2n) / denominator;
  return Number(rounded) / 10 ** places;
}

// Explicit zero is valid for custom rates. Missing and malformed rates
// must not become a zero rate or a default LPR multiplier.
export function parseInterestInput(raw: string, grouped = false): number {
  const text = raw.trim().replace(/[０-９．，]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (grouped && /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) return Number(text.replaceAll(',', ''));
  return /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ? Number(text) : NaN;
}
