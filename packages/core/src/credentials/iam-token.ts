import type { CredentialsProvider } from './provider.js';

/** A static IAM token. */
export function iamToken(token: string): CredentialsProvider {
  return { getToken: () => Promise.resolve(token) };
}
