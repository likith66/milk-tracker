// Sends tonight's milk reminder to every subscribed browser. Run by .github/workflows/notify.yml.
//
// Env: APP_KEY, VAPID_PRIVATE_KEY (secrets), TEST ("true" for a test notification),
//      FORCE ("true" for a manual run: send even if already sent or already logged today),
//      EARLIEST_IST ("22:00": scheduled runs wait until then, and skip if they start outside the evening window).
import webpush from 'web-push';
import { API_URL, VAPID_PUBLIC, PAGE_URL, APP_KEY, VAPID_PRIVATE_KEY, fail, istNow, api } from './lib.mjs';

const TEST = process.env.TEST === 'true';
const FORCE = process.env.FORCE === 'true';

if (!API_URL || !VAPID_PUBLIC) fail('apiUrl or vapidPublicKey is missing from web/config.js.');
if (!APP_KEY || !VAPID_PRIVATE_KEY) fail('Add the APP_KEY and VAPID_PRIVATE_KEY repository secrets.');

// GitHub can start a scheduled run hours late. A run that starts more than 20 minutes before the
// time, or after midnight, is not tonight's reminder, so it must not send one. Returns false to skip.
async function waitUntilEarliest() {
  const m = /^(\d\d):(\d\d)$/.exec(process.env.EARLIEST_IST || '');
  if (!m || TEST || FORCE) return true;
  const now = istNow();
  const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const targetMin = +m[1] * 60 + +m[2];
  if (nowMin < targetMin - 20) {
    const hh = String(now.getUTCHours()).padStart(2, '0'), mm = String(now.getUTCMinutes()).padStart(2, '0');
    console.log(`This run started at ${hh}:${mm} IST, outside the window for the ${m[0]} reminder, so nothing was sent.`);
    return false;
  }
  const wait = (targetMin - nowMin) * 60 - now.getUTCSeconds();
  if (wait > 0) {
    console.log(`Waiting ${wait}s until ${m[0]} IST.`);
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
  return true;
}

// The reminder expires at midnight IST, so a phone that was off all evening never shows a stale one.
function secondsUntilMidnightIst() {
  const now = istNow();
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(60, Math.floor((midnight - now.getTime()) / 1000));
}

async function main() {
  if (!(await waitUntilEarliest())) return;
  const job = await api('pushData', { test: TEST, force: FORCE });
  if (!job.due) {
    const why = {
      logged: `Today (${job.date}) is already logged, so no reminder is needed. Run the workflow by hand to send it anyway.`,
      sent: `Already sent for ${job.date}. Run the workflow by hand to send it again.`,
      setup: 'The tracker is not set up yet. Open the site and finish the first-run form.'
    };
    console.log(why[job.reason] || `Nothing to send for ${job.date}. Update Code.gs in Apps Script and redeploy it.`);
    return;
  }
  if (!job.subscriptions.length) { console.log('No browsers are subscribed.'); return; }

  webpush.setVapidDetails(PAGE_URL, VAPID_PUBLIC, VAPID_PRIVATE_KEY);
  const payload = JSON.stringify({ title: job.title, body: job.body, tag: 'milk-' + job.date, url: PAGE_URL });
  const options = { TTL: secondsUntilMidnightIst(), urgency: 'high' };

  let sent = 0, failed = 0;
  const gone = [];
  for (const sub of job.subscriptions) {
    try {
      await webpush.sendNotification(sub, payload, options);
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) gone.push(sub.endpoint); // browser unsubscribed
      else {
        failed++;
        console.error(e.statusCode === 403
          ? 'One send failed (HTTP 403): that browser subscribed with a different key, or VAPID_PRIVATE_KEY does not match vapidPublicKey. Open the site in that browser to re-subscribe.'
          : `One send failed (HTTP ${e.statusCode || '?'}).`);
      }
    }
  }
  console.log(`Sent ${sent}, failed ${failed}, removed ${gone.length} expired subscription(s).`);
  await api('pushDone', { date: job.date, test: TEST, sent, gone });
  if (!sent && failed) fail('No notification could be sent.');
}

main().catch((e) => fail(e.message || String(e)));
