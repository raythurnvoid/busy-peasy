import { cause, log } from './log'

// Only these errors are safe to show beside the sign-in button.
export class SignInError extends Error {
  constructor(
    message = 'Sign-in failed. Try again.',
    readonly reason = message,
    options?: ErrorOptions
  ) {
    super(message, options)
  }
}

// Provider errors can contain the address, the redirect URL or credentials. Log only known reasons.
export function signInFailure(provider: string, error: unknown, login: string): string {
  const reason = error instanceof SignInError ? error.reason : cause(error)
  const more = error instanceof SignInError && error.cause ? ': ' + cause(error.cause) : ''
  log(`Login ${login}: failed: ${reason}${more}`)
  return safeSignInError(provider, error).message
}

export function safeSignInError(provider: string, error: unknown): SignInError {
  if (error instanceof SignInError) return error
  const reason = error instanceof Error ? error.message : ''
  const network =
    /^(?:net::)?ERR_(INTERNET_DISCONNECTED|NETWORK_CHANGED|NAME_NOT_RESOLVED|CONNECTION_(?:REFUSED|RESET|CLOSED|TIMED_OUT)|TIMED_OUT|ADDRESS_UNREACHABLE)\b/.exec(
      reason
    )
  if (network) {
    return new SignInError(
      `Can’t reach ${provider}. Check your connection and try again.`,
      network[1]
    )
  }
  return new SignInError(
    undefined,
    error instanceof SyntaxError ? 'Invalid response' : 'Unexpected error'
  )
}

export function checkSignInEmail(expected: string | undefined, email: string): void {
  if (expected && expected !== email) {
    throw new SignInError(
      `That’s a different account. Sign in with ${expected}.`,
      'Different account'
    )
  }
}
