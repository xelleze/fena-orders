/** An exact non-negative decimal: `units / 10^scale`, with no trailing fractional zeros. */
export type Decimal = { readonly units: bigint; readonly scale: number };

const DECIMAL_TEXT = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/u;
const MAX_DIGITS = 64;
const MAX_EXPONENT = 64;

function normalize(units: bigint, scale: number): Decimal {
    let normalizedUnits = units;
    let normalizedScale = scale;
    while (normalizedScale > 0 && normalizedUnits % 10n === 0n) {
        normalizedUnits /= 10n;
        normalizedScale -= 1;
    }
    return { units: normalizedUnits, scale: normalizedScale };
}

/** Accepts plain and exponent notation, as JSON numbers may use either. */
export function parseDecimal(text: string): Decimal | undefined {
    const match = DECIMAL_TEXT.exec(text);
    if (!match) return undefined;

    const [, integer = "", fraction = "", exponentText = "0"] = match;
    const exponent = Number(exponentText);
    if (integer.length + fraction.length > MAX_DIGITS || Math.abs(exponent) > MAX_EXPONENT)
        return undefined;

    const digits = BigInt(integer + fraction);
    const scale = fraction.length - exponent;
    return scale >= 0 ? normalize(digits, scale) : normalize(digits * 10n ** BigInt(-scale), 0);
}

export function formatDecimal(value: Decimal): string {
    const digits = value.units.toString().padStart(value.scale + 1, "0");
    if (value.scale === 0) return digits;
    return `${digits.slice(0, -value.scale)}.${digits.slice(-value.scale)}`;
}

export function parsePositiveDecimal(text: string): Decimal | undefined {
    const value = parseDecimal(text);
    return value !== undefined && value.units > 0n ? value : undefined;
}
