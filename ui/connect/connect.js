// The connect page: opens Plaid Link to add a bank or brokerage (a new connection), or, with
// ?item=<id>&mode=reconnect|accounts, to sign in again or change which accounts are shared (the same
// connection: update mode, nothing new is used). Every Plaid call is the server's; this page only
// holds the short-lived link token while Link is open, and hands the public token straight back.
import { keepAlive } from '/ui/alive.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const itemId = params.get('item');
const mode = itemId ? (params.get('mode') === 'accounts' ? 'accounts' : 'reconnect') : 'new';
const ACCOUNTS = '/ui/wada/#/accounts';

// the colours chosen in Portfolio Tracker
try {
  const s = JSON.parse(localStorage.getItem('gold-stack.wada') || '{}');
  window.WadaPalettes.apply(s.palette, s.theme, s.gainLoss, s.marks);
} catch { window.WadaPalettes?.apply(); }

// the server stops a little after the last page of the app closes; this page counts as one
keepAlive();

async function call(method, url, body) {
  const res = await fetch(url, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw Object.assign(new Error(data?.error || `The server answered ${res.status}`), { status: res.status, data });
  return data;
}

// Plaid Link's reports go to the server's log (session id, institution, error codes): never tokens.
const report = (kind, extra) => call('POST', '/api/plaid/link-event', { kind, itemId, ...extra }).catch(() => {});

function showError(text) {
  $('error').hidden = !text;
  $('error').textContent = text || '';
}

function li(html) { const el = document.createElement('li'); el.innerHTML = html; return el; }
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let state = null;
let handler = null;

function describe() {
  const prod = state.env === 'production';
  $('envtag').hidden = prod;
  const item = itemId ? state.items.find((x) => x.itemId === itemId) : null;
  if (itemId && !item) throw new Error('That connection is not in Portfolio Tracker any more.');
  const facts = $('facts');
  facts.replaceChildren();
  if (mode === 'new') {
    $('title').textContent = 'Add a bank or brokerage';
    facts.append(
      li(prod
        ? `<b>${state.created} of ${state.limit} free connections used.</b> One sign-in is one connection, however many accounts it holds.`
        : '<b>Sandbox: Plaid’s test banks.</b> Pick any bank and sign in with username <code>user_good</code>, password <code>pass_good</code>. Free, and it does not count.'),
      li('Disconnecting later does not give a connection back, and connecting the same sign-in twice uses two. To fix or add accounts at a bank already here, use <b>Reconnect</b> or <b>Change accounts</b> on the Accounts page.'),
      li('Plaid reads balances, up to 24 months of activity, investments and debts. Nothing here can move money.'),
    );
    const names = state.items.map((x) => x.institutionName);
    $('have').hidden = !names.length;
    $('have').innerHTML = names.length ? `<p><b>Already connected:</b> ${names.map(esc).join(', ')}</p>` : '';
    if (prod && state.created >= state.limit) throw new Error(`All ${state.limit} free connections are used. Plaid refuses another one unless the plan is upgraded in the Plaid Dashboard.`);
  } else {
    $('title').textContent = mode === 'accounts' ? `Change accounts at ${item.institutionName}` : `Reconnect ${item.institutionName}`;
    $('lede').textContent = mode === 'accounts'
      ? 'Choose which accounts Plaid shares with Portfolio Tracker. You sign in on Plaid’s window; Portfolio Tracker never sees your password.'
      : 'Sign in again on Plaid’s window, so Portfolio Tracker can keep reading this connection. Portfolio Tracker never sees your password.';
    facts.append(li('<b>This keeps the same connection:</b> it does not use another of your free ones.'));
    document.title = `Portfolio Tracker · ${$('title').textContent}`;
  }
}

// A fresh link token and a fresh Link (the old one is destroyed first). Link is made ready as the
// page loads and opens only when the button is pressed. keepError: a failure just shown stays up.
async function prepare({ keepError = false } = {}) {
  if (!keepError) showError('');
  retry = false;
  $('go').disabled = true;
  $('go').textContent = 'Getting Plaid ready…';
  state = await call('GET', '/api/plaid/status'); // set up or not, connections used, their names: no balances
  if (!state.configured) throw new Error(state.why || 'Plaid is not set up.');
  describe();
  if (!window.Plaid) throw new Error('Plaid’s sign-in window could not be loaded. Check the internet connection and reload this page.');
  const { link_token } = await call('POST', '/api/plaid/link-token', itemId ? { itemId, accounts: mode === 'accounts' } : {});
  handler?.destroy();
  handler = window.Plaid.create({ token: link_token, onSuccess, onExit, onEvent });
  $('go').disabled = false;
  $('go').textContent = mode === 'new' ? 'Continue with Plaid' : mode === 'accounts' ? 'Choose accounts' : 'Sign in again';
}

// The button, when getting Plaid ready failed: it says so and tries again when pressed.
function canRetry() {
  retry = true;
  $('go').disabled = false;
  $('go').textContent = 'Try again';
}

// After a failure: the message stays up while Link is made ready for another try. If that fails
// too, both are said and the button can try again.
async function recover(message) {
  showError(message);
  try {
    await prepare({ keepError: true });
  } catch (err) {
    showError(`${message} ${err.message}`);
    canRetry();
  }
}

function onEvent(eventName, metadata) {
  report('event', { event: eventName, metadata });
}

async function onExit(error, metadata) {
  report('exit', { error: error ? { error_type: error.error_type, error_code: error.error_code } : null, metadata });
  if (!error) return; // closed by the person: nothing to say
  await recover(error.display_message || 'Plaid could not finish connecting. Try again: a wrong password or a bank that is briefly down are the usual reasons.');
}

function showDone(headline, detail) {
  $('ask').hidden = true;
  $('done').hidden = false;
  $('done').innerHTML = `<h2>${esc(headline)}</h2><p class="muted">${esc(detail)}</p><div class="btns" style="margin-top:18px"><a class="btn solid" href="${ACCOUNTS}" id="back">See it on Accounts</a></div>`;
  $('back').focus();
}

function saving() {
  showError('');
  $('go').disabled = true;
  $('go').textContent = 'Saving…';
}

async function onSuccess(publicToken, metadata) {
  report('success', { metadata });
  if (!itemId) return exchange({ public_token: publicToken, metadata });
  // update mode: the connection already has its token; nothing is exchanged (ITEM-003)
  saving();
  try {
    await call('POST', '/api/finance/refresh', { itemId, brief: true }); // brief: answered without the figures
    const name = state.items.find((x) => x.itemId === itemId)?.institutionName || 'The connection';
    showDone(mode === 'accounts' ? `${name}: accounts updated` : `${name} is reconnected`, 'Its balances and activity are being read again.');
  } catch (err) {
    await recover(`The sign-in worked, but reading the connection again did not: ${err.message} Refresh on the Accounts page tries again.`);
  }
}

// A new connection: the public token goes to the server, which keeps the connection.
async function exchange(body) {
  saving();
  try {
    const done = await call('POST', '/api/plaid/exchange', body);
    showDone(`${done.institutionName} is connected`, `${done.accounts === 1 ? 'One account' : `${done.accounts} accounts`} found. Activity, investments and debts arrive over the next few minutes as Plaid imports them.`);
  } catch (err) {
    if (err.status === 409 && err.data?.code === 'SAME_INSTITUTION' && !body.confirm) return askSame(body, err.data);
    if (err.status === 409) {
      // already connected: nothing was exchanged; the way on is the existing connection on Accounts
      showError(err.message);
      goTo = ACCOUNTS;
      $('go').disabled = false;
      $('go').textContent = 'Go to Accounts';
      return;
    }
    await recover(err.message);
  }
}

// The institution is connected already, through another sign-in or the same one. Nothing has been
// used yet: a second, different login is added only when the person says so.
function askSame(body, info) {
  const name = info?.institutionName || 'This institution';
  const prod = state?.env === 'production';
  $('same-text').textContent = `${name} is already connected. Is this a second, different login at ${name}, such as a partner’s or a business login? ${prod ? `Adding it uses another of your ${state.limit} connections, and disconnecting later does not give it back.` : 'In the Sandbox it is free.'} If it is the same login, nothing needs adding: on Accounts, use Change accounts on ${name} to share other accounts.`;
  $('same').hidden = false;
  $('ask-btns').hidden = true;
  $('same-yes').onclick = () => {
    $('same').hidden = true;
    $('ask-btns').hidden = false;
    exchange({ ...body, confirm: true });
  };
  $('same-no').onclick = () => { location.href = ACCOUNTS; };
  $('same-no').focus();
}

let goTo = null;
let retry = false;
$('go').addEventListener('click', () => {
  if (goTo) { location.href = goTo; return; }
  if (retry) { prepare().catch((err) => { showError(err.message); canRetry(); }); return; }
  showError('');
  handler?.open();
});

prepare().catch((err) => {
  showError(err.message);
  $('go').textContent = 'Not available';
});

// the colours kept on the server win, as in the app itself
fetch('/api/settings').then((r) => r.json()).then((s) => { if (s.palette != null) window.WadaPalettes.apply(s.palette, s.theme, s.gainLoss, s.marks); }).catch(() => {});
