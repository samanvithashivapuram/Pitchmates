const app = document.querySelector('#app');
const dialog = document.querySelector('#dialog');
const notice = document.querySelector('#notice');
const state = { session: null, current: '', page: 'leads', model: null, query: '', selection: null, drafts: new Map(), contacts: [], contactVersion: null, mine: false, leadPage: 0 };
const ROWS_PER_PAGE = 250;
let flashTimer, refreshId = 0, batchRefreshId = 0;
const e = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[ch]));
const labels = { admin:'Admin', oc:'OC member', observer:'Observer' };
const statusNames = { sent:'Sent', sending:'Sending', check:'Check send', failed:'Send failed', new:'Ready for outreach' };
const formatTime = value => value ? new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'}).format(new Date(value)) : '—';
const badge = (value, kind) => '<span class="badge ' + e(value || 'new') + '">' + e(value === 'sent' ? (kind === 'manual' ? 'Logged manually' : 'Sent via app') : statusNames[value || 'new']) + '</span>';
const testLeadLabels = { pending:'Preparing · Test', ready:'Draft ready · Test', sending:'Sending through agent · Test',
  sent:'Sent through agent · Test', failed:'Send failed · Test', check:'Check delivery · Test', unconfirmed:'Delivery unconfirmed · Test' };
const selfTestLabels = { sending:'Sending self-test', sent:'Self-test sent', failed:'Self-test failed', check:'Check self-test delivery' };
const testBadge = (status, kind) => '<span class="badge ' + e(status) + '">' +
  e((kind === 'self' ? selfTestLabels : testLeadLabels)[status]) + '</span>';
const rowEmpty = (text, columns) => '<tr><td colspan="' + columns + '" class="empty">' + e(text) + '</td></tr>';
const btn = (label, action, kind = 'secondary', attrs = '') => '<button type="button" class="' + kind + '" data-action="' + action + '" ' + attrs + '>' + label + '</button>';
function canCall(company) {
  return state.model.role === 'oc' && company.owner === state.session.user.id;
}
function callLink(contact, visible) {
  const match = (contact.phone || '').trim().match(/^(\+?[0-9(). -]+?)(?:\s*(?:ext\.?|x)\s*(\d{1,8}))?$/i);
  if (!match) return '';
  const number = match[1].replace(/[(). -]/g, '');
  if (!/^\+?\d{7,15}$/.test(number)) return '';
  const destination = number + (match[2] ? ';ext=' + match[2] : '');
  const label = 'Call ' + (contact.name || contact.phone);
  return '<a class="call-link" href="tel:' + destination + '" aria-label="' + e(label) +
    '" title="' + e(label) + '"' + (visible ? '' : ' hidden') + '>' +
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3H4a1 1 0 0 0-1 1 ' +
    'c0 9.4 7.6 17 17 17a1 1 0 0 0 1-1v-3l-5-2-2 2a14 14 0 0 1-7-7l2-2-2-5Z"/></svg></a>';
}
function pageControls(id, label) {
  return '<nav class="list-pagination row" id="' + id + '" aria-label="' + label + '" hidden>' +
    btn('Previous','list-page','secondary','data-list="' + id + '" data-step="-1"') +
    '<span class="hint" aria-live="polite" data-range></span>' +
    btn('Next','list-page','secondary','data-list="' + id + '" data-step="1"') + '</nav>';
}
function pageWindow(total, requested) {
  const pageCount = Math.max(1, Math.ceil(total / ROWS_PER_PAGE));
  const index = Math.max(0, Math.min(requested, pageCount - 1));
  const start = index * ROWS_PER_PAGE;
  return { index, pageCount, start, end: Math.min(start + ROWS_PER_PAGE, total), total };
}
function updatePageControls(element, slice) {
  element.hidden = slice.pageCount <= 1;
  element.querySelector('[data-step="-1"]').disabled = slice.index === 0;
  element.querySelector('[data-step="1"]').disabled = slice.index === slice.pageCount - 1;
  element.querySelector('[data-range]').textContent = (slice.start + 1) + '–' + slice.end + ' of ' + slice.total;
}
function flash(message, error = false) {
  clearTimeout(flashTimer);
  notice.textContent = message;
  notice.classList.toggle('error', error);
  notice.hidden = false;
  flashTimer = setTimeout(() => { notice.hidden = true; }, 5500);
}
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) {
    const failure = new Error(data.error || 'This request failed.');
    failure.code = data.code;
    failure.status = response.status;
    throw failure;
  }
  return data;
}
const eventApi = (path = '', data) => api('/api/event/' + state.current + (path ? '/' + path : ''), data);
const companyApi = (id, path = '', data) => eventApi('company/' + encodeURIComponent(id) + (path ? '/' + path : ''), data);
const brand = '<span class="brand"><span class="mark" aria-hidden="true">P</span>Pitchmates</span>';
function loginView() {
  const session = state.session;
  const choices = session.demo ? '<div class="login-options">' + session.demoAccounts.map(account =>
    btn(e(account.label) + '<small>' + e(account.name) + '</small>', 'demo-login', 'secondary', 'data-id="' + e(account.id) + '"')).join('') + '</div>' :
    '<a class="button primary" href="/auth/google">Sign in with Google</a>';
  app.innerHTML = '<div class="sign"><section class="sign-intro">' + brand +
    '<div><h1>One team. One outreach list.</h1><p>Prepare pitches, assign companies, and see what the committee has sent.</p></div></section>' +
    '<section class="sign-form"><div class="sign-card"><div class="stack"><h2>Sign in</h2><p class="muted">' +
    (session.demo ? 'Choose a demo account. This workspace uses a simulated mailbox.' : 'Sign in to open your events or join a committee with its event code.') +
    '</p></div>' + choices + '<a class="hint" href="/privacy">Privacy</a></div></section></div>';
}
function workspaceGate() {
  const session = state.session;
  app.innerHTML = '<header class="header">' + brand + '<div class="row"><span class="account-name">' + e(session.user.name) + '</span>' + btn('Sign out','logout','ghost') + '</div></header>' +
    '<section class="gate panel pad stack"><h1>Your events</h1>' +
    (session.events.length ? '<div class="row">' + session.events.map(event => btn(e(event.name) + ' · ' + e(labels[event.role]), 'open-event', 'secondary', 'data-id="' + e(event.id) + '"')).join('') + '</div>' : '') +
    '<form class="stack" data-form="join"><h2>Join an event</h2><label>Event join code<input name="code" required autocomplete="off" maxlength="40" placeholder="Enter the code from your admin"></label>' +
    '<div class="actions"><button class="primary" type="submit">Join event</button></div></form>' +
    (session.user.canCreate ? '<hr><div class="row">' + btn('Create an event', 'create-event') + '</div>' : '') + '</section>';
}
function render() {
  app.setAttribute('aria-busy','false');
  if (!state.session.user) return loginView();
  if (!state.model) return workspaceGate();
  const { event, role } = state.model;
  const session = state.session;
  const nav = role === 'observer' ? [['summary','Summary']] : role === 'admin'
    ? [['summary','Overview'],['leads','Leads'],['settings','Settings']]
    : [['leads','Leads'],['activity','Activity']];
  if (!nav.some(([name]) => name === state.page)) state.page = nav[0][0];
  app.innerHTML = '<header class="header">' + brand + '<div class="row">' +
    (session.demo ? '<span class="badge">Demo mode</span>' : '') + '<span class="account-name">' + e(session.user.name) +
    '</span>' + btn('Sign out','logout','ghost') + '</div></header><div class="layout">' +
    '<aside class="sidebar"><div class="event-switcher stack"><div><small>Event workspace</small><h3>' + e(event.name) + '</h3></div>' +
    '<div class="row"><span class="badge role">' + e(labels[role]) + '</span>' + btn('Switch event','switch-event','ghost') + '</div></div>' +
    (nav.length > 1 ? '<nav aria-label="Workspace" class="nav">' + nav.map(([id,label]) => btn('<span class="nav-icon nav-icon-' + id + '" aria-hidden="true"></span>' + e(label),'nav','ghost',
      'data-id="' + id + '"' + (id === state.page ? ' aria-current="page"' : ''))).join('') + '</nav>' : '') +
    (role === 'observer' ? '' : '<div class="stack account-box"><div><small>Sending account</small><div class="hint">' +
      e(session.gmail || 'Gmail disconnected') + '</div></div>' + (session.demo ? btn('Demo inbox','inbox') :
      session.gmail ? btn('Disconnect Gmail','disconnect','secondary') : '<a class="button secondary" href="/auth/connect">Connect Gmail</a>') + '</div>') +
    '</aside><section class="content" id="workspace"></section></div>';
  renderPage();
}
function renderPage() {
  const panel = document.querySelector('#workspace');
  if (!panel) return;
  const { event, role } = state.model;
  if (state.page === 'settings') {
    panel.innerHTML = '<div class="main-title"><h1>Event settings</h1><p class="muted">Manage campaign materials, roles, and invites.</p></div>' + settings();
    return;
  }
  if (state.page === 'leads') {
    panel.innerHTML = '<div class="main-title"><p class="overline">Outreach campaign</p><h1>' + e(event.name) +
      '</h1><div class="row between"><p class="muted">Browse companies, claim a lead, and review your first pitch.</p>' +
      (role !== 'observer' ? '<div class="actions">' + btn('Test batch agent','open-batch','secondary') +
        btn('Import references','import','primary') + '</div>' : '') + '</div></div>' +
      (event.paused ? '<div class="warn">Sending is paused. You can prepare drafts and log activity.</div>' : '') +
      testBatchStatus() +
      '<section class="panel table-panel"><div class="table-heading stack"><div class="row between"><h2>Lead list</h2>' +
      '<input id="search" type="search" aria-label="Search leads" placeholder="Search name, company, or email">' +
      '</div><div class="row between"><div class="row">' +
      (role === 'oc' ? btn('My leads','lead-scope','secondary','data-id="mine" aria-pressed="' + state.mine + '"') +
        btn('All leads','lead-scope','secondary','data-id="all" aria-pressed="' + !state.mine + '"') : '') +
      '</div><div class="row"><span id="lead-count" class="hint"></span>' + pageControls('lead-pages','Lead pages') + '</div></div></div>' +
      '<div class="table-wrap"><table class="lead-table"><thead><tr><th scope="col" class="row-index">#</th><th scope="col">Contact name</th><th scope="col">Company</th><th scope="col">Email ID</th><th scope="col">Status</th><th scope="col">Assigned to</th></tr></thead><tbody id="company-list"></tbody></table></div></section>';
    const search = document.querySelector('#search');
    search.value = state.query;
    search.addEventListener('input', () => { state.query = search.value; state.leadPage = 0; renderRows(); });
  } else {
    const isSummary = state.page === 'summary';
    panel.innerHTML = '<div class="main-title"><p class="overline">' + e(event.name) + '</p><h1>' + (isSummary ? 'Team summary' : 'Outreach activity') +
      '</h1><div class="row between"><p class="muted">' + (isSummary ? 'See who is assigned, who sent, and what needs attention.' : 'See what the committee sent and logged.') +
      '</p><div class="row">' + (role === 'admin' ? '<span class="badge ' + (event.paused ? 'paused' : 'sent') + '">' +
        (event.paused ? 'Sending paused' : 'Sending active') + '</span>' + btn(event.paused ? 'Resume sending' : 'Pause sending','sending') +
        btn('Balance assignments','balance') : '<span class="badge"><span class="dot"></span>Live updates</span>') +
      '</div></div></div>' + testBatchStatus() + '<div id="metrics" class="metrics"></div><div id="feed" class="stack"></div>';
  }
  renderRows();
  void pollBatch().catch(reportBatchPollError);
}
function withTestLeads(companies, testLeads) {
  const companyIds = new Set(companies.map(company => company.id));
  const key = name => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const companyByName = new Map(companies.map(company => [key(company.name), company.id]));
  const byCompany = new Map();
  for (const lead of testLeads) {
    const nameKey = key(lead.company_name);
    const id = companyIds.has(lead.company_id) ? lead.company_id : companyByName.get(nameKey) || 'test:' + nameKey;
    if (!byCompany.has(id)) byCompany.set(id, lead);
  }
  const existing = companies.map(company => ({ ...company, test:byCompany.get(company.id) }));
  const testOnly = [...byCompany].filter(([id]) => !companyIds.has(id)).map(([id, lead]) => ({
    id, name:lead.company_name, owner:lead.owner, owner_name:lead.owner_name, testOnly:true, test:lead,
  }));
  return [...existing, ...testOnly];
}
function renderRows() {
  const { companies, activity, members, counts, notes, role } = state.model;
  const fallback = state.batchLeadFallback;
  const testLeads = role === 'observer' ? [] : state.model.testLeads ?? (fallback?.event === state.current ? fallback.items : []);
  const testSends = testLeads.filter(item => ['sent','sending','failed','check','unconfirmed'].includes(item.state));
  const metrics = document.querySelector('#metrics');
  if (metrics) {
    const values = [[companies.length,'Companies'],[companies.filter(company => company.state === 'sent').length,'Companies contacted'],
      [companies.filter(company => ['check','failed'].includes(company.state) || (!company.owner && !company.state)).length,'Need attention']];
    if (role !== 'observer') values.push([testSends.filter(item => item.state === 'sent').length,'Test emails sent']);
    metrics.innerHTML = values.map(([count,label]) => '<div class="metric panel"><small>' + label + '</small><strong>' + count + '</strong></div>').join('');
  }
  const table = document.querySelector('#company-list');
  if (table) {
    const q = state.query.trim().toLowerCase();
    const byCompany = new Map();
    for (const contact of state.contacts) {
      if (!byCompany.has(contact.company_id)) byCompany.set(contact.company_id,[]);
      byCompany.get(contact.company_id).push(contact);
    }
    let displayed = 0;
    const mine = state.mine && role === 'oc';
    const allLeads = withTestLeads(companies, testLeads);
    const listed = mine ? allLeads.filter(company=>company.owner===state.session.user.id)
      .sort((a,b)=>(a.queue_position ?? Number.MAX_SAFE_INTEGER)-(b.queue_position ?? Number.MAX_SAFE_INTEGER)) : allLeads;
    const matches = listed.map(company => {
      const available = byCompany.get(company.id) || [{}];
      const matchAll = !q || [company.name,company.owner_name].join(' ').toLowerCase().includes(q);
      const visible = matchAll ? available : available.filter(contact => [contact.name,contact.email].join(' ').toLowerCase().includes(q));
      const start = displayed;
      displayed += visible.length;
      return { company, visible, start };
    });
    const slice = pageWindow(displayed,state.leadPage);
    state.leadPage = slice.index;
    const groups = matches.map(({ company, visible, start }) => {
      const first = Math.max(0, slice.start - start);
      const last = Math.min(visible.length, slice.end - start);
      if (last <= first) return '';
      const span = last - first;
      const companyLabel = company.testOnly ? e(company.name) : btn(e(company.name),'company','company','data-id="' + e(company.id) + '"');
      const testStatus = company.test ? testBadge(company.test.state,company.test.test_kind) : '';
      const leadStatus = (company.state || !testStatus ? badge(company.state,company.kind) : '') + testStatus;
      return visible.slice(first,last).map((contact,index) => '<tr' + (index === 0 && span > 1 ? ' class="company-group"' : '') +
        '><td class="row-index">' + (start + first + index + 1) + '</td><td>' + e(contact.name || '—') +
        (canCall(company) ? callLink(contact,true) : '') + '</td>' +
        (index === 0 ? '<td rowspan="' + span + '">' + companyLabel + '</td>' : '') +
        '<td>' + e(contact.email || '—') + '</td>' + (index === 0 ? '<td rowspan="' + span + '"><div class="row">' + leadStatus + '</div>' +
        '</td><td rowspan="' + span + '">' + e(company.owner_name || 'Unassigned') + '</td>' : '') + '</tr>').join('');
    });
    document.querySelector('#lead-count').textContent = displayed + (displayed === 1 ? ' lead row' : ' lead rows');
    updatePageControls(document.querySelector('#lead-pages'),slice);
    table.innerHTML = groups.join('') || rowEmpty(q ? 'No leads match your search.' :
      state.mine ? 'No leads assigned to you yet. Open All leads to see the campaign.' : 'No leads yet. Import a reference to get started.',6);
  }
  const feed = document.querySelector('#feed');
  if (!feed) return;
  const personCounts = new Map(counts.map(item => [item.author,item]));
  const membersTable = '<section class="panel table-panel"><div class="table-heading"><h2>By committee member</h2></div><div class="table-wrap"><table><thead><tr><th>Member</th><th>Role</th><th>Assigned companies</th><th>First emails recorded</th><th>Logged manually</th></tr></thead><tbody>' +
    members.map(member => '<tr><td>' + e(member.name) + '</td><td>' + e(labels[member.role]) + '</td><td>' + companies.filter(company => company.owner === member.id).length + '</td><td>' + (personCounts.get(member.id)?.total || 0) +
      '</td><td>' + (personCounts.get(member.id)?.manual || 0) + '</td></tr>').join('') + '</tbody></table></div></section>';
  const recentSends = [...activity, ...testSends.map(item => ({
    company:item.company_name, sender:item.owner_name, state:item.state,
    recipient:item.test_kind === 'self' ? 'Own inbox' : 'Test inbox',
    created:item.batch_created, testKind:item.test_kind || 'batch',
  }))].sort((a,b) => b.created.localeCompare(a.created)).slice(0,200);
  const activityTable = '<section class="panel table-panel"><div class="table-heading"><h2>Recent sends</h2></div><div class="table-wrap"><table><thead><tr><th>Company</th><th>Member</th>' +
    (role === 'observer' ? '' : '<th>Recipient</th>') + '<th>Status</th><th>Time</th></tr></thead><tbody>' +
    (recentSends.map(item => '<tr><td>' + e(item.company) + '</td><td>' + e(item.sender) + '</td>' +
      (role === 'observer' ? '' : '<td>' + e(item.recipient) + '</td>') + '<td>' +
      (item.testKind ? testBadge(item.state,item.testKind) : badge(item.state,item.kind)) +
      '</td><td>' + e(formatTime(item.created)) + '</td></tr>').join('') ||
      rowEmpty('No sends recorded yet.',role === 'observer' ? 4 : 5)) +
    '</tbody></table></div></section>';
  const notesTable = '<section class="panel table-panel"><div class="table-heading"><h2>Replies, calls, and next actions</h2></div><div class="table-wrap"><table><thead><tr><th>Company</th><th>Member</th><th>Type</th>' +
    (role === 'observer' ? '' : '<th>Update</th>') + '<th>Time</th></tr></thead><tbody>' +
    (notes.map(item => '<tr><td>' + e(item.company) + '</td><td>' + e(item.author) + '</td><td>' + e(item.kind) + '</td>' +
      (role === 'observer' ? '' : '<td>' + e(item.note) + '</td>') + '<td>' + e(formatTime(item.created)) + '</td></tr>').join('') ||
      rowEmpty('Nothing has been logged yet.',role === 'observer' ? 4 : 5)) + '</tbody></table></div></section>';
  feed.innerHTML = (state.page === 'summary' ? membersTable : '') + activityTable + notesTable;
}
function settings() {
  const { event, members, currentUser } = state.model;
  const membersForm = members.map(member => '<div class="row between ref"><span>' + e(member.name) + ' <span class="badge role">' + e(labels[member.role]) +
    '</span></span>' + (member.id === currentUser ? '' : btn('Change role','member-role','secondary','data-id="' + e(member.id) + '"')) + '</div>').join('');
  return '<section class="panel pad stack"><h2>Campaign materials</h2><form data-form="settings" class="fieldset"><label>Event name<input name="name" required maxlength="120" value="' + e(event.name) +
    '"></label><label>Approved brief and offers<textarea name="brief" placeholder="Include the event date, audience, approved sponsor offers and any language to avoid.">' +
    e(event.brief) + '</textarea></label><label>Current PDF brochure<input name="brochure" type="file" accept=".pdf,application/pdf"><small>' +
    e(event.brochure_name || 'Optional, up to 15 MB.') + '</small></label>' +
    (event.brochure_name ? '<label class="checkbox"><input type="checkbox" name="removeBrochure">Remove current brochure</label>' : '') +
    '<div class="actions"><button class="primary">Save settings</button></div></form></section>' +
    '<section class="panel pad stack"><h2>Join codes</h2><p class="hint">Issue a separate code for each role. Creating a replacement code leaves existing members in place.</p><div class="actions">' +
    btn('Issue OC code','issue-code','secondary','data-id="oc"') + btn('Issue observer code','issue-code','secondary','data-id="observer"') +
    btn('Issue admin code','issue-code','secondary','data-id="admin"') +
    '</div></section><section class="panel pad stack"><h2>Committee members</h2>' + membersForm + '</section>';
}
function openDialog(title, content) {
  dialog.classList.remove('import-dialog');
  dialog.innerHTML = '<div class="dialog-header"><h2 id="dialog-title">' + e(title) + '</h2>' + btn('Close','close','ghost') +
    '</div><div class="dialog-body stack">' + content + '</div>';
  if (!dialog.open) dialog.showModal();
}
function formStart(name, extra = '') { return '<form class="fieldset" data-form="' + name + '" ' + extra + '>'; }
function endForm(title) { return '<div class="actions"><button class="primary" type="submit">' + title + '</button></div></form>'; }
function textInput(label,name,value = '',spec = '') { return '<label>' + e(label) + '<input name="' + name + '" value="' + e(value) + '" ' + spec + '></label>'; }
function localTime() {
  const time = new Date();
  return new Date(time.valueOf() - time.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
async function refresh() {
  if (!state.current) return;
  const id = ++refreshId, current = state.current;
  try {
    const model = await eventApi();
    if (id !== refreshId || current !== state.current) return;
    const old = state.model;
    const contactsChanged = await loadContacts(model,current);
    if (id !== refreshId || current !== state.current) return;
    state.model = model;
    if (!old || old.role !== model.role || old.event.name !== model.event.name || old.event.paused !== model.event.paused) render();
    else if (state.page !== 'settings' && (contactsChanged || JSON.stringify(old) !== JSON.stringify(model))) renderRows();
    updateComposer();
  } catch (error) {
    if (id !== refreshId || current !== state.current) return;
    if ([401,404].includes(error.status)) {
      if (dialog.open) dialog.close();
      state.current = ''; state.model = null;
      await loadSession(false);
      flash(error.message,true);
    }
  }
}
async function loadSession(resume = true) {
  state.session = await api('/api/session');
  if (resume && state.session.user) {
    const event = state.session.events.find(item => item.id === sessionStorage.getItem('xenora-event'));
    if (event) return openEvent(event.id);
  }
  render();
}
async function loadContacts(model,eventId) {
  if (model.role === 'observer') {
    state.contacts = [];
    state.contactVersion = null;
    return false;
  }
  const version = eventId + '/' + model.event.contact_revision;
  if (state.contactVersion === version) return false;
  const result = await api('/api/event/' + eventId + '/contacts');
  if (state.current !== eventId) return false;
  state.contacts = result.rows;
  state.contactVersion = version;
  return true;
}

async function openEvent(id) {
  state.current = id;
  try { state.model = await eventApi(); await loadContacts(state.model,id); }
  catch (error) { state.current = ''; state.model = null; render(); throw error; }
  state.page = state.model.role === 'oc' ? 'leads' : 'summary';
  state.mine = state.model.role === 'oc';
  state.query = '';
  state.leadPage = 0;
  sessionStorage.setItem('xenora-event',id);
  render();
}
function detailStatus(company) {
  return '<div class="row">' + badge(company.state,company.kind) + '<span class="hint">' +
    e(company.owner_name ? 'Owner ' + company.owner_name : 'Unassigned') + '</span></div>';
}
function updateComposer() {
  if (!dialog.open || state.selection?.type !== 'company') return;
  const current = state.model?.companies.find(c => c.id === state.selection.id);
  if (!current) return;
  const status = dialog.querySelector('#detail-status');
  if (!status) return;
  status.innerHTML = detailStatus(current);
  for (const link of dialog.querySelectorAll('.call-link')) link.hidden = !canCall(current);
  const send = dialog.querySelector('[data-action="send"]');
  const blocked = ['sending','sent','check'].includes(current.state);
  if (send) send.disabled = blocked || current.owner !== state.session.user.id || state.model.event.paused || !state.session.gmail;
  const manual = dialog.querySelector('[data-action="manual"]');
  if (manual) manual.disabled = blocked;
  const claim = dialog.querySelector('[data-action="claim"]');
  if (claim) claim.disabled = Boolean(current.owner);
}
async function openCompany(id) {
  const data = await companyApi(id);
  const roster = state.model.companies.find(item => item.id === id) || { owner: data.company.owner };
  const refHtml = data.refs.map(ref => '<div class="ref"><strong>' + e(ref.name || ref.role || 'Company reference') + '</strong>' +
    (ref.name && ref.role ? '<small> · ' + e(ref.role) + '</small>' : '') +
    (state.model.role === 'oc' ? callLink(ref,canCall(roster)) : '') + '<p>' + e([ref.email,ref.phone,ref.note].filter(Boolean).join('\n')) +
    '</p><small>' + e(ref.source) + '</small></div>').join('');
  const notes = data.notes.map(item => '<div class="ref"><small>' + e(item.kind) + ' · ' + e(item.author_name) + ' · ' + e(formatTime(item.created)) +
    '</small><p>' + e(item.note) + '</p></div>').join('');
  const existing = data.send ? '<section class="stack"><h3>Recorded email</h3><div class="ref"><small>' + e(data.send.from_email) + ' → ' + e(data.send.recipient) +
    '</small><p>' + e(data.send.subject) + '</p>' + (data.send.body ? '<details><summary>Read message</summary><pre>' + e(data.send.body) + '</pre></details>' : '') + '</div></section>' : '';
  const key = state.current + '/' + id;
  const saved = state.drafts.get(key) || { recipient: data.refs.find(item => item.email)?.email || '', attach: Boolean(state.model.event.brochure_name) };
  state.selection = { type:'company', id, view:data };
  openDialog(data.company.name,
    '<div id="detail-status">' + detailStatus(roster) + '</div><div class="actions">' +
    btn('Claim company','claim') + btn('Log a sent email','manual') + btn('Record an update','note') +
    (state.model.role === 'admin' ? btn('Assign','assign') + btn('Merge records','merge') +
      (['check','sending'].includes(data.send?.state) ? btn('Reconcile send','resolve') : '') : '') + '</div>' +
    '<section class="stack"><details><summary>References and contacts (' + data.refs.length + ')</summary>' + (refHtml || '<p class="hint">No references added.</p>') + '</details>' +
    (notes ? '<details><summary>Company notes</summary>' + notes + '</details>' : '') + '</section>' + existing +
    '<section class="stack"><div class="row between"><h3>Email draft</h3>' + btn('Generate draft','generate','secondary') + '</div>' +
    (saved.research ? '<div id="research" class="ok">' + researchHtml(saved) + '</div>' : '<div id="research" hidden></div>') +
    '<form id="composer" class="fieldset">' + textInput('Recipient','recipient',saved.recipient,'type="email" maxlength="254"') +
    textInput('Subject','subject',saved.subject,'maxlength="180"') +
    '<label>Message<textarea name="body" rows="8" maxlength="12000">' + e(saved.body) + '</textarea></label>' +
    (state.model.event.brochure_name ? '<label class="checkbox"><input type="checkbox" name="attach"' + (saved.attach ? ' checked' : '') + '>Attach ' + e(state.model.event.brochure_name) + '</label>' : '') +
    '</form><small>' + (state.session.demo ? 'Demo sends go to the simulated mailbox.' : state.session.gmail ?
      'Sending as ' + e(state.session.gmail) : '<a href="/auth/connect">Connect Gmail to send</a>') +
    '</small><div class="actions">' + btn('Send test to myself','test') + btn('Review and send','send','primary') + '</div></section>');
  dialog.querySelector('#composer').addEventListener('input', saveComposer);
  updateComposer();
}
function researchHtml(draft) {
  return '<p>' + e(draft.research) + '</p>' + (draft.sources?.length ? '<ul>' + draft.sources.map(source =>
    /^https?:\/\//i.test(source.url) ? '<li><a href="' + e(source.url) + '" target="_blank" rel="noreferrer">' + e(source.title) + '</a></li>' : '').join('') + '</ul>' : '');
}
function saveComposer() {
  const form = dialog.querySelector('#composer');
  if (!form || !state.selection) return null;
  const key = state.current + '/' + state.selection.id;
  const values = new FormData(form);
  const draft = { ...state.drafts.get(key), ...Object.fromEntries(values), attach:values.has('attach') };
  state.drafts.set(key,draft);
  return draft;
}
function modeDialog(action) {
  const { id, view } = state.selection;
  const company = view.company.name;
  const base = 'data-id="' + e(id) + '"';
  if (action === 'manual') openDialog('Log an email to ' + company,formStart('manual',base) +
    textInput('Recipient email','recipient',view.refs.find(item => item.email)?.email || '','type="email" required') +
    textInput('Your sending address','from',state.session.gmail || state.session.user.email,'type="email" required') +
    textInput('Subject','subject','','required maxlength="180"') + textInput('Sent time','sentTime',localTime(),'type="datetime-local" required') +
    '<p class="hint">This records an email already sent and marks the company contacted for everyone.</p>' + endForm('Log sent email'));
  if (action === 'note') openDialog('Update ' + company,formStart('note',base) +
    '<label>Type<select name="kind"><option value="next action">Next action</option><option value="reply">Reply</option><option value="call">Call</option></select></label>' +
    '<label>Note<textarea name="note" required maxlength="3500"></textarea></label>' + endForm('Save note'));
  if (action === 'assign') openDialog('Assign ' + company,formStart('assign',base) +
    '<label>Owner<select name="owner"><option value="">Unassigned</option>' + state.model.members.filter(m => m.role !== 'observer').map(m => '<option value="' + e(m.id) + '"' +
      (m.id === view.company.owner ? ' selected' : '') + '>' + e(m.name) + '</option>').join('') + '</select></label>' + endForm('Save owner'));
  if (action === 'merge') openDialog('Merge into ' + company,formStart('merge',base) +
    '<label>Duplicate company<select name="duplicate" required><option value="">Choose company</option>' + state.model.companies.filter(c => c.id !== id).map(c => '<option value="' +
      e(c.id) + '">' + e(c.name) + '</option>').join('') + '</select></label><p class="hint">This keeps the current company and combines its references and notes.</p>' + endForm('Merge records'));
  if (action === 'resolve') openDialog('Reconcile send for ' + company,formStart('resolve',base) +
    '<p>Check the sender’s Sent folder before confirming which outcome occurred.</p><label>Outcome<select name="sent"><option value="true">The email was sent</option><option value="false">The email was not sent</option></select></label>' +
    '<label>What you checked<textarea name="note" required maxlength="600"></textarea></label>' + endForm('Save outcome'));
}
function importDialog() {
  openDialog('Import references', '<div class="row">' + btn('Save a writing sample','material') + '</div>' + formStart('preview-import') +
    '<label>File<input name="file" type="file" accept=".csv,.tsv,.xlsx,.pdf,.png,.jpg,.jpeg,.webp"><small>CSV, Excel, PDF or screenshot, up to 15 MB.</small></label>' +
    '<label>Or paste a referral<textarea name="text" placeholder="Company: Paper Boat&#10;Contact: Your contact name&#10;partnerships@example.com"></textarea></label>' +
    '<p class="hint">For PDFs and screenshots, the selected file is processed by the AI provider when configured.</p>' + endForm('Preview import'));
}
function importPreview(preview) {
  state.selection = { type:'import', preview, excluded: new Set(), filter:'', page:0 };
  const warning = preview.issues?.map(issue => '<div class="warn">' + e(issue) + '</div>').join('') || '';
  if (!preview.rows.length) return openDialog('Review import', warning + '<p>No contact rows were found.</p>' + btn('Try another reference','import'));
  openDialog('Review import', warning +
    '<div class="stack"><label>Find an imported reference<input id="import-search" type="search" placeholder="Contact name, company, email, or source"></label>' +
    '<div class="row between"><p id="import-count" class="hint"></p>' + pageControls('import-pages','Imported reference pages') + '</div></div>' +
    '<div class="table-wrap import-table"><table><thead><tr><th scope="col">Keep</th><th scope="col" class="row-index">#</th><th scope="col">Contact name</th><th scope="col">Company</th><th scope="col">Email ID</th><th scope="col">Status</th><th scope="col">Source</th></tr></thead><tbody id="import-rows"></tbody></table></div>' +
    '<div class="actions">' + btn('Import selected rows','commit-import','primary') + btn('Start over','import','secondary') + '</div>');
  dialog.classList.add('import-dialog');
  dialog.querySelector('#import-search').addEventListener('input', event => {
    state.selection.filter = event.target.value.trim().toLowerCase();
    state.selection.page = 0;
    renderImportRows();
    dialog.querySelector('.import-table').scrollTop = 0;
  });
  renderImportRows();
}
function importCount(shown) {
  const { preview, excluded, filter } = state.selection;
  const count = dialog.querySelector('#import-count');
  const total = preview.rows.length;
  const visible = shown ?? Number(count.dataset.shown);
  count.dataset.shown = String(visible);
  count.textContent = (filter ? visible + ' matching · ' : '') + (total - excluded.size) + ' selected of ' + total + ' references';
  dialog.querySelector('[data-action="commit-import"]').disabled = total === excluded.size;
}
function renderImportRows() {
  const { preview, excluded, filter } = state.selection;
  const matching = [];
  preview.rows.forEach((row,index) => {
    if (!filter || [row.name,row.company,row.email,row.source,row.sourceStatus].join(' ').toLowerCase().includes(filter)) {
      matching.push({ row,index });
    }
  });
  const slice = pageWindow(matching.length,state.selection.page);
  state.selection.page = slice.index;
  const rows = matching.slice(slice.start,slice.end).map(({ row,index: i }) => {
    const status = row.state ? badge(row.state,row.kind) : e(row.existing ? 'Existing company' : row.email ? 'New reference' : 'Needs email');
    return '<tr><td><input type="checkbox" ' + (excluded.has(i) ? '' : 'checked ') +
      'data-import-row="' + i + '" aria-label="Import ' + e([row.company,row.name,row.email].filter(Boolean).join(' · ')) +
      '"></td><td class="row-index">' + (i + 1) + '</td><td>' + e(row.name || '—') + '</td><td>' + e(row.company) + '</td><td>' + e(row.email || '—') +
      '</td><td>' + status + (row.sourceStatus ? '<br><small>Source: ' + e(row.sourceStatus) + '</small>' : '') +
      (row.possibleDuplicate ? '<br><small>Same address as ' + e(row.possibleDuplicate) + '</small>' : '') +
      '</td><td>' + e(row.source) + '</td></tr>';
  }).join('');
  dialog.querySelector('#import-rows').innerHTML = rows || rowEmpty('No references match your search.',7);
  importCount(matching.length);
  updatePageControls(dialog.querySelector('#import-pages'),slice);
}
async function fileValue(file) {
  if (!file?.size) return null;
  if (file.size > 15_000_000) throw new Error('Choose a file up to 15 MB.');
  const base64 = await new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.readAsDataURL(file);
  });
  return { filename:file.name, base64 };
}
const batchOpen = new Set(['preparing','review','running','check']);
const batchLabels = { preparing:'Preparing drafts',review:'Awaiting approval',running:'Sending test batch',
  sent:'Completed',check:'Check delivery',failed:'Stopped',discarded:'Dismissed' };
function testBatchStatus() {
  if (state.model.role === 'observer') return '';
  return '<section id="test-batch-status" class="panel pad" hidden><div class="row between">' +
    '<div><h2>Test batch</h2><p class="hint" aria-live="polite"></p></div>' +
    btn('View test batch','open-batch') + '</div></section>';
}
function batchSendCount(batch) {
  const sent = batch.items.filter(item => item.state === 'sent').length;
  return sent + ' of ' + batch.items.length + (state.session.demo ? ' simulated sends' : ' sent');
}
async function openBatchAgent() {
  const selection = {type:'batch', model:null};
  state.selection = selection;
  const { batch, eligible } = await eventApi('batch-tests');
  if (state.selection === selection) renderBatchAgent(batch,eligible);
}
function renderBatchAgent(batch, eligible = state.selection.eligible) {
  state.selection.model = batch;
  state.selection.eligible = eligible;
  const previous = batch && batch.state !== 'discarded';
  const simulate = state.session.demo;
  let form = '';
  if (!batchOpen.has(batch?.state)) {
    const adminQueue = state.model.role === 'admin';
    const queueHint = adminQueue ? 'Includes companies assigned to you and unassigned companies.' : 'Includes companies assigned to you.';
    const count = Number.isInteger(eligible);
    form = '<p class="hint">' + (count ? '<strong>' + eligible + '</strong> eligible ' + (eligible === 1 ? 'company. ' : 'companies. ') : '') +
      queueHint + '</p>';
    if (count && eligible < 5) {
      form += '<p class="hint">A test batch needs at least 5 eligible companies.</p>';
    } else {
      form += formStart('batch-create') + '<label>Batch size<select name="count">' +
        (!count || eligible >= 10 ? '<option value="10">Next 10</option>' : '') +
        '<option value="5">Next 5</option></select></label>' +
        textInput('Test inbox email','destination',batch?.destination || (simulate ? '' : state.session.gmail || ''),
          'type="email" required maxlength="254"') + '<p class="hint">Test messages stay out of the campaign send totals.</p>' +
        endForm('Prepare drafts');
    }
  }
  let inspection = '';
  if (previous) {
    inspection = '<div class="row between"><span class="badge">' + e(batchLabels[batch.state]) + '</span><span>' +
      batchSendCount(batch) + '</span></div><p><strong>Test inbox</strong> ' + e(batch.destination) + '</p>' +
      (batch.error ? '<div class="warn">' + e(batch.error) + '</div>' : '');
    if (batch.state === 'review') {
      inspection += '<div class="stack"><h3>Review drafts 1–5</h3>' +
        batch.items.slice(0,5).map((item,index)=>batchDraft(item,index===0)).join('') +
        (batch.items.length>5 ? '<details><summary>Preview drafts 6–10</summary>' +
          batch.items.slice(5).map(item=>batchDraft(item,false)).join('') + '</details>' : '') + '</div>';
      inspection += formStart('batch-approve','data-id="' + e(batch.id) + '"') +
        '<label class="checkbox"><input type="checkbox" name="approved" required>' +
        (batch.items.length>5 ? 'I approve drafts 1–5 and allow drafts 6–10 to send automatically.' : 'I approve all five drafts.') +
        '</label>' + endForm(simulate ? 'Approve and simulate sends' : 'Approve and send test emails');
    } else if (['preparing','running','sent','failed','check'].includes(batch.state)) {
      inspection += '<ol class="batch-progress">' + batch.items.map(item => '<li>' + e(item.company_name) +
        ' <span class="hint">· ' + e(item.state) + '</span></li>').join('') + '</ol>';
    }
    if (['review','preparing','failed','check'].includes(batch.state)) {
      inspection += formStart('batch-discard','data-id="' + e(batch.id) + '"') +
        (batch.state === 'check' ? '<label class="checkbox"><input type="checkbox" name="checked" required>I checked the sender’s Sent folder.</label>' : '') +
        '<div><button type="submit" class="secondary">' + (batch.state === 'review' ? 'Discard draft batch' : 'Dismiss batch') + '</button></div></form>';
    }
  }
  openDialog('Batch test agent','<div class="' + (simulate ? 'warn' : 'ok') + '">' +
    (simulate ? 'Demo mode records simulated delivery. It will not send real Gmail messages.' : 'All messages go only to the approved test inbox.') +
    '</div>' + inspection + form);
}
function batchDraft(item,open) {
  return '<details class="batch-draft"' + (open ? ' open' : '') + '><summary>' + item.position + '. ' + e(item.company_name) + '</summary>' +
    '<div class="stack"><strong>' + e(item.subject) + '</strong><pre>' + e(item.body) + '</pre>' +
    (item.evidence ? '<p class="hint">' + e(item.evidence) + '</p>' : '') + '</div></details>';
}
async function pollBatch() {
  const panel = document.querySelector('#test-batch-status');
  const selection = state.selection;
  const previous = selection?.type === 'batch' ? selection.model : null;
  const updateDialog = dialog.open && ['preparing','running'].includes(previous?.state);
  if (!state.current || (!panel && !updateDialog)) return;
  const event = state.current, request = ++batchRefreshId;
  const { batch, eligible } = await eventApi('batch-tests');
  if (request !== batchRefreshId || state.current !== event) return;
  // Keep the current batch visible on app servers started before the lead status field was added.
  if (state.model && !('testLeads' in state.model)) {
    const items = (batch?.items ?? []).filter(item => batch.state !== 'discarded' || ['sent','unconfirmed'].includes(item.state))
      .map(({company_id,company_name,state:status}) => ({
        company_id, company_name, state:status, owner:state.session.user.id, owner_name:state.session.user.name,
        batch_created:batch.created,
      }));
    const fallback = { event, items };
    if (JSON.stringify(state.batchLeadFallback) !== JSON.stringify(fallback)) {
      state.batchLeadFallback = fallback;
      if (state.page !== 'settings') renderRows();
    }
  }
  if (panel?.isConnected) {
    panel.hidden = !batch || batch.state === 'discarded';
    const status = panel.querySelector('p');
    const summary = panel.hidden ? '' : batchLabels[batch.state] + ' · ' + batchSendCount(batch);
    if (status.textContent !== summary) status.textContent = summary;
  }
  if (updateDialog && dialog.open && state.selection === selection && selection.model === previous &&
    JSON.stringify(batch) !== JSON.stringify(previous)) renderBatchAgent(batch,eligible);
}
function reportBatchPollError(error) {
  if (dialog.open && state.selection?.type === 'batch') flash(error.message,true);
}
function showCodes(codes) {
  openDialog('Event join codes', '<div class="stack">' + Object.entries(codes).map(([role,code]) => '<div class="spread"><strong>' + e(labels[role]) +
    '</strong><code>' + e(code) + '</code></div>').join('') + '</div><p class="hint">Share each code with its intended group together with the app link. Save the code now or issue a new one later.</p>');
}
function showSendReview(action) {
  const draft = saveComposer();
  const id = state.selection.id;
  if (!draft?.subject?.trim() || !draft.body?.trim()) throw new Error('Complete the subject and message first.');
  if (!state.session.gmail) throw new Error('Connect Gmail before sending.');
  const to = action === 'test' ? state.session.gmail : draft.recipient?.trim();
  if (!to || !to.includes('@')) throw new Error('Enter the recipient email first.');
  const subject = (action === 'test' ? '[TEST] ' : '') + draft.subject;
  openDialog(action === 'test' ? 'Send a self-test' : 'Send first pitch',
    '<div class="stack"><div class="spread"><strong>From</strong><span>' + e(state.session.gmail) + '</span></div>' +
    '<div class="spread"><strong>To</strong><span>' + e(to) + '</span></div><div class="spread"><strong>Subject</strong><span>' + e(subject) +
    '</span></div><div class="spread"><strong>Attachment</strong><span>' + e(draft.attach ? state.model.event.brochure_name : 'None') +
    '</span></div><hr><pre>' + e(draft.body) + '</pre><div class="actions">' +
    btn(action === 'test' ? 'Send test email' : 'Send email','confirm-send','primary','data-type="' + action + '" data-id="' + e(id) + '"') +
    btn('Back to draft','company','secondary','data-id="' + e(id) + '"') + '</div></div>');
}
async function clickAction(target) {
  const { action,id,type } = target.dataset;
  if (action === 'demo-login') { await api('/api/demo-login',{ account:id }); state.current=''; state.model=null; await loadSession(); return; }
  if (action === 'logout') { await api('/api/logout',{}); state.current=''; state.model=null; state.drafts.clear(); state.contacts=[]; state.contactVersion=null; sessionStorage.removeItem('xenora-event'); await loadSession(false); return; }
  if (action === 'switch-event') { state.current=''; state.model=null; state.selection=null; sessionStorage.removeItem('xenora-event'); render(); return; }
  if (action === 'open-event') return openEvent(id);
  if (action === 'nav') { state.page=id; render(); return; }
  if (action === 'lead-scope') { state.mine=id === 'mine'; state.query=''; state.leadPage=0; renderPage(); return; }
  if (action === 'sending') return openDialog(state.model.event.paused ? 'Resume sending' : 'Pause sending', formStart('sending') +
    '<p>' + (state.model.event.paused ? 'Members will be able to send first pitches again.' : 'Members can keep importing, drafting and logging activity. New sends through the app will wait.') + '</p>' +
    endForm(state.model.event.paused ? 'Resume sending' : 'Pause sending'));
  if (action === 'balance') return openDialog('Balance assignments', formStart('balance') +
    '<p>Divide untouched leads across current OC members. Manual assignments and companies with send history stay with their owners.</p>' + endForm('Balance assignments'));
  if (action === 'close') { dialog.close(); state.selection=null; return; }
  if (action === 'disconnect') { await api('/api/gmail/disconnect',{}); await loadSession(); flash('Gmail disconnected.'); return; }
  if (action === 'create-event') return openDialog('Create event',formStart('create-event') +
    textInput('Event name','name','','required maxlength="120"') + '<label>Approved brief<textarea name="brief" maxlength="10000"></textarea></label>' + endForm('Create event'));
  if (action === 'issue-code') return openDialog('Issue ' + labels[id] + ' code',formStart('issue-code','data-id="' + id + '"') +
    (id === 'admin' ? textInput('Admin sign-in email','email','','type="email" required') +
      '<p class="hint">This one-time code only works for the nominated account.</p>' :
      '<p>This replaces the existing code for this role.</p>') + endForm('Issue code'));
  if (action === 'member-role') return openDialog('Change member access',formStart('member-role','data-id="' + e(id) + '"') +
    '<label>Role<select name="role"><option value="oc">OC member</option><option value="observer">Observer</option><option value="admin">Admin</option><option value="remove">Remove access</option></select></label>' + endForm('Save access'));
  if (action === 'open-batch') return openBatchAgent();
  if (action === 'import') return importDialog();
  if (action === 'material') return openDialog('Save a writing sample',formStart('material') +
    textInput('Reference title','title','','required maxlength="120"') +
    '<label>Sample email or notes<textarea name="content" required rows="8" maxlength="12000"></textarea></label>' +
    '<p class="hint">Samples guide the writing style. The event brief supplies the approved details.</p>' + endForm('Save sample'));
  if (action === 'commit-import') {
    const preview = state.selection.preview;
    const excluded = state.selection.excluded;
    const result = await eventApi('imports/commit',{ rows:preview.rows.filter((_,i) => !excluded.has(i)) });
    dialog.close(); state.selection=null; await refresh();
    const assignment = result.assignment.workers ? ' Leads assigned across ' + result.assignment.workers + ' OC members.' :
      ' Add OC members to start assigning leads.';
    flash(result.companies + ' companies added. ' + result.added + ' references saved.' + assignment); return;
  }
  if (action === 'company') return openCompany(id);
  if (['manual','note','assign','merge','resolve'].includes(action)) return modeDialog(action);
  if (action === 'claim') {
    const chosen=state.selection.id; await companyApi(chosen,'claim',{}); await refresh(); await openCompany(chosen); flash('Company assigned to you.'); return;
  }
  if (action === 'generate') {
    const chosen=state.selection.id, event=state.current;
    const draft = await companyApi(chosen,'draft',{});
    if (!dialog.open || state.selection?.id !== chosen || state.current !== event || !dialog.querySelector('#composer')) return;
    const values = saveComposer();
    state.drafts.set(event + '/' + chosen,{ ...values, ...draft, recipient:draft.recipient || values.recipient });
    await openCompany(chosen); return;
  }
  if (action === 'send' || action === 'test') return showSendReview(action);
  if (action === 'confirm-send') {
    const draft = state.drafts.get(state.current + '/' + id);
    await companyApi(id,type,draft);
    await refresh(); await openCompany(id);
    flash(type === 'test' ? (state.session.demo ? 'Test delivered to your demo inbox.' : 'Self-test sent. Check your Gmail inbox.') :
      (state.session.demo ? 'Simulated send recorded for the whole committee.' : 'Gmail accepted the send and the team’s record is updated.'));
    return;
  }
  if (action === 'inbox') {
    const data = await api('/api/demo-inbox');
    return openDialog('Demo inbox',data.mail.map(message => '<div class="ref"><strong>' + e(message.subject) + '</strong><p>' +
      e(message.body) + '</p><small>' + e(formatTime(message.created)) + '</small></div>').join('') || '<p>No simulated messages yet. Use Send test to myself from a draft.</p>');
  }
}
async function submitForm(form) {
  const values = new FormData(form);
  const data = Object.fromEntries(values);
  const { form:action,id } = form.dataset;
  if (action === 'join') {
    const event = await api('/api/join',{code:data.code});
    state.session = await api('/api/session');
    await openEvent(event.id); flash('Joined as ' + labels[event.role] + '.'); return;
  }
  if (action === 'create-event') {
    const event = await api('/api/events',data);
    state.session = await api('/api/session'); await openEvent(event.id); showCodes(event.codes); return;
  }
  if (action === 'settings') {
    const brochure = await fileValue(values.get('brochure'));
    await eventApi('settings',{ name:data.name,brief:data.brief,brochure,removeBrochure:values.has('removeBrochure') });
    state.model=await eventApi(); render(); flash('Event settings saved.'); return;
  }
  if (action === 'issue-code') {
    const invite=await eventApi('invites',{role:id,email:data.email}); showCodes({[invite.role]:invite.code}); return;
  }
  if (action === 'sending') {
    await eventApi('sending',{paused:!state.model.event.paused}); dialog.close(); await refresh();
    flash(state.model.event.paused ? 'Sending paused.' : 'Sending resumed.'); return;
  }
  if (action === 'balance') {
    const result=await eventApi('assignments/balance',{}); dialog.close(); await refresh();
    flash(result.workers ? 'Balanced assignments across ' + result.workers + ' OC members.' : 'Add at least one OC member first.'); return;
  }
  if (action === 'member-role') {
    await eventApi('members',{user:id,role:data.role}); state.model=await eventApi(); dialog.close(); render(); flash('Member access updated.'); return;
  }
  if (action === 'batch-create' || action === 'batch-approve' || action === 'batch-discard') {
    const path=action==='batch-create' ? 'batch-tests' : 'batch-tests/'+id+'/'+(action==='batch-approve'?'approve':'discard');
    if(action==='batch-approve') data.approved=values.has('approved');
    if(action==='batch-discard') data.checked=values.has('checked');
    const { batch }=await eventApi(path,data);
    if(dialog.open && state.selection?.type==='batch') renderBatchAgent(batch);
    return;
  }
  if (action === 'material') {
    await eventApi('materials',data); dialog.close(); await refresh(); flash('Writing sample saved.'); return;
  }
  if (action === 'preview-import') {
    const file=await fileValue(values.get('file'));
    mustClient(!file || !data.text?.trim(),'Preview one file or one pasted reference at a time.');
    const preview=await eventApi('imports/preview',{...file,text:data.text});
    if (dialog.open && form.isConnected) importPreview(preview);
    return;
  }
  if (['manual','note','assign','merge','resolve'].includes(action)) {
    if (action === 'manual') data.sentTime = new Date(data.sentTime).toISOString();
    if (action === 'resolve') data.sent = data.sent === 'true';
    await companyApi(id,action,data); await refresh(); await openCompany(id);
    flash({manual:'Email logged for the committee.',note:'Update saved.',assign:'Company owner updated.',merge:'Records merged.',resolve:'Send outcome recorded.'}[action]);
  }
}
function mustClient(ok,message) { if (!ok) throw new Error(message); }
function handleError(error) {
  flash(error.message,true);
  if (error.code === 'DUPLICATE_FIRST_PITCH' || error.code === 'SEND_UNCERTAIN' || error.code === 'SEND_REJECTED') void refresh();
}
dialog.addEventListener('change', event => {
  const box = event.target;
  if (!box.matches('[data-import-row]') || state.selection?.type !== 'import') return;
  const index = Number(box.dataset.importRow);
  if (box.checked) state.selection.excluded.delete(index);
  else state.selection.excluded.add(index);
  importCount();
});
document.addEventListener('click', async event => {
  const target=event.target.closest('button[data-action]');
  if (!target || target.disabled) return;
  if (target.dataset.action === 'list-page') {
    const step = Number(target.dataset.step);
    if (target.dataset.list === 'lead-pages') {
      state.leadPage += step;
      renderRows();
    } else if (state.selection?.type === 'import') {
      state.selection.page += step;
      renderImportRows();
      dialog.querySelector('.import-table').scrollTop = 0;
    }
    return;
  }
  target.disabled=true;
  try { await clickAction(target); } catch(error) { handleError(error); }
  finally { if (target.isConnected) { target.disabled=false; updateComposer(); } }
});
document.addEventListener('submit', async event => {
  const form=event.target;
  if (!form.matches('form[data-form]')) return;
  event.preventDefault();
  const button=form.querySelector('button[type=submit],button:not([type])');
  if (button?.disabled) return;
  if (button) button.disabled=true;
  try { await submitForm(form); } catch(error) { handleError(error); }
  finally { if (button?.isConnected) button.disabled=false; }
});
dialog.addEventListener('close', () => { state.selection=null; });
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  void refresh();
  void pollBatch().catch(reportBatchPollError);
}, 1200);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void refresh(); });
const url = new URL(location.href);
if (url.searchParams.has('error')) flash(url.searchParams.get('error'),true);
if (url.searchParams.has('gmail')) flash('Gmail connected.');
if (url.search) history.replaceState(null,'',url.pathname);
loadSession().catch(error => { app.innerHTML='<div class="gate panel pad stack"><h1>Could not open the app</h1><p>' + e(error.message) + '</p><a href="/">Try again</a></div>'; });
