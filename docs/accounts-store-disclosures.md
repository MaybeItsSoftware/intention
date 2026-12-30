# Accounts: what changes in the store forms

Update these before the first release that offers sign-in. Nothing here changes
for someone who never signs in.

## Google Play, Data safety

| Question | Answer |
|---|---|
| Does the app let users create an account? | Yes: OAuth (Google, Apple) and email link. |
| Delete account URL | `https://maybeitssoftware.co.uk/intention/delete-data` |
| Can users delete their data without deleting the account? | Yes ("Delete my coaching data"). |
| Personal info → Email address | Collected, not shared, optional. App functionality, account management. |
| Personal info → User IDs | Collected, not shared, optional. App functionality, account management. |
| App activity → Installed apps | **Now collected**, not shared, optional: the package names and names of the apps you chose to block are synced. App functionality. |
| Web browsing → Web browsing history | Already declared for the coach. The blocked-site list is now synced too. App functionality. |
| App activity → Other user-generated content | Collected, optional: the gate line you write yourself. |
| Encrypted in transit | Yes. |
| Ephemeral processing | No for everything above. |

Firebase is a service provider, so none of this counts as "shared".

## App Store, App Privacy

| Data type | Answer |
|---|---|
| Contact Info → Email Address | Collected, linked to the user, not used for tracking. App Functionality. |
| Identifiers → User ID | Collected, linked, no tracking. App Functionality. |
| Browsing History | The synced blocked-site list: linked (it was "not linked" without accounts). App Functionality. |
| Other Data | Blocking rules and settings: linked. App Functionality. |
| Tracking | No. |

Also:

- Sign in with Apple is offered wherever Google sign-in is (guideline 4.8).
- Account deletion is in the app (guideline 5.1.1(v)) and revokes the Apple
  grant through Firebase's `accounts:revokeToken`, which needs the key set up in
  the Firebase Apple provider.
- The review notes should say an account is optional and give reviewers the
  email-link or Apple route.

## Browser stores

- Chrome: new `identity` permission. Justification: "Opens the Google or Apple
  sign-in window when the user chooses to sign in." Tick "Personally
  identifiable information" (email) and "Authentication information" in the
  data-use form. No remote code: Firebase is used through REST calls.
- Firefox: same justification; declare the email address and the synced list in
  the data collection answers.

## Accessibility disclosure

Unchanged. Nothing read through the Accessibility service is synced; the synced
copy holds only what was typed or picked in Settings. Keep it that way: a change
that syncs anything read from the screen needs a new disclosure.
