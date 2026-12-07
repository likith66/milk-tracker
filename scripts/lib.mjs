// Shared by the two GitHub Actions jobs. The repository is public, so these scripts never log
// message text, amounts or subscription endpoints: only counts.
import fs from 'node:fs';

const cfgText = fs.readFileSync(new URL('../web/config.js', import.meta.url), 'utf8');
const pick = (name) => (cfgText.match(new RegExp(name + "\\s*:\\s*'([^']*)'")) || [])[1] || '';

export const API_URL = pick('apiUrl');
export const VAPID_PUBLIC = pick('vapidPublicKey');
export const PAGE_URL = 'https://likith66.github.io/milk-tracker/';
export const { APP_KEY, VAPID_PRIVATE_KEY } = process.env;

export function fail(msg) { console.error('::error::' + msg); process.exit(1); }

// India has no daylight saving, so IST is always UTC+5:30.
const IST_MS = 5.5 * 3600 * 1000;
export function istNow() { return new Date(Date.now() + IST_MS); }

export async function api(action, data) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ key: APP_KEY, action, data }),
        redirect: 'follow'
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error === 'unauthorized' ? 'The APP_KEY secret does not match the sheet.' : String(json.error));
      return json;
    } catch (e) {
      if (attempt >= 3 || /APP_KEY/.test(e.message)) throw e;
      await new Promise((r) => setTimeout(r, 5000 * attempt));
    }
  }
}
