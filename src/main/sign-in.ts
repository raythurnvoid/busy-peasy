// Only these errors are safe to show beside the sign-in button.
export class SignInError extends Error {}

export function checkSignInEmail(expected: string | undefined, email: string): void {
  if (expected && expected !== email) {
    throw new SignInError('That’s a different account. Choose the address on this card or add an account.')
  }
}
