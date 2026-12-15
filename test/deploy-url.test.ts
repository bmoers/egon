// deploy_url (FR 0015 R1.3, R1.4): the origins a test system may have.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deployUrlAllowed, deployUrlProblem } from '../core/deploy-url.ts';

// FR 0015 R1.4
test('deploy_url: the origins that are fine, and what they match', () => {
  for (const ok of ['https://test.example.com', 'https://*.test.example.com', 'https://pr-*.example.com', 'https://pr-*--egon-sandbox.netlify.app', 'https://test.example.com:8443']) {
    assert.equal(deployUrlProblem(ok), undefined, ok);
  }
  const patterns = ['https://*.test.example.com', 'https://pr-*.example.com'];
  assert.equal(deployUrlAllowed('https://pr-7.example.com', patterns), true);
  assert.equal(deployUrlAllowed('https://pr-7.example.com/some/path?q=1', patterns), true, 'the origin counts, not the path');
  assert.equal(deployUrlAllowed('https://a.test.example.com', patterns), true);
  assert.equal(deployUrlAllowed('https://www.example.com', patterns), false);
  assert.equal(deployUrlAllowed('https://a.b.test.example.com', patterns), false, '* is one label, never a dot');
  assert.equal(deployUrlAllowed('http://pr-7.example.com', patterns), false, 'https only');
  assert.equal(deployUrlAllowed('https://pr-7.example.com.evil.test', patterns), false);
  assert.equal(deployUrlAllowed('https://user@pr-7.example.com', patterns), false, 'no user');
  assert.equal(deployUrlAllowed('not a url', patterns), false);
  assert.equal(deployUrlAllowed('https://PR-7.EXAMPLE.COM', patterns), true, 'host names compare in lower case');
});

test('deploy_url: what is no origin', () => {
  assert.match(deployUrlProblem('https://*.vercel.app') ?? '', /needs 3 fixed labels/);
  assert.match(deployUrlProblem('https://a.*.example.com') ?? '', /needs 3 fixed labels/);
  assert.match(deployUrlProblem('https://*.*.example.com') ?? '', /\* in one label only/);
  assert.match(deployUrlProblem('https://Test.example.com') ?? '', /lower case/);
  assert.match(deployUrlProblem('https://te_st.example.com') ?? '', /not a host label/);
  assert.match(deployUrlProblem('https://user@test.example.com') ?? '', /must be an origin/);
  // A URL's origin leaves :443 out: an entry with it would match nothing (review).
  assert.match(deployUrlProblem('https://test.example.com:443') ?? '', /leave out the default port/);
  // A label without a letter or digit of its own is * alone (security review): ** matched www.
  assert.match(deployUrlProblem('https://**.example.com') ?? '', /needs 3 fixed labels after a label of \* alone/);
  assert.match(deployUrlProblem('https://*-.example.com') ?? '', /needs 3 fixed labels after a label of \* alone/);
});
