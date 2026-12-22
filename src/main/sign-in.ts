// Only these errors are safe to show beside the sign-in button.
export class SignInError extends Error {
  constructor(
    message = 'Sign-in failed. Try again.',
    readonly reason = message
  ) {
    super(message)
  }
}

// Provider errors can contain the address, the redirect URL or credentials. Log only known reasons.
export function signInFailure(provider: string, error: unknown): string {
  if (error instanceof SignInError) {
    console.error(provider, 'sign-in failed:', error.reason)
    return error.message
  }
  const reason = error instanceof Error ? error.message : ''
  const network =
    /^(?:net::)?ERR_(INTERNET_DISCONNECTED|NETWORK_CHANGED|NAME_NOT_RESOLVED|CONNECTION_(?:REFUSED|RESET|CLOSED|TIMED_OUT)|TIMED_OUT|ADDRESS_UNREACHABLE)\b/.exec(
      reason
    )
  if (network) {
    console.error(provider, 'sign-in failed:', network[1])
    return `Can’t reach ${provider}. Check your connection and try again.`
  }
  console.error(
    provider,
    'sign-in failed:',
    error instanceof SyntaxError ? 'Invalid response' : 'Unexpected error'
  )
  return 'Sign-in failed. Try again.'
}

export function checkSignInEmail(expected: string | undefined, email: string): void {
  if (expected && expected !== email) {
    throw new SignInError(
      'That’s a different account. Choose the address on this card or add an account.'
    )
  }
}
