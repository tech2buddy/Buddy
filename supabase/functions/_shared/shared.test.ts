// Run: node --experimental-strip-types --test supabase/functions/_shared/shared.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountFingerprint, decryptAccount, encryptAccount, hmacSha256Base64, hmacSha256Hex, toBase64, type StoredAccount } from './crypto.ts';
import { isValidSaId, parseDebitOrderInput } from './validation.ts';
import { verifySvixSignature } from './providers/stitch.ts';
import { testProvider } from './providers/test.ts';
import { WebhookRejectedError } from './providers/types.ts';

const key = () => toBase64(crypto.getRandomValues(new Uint8Array(32)));
const account: StoredAccount = { bank: 'capitec', branchCode: '470010', accountNumber: '1234567890', accountType: 'savings' };

test('account numbers are encrypted and decrypt back exactly', async () => {
  const k = key();
  const stored = await encryptAccount(account, k);
  assert.ok(stored.startsWith('v1.'));
  assert.ok(!stored.includes('1234567890'), 'ciphertext must not contain the account number');
  assert.deepEqual(await decryptAccount(stored, k), account);
});

test('decryption fails with the wrong key or tampered data', async () => {
  const stored = await encryptAccount(account, key());
  await assert.rejects(decryptAccount(stored, key()));
  const [v, iv, data] = stored.split('.');
  const flipped = data.slice(0, -2) + (data.at(-2) === 'A' ? 'B' : 'A') + data.at(-1);
  await assert.rejects(decryptAccount(`${v}.${iv}.${flipped}`, key()));
});

test('fingerprint identifies the same account and only that account', async () => {
  const k = key();
  const a = await accountFingerprint(account, k);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(a, await accountFingerprint({ ...account, accountNumber: '1234 5678 90' }, k), 'formatting must not matter');
  assert.notEqual(a, await accountFingerprint({ ...account, accountNumber: '1234567891' }, k), 'a friend\'s account must differ');
  assert.notEqual(a, await accountFingerprint(account, key()), 'depends on the secret key');
});

test('SA ID numbers: valid checksum and date required', () => {
  assert.equal(isValidSaId('8001015009087'), true);
  assert.equal(isValidSaId('8001015009088'), false, 'bad checksum');
  assert.equal(isValidSaId('8013015009087'), false, 'month 13');
  assert.equal(isValidSaId('80010150090'), false, 'too short');
});

test('debit order input is validated and minors are refused', () => {
  const base = { offer_id: '0b5b3c6e-6a0b-4c4f-9a3e-1d2c3b4a5f60', bank: 'capitec', account_number: '1234 567 890', account_type: 'savings', id_number: '8001015009087' };
  const ok = parseDebitOrderInput(base);
  assert.equal(ok.ok, true);
  assert.equal(ok.ok && ok.value.accountNumber, '1234567890');
  assert.equal(parseDebitOrderInput({ ...base, bank: 'fake_bank' }).ok, false);
  assert.equal(parseDebitOrderInput({ ...base, account_number: '12ab' }).ok, false);
  const yy = String((new Date().getUTCFullYear() - 10) % 100).padStart(2, '0');
  let minor = '';
  for (let check = 0; check < 10 && !isValidSaId(minor); check++) minor = `${yy}0101500908${check}`;
  assert.equal(isValidSaId(minor), true);
  const result = parseDebitOrderInput({ ...base, id_number: minor });
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.error : '', /18/);
});

test('Stitch (Svix) webhook: valid signature accepted, forged or stale rejected', async () => {
  const secretBytes = crypto.getRandomValues(new Uint8Array(24));
  const secret = `whsec_${toBase64(secretBytes)}`;
  const body = '{"type":"payment-consent-request","data":{"id":"c1","status":"GRANTED"}}';
  const now = Math.floor(Date.now() / 1000);
  const sig = await hmacSha256Base64(secretBytes, `msg_1.${now}.${body}`);
  const headers = (s: string, t = now) => new Headers({ 'svix-id': 'msg_1', 'svix-timestamp': String(t), 'svix-signature': `v1,${s}` });
  assert.equal(await verifySvixSignature(headers(sig), body, secret, now), 'msg_1');
  await assert.rejects(verifySvixSignature(headers(sig), body.replace('GRANTED', 'REVOKED'), secret, now), WebhookRejectedError, 'edited body');
  await assert.rejects(verifySvixSignature(headers('forged'), body, secret, now), WebhookRejectedError, 'forged signature');
  await assert.rejects(verifySvixSignature(headers(sig, now - 3600), body, secret, now), WebhookRejectedError, 'replayed old message');
});

test('test provider: refused unless explicitly enabled; signed events only', async () => {
  delete process.env.BUDDY_ALLOW_TEST_PROVIDER;
  await assert.rejects(testProvider.createMandate({} as never), /disabled/);
  process.env.BUDDY_ALLOW_TEST_PROVIDER = 'true';
  process.env.BUDDY_TEST_WEBHOOK_SECRET = 'local-test-secret';
  const body = JSON.stringify({ id: 'evt-1', type: 'mandate.approved', mandate_ref: 'TEST-1' });
  const good = new Request('https://x/provider-webhook?provider=test', { method: 'POST', headers: { 'x-buddy-test-signature': await hmacSha256Hex('local-test-secret', body) } });
  const verified = await testProvider.verifyWebhook(good, body);
  assert.equal(verified.events[0].mandateStatus, 'approved');
  const bad = new Request('https://x/provider-webhook?provider=test', { method: 'POST', headers: { 'x-buddy-test-signature': 'deadbeef' } });
  await assert.rejects(testProvider.verifyWebhook(bad, body), WebhookRejectedError);
  const holder = await testProvider.verifyAccountHolder({ account: { ...account, accountNumber: '9999990000' }, idNumber: '8001015009087', holderName: 'A B' });
  assert.equal(holder.id_match, false, 'friend\'s-account case fails the holder check');
  delete process.env.BUDDY_ALLOW_TEST_PROVIDER;
});
