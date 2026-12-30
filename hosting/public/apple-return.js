// Sign in with Apple only returns to a web address. This passes the answer on
// to whichever Intention asked (options-account.js, accountAppleCredential).
//
// Only these places, ever: the answer carries a sign-in token, and passing it
// to an address taken from the link would hand an account to whoever wrote it.
const INTENTION_RETURNS = [
  'intention://auth',
  'https://dbeapcoomlbnpljdnblmegniiacfoeop.chromiumapp.org/',
  'https://6c8ce033776d1195f438c70868f54418d0e57d81.extensions.allizom.org/'
];

function intentionReturn(hash) {
  const fragment = String(hash || '').replace(/^#/, '');
  try {
    const state = new URLSearchParams(fragment).get('state') || '';
    const { to } = JSON.parse(atob(state.replace(/-/g, '+').replace(/_/g, '/')));
    return INTENTION_RETURNS.includes(to) ? `${to}#${fragment}` : '';
  } catch (e) {
    return '';
  }
}

if (typeof location !== 'undefined') {
  const target = intentionReturn(location.hash);
  if (target) location.replace(target);
  else document.getElementById('message').textContent = 'Go back to Intention and try again.';
}
