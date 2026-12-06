"use client"

import * as React from "react"
import { cn } from "cn"
import { Check, ChevronDown, Search } from "lucide-react"
import {
  COUNTRY_CALLING_CODES,
  findCountryByIso,
  splitPastedInternationalNumber,
} from "@/lib/countries"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"

export interface PhoneNumberInputProps {
  id?: string
  countryIso: string
  onCountryChange: (iso: string) => void
  nationalNumber: string
  onNationalNumberChange: (digits: string) => void
  disabled?: boolean
  autoFocus?: boolean
  required?: boolean
  placeholder?: string
  className?: string
}

const E164_MAX_DIGITS = 15

export function PhoneNumberInput({
  id,
  countryIso,
  onCountryChange,
  nationalNumber,
  onNationalNumberChange,
  disabled = false,
  autoFocus = false,
  required = false,
  placeholder = "Phone number",
  className,
}: PhoneNumberInputProps) {
  const [open, setOpen] = React.useState(false)
  const [search, setSearch] = React.useState("")
  const numberInputRef = React.useRef<HTMLInputElement | null>(null)

  const selectedCountry = React.useMemo(
    () => findCountryByIso(countryIso),
    [countryIso]
  )

  const maxLocalDigits = Math.max(
    4,
    E164_MAX_DIGITS - (selectedCountry.dialCode.length - 1)
  )

  const filteredCountries = React.useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return COUNTRY_CALLING_CODES
    const queryDigits = query.replace(/\D/g, "")
    return COUNTRY_CALLING_CODES.filter((country) => {
      if (country.name.toLowerCase().includes(query)) return true
      if (country.iso.toLowerCase().includes(query)) return true
      if (country.dialCode.includes(query)) return true
      if (queryDigits && country.dialCode.slice(1).startsWith(queryDigits)) {
        return true
      }
      return false
    })
  }, [search])

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen)
    if (!nextOpen) {
      setSearch("")
    }
  }

  const handleSelectCountry = (iso: string) => {
    const nextCountry = findCountryByIso(iso)
    const nextMax = Math.max(
      4,
      E164_MAX_DIGITS - (nextCountry.dialCode.length - 1)
    )
    onCountryChange(nextCountry.iso)
    if (nationalNumber.length > nextMax) {
      onNationalNumberChange(nationalNumber.slice(0, nextMax))
    }
    setOpen(false)
    setSearch("")
    requestAnimationFrame(() => {
      numberInputRef.current?.focus()
    })
  }

  const handleNumberChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value
    const pasted = splitPastedInternationalNumber(raw)
    if (pasted) {
      const matched = findCountryByIso(pasted.iso)
      const matchedMax = Math.max(
        4,
        E164_MAX_DIGITS - (matched.dialCode.length - 1)
      )
      onCountryChange(matched.iso)
      onNationalNumberChange(pasted.nationalDigits.slice(0, matchedMax))
      return
    }
    const digitsOnly = raw.replace(/\D/g, "").slice(0, maxLocalDigits)
    onNationalNumberChange(digitsOnly)
  }

  return (
    <div className={cn("flex items-center gap-2", className)}>
      <DropdownMenu open={open} onOpenChange={handleOpenChange}>
        <DropdownMenuTrigger
          disabled={disabled}
          render={
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={disabled}
              aria-label={`Country code ${selectedCountry.name} ${selectedCountry.dialCode}`}
              className="h-11 shrink-0 gap-1.5 px-3 font-mono text-sm"
            />
          }
        >
          <span className="text-xs font-sans font-medium text-muted-foreground">
            {selectedCountry.iso}
          </span>
          <span>{selectedCountry.dialCode}</span>
          <ChevronDown className="size-3.5 opacity-60" />
        </DropdownMenuTrigger>

        <DropdownMenuContent
          align="start"
          className="w-72 min-w-72 p-0"
        >
          <div className="sticky top-0 z-10 bg-popover p-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key !== "Escape") {
                    e.stopPropagation()
                  }
                }}
                onKeyUp={(e) => e.stopPropagation()}
                placeholder="Search country or code"
                aria-label="Search country or dialing code"
                className="h-8 pl-8 text-xs"
              />
            </div>
          </div>
          <DropdownMenuSeparator className="mx-0 my-0" />
          <div className="max-h-60 overflow-y-auto p-1">
            {filteredCountries.length === 0 ? (
              <div className="px-2 py-4 text-center text-xs text-muted-foreground">
                No matching countries
              </div>
            ) : (
              filteredCountries.map((country) => {
                const isSelected = country.iso === selectedCountry.iso
                return (
                  <DropdownMenuItem
                    key={country.iso}
                    onClick={() => handleSelectCountry(country.iso)}
                    className="flex items-center justify-between gap-2 px-2 py-1.5"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Check
                        className={cn(
                          "size-3.5 shrink-0",
                          isSelected ? "opacity-100 text-primary" : "opacity-0"
                        )}
                      />
                      <span className="truncate text-sm">{country.name}</span>
                    </span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {country.dialCode}
                    </span>
                  </DropdownMenuItem>
                )
              })
            )}
          </div>
        </DropdownMenuContent>
      </DropdownMenu>

      <Input
        ref={numberInputRef}
        id={id}
        type="tel"
        inputMode="numeric"
        autoComplete="tel-national"
        autoFocus={autoFocus}
        required={required}
        disabled={disabled}
        placeholder={placeholder}
        value={nationalNumber}
        onChange={handleNumberChange}
        className="h-11 flex-1 font-mono tracking-wide"
      />
    </div>
  )
}
