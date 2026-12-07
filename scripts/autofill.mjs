// Gives every past day with no entry the default liters. Run by .github/workflows/autofill.yml
// just after midnight IST. Safe to run any number of times: days that already have an entry are left alone.
//
// Env: APP_KEY (secret).
import { API_URL, APP_KEY, fail, api } from './lib.mjs';

if (!API_URL) fail('apiUrl is missing from web/config.js.');
if (!APP_KEY) fail('Add the APP_KEY repository secret.');

try {
  const res = await api('fill', {});
  console.log(`Filled ${res.filled} missing day(s) before ${res.today}.`);
} catch (e) {
  fail(e.message || String(e));
}
