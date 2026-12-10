// The v6 registry requires a nonempty string. The shared .jb draft format allows up to 32 characters.
export const MAX_TOKEN_SYMBOL_LENGTH = 32

export const TOKEN_SYMBOL_INSTRUCTIONS = `Use 1 to ${MAX_TOKEN_SYMBOL_LENGTH} uppercase letters or digits for the token symbol.`

export function isProjectTokenSymbol(value: string) {
  return value.length <= MAX_TOKEN_SYMBOL_LENGTH && /^[A-Z0-9]+$/.test(value)
}

export function normalizeProjectTokenSymbol(input: unknown): string {
  return typeof input === 'string' ? input.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, MAX_TOKEN_SYMBOL_LENGTH) : ''
}
