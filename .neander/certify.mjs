import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const origin = new URL(process.env.NEANDER_CERTIFICATION_ORIGIN);
const inbox = process.env.NEANDER_CERTIFICATION_INBOX;
const mailToken = process.env.NEANDER_CERTIFICATION_MAIL_TOKEN;
assert.equal(origin.href, `${origin.origin}/`);
assert.equal(origin.protocol, 'https:');
assert.ok(inbox && mailToken, 'Require the disposable staging inbox');

let cookie;
async function app(path, { status = 200, method = 'GET', body, headers = {}, anonymous = false } = {}) {
  const response = await fetch(new URL(path, origin), {
    method, redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: {
      Origin: origin.origin,
      ...(!anonymous && cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, status, `${method} ${path}`);
  return response;
}

function session(response) {
  const value = response.headers.getSetCookie().map(part => part.split(';', 1)[0]).join('; ');
  assert.ok(value, 'Owner registration establishes a session');
  return value;
}

async function mailbox(path) {
  const response = await fetch(new URL(path, 'https://api.mail.tm'), {
    headers: { Authorization: `Bearer ${mailToken}` }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, 'Read the disposable mailbox');
  return response.json();
}

async function waitForMail(subject, link, timeout = 180_000) {
  const inspected = new Set();
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const listed of (await mailbox('/messages'))['hydra:member']) {
      if (inspected.has(listed.id) || !subject.test(listed.subject)) continue;
      const message = await mailbox(`/messages/${encodeURIComponent(listed.id)}`);
      const content = [message.text, ...(message.html || [])].join('\n');
      if (message.to.some(item => item.address === inbox) && content.includes(origin.origin + link)) return message.id;
      inspected.add(listed.id);
    }
    await pause(3_000);
  }
  throw new Error('No matching email arrived from this deployment');
}

async function verifyBacklinks(path) {
  const createPage = async title => (await app(path, { method: 'POST', body: { title } })).json();
  const source = await createPage('Directory');
  const target = await createPage('Handover');
  const relative = `/p/${target.id}`;
  const slug = encodeURIComponent(target.slug);
  const absolute = new URL(`/p/${slug}?view=summary#cell`, origin).href;
  const link = href => ({ type: 'link', href, content: [{ type: 'text', text: 'Handover' }] });
  const sourcePath = `${path}/${source.id}`;
  const save = async (baseRevision, content) => (await app(`${sourcePath}/content`, {
    method: 'PUT', body: { baseRevision, content },
  })).json();
  const checkBacklinks = async (expected, message) => {
    const { pages } = await (await app(`${path}/${target.id}/backlinks`)).json();
    assert.deepEqual(pages.map(page => page.id), expected, message);
  };

  const { page: byId } = await (await app(`${path}/${target.id}`)).json();
  const { page: bySlug } = await (await app(`${path}/by-slug/${slug}`)).json();
  assert.equal(byId.id, target.id, 'ID opens Handover');
  assert.equal(bySlug.id, target.id, 'Slug opens the same Handover page');
  const table = { type: 'table', content: { type: 'tableContent', rows: [
    { cells: [{ type: 'tableCell', content: [link(absolute)] }] },
  ] } };
  const saved = await save(1, [table]);
  const { page } = await (await app(sourcePath)).json();
  assert.equal(page.content[0].content.rows[0].cells[0].content[0].href, absolute, 'Full page URL persists in the table cell on reload');
  await checkBacklinks([source.id], 'Full same-origin URL in a table cell creates one backlink');

  const mixed = await save(saved.revision, [{ type: 'paragraph', content: [link(relative), link(absolute)] }]);
  await checkBacklinks([source.id], 'Equivalent links create only one backlink');
  await save(mixed.revision, []);
  await checkBacklinks([], 'Removing the links removes the backlink');
  await app(`${sourcePath}/revisions/${saved.revision}/restore`, { method: 'POST', body: {} });
  await checkBacklinks([source.id], 'Restoring the full URL restores its backlink');
  console.info('Backlinks passed for ID and slug lookup, and saved, deduplicated, removed and restored same-origin links.');
}

const ready = await app('/ready');
assert.equal(await ready.text(), '');
assert.equal(ready.headers.has('set-cookie'), false);

// Use a disposable workspace owner without reading the deployed runtime secret.
const owner = {
  email: `certify-${randomBytes(6).toString('hex')}@pages.test`,
  name: 'Certification Owner',
  password: randomBytes(24).toString('base64url'),
  companyName: 'Certification Wiki',
};
await app('/api/me', { status: 401 });
cookie = session(await app('/api/register', { method: 'POST', body: owner }));
const actor = await (await app('/api/me')).json();
const company = actor.companies.find(item => item.role === 'admin');
assert.ok(actor.user.id && company?.companyId);

let invitationId;
let messageId;
try {
  const path = `/api/companies/${company.companyId}`;
  await verifyBacklinks(`${path}/pages`);
  const invited = await (await app(`${path}/invitations`, {
    method: 'POST', body: { email: inbox, role: 'editor' },
  })).json();
  assert.equal(invited.emailRequested, true);
  const loadInvitation = async () => {
    const { invitations } = await (await app(path)).json();
    return invitations.find(item => item.email === inbox);
  };
  const stored = await loadInvitation();
  invitationId = stored?.id;
  assert.ok(invitationId, 'The invitation was saved');
  // The create request makes one provider submission. Only the scheduled
  // review worker polls the receipt on the app's behalf after it is queued.
  assert.ok(['pending', 'queued'].includes(stored.emailStatus), 'The saved invitation is awaiting the scheduled worker');
  messageId = await waitForMail(/invited to/i, '/invite#token=');
  const deadline = Date.now() + 180_000;
  let status;
  do {
    status = (await loadInvitation())?.emailStatus;
    if (status === 'accepted') break;
    await pause(3_000);
  } while (Date.now() < deadline);
  assert.equal(status, 'accepted', 'The scheduled worker reconciles the persisted invitation receipt');

  if (process.env.NEANDER_CERTIFICATION_BROWSER_PROFILE) {
    const { verifyBrowser } = await import('/certification-browser/probe.mjs');
    const { prepareLinkPages, preparePastePage, verifyPageLinks, verifyTablePaste } = await import('/clone-browser.mjs');
    const write = async (path, method, body) => (await app(path, { method, body })).json();
    const pages = await prepareLinkPages(write, `${path}/pages`);
    const paste = await preparePastePage(write, `${path}/pages`);
    await verifyBrowser({ origin: origin.origin, cookie, scenario: 'selected-page-links-and-table-paste' }, async (page, check) => {
      await verifyPageLinks(page, { origin: origin.origin, ...pages }, check);
      await verifyTablePaste(page, { origin: origin.origin, ...paste }, check);
    });
  }
} finally {
  await app('/api/auth/sign-out', { method: 'POST', body: {} });
}

await writeFile(process.argv[2], JSON.stringify({
  auth: { status: 'passed', reference: `user:${actor.user.id}` },
  database: { status: 'passed', reference: `invitation:${invitationId}` },
  email: { status: 'passed', reference: `message:${messageId}` },
  scheduling: { status: 'passed', reference: `scheduled-receipt:${invitationId}` },
  functions: { status: 'passed', reference: `review-worker-receipt:${invitationId}` },
}));
