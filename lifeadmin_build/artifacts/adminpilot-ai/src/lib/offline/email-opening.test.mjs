import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emailDraftUrl, openEmailDraft } from './plan-email.mjs';

test('email links preserve literal subject and paragraphs without a recipient or changing the saved draft', async () => {
  const draft = { subject: 'Renewal quote for TV & broadband £34', body: 'Hello,\n\nPlease quote £34 & confirm terms.\rThanks.\r\nEnd.' };
  const before = structuredClone(draft), calls = [];
  await openEmailDraft(draft, async url => { calls.push(url); });
  assert.equal(calls.length, 1);
  const url = new URL(calls[0]);
  assert.equal(url.protocol, 'mailto:');
  assert.equal(url.pathname, '');
  assert.equal(url.searchParams.get('subject'), draft.subject);
  assert.equal(url.searchParams.get('body'), 'Hello,\r\n\r\nPlease quote £34 & confirm terms.\r\nThanks.\r\nEnd.');
  assert.deepEqual([...url.searchParams.keys()], ['subject', 'body']);
  assert.deepEqual(draft, before);
});

test('native 4096-byte limit applies after encoding and oversized drafts never reach the opener', async () => {
  const overhead = emailDraftUrl({ subject: 'R', body: 'x' }).length - 1;
  const exact = { subject: 'R', body: 'x'.repeat(4096 - overhead) };
  assert.equal(new TextEncoder().encode(emailDraftUrl(exact)).length, 4096);
  const tooLong = { ...exact, body: exact.body + 'x' }, calls = [];
  await assert.rejects(openEmailDraft(tooLong, async url => { calls.push(url); }), /too long.*Copy the full message/);
  assert.deepEqual(calls, []);
  assert.equal(tooLong.body.length, exact.body.length + 1);
  assert.throws(() => emailDraftUrl({ subject: 'R', body: '£'.repeat(700) }), /too long/);
});

test('failed native opening reports recovery after one attempt and preserves the editable message', async () => {
  const draft = { subject: 'Ask for a quote', body: 'Please reply with the total contract price.' }, before = structuredClone(draft);
  let calls = 0;
  await assert.rejects(openEmailDraft(draft, async () => { calls++; throw new Error('private native diagnostic'); }), /Email did not open.*Copy the full message/);
  assert.equal(calls, 1);
  assert.deepEqual(draft, before);
});

test('missing text and multiline subjects are rejected before opening another application', async () => {
  for (const draft of [{ subject: '', body: 'Body' }, { subject: 'Subject', body: ' ' }, { subject: 'Subject\r\nBcc: hidden', body: 'Body' }]) {
    let calls = 0;
    await assert.rejects(openEmailDraft(draft, async () => { calls++; }), /Add an email subject|one line/);
    assert.equal(calls, 0);
  }
});
