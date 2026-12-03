/** Household credential check, constant-time for the username and always running bcrypt. */
import { createHash, timingSafeEqual } from 'node:crypto';

export type CompareFn = (password: string, hash: string) => Promise<boolean>;

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * True only if both the username and password match. bcrypt runs on every call, whether or not
 * the username matched, so response time does not reveal which part was wrong.
 */
export async function checkCredentials(
  input: { username: string; password: string },
  expected: { username: string; passwordHash: string },
  compare: CompareFn,
): Promise<boolean> {
  // Equal-length digests make timingSafeEqual usable for strings of any length.
  const usernameOk = timingSafeEqual(digest(input.username), digest(expected.username));
  const passwordOk = await compare(input.password, expected.passwordHash);
  return usernameOk && passwordOk;
}
