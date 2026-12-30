// Checks firestore.rules against the local emulator. No dependencies: the
// emulator accepts unsigned tokens. Needs Java 21 and firebase-tools:
//
//   npm run test:rules
import assert from 'node:assert/strict';

const host = process.env.FIRESTORE_EMULATOR_HOST;
assert(host, 'Run through npm run test:rules: this only ever talks to the emulator.');
const project = process.env.GCLOUD_PROJECT || 'demo-intention';
const root = `http://${host}/v1/projects/${project}/databases/(default)/documents`;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (uid) => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
  iss: `https://securetoken.google.com/${project}`, aud: project, sub: uid, user_id: uid,
  iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
  firebase: { sign_in_provider: 'google.com', identities: {} }
})}.`;

async function call(method, path, uid, fields) {
  const headers = { 'Content-Type': 'application/json' };
  if (uid) headers.Authorization = `Bearer ${token(uid)}`;
  const response = await fetch(`${root}/${path}`, {
    method, headers, body: fields ? JSON.stringify({ fields }) : undefined
  });
  return response.status;
}

const good = { v: { integerValue: '1' }, data: { stringValue: '{}' } };
const mine = 'users/alice/sync/config';
const cases = [
  ['owner creates', 'PATCH', mine, 'alice', good, 200],
  ['owner reads', 'GET', mine, 'alice', null, 200],
  ['owner updates', 'PATCH', mine, 'alice', good, 200],
  ['stranger reads', 'GET', mine, 'bob', null, 403],
  ['stranger writes', 'PATCH', mine, 'bob', good, 403],
  ['stranger deletes', 'DELETE', mine, 'bob', null, 403],
  ['signed out reads', 'GET', mine, null, null, 403],
  ['signed out writes', 'PATCH', mine, null, good, 403],
  ['extra field', 'PATCH', mine, 'alice', { ...good, x: { stringValue: 'x' } }, 403],
  ['missing field', 'PATCH', mine, 'alice', { v: { integerValue: '1' } }, 403],
  ['wrong version', 'PATCH', mine, 'alice', { ...good, v: { integerValue: '2' } }, 403],
  ['wrong type', 'PATCH', mine, 'alice', { ...good, data: { integerValue: '1' } }, 403],
  ['at the size limit', 'PATCH', mine, 'alice', { ...good, data: { stringValue: 'a'.repeat(200000) } }, 200],
  ['over the size limit', 'PATCH', mine, 'alice', { ...good, data: { stringValue: 'a'.repeat(200001) } }, 403],
  ['another document', 'PATCH', 'users/alice/sync/other', 'alice', good, 403],
  ['another collection', 'PATCH', 'users/alice', 'alice', good, 403],
  ['listing', 'GET', 'users/alice/sync', 'alice', null, 403],
  ['owner deletes', 'DELETE', mine, 'alice', null, 200]
];

let failed = 0;
for (const [name, method, path, uid, fields, want] of cases) {
  const got = await call(method, path, uid, fields);
  if (got !== want) failed++;
  console.log(`${got === want ? 'ok  ' : 'FAIL'} ${name} (${got})`);
}
assert.equal(failed, 0, `${failed} rule checks failed`);
