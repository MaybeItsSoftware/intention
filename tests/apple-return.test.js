import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import vm from 'node:vm';

const context = vm.createContext({ URLSearchParams, atob });
vm.runInContext(fs.readFileSync(new URL('../hosting/public/apple-return.js', import.meta.url), 'utf8'), context);

const hash = (to) => '#' + new URLSearchParams({
  state: Buffer.from(JSON.stringify({ to, n: 'x' })).toString('base64url'),
  id_token: 'secret'
});

describe('the Sign in with Apple return page', () => {
  it('passes the answer back to Intention', () => {
    for (const to of ['intention://auth', 'https://dbeapcoomlbnpljdnblmegniiacfoeop.chromiumapp.org/']) {
      expect(context.intentionReturn(hash(to))).toContain(`${to}#state=`);
    }
  });

  it('sends the token nowhere else', () => {
    for (const to of ['https://evil.example/', 'https://aaaa.chromiumapp.org/', 'intention://auth.evil', 'javascript:alert(1)']) {
      expect(context.intentionReturn(hash(to))).toBe('');
    }
    expect(context.intentionReturn('#id_token=secret')).toBe('');
  });
});
