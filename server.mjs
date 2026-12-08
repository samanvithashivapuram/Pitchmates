import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { makeBatchAgent } from './batch-agent.mjs';
import { openStore, seedDemo, demoAccounts, token, hash, now, emailKey, validEmail, companyKey } from './store.mjs';
import { Problem, must, plain, inspectImport, draftPitch, uploadBytes, googleIdentity, gmailSend, sendScope } from './integrations.mjs';

const demo = process.env.DEMO_MODE === '1';
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 4173);
const config = {
  demo, origin: new URL(process.env.APP_URL || 'http://127.0.0.1:' + port).origin,
  adminEmail: emailKey(process.env.ADMIN_EMAIL), googleId: process.env.GOOGLE_CLIENT_ID,
  pilotRecipients: new Set((process.env.PILOT_RECIPIENTS || '').split(',').map(emailKey).filter(Boolean)),
  googleSecret: process.env.GOOGLE_CLIENT_SECRET, aiKey: process.env.OPENAI_API_KEY,
  aiModel: process.env.AI_MODEL || 'gpt-5-mini', python: process.env.PYTHON || 'python3',
};
must(!demo || host === '127.0.0.1' || host === 'localhost', 500, 'Demo mode only runs on loopback.');
must(demo || (config.googleId && config.googleSecret && validEmail(config.adminEmail)), 500,
  'Configure GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and ADMIN_EMAIL, or run DEMO_MODE=1 for the local demo.');
must(demo || config.origin.startsWith('https://') || ['localhost','127.0.0.1'].includes(new URL(config.origin).hostname), 500, 'Set an HTTPS APP_URL for live hosting.');
const { get, all, run, tx, db } = openStore(process.env.DB_PATH || (demo ? 'data/demo.sqlite' : 'data/live.sqlite'));
if (demo) seedDemo({ run, tx });

const security = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};
const oauthFlows = new Map();
const credentials = new Map();
const cookieSecure = config.origin.startsWith('https:') ? '; Secure' : '';
const oneWeek = 7 * 24 * 60 * 60 * 1000;

const cookie = (name, value, age) => name + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age + cookieSecure;
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(piece => piece.trim().split('=')).filter(parts => parts.length === 2));
}
function json(res, data, status = 200, headers = {}) {
  res.writeHead(status, { ...security, 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}
function redirect(res, path, headers = {}) {
  res.writeHead(303, { ...security, 'Cache-Control': 'no-store', Location: path, ...headers });
  res.end();
}
async function readBody(req) {
  let size = 0;
  const allChunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 22_000_000) throw new Problem(413, 'The upload exceeds the size limit.');
    allChunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(allChunks).toString('utf8') || '{}');
    must(value && typeof value === 'object' && !Array.isArray(value), 400, 'Expected an object.');
    return value;
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(400, 'Could not read this request.');
  }
}
function session(req) {
  const sessionId = cookies(req).session;
  if (!sessionId) return null;
  return get('SELECT u.*, s.id AS session FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires>?', hash(sessionId), Date.now()) || null;
}
function requireUser(req) {
  const user = session(req);
  must(user, 401, 'Sign in first.');
  return user;
}
function startSession(res, id) {
  const raw = token();
  run('INSERT INTO sessions VALUES (?,?,?)', hash(raw), id, Date.now() + oneWeek);
  return { 'Set-Cookie': cookie('session', raw, oneWeek / 1000) };
}
function roleFor(user, eventId) {
  const member = get('SELECT role FROM members WHERE event_id=? AND user_id=?', eventId, user.id);
  must(member, 404, 'Event is not available to this account.');
  return member.role;
}
function writable(role) { must(role !== 'observer', 403, 'Observers have read-only access.'); }
function admin(role) { must(role === 'admin', 403, 'This action is for the event admin.'); }
function subjectValue(value) {
  const subject = plain(value, 180);
  must(subject && !/[\r\n\x00-\x1f\x7f]/.test(subject), 400, 'Enter a subject on a single line.');
  return subject;
}
function recipientValue(value) {
  const address = emailKey(value);
  must(validEmail(address) && address.length <= 254, 400, 'Enter one valid email address.');
  return address;
}
function eventFor(id) {
  const event = get('SELECT id,name,brief,paused,brochure_name,contact_revision FROM events WHERE id=?', id);
  must(event, 404, 'Event not found.');
  return event;
}
function companyFor(eventId, companyId) {
  const company = get('SELECT * FROM companies WHERE event_id=? AND id=?', eventId, companyId);
  must(company, 404, 'Company not found.');
  return company;
}
function viewEvent(eventId, role, user) {
  const event = eventFor(eventId);
  const members = all('SELECT u.id,u.name,m.role FROM members m JOIN users u ON u.id=m.user_id WHERE m.event_id=? ORDER BY u.name', eventId);
  const companies = all("SELECT c.id,c.name,c.rowid AS queue_position,c.owner,u.name AS owner_name,s.state,s.kind,s.created,s.author " +
    "FROM companies c LEFT JOIN users u ON u.id=c.owner LEFT JOIN sends s ON s.company_id=c.id WHERE c.event_id=? ORDER BY c.name COLLATE NOCASE", eventId);
  const fields = role === 'observer' ? '' : ',s.recipient,s.from_email,s.subject';
  const activity = all('SELECT s.id,c.name AS company,s.company_id,s.author,u.name AS sender,s.kind,s.state,s.created' + fields +
    ' FROM sends s JOIN users u ON u.id=s.author JOIN companies c ON c.id=s.company_id WHERE s.event_id=? ORDER BY s.created DESC LIMIT 200', eventId);
  const counts = all("SELECT author,COUNT(*) AS total,SUM(CASE WHEN kind='manual' THEN 1 ELSE 0 END) AS manual FROM sends WHERE event_id=? AND state='sent' GROUP BY author", eventId);
  const notes = all('SELECT n.id,n.company_id,n.kind,n.created,c.name AS company,u.name AS author' + (role === 'observer' ? '' : ',n.note') +
    ' FROM notes n JOIN companies c ON c.id=n.company_id JOIN users u ON u.id=n.author WHERE c.event_id=? ORDER BY n.created DESC LIMIT 200', eventId);
  if (role === 'observer') {
    delete event.brief;
    delete event.contact_revision;
  }
  const materials = role === 'observer' ? [] :
    all('SELECT m.id,m.title,m.created,u.name AS author FROM materials m JOIN users u ON u.id=m.author WHERE m.event_id=? ORDER BY m.created DESC', eventId);
  const testLeads = role === 'observer' ? [] : all(
    "SELECT i.company_id, i.company_name, i.state, b.owner, u.name AS owner_name, b.created AS batch_created, 'batch' AS test_kind, b.rowid AS sort_order, i.position FROM test_batches b " +
    "JOIN test_batch_items i ON i.batch_id=b.id JOIN users u ON u.id=b.owner " +
    "WHERE b.event_id=? AND (b.state<>'discarded' OR i.state IN ('sent','unconfirmed')) " +
    "UNION ALL SELECT t.company_id, c.name, t.state, t.author, u.name, t.created, 'self', t.rowid, 0 " +
    "FROM self_tests t JOIN companies c ON c.id=t.company_id JOIN users u ON u.id=t.author WHERE t.event_id=? " +
    "ORDER BY batch_created DESC, sort_order DESC, position", eventId,eventId);
  return { event, role, companies, members, activity, counts, notes, materials, testLeads, currentUser: user.id };
}
function createAdminCode(eventId, email) {
  const code = token().slice(0, 15).toUpperCase();
  run('DELETE FROM admin_invites WHERE event_id=? AND email=?', eventId, email);
  run('INSERT INTO admin_invites VALUES (?,?,?,?)', hash(code), eventId, email, now());
  return code;
}

function assignLeads(eventId, rebalance = false) {
  const workers = all("SELECT user_id AS id FROM members WHERE event_id=? AND role='oc' ORDER BY rowid", eventId);
  if (!workers.length) return { assigned:0, changed:0, workers:0 };
  const loads = new Map(workers.map(worker => [worker.id, 0]));
  const companies = all('SELECT c.id,c.owner,c.owner_source,s.state FROM companies c LEFT JOIN sends s ON s.company_id=c.id WHERE c.event_id=? ORDER BY c.rowid', eventId);
  const candidates = [];
  for (const company of companies) {
    const contacted = Boolean(company.state);
    if (!contacted && (!company.owner || (rebalance && company.owner_source === 'auto'))) {
      candidates.push(company);
    } else if (loads.has(company.owner)) {
      loads.set(company.owner, loads.get(company.owner) + 1);
    }
  }
  let changed = 0;
  for (const company of candidates) {
    let selected = workers[0].id;
    for (const worker of workers) {
      if (loads.get(worker.id) < loads.get(selected)) selected = worker.id;
    }
    loads.set(selected, loads.get(selected) + 1);
    if (company.owner !== selected) {
      run("UPDATE companies SET owner=?,owner_source='auto' WHERE id=?", selected, company.id);
      changed++;
    }
  }
  return { assigned:candidates.length, changed, workers:workers.length };
}

if (demo) tx(() => assignLeads('xenora-demo',true));

function createEventCode(eventId, role) {
  const code = token().slice(0, 12).toUpperCase();
  run('DELETE FROM invites WHERE event_id=? AND role=?', eventId, role);
  run('INSERT INTO invites VALUES (?,?,?,?)', hash(code), eventId, role, now());
  return code;
}
function expireMemory() {
  const time = Date.now();
  for (const [key, entry] of oauthFlows) if (entry.expires <= time) oauthFlows.delete(key);
  for (const [key, entry] of credentials) if (entry.expires <= time) credentials.delete(key);
}
setInterval(expireMemory, 60000).unref();

async function startGoogle(req, res, connect) {
  must(!demo && config.googleId, 503, 'Live Gmail is unavailable in the local demo.');
  const user = connect ? requireUser(req) : null;
  const state = token(), verifier = token() + token();
  oauthFlows.set(state, { verifier, connect, session: user?.session, user: user?.id, expires: Date.now() + 600000 });
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: config.googleId, redirect_uri: config.origin + '/auth/google/callback',
    response_type: 'code', scope: 'openid email profile' + (connect ? ' ' + sendScope : ''),
    state, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    prompt: connect ? 'consent select_account' : 'select_account', access_type: 'online',
  }).toString();
  redirect(res, url.href, { 'Set-Cookie': cookie('oauth_flow', state, 600) });
}
async function googleCallback(req, res, url) {
  const state = url.searchParams.get('state');
  const flow = oauthFlows.get(state);
  const expiredCookie = cookie('oauth_flow', '', 0);
  try {
    must(flow && flow.expires > Date.now() && state === cookies(req).oauth_flow, 400, 'Google sign-in expired. Start again.');
    oauthFlows.delete(state);
    must(url.searchParams.has('code'), 400, 'Google permission was not granted.');
    const { identity, auth } = await googleIdentity(config, url.searchParams.get('code'), flow.verifier);
    const address = recipientValue(identity.email);
    if (flow.connect) {
      const user = requireUser(req);
      must(user.id === flow.user && user.session === flow.session, 403, 'Sign back into the same app account.');
      must(String(auth.scope || '').split(' ').includes(sendScope), 403, 'Grant Gmail sending permission to connect.');
      credentials.set(user.session, { email: address, token: auth.access_token, expires: Date.now() + Number(auth.expires_in || 0) * 1000 });
      return redirect(res, '/?gmail=connected', { 'Set-Cookie': expiredCookie });
    }
    const id = 'google-' + identity.sub;
    const name = plain(identity.name, 100) || address.split('@')[0];
    run('INSERT INTO users VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET email=excluded.email,name=excluded.name', id, address, name);
    const header = startSession(res, id);
    return redirect(res, '/', { 'Set-Cookie': [expiredCookie, header['Set-Cookie']] });
  } catch (error) {
    const reason = error instanceof Problem ? error.message : 'The Google connection could not be completed.';
    return redirect(res, '/?error=' + encodeURIComponent(reason), { 'Set-Cookie': expiredCookie });
  }
}
function mailbox(user) {
  if (demo) return { email: user.email, demo: true };
  const live = credentials.get(user.session);
  return live && live.expires > Date.now() + 30000 ? live : null;
}
function attachmentFor(eventId, enabled) {
  if (!enabled) return null;
  const event = get('SELECT brochure_name,brochure FROM events WHERE id=?', eventId);
  must(event?.brochure && event.brochure_name, 400, 'Upload a brochure before attaching it.');
  return { name: event.brochure_name, bytes: event.brochure };
}
async function dispatch(connection, message) {
  if (!connection.demo) return gmailSend(connection.token, message);
  await new Promise(resolve => setTimeout(resolve, 140));
  const id = randomUUID();
  run('INSERT INTO demo_mail VALUES (?,?,?,?,?,?,?)', id, message.sender, message.recipient, message.subject, message.body, message.attachment?.name || '', now());
  return id;
}
const batchAgent = makeBatchAgent({ get, all, run, tx, config, mailbox, dispatch,eventFor });
function alreadyContacted(row) {
  return row && ['sending', 'sent', 'check'].includes(row.state);
}
function reserve({ eventId, companyId, user, role, email, recipient, subject, body, attached, kind, created }) {
  return tx(() => {
    const event = eventFor(eventId), company = companyFor(eventId, companyId);
    if (kind === 'app') must(!event.paused, 409, 'Sending is paused for this event.');
    const existing = get('SELECT * FROM sends WHERE event_id=? AND company_id=?', eventId, companyId);
    const sameAddress = get("SELECT id FROM sends WHERE event_id=? AND recipient=? AND state!='failed'", eventId, recipient);
    must(!alreadyContacted(existing) && !sameAddress, 409, 'A first pitch is already being sent, logged, or sent for this company or address.', 'DUPLICATE_FIRST_PITCH');
    must(roleFor(user,eventId) === role, 403, 'Your event role has changed. Refresh before continuing.');
    if (kind === 'app') must(company.owner === user.id, 409, 'Claim this company before sending.');
    const id = existing?.id || randomUUID();
    const state = kind === 'manual' ? 'sent' : 'sending';
    const row = [user.id, email, recipient, subject, body, attached, kind, state, created];
    if (existing) run('UPDATE sends SET author=?,from_email=?,recipient=?,subject=?,body=?,attached=?,kind=?,state=?,created=?,provider_id=NULL WHERE id=?', ...row, id);
    else run('INSERT INTO sends VALUES (?,?,?,?,?,?,?,?,?,?,?,?,NULL)', id, eventId, companyId, ...row);
    if (kind === 'manual' && !company.owner) {
      run("UPDATE companies SET owner=?,owner_source='manual' WHERE id=?", user.id, companyId);
    }
    return id;
  });
}

function commitImport(eventId, rows) {
  must(Array.isArray(rows) && rows.length > 0 && rows.length <= 16000, 400, 'Select up to 16,000 rows from the preview.');
  let companies = 0, added = 0, skipped = 0, assignment;
  tx(() => {
    for (const row of rows) {
      if (!row || typeof row !== 'object') { skipped++; continue; }
      const company = plain(row.company, 140), norm = companyKey(company);
      if (!norm) { skipped++; continue; }
      const value = emailKey(row.email);
      const email = validEmail(value) ? value : '';
      const note = [plain(row.note, 900), value && !email ? 'Check original address: ' + value.slice(0,200) : ''].filter(Boolean).join(' · ');
      const source = plain(row.source, 240) || 'Manual entry';
      let record = get('SELECT company_id AS id FROM aliases WHERE event_id=? AND key=?', eventId,norm);
      if (!record) {
        companies += Number(run('INSERT OR IGNORE INTO companies (id,event_id,name,key) VALUES (?,?,?,?)', randomUUID(), eventId, company, norm).changes);
        record = get('SELECT id FROM companies WHERE event_id=? AND key=?', eventId,norm);
      }
      added += Number(run('INSERT OR IGNORE INTO refs VALUES (?,?,?,?,?,?,?,?)', randomUUID(), record.id, plain(row.name, 140), email, plain(row.role, 140), plain(row.phone, 80), note, source).changes);
    }
    if (added) run('UPDATE events SET contact_revision=contact_revision+1 WHERE id=?', eventId);
    assignment = assignLeads(eventId);
  });
  return { companies, added, skipped, assignment };
}

async function eventRoute(req, res, eventId, route, user) {
  let role = roleFor(user, eventId);
  const method = req.method;

  if (method === 'GET' && !route) return json(res, viewEvent(eventId, role, user));
  if (route === 'batch-tests' || /^batch-tests\/[a-f0-9-]+\/(approve|discard)$/.test(route)) {
    writable(role);
    const data = method === 'POST' ? await readBody(req) : null;
    role = roleFor(user,eventId);
    writable(role);
    return json(res, await batchAgent({eventId,route,method,data,user,role}));
  }
  if (method === 'GET' && route === 'contacts') {
    writable(role);
    const rows = all('SELECT r.id,r.company_id,r.name,r.email,r.role,r.phone,r.source FROM refs r JOIN companies c ON c.id=r.company_id WHERE c.event_id=? ORDER BY r.rowid', eventId);
    return json(res, { rows });
  }
  if (method === 'POST' && route === 'assignments/balance') {
    admin(role);
    return json(res, tx(() => assignLeads(eventId, true)));
  }
  if (method === 'POST' && route === 'sending') {
    const data = await readBody(req);
    admin(roleFor(user,eventId));
    must(typeof data.paused === 'boolean', 400, 'Choose whether to pause or resume sending.');
    run('UPDATE events SET paused=? WHERE id=?', Number(data.paused), eventId);
    return json(res,{ event:eventFor(eventId) });
  }
  if (route === 'settings' && method === 'POST') {
    admin(role);
    const data = await readBody(req);
    admin(roleFor(user,eventId));
    const event = eventFor(eventId);
    const name = data.name === undefined ? event.name : plain(data.name, 120);
    must(name, 400, 'Enter an event name.');
    const brief = data.brief === undefined ? event.brief : plain(data.brief, 10000);
    let attachment = null;
    if (data.brochure) {
      const filename = plain(data.brochure.filename, 120);
      const bytes = uploadBytes(data.brochure.base64, 15_000_000);
      must(/\.pdf$/i.test(filename) && bytes.subarray(0, 5).toString() === '%PDF-', 400, 'Choose a valid PDF brochure up to 15 MB.');
      attachment = { filename, bytes };
    }
    tx(() => {
      run('UPDATE events SET name=?,brief=? WHERE id=?', name, brief, eventId);
      if (data.removeBrochure === true) run('UPDATE events SET brochure=NULL,brochure_name=NULL WHERE id=?', eventId);
      if (attachment) run('UPDATE events SET brochure=?,brochure_name=? WHERE id=?', attachment.bytes, attachment.filename, eventId);
    });
    return json(res, { event: eventFor(eventId) });
  }
  if (route === 'invites' && method === 'POST') {
    admin(role);
    const data = await readBody(req);
    admin(roleFor(user,eventId));
    if (data.role === 'admin') {
      const address = recipientValue(data.email);
      return json(res,{ role:'admin', code:tx(() => createAdminCode(eventId,address)) });
    }
    must(['oc','observer'].includes(data.role), 400, 'Choose an event role.');
    return json(res, { role: data.role, code: tx(() => createEventCode(eventId, data.role)) });
  }
  if (route === 'members' && method === 'POST') {
    admin(role);
    const data = await readBody(req);
    admin(roleFor(user,eventId));
    const target = plain(data.user, 100);
    must(target && target !== user.id && get('SELECT 1 FROM members WHERE event_id=? AND user_id=?', eventId,target), 400, 'Choose another member of this event.');
    must(['admin','oc','observer','remove'].includes(data.role), 400, 'Choose a valid role.');
    tx(() => {
      if (data.role === 'remove') run('DELETE FROM members WHERE event_id=? AND user_id=?', eventId, target);
      else run('UPDATE members SET role=? WHERE event_id=? AND user_id=?', data.role, eventId, target);
      if (['remove','observer'].includes(data.role)) run('UPDATE companies SET owner=NULL,owner_source=NULL WHERE event_id=? AND owner=?', eventId, target);
      assignLeads(eventId,true);
    });
    return json(res, { ok: true });
  }
  if (route === 'imports/preview' && method === 'POST') {
    writable(role);
    const preview = await inspectImport(config, await readBody(req));
    const names = all('SELECT id,key,name FROM companies WHERE event_id=? UNION ALL SELECT c.id,a.key,c.name FROM aliases a JOIN companies c ON c.id=a.company_id WHERE a.event_id=?', eventId,eventId);
    const normalized = new Map(names.map(row => [row.key,row]));
    const emails = new Map(all("SELECT r.email,c.name FROM refs r JOIN companies c ON c.id=r.company_id WHERE c.event_id=? AND r.email<>'' ORDER BY r.rowid", eventId).map(row => [row.email,row.name]));
    const status = new Map(all('SELECT company_id,state,kind FROM sends WHERE event_id=?', eventId).map(row => [row.company_id,row]));
    return json(res, { ...preview, rows: preview.rows.map(row => {
      const match = normalized.get(companyKey(row.company));
      const previous = status.get(match?.id);
      return { ...row, existing:match?.name || '', state:previous?.state || '', kind:previous?.kind || '',
        possibleDuplicate:match ? '' : emails.get(emailKey(row.email)) || '' };
    }) });
  }
  if (route === 'imports/commit' && method === 'POST') {
    writable(role);
    const data = await readBody(req);
    writable(roleFor(user,eventId));
    return json(res, commitImport(eventId, data.rows));
  }

  if (route === 'materials' && method === 'POST') {
    const data = await readBody(req);
    const currentRole = roleFor(user,eventId);
    writable(currentRole);
    if (data.remove) {
      admin(currentRole);
      run('DELETE FROM materials WHERE event_id=? AND id=?', eventId,plain(data.remove,100));
    } else {
      const title = plain(data.title,120), content = plain(data.content,12000);
      must(title && content, 400, 'Enter a title and paste the writing sample.');
      run('INSERT INTO materials VALUES (?,?,?,?,?,?)', randomUUID(),eventId,user.id,title,content,now());
    }
    return json(res,{ok:true});
  }

  const detail = route.match(/^company\/([^/]+)(?:\/([^/]+))?$/);
  must(detail, 404, 'This page is not available.');
  writable(role);
  const [, companyId, action] = detail;
  const company = companyFor(eventId, companyId);
  const refs = () => all('SELECT * FROM refs WHERE company_id=? ORDER BY rowid', companyId);
  if (method === 'GET' && !action) {
    const send = get('SELECT id,author,from_email,recipient,subject,body,attached,kind,state,created,provider_id FROM sends WHERE company_id=?', companyId);
    const notes = all('SELECT n.*,u.name AS author_name FROM notes n JOIN users u ON u.id=n.author WHERE company_id=? ORDER BY created DESC', companyId);
    return json(res, { company, refs: refs(), send, notes });
  }
  must(method === 'POST', 404, 'This page is not available.');
  const data = await readBody(req);
  role = roleFor(user,eventId);
  writable(role);

  if (action === 'claim' || action === 'assign') {
    if (action === 'assign') admin(role);
    const owner = action === 'claim' ? user.id : (plain(data.owner, 100) || null);
    if (owner) must(['admin','oc'].includes(get('SELECT role FROM members WHERE event_id=? AND user_id=?', eventId,owner)?.role), 400, 'Choose a member who can do outreach.');
    tx(() => {
      const current = companyFor(eventId,companyId);
      must(action === 'assign' || !current.owner || current.owner === user.id, 409, 'Another member already owns this company.');
      must(get('SELECT state FROM sends WHERE company_id=?', companyId)?.state !== 'sending', 409, 'Wait for the current send to finish.');
      run('UPDATE companies SET owner=?,owner_source=? WHERE id=?', owner, owner ? 'manual' : null, companyId);
    });
    return json(res, { owner });
  }
  if (action === 'merge') {
    admin(role);
    const duplicate = plain(data.duplicate, 100);
    must(duplicate && duplicate !== companyId, 400, 'Choose another company to merge.');
    tx(() => {
      const source = companyFor(eventId, duplicate);
      const target = companyFor(eventId, companyId);
      must(!get('SELECT 1 FROM sends WHERE company_id=?', duplicate), 409, 'Keep the company with send history as the primary record.');
      must(!source.owner || !target.owner || source.owner === target.owner, 409, 'Reassign the companies to the same owner before merging.');
      for (const ref of all('SELECT * FROM refs WHERE company_id=?', duplicate)) {
        run('INSERT OR IGNORE INTO refs VALUES (?,?,?,?,?,?,?,?)', randomUUID(), companyId, ref.name,ref.email,ref.role,ref.phone,ref.note,ref.source);
      }
      run('INSERT OR IGNORE INTO refs VALUES (?,?,?,?,?,?,?,?)', randomUUID(), companyId, '', '', '', '', 'Merged company name: ' + source.name, 'Manual merge');
      run('UPDATE notes SET company_id=? WHERE company_id=?', companyId, duplicate);
      run('UPDATE self_tests SET company_id=? WHERE company_id=?', companyId, duplicate);
      run('UPDATE companies SET owner=?,owner_source=? WHERE id=?', target.owner || source.owner,
        target.owner ? target.owner_source : source.owner_source, companyId);
      run('UPDATE aliases SET company_id=? WHERE company_id=?', companyId,duplicate);
      run('INSERT OR REPLACE INTO aliases VALUES (?,?,?)', eventId,source.key,companyId);
      run('DELETE FROM refs WHERE company_id=?', duplicate);
      run('DELETE FROM companies WHERE id=?', duplicate);
      run('UPDATE events SET contact_revision=contact_revision+1 WHERE id=?', eventId);
    });
    return json(res, { ok: true });
  }
  if (action === 'draft') {
    const event = eventFor(eventId);
    must(event.brief, 400, 'Ask the admin to add the approved event brief first.');
    const materials = all('SELECT content FROM materials WHERE event_id=? ORDER BY created DESC LIMIT 6', eventId);
    return json(res, await draftPitch(config, { event, company, refs: refs(), user, materials }));
  }
  if (action === 'note') {
    const note = plain(data.note, 3500);
    must(note && ['reply','call','next action'].includes(data.kind), 400, 'Choose a note type and enter the update.');
    run('INSERT INTO notes VALUES (?,?,?,?,?,?)', randomUUID(), companyId, user.id, data.kind, note, now());
    return json(res, { ok: true });
  }
  if (action === 'resolve') {
    admin(role);
    const state = data.sent === true ? 'sent' : data.sent === false ? 'failed' : '';
    must(state && plain(data.note, 600), 400, 'Record your result after checking the sender’s Sent folder.');
    tx(() => {
      const existing = get("SELECT id,state FROM sends WHERE company_id=? AND state IN ('check','sending')", companyId);
      must(existing, 409, 'There is no uncertain send to resolve.');
      if (existing.state === 'sending') {
        const record = get('SELECT created FROM sends WHERE id=?', existing.id);
        must(Date.parse(record.created) < Date.now()-120000, 409, 'The send is still in progress. Check again in two minutes.');
      }
      run('UPDATE sends SET state=? WHERE id=?', state, existing.id);
      run('INSERT INTO notes VALUES (?,?,?,?,?,?)', randomUUID(), companyId, user.id, 'next action', 'Send reconciliation: ' + plain(data.note, 600), now());
    });
    return json(res, { state });
  }
  if (action === 'manual') {
    const recipient = recipientValue(data.recipient), subject = subjectValue(data.subject);
    const sentTime = new Date(data.sentTime || '');
    must(Number.isFinite(sentTime.getTime()) && sentTime.getTime() < Date.now() + 300000, 400, 'Enter the actual time this email was sent.');
    const email = data.from ? recipientValue(data.from) : user.email;
    const id = reserve({ eventId, companyId, user, role, email, recipient, subject, body: '', attached: '', kind: 'manual', created: sentTime.toISOString() });
    return json(res, { id, state: 'sent' });
  }
  if (action === 'send' || action === 'test') {
    const connection = mailbox(user);
    must(connection, 403, 'Connect your Gmail account before sending.');
    const test = action === 'test';
    const recipient = test ? connection.email : recipientValue(data.recipient);
    const subject = (test ? '[TEST] ' : '') + subjectValue(data.subject);
    const body = plain(data.body, 12000);
    must(body && !/\[(event name|your name|insert here)\]/i.test(body + subject), 400, 'Complete the email before sending.');
    const attachment = attachmentFor(eventId, data.attach === true);
    const message = { sender: connection.email, recipient, subject, body, attachment };
    if (test) {
      const testId = randomUUID();
      run('INSERT INTO self_tests (id,event_id,company_id,author,state,created) VALUES (?,?,?,?,?,?)',
        testId,eventId,companyId,user.id,'sending',now());
      let provider;
      try {
        provider = await dispatch(connection, message);
      } catch (error) {
        run('UPDATE self_tests SET state=? WHERE id=?', error.code === 'SEND_REJECTED' ? 'failed' : 'check',testId);
        throw error;
      }
      run("UPDATE self_tests SET state='sent',provider_id=? WHERE id=?",provider,testId);
      return json(res, { id:provider, recipient, test:true });
    }
    must(recipient !== connection.email, 400, 'Use Send test for an email to your own mailbox.');
    must(!config.pilotRecipients.size || config.pilotRecipients.has(recipient), 400, 'During the pilot, use one of the approved test inboxes.');
    const id = reserve({ eventId, companyId, user, role, email: connection.email, recipient, subject, body,
      attached: attachment?.name || '', kind: 'app', created: now() });
    try {
      const provider = await dispatch(connection, message);
      run('UPDATE sends SET state=?,provider_id=? WHERE id=?', 'sent', provider, id);
      return json(res, { id, state: 'sent' });
    } catch (error) {
      const state = error.code === 'SEND_REJECTED' ? 'failed' : 'check';
      run('UPDATE sends SET state=? WHERE id=?', state, id);
      throw error;
    }
  }
  throw new Problem(404, 'This action is not available.');
}

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/privacy', ['privacy.html', 'text/html; charset=utf-8']],
]);
async function handle(req, res) {
  const url = new URL(req.url, config.origin);
  const path = url.pathname;
  const method = req.method;
  if (method === 'POST') must(req.headers.origin === config.origin, 403, 'Open the app from its configured URL.');
  if (method === 'GET' && files.has(path)) {
    const [filename,type] = files.get(path);
    const content = await readFile(new URL('./public/' + filename, import.meta.url));
    res.writeHead(200, { ...security, 'Content-Type': type, 'Cache-Control': 'no-cache' });
    return res.end(content);
  }
  if (method === 'GET' && path === '/auth/google') return startGoogle(req,res,false);
  if (method === 'GET' && path === '/auth/connect') return startGoogle(req,res,true);
  if (method === 'GET' && path === '/auth/google/callback') return googleCallback(req,res,url);
  if (method === 'GET' && path === '/api/session') {
    const user = session(req);
    return json(res, {
      demo, demoAccounts: demo ? demoAccounts.map(({id,name,label}) => ({id,name,label})) : [],
      user: user ? { id:user.id, name:user.name, email:user.email, canCreate: demo ? user.id === 'demo-admin' : user.email === config.adminEmail } : null,
      gmail: user ? mailbox(user)?.email || null : null, aiReady: Boolean(config.aiKey),
      events: user ? all('SELECT e.id,e.name,m.role FROM events e JOIN members m ON m.event_id=e.id WHERE m.user_id=? ORDER BY e.name', user.id) : [],
    });
  }
  if (method === 'POST' && path === '/api/demo-login') {
    must(demo, 404, 'Demo sign-in is disabled.');
    const data = await readBody(req);
    const person = demoAccounts.find(account => account.id === data.account);
    must(person, 400, 'Choose a demo account.');
    return json(res, { ok: true }, 200, startSession(res,person.id));
  }
  const user = requireUser(req);
  if (method === 'POST' && path === '/api/logout') {
    run('DELETE FROM sessions WHERE id=?', user.session);
    credentials.delete(user.session);
    return json(res, { ok: true }, 200, { 'Set-Cookie': cookie('session','',0) });
  }
  if (method === 'POST' && path === '/api/gmail/disconnect') {
    credentials.delete(user.session);
    return json(res, { ok: true });
  }
  if (method === 'GET' && path === '/api/demo-inbox') {
    must(demo, 404, 'Demo inbox is disabled.');
    return json(res, { mail: all('SELECT * FROM demo_mail WHERE recipient=? ORDER BY created DESC LIMIT 30', user.email) });
  }
  if (method === 'POST' && path === '/api/events') {
    must(demo ? user.id === 'demo-admin' : user.email === config.adminEmail, 403, 'Only the workspace admin can create events.');
    const data = await readBody(req);
    const name = plain(data.name, 120);
    must(name, 400, 'Enter an event name.');
    const id = randomUUID();
    const codes = tx(() => {
      run('INSERT INTO events (id,name,brief) VALUES (?,?,?)', id,name,plain(data.brief,10000));
      run('INSERT INTO members VALUES (?,?,?)', id,user.id,'admin');
      return { oc:createEventCode(id,'oc'), observer:createEventCode(id,'observer'), admin:createAdminCode(id,user.email) };
    });
    return json(res, { id, codes }, 201);
  }
  if (method === 'POST' && path === '/api/join') {
    const data = await readBody(req);
    const code = plain(data.code, 40).toUpperCase();
    must(code, 400, 'Enter your event code.');
    const encoded = hash(code);
    const adminInvite = get('SELECT * FROM admin_invites WHERE code=?', encoded);
    if (adminInvite) {
      must(adminInvite.email === user.email, 403, 'This admin code is tied to a different sign-in.');
      tx(() => {
        run("INSERT INTO members VALUES (?,?,'admin') ON CONFLICT(event_id,user_id) DO UPDATE SET role='admin'", adminInvite.event_id,user.id);
        if (!demo || code !== 'XENORA-ADMIN') run('DELETE FROM admin_invites WHERE code=?', encoded);
      });
      return json(res, { id:adminInvite.event_id, role:'admin' });
    }
    const invite = get('SELECT * FROM invites WHERE code=?', encoded);
    must(invite, 404, 'That event code is invalid or was replaced.');
    tx(() => {
      const result = run('INSERT OR IGNORE INTO members VALUES (?,?,?)', invite.event_id,user.id,invite.role);
      if (result.changes && invite.role === 'oc') assignLeads(invite.event_id,true);
    });
    return json(res, { id: invite.event_id, role: roleFor(user,invite.event_id) });
  }
  const match = path.match(/^\/api\/event\/([a-zA-Z0-9_-]+)(?:\/(.*))?$/);
  if (match) return eventRoute(req,res,match[1],match[2] || '',user);
  throw new Problem(404, 'This page is not available.');
}

export const requestHandler = (req,res) => handle(req,res).catch(error => {
  if (res.headersSent) return res.end();
  if (!(error instanceof Problem)) console.error(error);
  json(res, { error: error instanceof Problem ? error.message : 'Something went wrong.',
    code: error instanceof Problem ? error.code : '' }, error instanceof Problem ? error.status : 500);
});
export function closeStore() { db.close(); }
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createServer(requestHandler);
  server.listen(port, host, () => console.log('Pitchmates ' + (demo ? 'demo' : 'live') + ' listening at ' + config.origin));
  for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => server.close(() => { db.close(); process.exit(0); }));
}
