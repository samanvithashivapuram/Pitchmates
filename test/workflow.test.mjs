import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { mimeMessage } from '../integrations.mjs';

process.env.DEMO_MODE = '1';
process.env.DB_PATH = ':memory:';
process.env.APP_URL = 'http://127.0.0.1:4173';
delete process.env.OPENAI_API_KEY;
delete process.env.PILOT_RECIPIENTS;
const { requestHandler, closeStore } = await import('../server.mjs');
after(closeStore);

function browser() {
  let session = '';
  return async (url, input) => {
    const req = Readable.from(input === undefined ? [] : [Buffer.from(JSON.stringify(input))]);
    req.url = url;
    req.method = input === undefined ? 'GET' : 'POST';
    req.headers = { origin: process.env.APP_URL, cookie: session };
    const res = {
      headersSent: false, status: 0, headers: {},
      writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; },
      end(body) {
        if (typeof this.headers['Set-Cookie'] === 'string') session = this.headers['Set-Cookie'].split(';',1)[0];
        this.body = body ? JSON.parse(body) : null;
      },
    };
    await requestHandler(req,res);
    return { status: res.status, body: res.body };
  };
}
const campaign = '/api/event/xenora-demo';
const company = (id, action='') => campaign + '/company/' + id + (action ? '/' + action : '');
const sendBody = (recipient) => ({recipient,subject:'Xenora partner opportunity',body:'Hi team,\n\nCould we discuss a short call?'});
const encode = text => Buffer.from(text).toString('base64');

test('two OC accounts share activity with atomic first-send protection and a read-only observer', async () => {
  const ananya=browser(), arjun=browser(), head=browser(), admin=browser();
  assert.equal((await ananya(campaign)).status,401);
  for (const [request,account] of [[ananya,'demo-oc-a'],[arjun,'demo-oc-b'],[head,'demo-observer'],[admin,'demo-admin']]) {
    assert.equal((await request('/api/demo-login',{account})).status,200);
  }
  assert.equal((await ananya(campaign)).status,404);
  assert.equal((await ananya('/api/join',{code:'XENORA-OC'})).body.role,'oc');
  assert.equal((await arjun('/api/join',{code:'XENORA-OC'})).body.role,'oc');
  assert.equal((await head('/api/join',{code:'XENORA-HEAD'})).body.role,'observer');
  assert.equal((await head('/api/join',{code:'XENORA-OC'})).body.role,'observer');
  assert.equal((await head(company('paper-boat'))).status,403);
  assert.equal((await head(campaign+'/imports/commit',{rows:[{company:'Unauthorised'}]})).status,403);
  assert.equal((await ananya(campaign+'/invites',{role:'observer'})).status,403);

  assert.equal((await ananya(company('paper-boat','claim'),{})).status,200);
  assert.equal((await arjun(company('paper-boat','claim'),{})).status,409);
  const draft=(await ananya(company('paper-boat','draft'),{})).body;
  assert.match(draft.body,/beverages for delegate breaks/);
  const self=await ananya(company('paper-boat','test'),draft);
  assert.equal(self.body.recipient,'ananya@xenora.example');
  assert.equal((await ananya('/api/demo-inbox')).body.mail.length,1);
  assert.match((await ananya('/api/demo-inbox')).body.mail[0].subject,/^\[TEST\]/);
  const afterSelfTest = (await arjun(campaign)).body;
  assert.equal(afterSelfTest.activity.length,0);
  assert.deepEqual(afterSelfTest.counts,[]);
  assert.equal(afterSelfTest.companies.find(entry=>entry.id==='paper-boat').state,null);
  assert.deepEqual(afterSelfTest.testLeads.map(({company_id,test_kind,state,owner})=>[company_id,test_kind,state,owner]),
    [['paper-boat','self','sent','demo-oc-a']]);

  const sends = await Promise.all([
    ananya(company('paper-boat','send'),draft),
    arjun(company('paper-boat','send'),draft),
    ananya(company('paper-boat','send'),draft),
  ]);
  assert.deepEqual(sends.map(result=>result.status).sort(),[200,409,409]);
  assert.ok(sends.slice(1).some(result=>result.body.code==='DUPLICATE_FIRST_PITCH'));
  const updated=(await arjun(campaign)).body;
  assert.equal(updated.activity.length,1);
  assert.equal(updated.activity[0].recipient,'partnerships@paperboat.example');
  assert.equal(updated.activity[0].sender,'Ananya');
  assert.equal(updated.activity[0].state,'sent');
  assert.equal(updated.counts.find(entry=>entry.author==='demo-oc-a').total,1);
  const view=(await head(campaign)).body;
  assert.equal(view.activity[0].sender,'Ananya');
  assert.equal('recipient' in view.activity[0],false);
  assert.equal('from_email' in view.activity[0],false);
  assert.equal('body' in view.activity[0],false);
  assert.equal('brief' in view.event,false);
  assert.equal((await head(company('paper-boat','note'),{kind:'reply',note:'Hi'})).status,403);

  assert.equal((await arjun(company('groww','manual'),{
    ...sendBody('partnerships@groww.example'),sentTime:new Date().toISOString(),
  })).status,200);
  assert.equal((await ananya(company('groww','send'),sendBody('another@groww.example'))).body.code,'DUPLICATE_FIRST_PITCH');
  assert.equal((await head(campaign)).body.activity.find(item=>item.company==='Groww').kind,'manual');
  assert.equal((await arjun(company('groww','note'),{kind:'call',note:'Call scheduled.'})).status,200);
  assert.equal((await head(campaign)).body.notes[0].kind,'call');
  assert.equal('note' in (await head(campaign)).body.notes[0],false);

  const csv='Organisation,Contact Name,E-mail ID,Phone Number,Notes\nPaper Boat,Asha,another@paperboat.example,https://linkedin.com/in/asha,"Reference, verified with team"\nHector Beverages,,partner@hector.example,,Warm intro';
  const preview=await arjun(campaign+'/imports/preview',{filename:'leads.csv',base64:encode(csv)});
  assert.equal(preview.status,200);
  assert.equal(preview.body.rows[0].existing,'Paper Boat');
  assert.equal(preview.body.rows[0].phone,'');
  assert.match(preview.body.rows[0].note,/Reference, verified/);
  assert.equal((await arjun(campaign+'/imports/commit',{rows:preview.body.rows})).body.companies,1);
  const mergedId=(await admin(campaign)).body.companies.find(c=>c.name==='Hector Beverages').id;
  assert.equal((await admin(company('paper-boat','merge'),{duplicate:mergedId})).status,200);
  assert.equal((await arjun(campaign+'/imports/commit',{rows:[{company:'Hector Beverages',email:'new@hector.example'}]})).body.companies,0);
  assert.equal((await arjun(company('paper-boat'))).body.refs.find(ref=>ref.email==='new@hector.example').email,'new@hector.example');

  assert.equal((await arjun(campaign+'/materials',{title:'Tone example',content:'A previous short pitch'})).status,200);
  assert.equal((await head(campaign)).body.materials.length,0);
  assert.equal((await ananya(campaign)).body.materials[0].title,'Tone example');
  assert.equal((await admin(campaign+'/sending',{paused:true})).status,200);
  assert.equal((await ananya(company('hero-cycles','claim'),{})).status,200);
  assert.equal((await ananya(company('hero-cycles','send'),sendBody('team@herocycles.example'))).status,409);

  const created=await admin('/api/events',{name:'Second event',brief:'Use the approved event brief.'});
  assert.equal(created.status,201);
  const alternate='/api/event/'+created.body.id;
  assert.equal((await arjun(alternate)).status,404);
  assert.equal((await head('/api/join',{code:created.body.codes.observer})).body.role,'observer');
  const rotation=await admin(alternate+'/invites',{role:'oc'});
  assert.equal((await arjun('/api/join',{code:created.body.codes.oc})).status,404);
  assert.equal((await arjun('/api/join',{code:rotation.body.code})).body.role,'oc');
  assert.equal((await admin(alternate+'/members',{user:'demo-oc-b',role:'observer'})).status,200);
  assert.equal((await arjun(alternate)).body.role,'observer');
  assert.equal((await arjun(alternate+'/imports/commit',{rows:[{company:'Blocked'}]})).status,403);
});

test('complete import, workload balancing, and account-bound admin codes', async () => {
  const a=browser(), b=browser(), head=browser(), admin=browser();
  for (const [request,account] of [[a,'demo-oc-a'],[b,'demo-oc-b'],[head,'demo-observer'],[admin,'demo-admin']]) {
    assert.equal((await request('/api/demo-login',{account})).status,200);
  }
  assert.equal((await a('/api/join',{code:'XENORA-ADMIN'})).status,403);
  assert.equal((await admin('/api/join',{code:'XENORA-ADMIN'})).body.role,'admin');
  const event=(await admin('/api/events',{name:'Import and assignment testing'})).body;
  const route='/api/event/'+event.id;
  await a('/api/join',{code:event.codes.oc});
  const csv=['Name,Company,Email,Status',...Array.from({length:62},(_,i) =>
    'Person '+(i+1)+',Brand '+((i%61)+1)+',person'+(i+1)+'@brand.example,Previous event')]
    .join('\n');
  const preview=await a(route+'/imports/preview',{filename:'complete.csv',base64:encode(csv)});
  assert.equal(preview.body.rows.length,62);
  assert.equal(preview.body.rows[61].name,'Person 62');
  assert.equal(preview.body.rows[61].company,'Brand 1');
  assert.equal(preview.body.rows[61].email,'person62@brand.example');
  assert.equal(preview.body.rows[61].sourceStatus,'Previous event');
  const committed=(await a(route+'/imports/commit',{rows:preview.body.rows})).body;
  assert.equal(committed.companies,61);
  assert.equal(committed.added,62);
  assert.equal(committed.assignment.workers,1);
  const before=(await a(route)).body;
  assert.equal(before.companies.filter(company=>company.owner==='demo-oc-a').length,61);
  const pinned=before.companies[0];
  await a(route+'/company/'+pinned.id+'/claim',{});
  await b('/api/join',{code:event.codes.oc});
  const after=(await b(route)).body;
  assert.equal(after.companies.find(company=>company.id===pinned.id).owner,'demo-oc-a');
  assert.equal(after.companies.filter(company=>company.owner==='demo-oc-a').length,31);
  assert.equal(after.companies.filter(company=>company.owner==='demo-oc-b').length,30);
  assert.equal((await b(route+'/contacts')).body.rows.length,62);
  assert.ok(after.event.contact_revision>0);
  assert.equal((await b(route+'/assignments/balance',{})).status,403);
  assert.equal((await b(route+'/sending',{paused:true})).status,403);
  const invitation=await admin(route+'/invites',{role:'admin',email:'head@xenora.example'});
  assert.equal(invitation.status,200);
  assert.equal((await b('/api/join',{code:invitation.body.code})).status,403);
  assert.equal((await head('/api/join',{code:invitation.body.code})).body.role,'admin');
  assert.equal((await head('/api/join',{code:invitation.body.code})).status,404);
  await admin(route+'/members',{user:'demo-observer',role:'observer'});
  assert.equal((await head(route+'/contacts')).status,403);
  assert.equal((await head(route+'/invites',{role:'admin',email:'head@xenora.example'})).status,403);
});

test('one Excel sheet retains row and workbook source', async () => {
  const script=[
    'import sys, zipfile, io',
    'b=io.BytesIO()',
    'ns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"',
    'r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
    'p="http://schemas.openxmlformats.org/package/2006/relationships"',
    'with zipfile.ZipFile(b,"w") as z:',
    ' z.writestr("xl/workbook.xml",f\'<workbook xmlns="{ns}" xmlns:r="{r}"><sheets><sheet name="Leads" r:id="r1"/></sheets></workbook>\')',
    ' z.writestr("xl/_rels/workbook.xml.rels",f\'<Relationships xmlns="{p}"><Relationship Id="r1" Target="worksheets/s1.xml"/></Relationships>\')',
    ' z.writestr("xl/worksheets/s1.xml",f\'<worksheet xmlns="{ns}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Company</t></is></c><c r="B1" t="inlineStr"><is><t>Email</t></is></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Demo Brand</t></is></c><c r="B3" t="inlineStr"><is><t>hello@brand.example</t></is></c></row></sheetData></worksheet>\')',
    'sys.stdout.buffer.write(b.getvalue())',
  ].join('\n');
  const fixture=spawnSync(process.env.PYTHON || 'python3',['-c',script]);
  assert.equal(fixture.status,0);
  const account=browser();
  await account('/api/demo-login',{account:'demo-oc-a'});
  await account('/api/join',{code:'XENORA-OC'});
  const result=await account(campaign+'/imports/preview',{filename:'ample.xlsx',base64:fixture.stdout.toString('base64')});
  assert.equal(result.status,200);
  assert.deepEqual(result.body.rows.map(({company,email,source})=>({company,email,source})),[
    {company:'Demo Brand',email:'hello@brand.example',source:'ample.xlsx · Leads · row 3'},
  ]);
});

test('mixed spreadsheet sections keep row numbers, contacts, and companies separate', async () => {
  const member=browser();
  await member('/api/demo-login',{account:'demo-oc-a'});
  await member('/api/join',{code:'XENORA-OC'});
  const csv=[
    'Name,Organisation,Position,,Phone Number,E-mail ID,Status',
    ',The World Bank',
    'SUZUKI',
    'S.No,Name,Position,Phone Number,Work E-Mail Id,Personal E-mail ID',
    '11.0,Sample Contact,Assistant Manager,,sample@work.example,sample@home.example',
    '12.0,Another Contact,Marketing',
    'S NO,COMPANY,POC,POSITION,EMAIL ID,EMAIL ID ALT,CONTACT',
    '34.0,Sample Company,Third Contact,Senior Manager,third@work.example,,1234567890',
    '35.0,Sample Company,Fourth Contact,HR,,fourth@alt.example',
    'Name,Organisation,Position,,Phone Number,E-mail ID,Status',
    '9.0,Misplaced Person,Analyst,,,oops@test.example',
  ].join('\n');
  const preview=await member(campaign+'/imports/preview',{filename:'mixed.csv',base64:encode(csv)});
  assert.equal(preview.status,200);
  assert.deepEqual(preview.body.rows.map(({company,name,email,phone})=>[company,name,email,phone]),[
    ['The World Bank','','',''],
    ['SUZUKI','Sample Contact','sample@work.example',''],
    ['SUZUKI','Sample Contact','sample@home.example',''],
    ['SUZUKI','Another Contact','',''],
    ['Sample Company','Third Contact','third@work.example','1234567890'],
    ['Sample Company','Fourth Contact','fourth@alt.example',''],
  ]);
  assert.match(preview.body.issues[0],/1 rows/);
});

test('test batch requires approval, sends in queue order, and never marks campaign rows sent', async () => {
  const ananya=browser(), admin=browser(), observer=browser();
  for (const [request,account] of [[ananya,'demo-oc-a'],[admin,'demo-admin'],[observer,'demo-observer']]) {
    assert.equal((await request('/api/demo-login',{account})).status,200);
  }
  const event=(await admin('/api/events',{name:'Batch test',brief:'Approved sponsor invitation for student delegates.'})).body;
  const route='/api/event/'+event.id;
  await ananya('/api/join',{code:event.codes.oc});
  await observer('/api/join',{code:event.codes.observer});
  const companies=Array.from({length:16},(_,index)=>({company:'Brand '+String(16-index).padStart(2,'0')}));
  await ananya(route+'/imports/commit',{rows:companies});
  assert.equal((await observer(route+'/batch-tests')).status,403);
  assert.equal((await admin(route+'/batch-tests')).body.eligible,0);
  assert.equal((await ananya(route+'/batch-tests')).body.eligible,16);
  const created=await ananya(route+'/batch-tests',{count:10,destination:'ananya@xenora.example'});
  assert.equal(created.status,200);
  const id=created.body.batch.id;
  const approval=route+'/batch-tests/'+id+'/approve';
  assert.equal((await admin(approval,{approved:true})).status,404);
  assert.equal((await ananya(approval,{approved:false})).status,400);
  assert.equal((await ananya(route+'/batch-tests')).body.batch.state,'review');
  const before=(await ananya('/api/demo-inbox')).body.mail.length;
  assert.deepEqual(created.body.batch.items.map(item=>item.company_name),companies.slice(0,10).map(row=>row.company));
  assert.equal((await ananya('/api/demo-inbox')).body.mail.length,before);
  const confirmed=await ananya(approval,{approved:true});
  assert.equal(confirmed.body.batch.state,'running');
  assert.equal((await ananya(approval,{approved:true})).status,409);
  let completed;
  for(let i=0;i<30;i++) {
    completed=(await ananya(route+'/batch-tests')).body.batch;
    if(completed.state==='sent') break;
    await new Promise(resolve=>setTimeout(resolve,60));
  }
  assert.equal(completed.state,'sent');
  assert.ok(completed.items.every(item=>item.state==='sent'));
  const inbox=(await ananya('/api/demo-inbox')).body.mail.filter(mail=>/^\[TEST \d+\/10\]/.test(mail.subject));
  assert.equal(inbox.length,10);
  assert.match(inbox[0].subject,/^\[TEST 10\/10\]/);
  assert.match(inbox[9].subject,/^\[TEST 1\/10\]/);
  assert.ok(inbox.every(mail=>mail.recipient==='ananya@xenora.example'));
  assert.equal((await ananya(route)).body.activity.length,0);
  const next=await ananya(route+'/batch-tests',{count:5,destination:'ananya@xenora.example'});
  assert.deepEqual(next.body.batch.items.map(item=>item.company_name),companies.slice(10,15).map(row=>row.company));
  const leadList=(await admin(route)).body;
  assert.deepEqual(leadList.testLeads.filter(item=>item.state==='sent').map(item=>item.company_name),
    companies.slice(0,10).map(row=>row.company));
  assert.ok(leadList.companies.every(company=>company.state===null));
  assert.deepEqual((await observer(route)).body.testLeads,[]);
});

test('an admin can prepare a test batch from unassigned leads in a new event', async () => {
  const admin = browser();
  await admin('/api/demo-login',{account:'demo-admin'});
  const { id } = (await admin('/api/events',{name:'Admin-only batch',brief:'Approved event workshop partnership.'})).body;
  const route = '/api/event/' + id;
  const companies = ['Epsilon','Delta','Gamma','Beta','Alpha'].map(company => ({company}));
  const importResult = await admin(route + '/imports/commit',{rows:companies});
  assert.equal(importResult.body.assignment.workers,0);
  assert.equal((await admin(route + '/batch-tests')).body.eligible,5);
  const { status, body } = await admin(route + '/batch-tests',{count:5,destination:'admin@xenora.example'});
  assert.equal(status,200);
  assert.deepEqual(body.batch.items.map(item=>item.company_name),companies.map(row=>row.company));
  const view = (await admin(route)).body;
  assert.ok(view.companies.every(company=>company.owner===null));
  assert.deepEqual(view.activity,[]);
});

test('Gmail MIME includes encoded text and optional PDF', () => {
  const mime=mimeMessage({...sendBody('target@example.com'),subject:'Xenora × Paper Boat',sender:'sender@example.com',
    attachment:{name:'Campaign.pdf',bytes:Buffer.from('%PDF-1.4')}});
  assert.match(mime,/From: sender@example\.com\r\nTo: target@example\.com/);
  assert.match(mime,/Subject: =\?UTF-8\?B\?/);
  assert.match(mime,/multipart\/mixed/);
  assert.match(mime,/attachment; filename="Campaign\.pdf"/);
  assert.ok(mime.includes(Buffer.from('%PDF-1.4').toString('base64')));
});
