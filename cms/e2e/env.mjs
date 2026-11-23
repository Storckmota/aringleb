/* Shared paths for the e2e groups. The runner (scripts/e2e.mjs) writes the
   one-time invite links here before starting a group. */
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

export const ARTIFACTS = resolve(import.meta.dirname, '.artifacts');

export async function readInvite(email) {
  return (await readFile(resolve(ARTIFACTS, `invite-${email}.txt`), 'utf8')).trim().split('#/invite/')[1];
}
