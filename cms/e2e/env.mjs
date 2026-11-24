/* Shared paths for the e2e groups. The runner (scripts/e2e.mjs) writes the
   one-time invite links here before starting a group. */
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

export const ARTIFACTS = resolve(import.meta.dirname, '.artifacts');

export async function readInvite(email) {
  // CMS_E2E_INVITES: the remote runs keep their invites in their own folder.
  return (await readFile(resolve(process.env.CMS_E2E_INVITES || ARTIFACTS, `invite-${email}.txt`), 'utf8')).trim().split('#/invite/')[1];
}
