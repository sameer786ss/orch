import {
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js'

export interface CountryCallingCode {
  readonly iso: CountryCode
  readonly name: string
  readonly dialCode: string
}

export const DEFAULT_COUNTRY_ISO: CountryCode = 'US'

const regionNames =
  typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null

export const COUNTRY_CALLING_CODES: readonly CountryCallingCode[] = getCountries()
  .map((iso) => ({
    iso,
    name: regionNames?.of(iso) ?? iso,
    dialCode: `+${getCountryCallingCode(iso)}`,
  }))
  .sort((a, b) => a.name.localeCompare(b.name))

const COUNTRIES_BY_ISO = new Map<string, CountryCallingCode>(
  COUNTRY_CALLING_CODES.map((c) => [c.iso, c]),
)

export function findCountryByIso(iso: string): CountryCallingCode {
  return (
    COUNTRIES_BY_ISO.get(iso.toUpperCase()) ??
    COUNTRIES_BY_ISO.get(DEFAULT_COUNTRY_ISO) ??
    COUNTRY_CALLING_CODES[0]!
  )
}

export function detectBrowserCountryIso(): CountryCode {
  if (typeof navigator === 'undefined') return DEFAULT_COUNTRY_ISO
  const locales = [navigator.language, ...(navigator.languages ?? [])].filter(Boolean)
  for (const locale of locales) {
    const parts = locale.split(/[-_]/)
    const region = parts.length >= 2 ? parts[parts.length - 1]?.toUpperCase() : ''
    if (region && region.length === 2 && COUNTRIES_BY_ISO.has(region)) {
      return region as CountryCode
    }
  }
  return DEFAULT_COUNTRY_ISO
}

export function splitPastedInternationalNumber(
  raw: string,
): { iso: CountryCode; nationalDigits: string } | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('+')) return null
  const parsed = parsePhoneNumberFromString(trimmed)
  if (!parsed?.country) return null
  return {
    iso: parsed.country,
    nationalDigits: parsed.nationalNumber,
  }
}
