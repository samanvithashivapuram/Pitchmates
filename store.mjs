import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const token = () => randomBytes(24).toString('base64url');
export const hash = value => createHash('sha256').update(value).digest('hex');
export const now = () => new Date().toISOString();
export const emailKey = value => String(value ?? '').trim().toLowerCase();
export const validEmail = value => /^[a-z0-9][a-z0-9._%+'-]*@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i.test(value) && !value.includes('..');
export const companyKey = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
  db.exec([
    'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);',
    'CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, name TEXT NOT NULL, brief TEXT NOT NULL DEFAULT \'\', paused INTEGER NOT NULL DEFAULT 0, brochure BLOB, brochure_name TEXT);',
    'CREATE TABLE IF NOT EXISTS members (event_id TEXT REFERENCES events(id), user_id TEXT REFERENCES users(id), role TEXT NOT NULL CHECK(role IN (\'admin\',\'oc\',\'observer\')), PRIMARY KEY(event_id,user_id));',
    'CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id), role TEXT NOT NULL CHECK(role IN (\'oc\',\'observer\')), created TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS admin_invites (code TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id), email TEXT NOT NULL, created TEXT NOT NULL, UNIQUE(event_id,email));',
    'CREATE TABLE IF NOT EXISTS companies (id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id), name TEXT NOT NULL, key TEXT NOT NULL, owner TEXT REFERENCES users(id), UNIQUE(event_id,key));',
    'CREATE TABLE IF NOT EXISTS aliases (event_id TEXT NOT NULL REFERENCES events(id), key TEXT NOT NULL, company_id TEXT NOT NULL REFERENCES companies(id), PRIMARY KEY(event_id,key));',
    'CREATE TABLE IF NOT EXISTS materials (id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id), author TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, content TEXT NOT NULL, created TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS refs (id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id), name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, phone TEXT NOT NULL, note TEXT NOT NULL, source TEXT NOT NULL, UNIQUE(company_id,name,email,role,phone,note,source));',
    'CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id), author TEXT NOT NULL REFERENCES users(id), kind TEXT NOT NULL, note TEXT NOT NULL, created TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS sends (id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id), company_id TEXT NOT NULL REFERENCES companies(id), author TEXT NOT NULL REFERENCES users(id), from_email TEXT NOT NULL, recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, attached TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL, created TEXT NOT NULL, provider_id TEXT, UNIQUE(event_id,company_id));',
    'CREATE UNIQUE INDEX IF NOT EXISTS one_active_send_per_recipient ON sends(event_id,recipient) WHERE state != \'failed\';',
    "CREATE TABLE IF NOT EXISTS test_batches (id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id), owner TEXT NOT NULL REFERENCES users(id), destination TEXT NOT NULL, state TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', created TEXT NOT NULL);",
    "CREATE TABLE IF NOT EXISTS test_batch_items (batch_id TEXT NOT NULL REFERENCES test_batches(id) ON DELETE CASCADE, position INTEGER NOT NULL, company_id TEXT NOT NULL, company_name TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', evidence TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'pending', provider_id TEXT, PRIMARY KEY(batch_id,position));",
    "CREATE UNIQUE INDEX IF NOT EXISTS one_open_test_batch ON test_batches(event_id,owner) WHERE state IN ('preparing','review','running','check');",
    'CREATE TABLE IF NOT EXISTS self_tests (id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id), company_id TEXT NOT NULL REFERENCES companies(id), author TEXT NOT NULL REFERENCES users(id), state TEXT NOT NULL, created TEXT NOT NULL, provider_id TEXT);',
    'CREATE INDEX IF NOT EXISTS self_tests_event ON self_tests(event_id);',
    'CREATE TABLE IF NOT EXISTS demo_mail (id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, attached TEXT NOT NULL, created TEXT NOT NULL);',
  ].join('\n'));
  if (!db.prepare('PRAGMA table_info(companies)').all().some(column => column.name === 'owner_source')) {
    db.exec("ALTER TABLE companies ADD COLUMN owner_source TEXT; UPDATE companies SET owner_source='manual' WHERE owner IS NOT NULL;");
  }
  if (!db.prepare('PRAGMA table_info(events)').all().some(column => column.name === 'contact_revision')) {
    db.exec("ALTER TABLE events ADD COLUMN contact_revision INTEGER NOT NULL DEFAULT 0;");
  }
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const tx = operation => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  return { db, get, all, run, tx };
}

export const demoAccounts = [
  { id: 'demo-admin', email: 'admin@xenora.example', name: 'Samanvitha', label: 'Admin' },
  { id: 'demo-oc-a', email: 'ananya@xenora.example', name: 'Ananya', label: 'OC member 1' },
  { id: 'demo-oc-b', email: 'arjun@xenora.example', name: 'Arjun', label: 'OC member 2' },
  { id: 'demo-observer', email: 'head@xenora.example', name: 'Committee Head', label: 'Observer' },
];

export function seedDemo({ run, tx }) {
  tx(() => {
    for (const person of demoAccounts) run('INSERT OR IGNORE INTO users VALUES (?,?,?)', person.id, person.email, person.name);
    run('INSERT OR IGNORE INTO events (id,name,brief) VALUES (?,?,?)', 'xenora-demo', 'Xenora MUN',
      'Demo campaign. Xenora MUN is a student Model United Nations conference.\nApproved example offers: refreshments for delegate breaks, a financial literacy session, and in-kind awards. Ask for a short exploratory call. This workspace uses a simulated mailbox.');
    run('INSERT OR IGNORE INTO members VALUES (?,?,?)', 'xenora-demo', 'demo-admin', 'admin');
    run('INSERT OR IGNORE INTO invites VALUES (?,?,?,?)', hash('XENORA-OC'), 'xenora-demo', 'oc', now());
    run('INSERT OR IGNORE INTO invites VALUES (?,?,?,?)', hash('XENORA-HEAD'), 'xenora-demo', 'observer', now());
    run('INSERT OR IGNORE INTO admin_invites VALUES (?,?,?,?)', hash('XENORA-ADMIN'), 'xenora-demo', 'admin@xenora.example', now());
    const sponsors = [
      ['paper-boat','Paper Boat','Mira Rao','partnerships@paperboat.example','Possible refreshments partner','Sample referral'],
      ['groww','Groww','Dev Shah','partnerships@groww.example','Possible financial literacy session','Sample spreadsheet'],
      ['hero-cycles','Hero Cycles','Priya Nair','team@herocycles.example','Possible delegate awards partner','Sample spreadsheet'],
      ['vvdn','VVDN Technologies','','','Confirm the partnerships contact before sending','Sample phone referral'],
    ];
    for (const [id, company, person, email, note, source] of sponsors) {
      run('INSERT OR IGNORE INTO companies (id,event_id,name,key) VALUES (?,?,?,?)', id, 'xenora-demo', company, companyKey(company));
      run('INSERT OR IGNORE INTO refs VALUES (?,?,?,?,?,?,?,?)', id + '-ref', id, person, email, '', '', note, source);
    }
  });
}
