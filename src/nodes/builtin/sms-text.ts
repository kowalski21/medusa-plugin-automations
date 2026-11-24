/** What a text message costs to send, and a phone number as a provider expects it. */

const BASIC = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ ÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
// these take two characters of room each
const EXTENDED = "\f^{}\\[~]|€"

export type SmsLength = {
  encoding: "GSM-7" | "UCS-2"
  /** What the message counts as: GSM-7 characters (extended ones count twice) or UTF-16 code units. */
  characters: number
  segments: number
}

/** GSM-7 holds 160 characters in one message or 153 in each part of a longer one; anything else (accents beyond GSM, emoji, other scripts) makes it UCS-2: 70 and 67. */
export function smsLength(text: string): SmsLength {
  if (!text) return { encoding: "GSM-7", characters: 0, segments: 0 }
  const chars = Array.from(text)
  const gsm = chars.every((c) => BASIC.includes(c) || EXTENDED.includes(c))
  if (gsm) {
    const characters = chars.reduce((n, c) => n + (EXTENDED.includes(c) ? 2 : 1), 0)
    return { encoding: "GSM-7", characters, segments: characters <= 160 ? 1 : Math.ceil(characters / 153) }
  }
  const characters = text.length
  return { encoding: "UCS-2", characters, segments: characters <= 70 ? 1 : Math.ceil(characters / 67) }
}

/**
 * A phone number cleaned of spaces, dashes, dots and brackets. `00` becomes `+`. A number with one leading zero takes the country
 * code when one is given (0241234567 with 233 is +233241234567); without it, local numbers are left as written. Null when it does
 * not look like a number: 7 to 15 digits, with an optional leading +.
 */
export function normalizePhone(value: string, countryCode?: string): string | null {
  let number = value.trim().replace(/[\s().-]/g, "")
  if (number.startsWith("00")) number = `+${number.slice(2)}`
  const code = countryCode?.replace(/^\+/, "").trim()
  if (code && /^0\d/.test(number)) number = `+${code}${number.slice(1)}`
  return /^\+?\d{7,15}$/.test(number) ? number : null
}
