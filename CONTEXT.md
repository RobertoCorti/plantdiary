# PlantDiary — Context for AI Coding Agents

## Current milestone: N4 — Plant Journal View (COMPLETE — narrative half shipped 2026-08-30)
## Last session: 2026-12-06

### Floating navigation experiment

- Branch: `codex/design-experiments`. The app uses one floating bar for Home,
  Add plant, and Settings. Tabs share a 240 ms dissolve in both directions
  and switch instantly with Reduce Motion. Detail screens use the native stack.
- Add plant uses the seedling icon and keeps the existing form visible with
  the navigation bar. Switching tabs preserves the draft. Saving or cancelling
  returns to the previous tab. Home refreshes after the tab transition.
- Roberto confirmed the navigation worked in the Android preview. Automated
  checks passed: 117 Node tests, TypeScript, Expo config, iOS and Android
  bundle exports, tab router return paths, and whitespace checks. Native
  iOS layout and Reduce Motion still need a device check.
- Pending: open a PR against `main`. GitHub automatic head-branch deletion is
  already disabled for the repository, so the experiment branch stays after merge.

### Issue #51 — recoverable photo check-ins

- Branch: `codex/51-recoverable-photo-checkin`. The app keeps the original photo,
  UUID, capture time, context, and available weather on the device. It reuses the
  private upload helper from the first-photo flow and saves the analysis locally
  before confirming the event. An interrupted attempt can resume from the profile.
- Migration `00018_record_photo_check_in.sql` uses the event UUID to confirm
  check-ins idempotently. Migration `00019_recoverable_plant_photo_uploads.sql`
  extends reservations and the existing cleanup queue to check-in paths. An
  offline discard is retried when connected. A photo referenced by a confirmed
  event remains available.
- The profile shows the analysis after confirmation and offers a timeline-only
  retry if the refresh fails. New check-in content fades in over 160 ms and
  respects the system Reduce Motion setting.
- Roberto manually applied `00018` and `00019` in hosted Supabase. All six SQL
  Editor checks for schema, permissions, triggers, and private Storage passed.
  Roberto reported passing all three Android checks: online save, offline
  resume after restart, and offline discard. He also reported that the follow-up
  SQL Editor check passed for the new event, saved analysis, and Storage file.
  The connector did not show the recent event, so the data check is recorded
  as Roberto's SQL Editor result.
- Automated verification passed: 117 Node tests, TypeScript, seven PostgreSQL
  16 fixture suites, and Expo bundle exports for iOS and Android. Roberto limited
  manual verification to Android for now. iOS device checks and manual checks
  of the transition with Reduce Motion remain pending. The branch has not been
  pushed or merged.

### Issue #50 — recoverable plant creation (merged 2026-12-06)

- PR #64 merged into `main` as `d3206a3` and closed Issue #50.
- Migration `00016_atomic_plant_creation.sql` creates the plant and its optional
  first photo event in one transaction. The app persists the original request
  and plant UUID locally before submitting, then reuses both when recovering
  after a restart. Name-only creation leaves unknown care fields empty.
- Migration `00017_discard_initial_plant_photos.sql` registers first-photo paths
  before upload and prevents late writes to discarded paths. The client
  retains offline discards and reuses the photo cleanup queue from `00015`.
  Existing plant and event references protect live photos. On iOS and Android,
  the initial photo itself can be recovered from a local copy. In a browser,
  retrying the upload requires the original form to remain open.
- Roberto confirmed `00015` was present and applied `00016` and `00017`
  manually in the hosted Supabase environment used for Android testing.
  The SQL Editor checks confirmed both migrations' expected objects.
- Verified on Android with hosted Supabase: one plant and one initial photo
  event with matching photo references, an offline save recovered after
  reopening the app, and offline photo discard removed the Storage object
  and drained its cleanup queue.
- Automated verification passed: TypeScript, 106 Node tests, six PostgreSQL 16
  fixture suites, and Expo bundle exports for iOS and Android. SQL concurrency
  checks covered identical creation requests and both upload/discard orders.
  Real-device interruption during the upload itself and the iOS device pass
  remain pending. Roberto deferred iOS device testing.
- The beta target is mobile. The web bundle currently fails because
  `react-native-web` is missing. Remaining P0 flows include photo check-in
  recovery (#51) and atomic frequency proposal acceptance (#49).

### Issue #52 — recoverable plant deletion (historical verification notes)
- PR #61 merged the implementation as `16bcc65` and migration `00015` is
  present in hosted Supabase. Roberto confirmed manual verification and asked
  to close the follow-up Issue #62 on 2026-12-06.
- Issue #9 was already closed when work on #52 began. PR #59 merged its
  authentication and account-deletion implementation.
- Branch: `issue/52-recoverable-plant-deletion`. Database migration and SQL tests
  are committed and pushed as `15ad451`; client recovery and tests are committed
  and pushed as `35b205f`; UI messages and their handoff are pushed as `87c2352`.
- New manual migration `00015_recoverable_plant_deletion.sql` adds the
  `plant_photo_cleanup` queue and authenticated `delete_plant(uuid)` RPC.
  The RPC checks ownership, locks the plant, preserves distinct canonical photo
  paths, and deletes the plant in one transaction. Existing foreign keys cascade
  events and journal entries. Missing/foreign plant IDs are indistinguishable
  no-ops, so retries do not duplicate or recreate acknowledged cleanup work.
- Queue rows survive plant deletion and are readable only by their owner.
  Clients cannot insert or delete queue rows directly. Unexpected or foreign photo
  paths reject deletion before references are lost. Migration 00006 already
  supplies event cascades; the client now uses the RPC instead of deleting events
  and the plant separately.
- Verification passed: `tests/plant-deletion.sql` on disposable PostgreSQL 16
  (rollback after forced failure, cascades, retries, ownership, queue permissions,
  invalid photo references, no-photo deletion, missing identity, anonymous denial),
  `npx tsc --noEmit`, and whitespace checks. The temporary container was removed.
- The client removes queued Storage objects, then uses the guarded
  `acknowledge_plant_photo_cleanup(uuid,text)` RPC to acknowledge exact queue rows.
  It checks the caller's queue row and independently verifies absence in
  `storage.objects` for the `plant-photos` bucket, bypassing caller Storage RLS.
  An HTTP success with zero/partial removals cannot discard still-present files.
  Already-absent files and repeated acknowledgements converge safely.
  Failed reads, removals, or acknowledgements leave
  work recoverable. `deletePlant` returns `photoCleanupPending` separately from
  RPC errors. The profile now returns to the previous screen after confirmed
  deletion and displays "Plant removed" with an explanation when photo cleanup
  remains pending. An unconfirmed RPC result keeps the profile open with
  "Removal not confirmed" and explains that retrying is safe. The original
  destructive confirmation remains in place.
- `App.tsx` resumes cleanup after login/restart and on foreground return, without
  blocking navigation. Cleanup checks the current account before each stage,
  scopes queries to the owner, and processes bounded batches. Reconnection while
  the app stays foregrounded does not itself trigger another pass.
- Client verification passed: TypeScript, all 73 Node tests (including 12 new
  deletion tests), and whitespace checks. Tests cover database/Storage errors,
  lost responses, acknowledgement failure, recovery with a fresh module, account
  changes, pagination, and foreign photo references. These use mocked services;
  hosted Storage and native lifecycle behavior remain to be verified.
- UI verification passed: TypeScript, all 73 Node tests, and whitespace checks.
  Native alert presentation and navigation have not yet been verified on-device.
- Pre-migration review reproduced four gaps: false completion on empty/partial
  Storage success; cleanup of a photo still referenced by another live plant;
  no timeout for a stalled Storage request; a failing first batch starving later
  cleanup batches. Additional local checks passed for six concurrent deletions,
  onboarding-link clearing, queue-insert rollback, account-deletion cascade, and
  five UI-handler outcomes. Native UI and hosted Storage were not exercised.
- The first gap is corrected and pushed as `09ee962`. Roberto authorized the documentation update and
  commit without additional review for this change. Migration 00015 is edited
  in place because it has not been applied remotely. Direct queue
  DELETE permission is removed in favor of the guarded acknowledgement RPC.
  Verification passed: TypeScript, all 78 Node tests, whitespace checks, and
  PostgreSQL 16 SQL tests covering existing/absent objects, hidden Storage rows,
  owner isolation, direct-delete denial, anonymous/missing-identity denial,
  invalid arguments, and repeated acknowledgements. Node regressions cover empty
  and partial Storage success, already-absent files, malformed acknowledgements,
  and lost acknowledgement responses. Storage metadata is a local SQL fixture.
- Shared-photo protection is committed and pushed as `9215192`. Roberto authorized this
  handoff update and commit without further review. Migration 00015 now adds a
  restrictive authenticated DELETE policy on Storage objects: `plant-photos`
  objects referenced by any plant or event cannot be removed, while the existing
  folder-owner policy still applies. References hidden by RLS are also checked.
- New plant/event photo references lock the Storage metadata row with KEY SHARE
  and reject missing or foreign-account files. Existing unchanged references and
  non-photo writes are unaffected. This coordinates new references with Storage
  deletion locks; it reads/locks metadata without deleting Storage rows directly.
- Verification passed: both `tests/plant-deletion.sql` and the new
  `tests/shared-plant-photos.sql` on PostgreSQL 16, TypeScript, all 78 Node tests,
  and whitespace checks. Tests cover profile/event references, deletion after
  the last reference disappears, queue retention, other buckets/accounts,
  missing/foreign references, name-only creation, and non-photo writes. Four
  additional temporary concurrent probes passed: plant/event references each
  winning or losing the race with a Storage-style object lock and DELETE.
  The local checks used fixture Storage metadata and policies. The temporary
  container was removed.
- Request timeouts and cleanup starvation were corrected in `863d4d6`.
- Deletion, session checks, queue reads, Storage removal, and acknowledgements
  each have a 10-second client wait limit. This does not cancel remote work;
  late results remain safe under the idempotent deletion/acknowledgement contract.
  The timeout is per request, not a total time limit for the full cleanup pass.
- Cleanup reads queue identities in ordered 100-row pages before acknowledging
  any rows, then processes 100-row batches. Failed Storage batches are retained
  while later batches proceed; failed/retained individual acknowledgements do
  not stop later rows. The former ten-batch limit is removed. A final live-queue
  check prevents reporting completion if new or concurrently skipped work exists.
  Concurrent queue changes can defer work to the next pass. Queue identities
  are held in memory for the pass; it is not a transactional database snapshot.
- Verification passed: TypeScript, all 89 Node tests, and whitespace checks.
  Eleven new regressions cover session/deletion/read/Storage/acknowledgement
  timeouts with a virtual clock, late responses, timer cleanup, first-batch and
  per-row failures, retained shared photos, 1,101 queued items, and new work
  arriving after the initial read. These tests use mocked services. No schema
  change was needed for these two fixes.
- Those local checks used simulated Storage behavior. Hosted installation and
  issue status are recorded at the start of this section.

### Issue #9 — account deletion (end-to-end test passed)
- Roberto applied migration `00014_account_deletion_cascades.sql` and deployed
  the `delete-account` Edge Function to hosted Supabase.
- Settings asks for confirmation. The function verifies the caller, removes
  their plant photos before deleting the Auth user, and the app signs out after
  the server confirms deletion.
- Roberto reported a successful end-to-end deletion test with a disposable
  account. Separate inspection of Auth, Storage, and a second account was not
  confirmed. The local two-account SQL test verified the three new cascades.

### Issue #9 — logout and account switching (verified in simulator)
- Logout waits for in-flight push registration, clears the profile token when
  it matches this device, and signs out only the current session. If cleanup
  fails, logout can be retried. Roberto confirmed the two-account push token
  handoff on a physical device.
- Settings shows progress during logout, disables the action while it runs, and
  shows a retryable alert if sign-out fails.
- Roberto verified that logout survived a relaunch and that signing in as a
  second account showed none of the first account's plants or photos. The
  logout error path has not been tested on-device.

### Issue #9 — password recovery (verified in iOS Simulator)
- The login screen can request a password reset email. The existing PKCE
  callback opens the new-password form on Supabase's recovery event.
- The app saves the recovering account ID locally to restore the form after
  app restart. Saving the password signs out on the current device and
  returns the user to login.
- Roberto verified the reset email flow, force-quit and relaunch on the
  password form, and sign-in after updating the password in the iOS Simulator.
  Android recovery and physical iOS signup verification remain pending.

### Issue #9 — signup confirmation on Android (verified 2026-11-30)
- Enabled PKCE in the Supabase client. The app exchanges the confirmation code
  for a session using its existing `plantdiary://auth/callback` handler.
- Roberto confirmed that signup passed on an Android SDK 57 development build.
  TypeScript and the four auth callback tests passed locally.
- Physical iOS signup verification remains pending. Plan the Expo SDK 58
  upgrade separately from Issue #9's auth changes.

### Issue #9 — production authentication email delivery (configured and verified 2026-11-28)
- **Thalory** is the selected product name, and Roberto registered
  `thalory.app` through Cloudflare. The app, repository, and existing product
  copy have not been renamed yet.
- Resend verified the dedicated authentication sending domain
  `auth.thalory.app`. The Supabase Resend partner integration configured custom
  SMTP with sender `Thalory <no-reply@auth.thalory.app>`; no SMTP credentials or
  other secrets were added to the repository.
- A real signup sent a confirmation email to Roberto's inbox. The message used
  the expected Thalory sender and Resend reported `Delivered`, verifying the
  hosted Supabase Auth → Resend → recipient path.

### Advisor weather timeout hardening (committed and pushed; PR #58 open)
- GitHub Actions run `46040664137` for **Send Advisor Tips** failed on
  2026-11-27 because the Supabase Edge Function returned `504 IDLE_TIMEOUT`
  after 150 seconds. The same revision had succeeded on the previous five days,
  and the companion watering-reminders workflow succeeded later that day, so
  the failure was isolated to the advisor request rather than its credentials
  or a general scheduler outage.
- Work is on branch `fix/advisor-weather-timeout`. Each Open-Meteo request in
  `send-advisor-tips` now has a 10-second timeout. Timeout and other network
  failures log a non-sensitive warning and return `null`, allowing the existing
  profile loop to continue instead of leaving the whole function idle until the
  Supabase gateway terminates it. Advisor eligibility and push copy are
  unchanged.
- Verification passed after hydrating the iCloud-backed project files:
  `npx tsc --noEmit`, Deno 2.9.6 checks for all five Edge Functions, all 21 Deno
  tests, and `git diff --check`. A clean `npm ci` changed no tracked dependency
  files. The available shell remains Node 25.4.0 while the project is pinned to
  Node 24.
- Commit `5c9c8bd` is pushed on `fix/advisor-weather-timeout`, and PR #58 is
  open. No deployment or production retry has been performed. The hosted
  `send-advisor-tips` function must be redeployed before production gains the
  timeout behavior.

### PR #58 CI repair — Expo SDK 57 patch alignment (implemented; awaiting commit)
- PR #58's first CI run failed only at Expo dependency validation because the
  current SDK 57 compatibility metadata had advanced by one patch after `main`'s
  last successful run. The advisor Edge Function and CodeQL checks passed; this
  was dependency drift rather than an advisor regression.
- The seven direct dependencies reported by Expo are aligned to the recommended
  patches: `expo` 57.0.34, `expo-constants` 57.0.25, `expo-dev-client` 57.0.22,
  `expo-image-picker` 57.0.22, `expo-location` 57.0.24,
  `expo-notifications` 57.0.26, and `expo-splash-screen` 57.0.12. No validation
  exclusions or unrelated direct-dependency changes were added.
- Verification passed: clean `npm ci`, Expo Doctor 21/21, public Expo config,
  TypeScript, all 61 Node tests, Deno 2.9.6 checks for all five Edge Functions,
  all 21 Deno tests, iOS and Android production bundle exports, and
  `git diff --check`. npm reports three moderate advisories; no audit fix was
  included. The available shell remains Node 25.4.0 while CI uses the pinned
  Node 24 release.
- The dependency and lockfile update is not yet committed or pushed. Review and
  commit approval remain pending before PR #58 can rerun CI.

### Issue #55 — in-app feedback inbox (merged and production-verified 2026-11-21)
- Work is on branch `issue/55-feedback-inbox` in four reviewed commits:
  `d925347` adds the protected feedback schema and SQL verification;
  `fd43fc8` adds the submission client and focused tests; `5886cce` adds
  the Settings entry, feedback form, and success state; and `486ee51` records
  the implementation context and remaining delivery work.
- Manual migration `00013_feedback_submissions.sql` defines the
  `feedback_submissions` review inbox. Authenticated users may insert feedback
  only for their own account, with a `bug`, `ux`, or `idea` category and a
  trimmed message of at most 2,000 characters. App users cannot read, update,
  or delete submissions. Reviewer-only status and notes remain protected for
  service-role workflows.
- `submitFeedback` validates and normalizes the payload before inserting it. It
  stores the app version, platform, and platform version automatically without
  exposing reviewer fields to the client. Focused tests cover payload shape,
  optional context, invalid input, Unicode length, and database failures.
- Settings now includes **Send feedback** under PlantDiary. The focused screen
  offers three plain-language categories, a multiline message with a Unicode-
  aware 2,000-character counter, accessible radio controls, disabled and busy
  submission states, retryable inline failure feedback that preserves the
  draft, and a dedicated thank-you state after a successful submission.
- Verification passed under the available Node 25.4.0 shell: TypeScript, all 61
  Node tests, Expo Doctor 21/21, public Expo config resolution, iOS and Android
  production bundle exports, and whitespace checks. The project remains pinned
  to Node 24. PostgreSQL 16 verification passed for ownership, constraints,
  anonymous rejection, app read/update/delete denial, and reviewer triage.
  Roberto also confirmed the feature works in the app.
- PR #56 merged into `main` as `6744819`; all hosted CI and CodeQL checks passed,
  and Issue #55 closed automatically.
- Roberto manually applied migration `00013_feedback_submissions.sql` in the
  hosted Supabase project. Dashboard verification confirmed RLS, the owner-only
  insert policy, authenticated `INSERT`-only access, full service-role access,
  and both required indexes. A real iOS submission stored its category, message,
  app and platform context with `status = 'new'` and `review_note = null`,
  verifying the complete app-to-database path.

### Session handoff — watering delivered; next priority is production auth
- PR #48 merged as `cbad027`. Hosted Node/Deno CI and CodeQL checks passed.
  Local `main` was fast-forwarded to the merge commit.
- Roberto manually applied migration `00012` in hosted Supabase and confirmed
  the `record_watering(uuid,uuid,timestamptz,jsonb,text)` function exists.
- Roberto confirmed Today watering in iOS Simulator, then showed two watering
  events on the test plant with matching plant/latest-event timestamps and
  `dates_match = true`. He subsequently confirmed the offline save/reconnect/
  retry checklist passed. No physical-device or batch/restart result is inferred.
- With Roberto's approval, #12 was narrowed to watering and closed. Unfinished
  scope is preserved in #49 (frequency acceptance), #50 (plant creation),
  #51 (photo check-in reliability), #52 (deletion), and #53 (remaining watering
  notes, batch, restart, standalone iOS, and Android verification). #51 is linked
  to existing longitudinal-photo issue #21 to coordinate overlapping cleanup.
- All five follow-ups retain the Production beta milestone and P0 triage in
  their bodies. Project fields/items could not be checked or updated: the CLI
  token lacks `read:project`, and the in-app browser is signed out. Do not assume
  #12 is marked Done on the Project or that #49-#53 were automatically added.
- Reviewed all 16 open issues against the documented Prod Launch goals. The
  recommended next session is #9 (production authentication/account lifecycle):
  verify production email confirmation and recovery readiness, then propose one
  small approved change. Safe beta access precedes widening tester enrollment;
  reliable personal-history capture remains the foundation for Day 30.
- No next-issue implementation, reprioritization, or new automation was started.
  This handoff documentation remains subject to result and commit approval.

### Issue #12 — Expo patch alignment (verified 2026-11-18)
- Approved follow-up updates only the direct `expo` and `expo-constants`
  dependencies, from 57.0.32 to 57.0.33 and 57.0.23 to 57.0.24 respectively.
  The regenerated lockfile includes the accompanying Expo tooling changes.
- Verification passed under Node 24.22.2: clean `npm ci`, Expo Doctor 21/21,
  public Expo config resolution, TypeScript, all 54 Node tests, iOS and Android
  production bundle exports, and whitespace checks. Deno 2.9.6 also passed
  checks for every Edge Function and all 21 shared tests.
- The earlier Expo Doctor patch-version blocker is resolved. Hosted CI passed
  and migration `00012` was applied. Remaining native/device checks are in #53.

### Issue #12 — atomic, retry-safe watering (merged; watering issue closed)
- Approved first slice covers Today Water, Water all, and watering from the
  plant profile. Implementation is committed on `issue/12-atomic-watering`:
  `ab84a70` adds Expo Crypto; `3fe1758` adds the RPC and SQL tests; `ed85904`
  adds client retry handling and Node tests; `2ebca60` connects Today;
  `00b18a1` connects the profile; `1950511` records the context. All six commits
  are pushed to origin. PR #48 merged this slice and the Expo patch follow-up.
  Issue #12 is closed; the other care-history mutations are tracked separately.
- New manual migration `00012_atomic_watering.sql` defines `record_watering`.
  It inserts the watering event and updates `last_watered_at` in one transaction,
  checks the authenticated owner's plant under existing RLS, serializes writes
  per plant, and deduplicates retries using the existing event primary key.
  Reused IDs with different content are rejected; older requests cannot move
  the plant's last-watered date backwards. Anonymous execution is revoked.
- The client retains a pending watering ID, original timestamp, notes, and
  weather in account/plant-scoped SecureStore (localStorage on web) before
  submission. Failed or ambiguous requests reuse that payload across screen
  changes and app restarts. Concurrent calls for the same plant share a request.
  Confirmed actions clear their pending record. Changed notes cannot silently
  replace an unresolved watering; retry from Today first in that case.
- All three entry points use the RPC and its returned plant date. Recovered
  attempts explicitly confirm their original date. Water all keeps each plant
  independent. The profile closes the saved-event form before refreshing, so a
  refresh failure does not invite another save. Missing location/weather still
  permits the event with null weather.
- Added SDK-compatible `expo-crypto` 57.0.4 for UUID generation. Existing native
  development/preview binaries need rebuilding; Expo Go includes the module.
- Verification passed under Node 24.22.2: TypeScript, all 54 Node tests, public
  Expo config resolution, iOS and Android production bundle exports, and
  whitespace checks. SQL tests passed in disposable PostgreSQL 16 with simulated
  Supabase auth/RLS: successful context persistence, exact retry, ID conflicts,
  older dates, forced-update rollback, ownership, invalid inputs, missing
  identity, and anonymous access. Four concurrent identical transactions also
  produced exactly one event and the correct plant date.
- Initial verification passed 20/21 Expo Doctor checks due to existing Expo and
  Constants patch drift. The separately approved follow-up above resolves it.
- Migration `00012` is installed and basic hosted watering/offline retry was
  confirmed in iOS Simulator. Native rebuilds and the remaining manual checks
  are tracked in #53. No Edge Function deployment or native build was performed
  by the agent.
- Remaining original #12 scope: frequency-proposal acceptance (#49), plant
  creation/initial events (#50), photo check-ins/upload cleanup (#51), and
  deletion (#52).

### Issue #40 — enforce Expo project validation in CI (merged 2026-11-09)
- Issue #40 is the Expo-validation child issue under CI/CD parent Issue #17 and
  follows the dependency alignment completed in Issue #37. PR #41 merged to
  `main` as `b6027c8` and closed Issue #40. Commit `4c84b19` (`ci: enforce Expo
  project validation`) contains the CI implementation.
- `expo-doctor` 1.20.5, the version published under Expo's SDK 57 tag, is locked
  as an exact development dependency. Package scripts run Doctor and resolve the
  public Expo config while discarding the config output.
- The existing Node CI job runs both Expo checks after `npm ci` and before
  TypeScript and the Node tests. Its job identifier and displayed required-check
  name remain unchanged. The checks receive no deployment credentials and do not
  require ignored `.env` or `google-services.json` files.
- Verification passed under Node 24 and Deno 2.9.6: clean `npm ci`; Expo Doctor
  with 21 of 21 checks; public-config resolution; a clean-checkout simulation
  without ignored configuration files; TypeScript; all 39 Node tests; checks for
  every Edge Function; all 21 Deno tests; workflow YAML parsing; and `git diff
  --check`. Both required hosted GitHub CI jobs also passed before the merge,
  including the first hosted run of the new Expo checks.
- npm still reports the 10 advisories recorded in Issue #37. No audit fix or
  unrelated dependency change was included.
- Local `main` is synchronized with `origin/main` and clean. Dependency and
  workflow security checks are the next planned child step under Issue #17.

### Issue #37 — align Expo SDK 57 patch dependencies (merged 2026-11-09)
- Issue #37 is a prerequisite for adding Expo Doctor and configuration validation
  to CI under parent Issue #17. PR #38 merged to `main` as `d2de98c` and closed
  Issue #37. Commit `a6cc6c9` (`chore: align Expo SDK 57 dependencies`) contains
  the dependency alignment.
- Expo Doctor initially passed 20 of 21 checks and reported eight outdated SDK 57
  packages. `@expo/ui`, `expo`, `expo-constants`, `expo-dev-client`,
  `expo-image-picker`, `expo-location`, `expo-notifications`, and
  `expo-splash-screen` now match Expo's SDK 57 patch recommendations. The app
  remains on Expo SDK 57, React Native 0.86.3, and React 19.2.3.
- Verification passed under Node 24 and Deno 2.9.6: clean `npm ci`; Expo Doctor
  1.20.5 with 21 of 21 checks; public Expo config resolution; TypeScript; all 39
  Node tests; checks for every Edge Function; all 21 Deno tests; iOS and Android
  production bundle exports; dependency and lockfile validation; and `git diff
  --check`. Both required hosted GitHub CI jobs also passed before the merge.
- npm currently reports 10 dependency advisories: 5 moderate, 4 high, and 1
  critical. No automatic audit fix was applied because security remediation is
  outside Issue #37 and requires separate review.
- Local `main` is synchronized with `origin/main` and clean. The next CI/CD child
  issue should add Expo Doctor and public-config resolution to pull-request CI.

### Issue #34 — CI concurrency and deterministic verification (merged 2026-11-09)
- Issue #34 is the second focused child issue under CI/CD parent Issue #17.
  PR #35 merged to `main` as `01d88d7` and closed Issue #34. Commit `bd3c375`
  (`ci: cancel superseded runs and check whitespace`) contains the workflow change.
- The CI workflow now cancels an older run when a newer commit targets the same
  pull request or branch. Pull requests use separate concurrency groups, so work
  on one pull request does not cancel another pull request's checks.
- The Node job fetches full Git history and runs `git diff --check` over the
  complete pull-request diff or pushed commit range. `actions/setup-node` reads
  Node 24 from `.nvmrc`, keeping the repository and CI version declarations in
  one place.
- Existing job identifiers, displayed required-check names, TypeScript and test
  commands, Deno verification, read-only permissions, and the lack of deployment
  credentials remain unchanged.
- Local verification passed: workflow YAML parsing; pull-request and push-range
  simulations; TypeScript; all 39 Node tests; checks for every Edge Function;
  all 21 Deno tests; and `git diff --check`. Both required hosted GitHub CI jobs
  also passed before the merge.
- Local `main` is synchronized with `origin/main` and clean. Expo Doctor and
  configuration validation remain the next planned child step under Issue #17.

### Issue #31 — run the complete Node test suite in CI (merged 2026-11-09)
- Issue #17 is now the parent tracker for the staged CI/CD and release
  verification pipeline. Issue #31 is the first focused child issue and covers
  only enforcing the existing Node test suite in pull-request CI.
- PR #32 merged to `main` as `f9dbdeb` and closed Issue #31. Commit `d539f9c`
  (`ci: run Node tests on pull requests`) adds `node --test tests/*.test.cjs`
  after TypeScript in the existing Node CI job. The job identifier and displayed
  check name were preserved so this change does not accidentally invalidate a
  branch-protection rule that references the current check.
- The Node job still installs dependencies once with `npm ci`. The Deno job is
  unchanged, and the workflow receives no deployment credentials.
- Verification passed with the project runtimes: TypeScript and all 39 Node
  tests under Node 24.22.2; checks for every Edge Function and all 21 shared
  tests under Deno 2.9.6; YAML parsing; `git diff --check`; and the hosted GitHub
  CI run. Local `main` is synchronized with `origin/main` and clean.
- Remaining CI/CD phases are tracked by parent Issue #17 and should continue as
  separate, focused child issues.

### Issue #10 — private plant photos (implemented and production-verified 2026-10-10)
- Work is on branch `issue/10-private-plant-photos`, based on local `main` with
  the approved Issue #13 verification note. The implementation is split into
  five reviewed commits: `a9b92cf` (private photo reference helpers), `acbd171`
  (signed photo rendering), `83a2e0f` (Storage-RLS-protected AI access),
  `6610a64` (store object paths), and `5029786` (private Storage migration).
- New uploads store bucket-relative object paths in the existing `photo_url`
  columns. `SignedPhoto` creates one-hour signed URLs for display and refreshes
  them before expiry. A compatibility parser keeps legacy public URL references
  readable during the migration.
- `identify-plant` and `analyze-plant` no longer fetch arbitrary photo URLs. The
  shared photo loader accepts only paths in `plant-photos`, forwards the caller's
  JWT to Supabase's authenticated Storage endpoint, and relies on the existing
  user-folder RLS policies. Both updated functions were deployed to production
  before the bucket access change.
- Roberto manually applied `00011_private_plant_photos.sql`. It converted legacy
  database references to object paths, made `plant-photos` private, and removed
  the anonymous read policy while retaining authenticated upload, read, and
  delete policies.
- Pre-migration testing confirmed new-plant identification and photo check-in
  analysis. Post-migration testing confirmed existing photos remain available,
  new photo check-ins still upload, analyze, and display, and a real photo no
  longer loads through the anonymous public Storage URL. The files remain
  visible to project administrators in the Supabase Storage dashboard as
  expected.
- Automated verification passed before rollout: TypeScript, all 39 Node tests,
  all 21 Deno tests, checks for every Edge Function, iOS and Android production
  bundle exports, and `git diff --check`. Deno verification used the CI-pinned
  Deno 2.9.6 package because Deno is not installed globally.
- During verification, iCloud had evicted
  `node_modules/typescript/lib/typescript.js`; the file appeared present but was
  dataless, causing misleading test failures. `npm ci` restored the dependency
  tree without changing tracked dependency files. The available shell remains
  Node 25.4.0 while the project is pinned to Node 24.
- Remaining delivery work: commit this context update, push the branch, open and
  review the pull request, merge it, then close Issue #10 and move its project
  item from In Progress to Done.

### Issue #13 — Settings with explicit notification opt-in (verified complete 2026-10-10)
- Work is on branch `issue/13-settings-notifications`. Commit `683b459`
  (`feat: model notification setup states`) adds prompt-free notification status
  inspection with honest `not_enabled`, `on`, `blocked`, `needs_attention`, and
  `unavailable` states. It respects granular iOS authorization and keeps the
  existing physical-device registration guard.
- Commit `b789499` (`feat: add settings with explicit notification opt-in`) adds
  authenticated Settings and Notification Settings routes. Settings contains
  Account, Preferences, PlantDiary, version, and Log out sections; its compact
  Notifications row opens a focused detail screen.
- Notification Settings reads both OS permission and saved push registration,
  requests permission only after an explicit Enable action, persists a successful
  Expo push token to the profile, offers retry for recoverable failures, and opens
  system settings when permission is already controlled by the OS or blocked.
- Today links to Settings through a 44-point button using the native Apple
  `gearshape` symbol on iOS and Material `settings` symbol on Android. Expo 57's
  `@expo/ui` and `@expo/material-symbols` packages provide the platform symbols.
- Commit `bfa99f4` (`feat: add onboarding replay to settings`) adds an active
  Replay onboarding row. Replay starts at Welcome, shows only the introduction,
  and returns to Settings on completion or Skip. It performs no onboarding
  persistence, never opens plant creation, and preserves the account's completion
  timestamp and saved onboarding plant. A focused test covers that replay state.
- Verification passed under the available Node 25.4.0 shell: TypeScript, all 33
  Node tests, `git diff --check`, and iOS and Android production bundle exports.
  Roberto confirmed the Settings UI and replay entry in the iOS Simulator. The
  project remains pinned to Node 24.
- The Metro server that predated the new Expo UI packages initially retained a
  stale Babel configuration and attempted to resolve the Android Material XML on
  iOS. A full `npx expo start --clear` restart loaded Expo's icon transform and
  resolved the development-only error; no corrective code change was needed.
- Commit `b103c74` (`fix: configure native notification support`) adds the
  `expo-notifications` config plugin required for native preview builds. The first
  Android preview build (`e030fe74-de7e-4ef3-b282-e7853cf07f1f`) failed during
  `npm ci`: npm selected `react-dom@19.3.0`, whose React peer requirement did not
  match Expo 57's pinned React 19.2.3. The Firebase file was present through the
  preview environment and was not the cause of the failure.
- Commit `55efda0` (`fix: pin react dom for reproducible builds`) pins
  `react-dom@19.2.3`, matching React and Expo SDK 57. An EAS-style clean install,
  TypeScript, all 33 Node tests, Expo dependency validation, and `git diff
  --check` pass with the corrected lockfile.
- Android preview build `df15720a-5561-4719-9391-593fb89352d6` was produced from
  the corrected dependency tree. On 2026-09-30, Roberto confirmed notifications
  work on a physical Android device. This verifies the Android permission,
  registration, and delivery path.
- On 2026-10-10, Roberto confirmed the physical iPhone notification check passed,
  including the remaining iOS notification behavior that cannot be verified in a
  simulator. Issue #13 satisfies its Android and iOS acceptance criteria. The
  issue is closed and its PlantDiary - Prod Launch project item is `Done`.

### Issue #8 — SDK 57 finalized and native-verified (updated 2026-09-19)
- PR #26 merged the original `fix/8-upgrade-expo` work into `main` at merge
  commit `9ac9d00`. It upgrades the app to SDK 57, moves native settings to the
  supported Expo plugins, and preserves the existing runtime behavior.
- Follow-up work is on `fix/8-finalize-expo-57`. Commit `d09fd25` aligns the
  remaining SDK patches: Expo 57.0.24, Expo Constants 57.0.19, Expo Image Picker
  57.0.19, Expo Location 57.0.19, and Expo Notifications 57.0.20. React Native
  remains 0.86.3, Reanimated 4.5.1, and Worklets 0.10.1.
- Commit `7a7c021` pins project tooling to Node 24 through `.nvmrc` and the
  `package.json` `engines` field. Local Expo CLI startup hung before Metro opened
  port 8081 under Node 25.4.0; the same command under Node 24.19.0 started Metro,
  installed Expo Go, and served the app successfully.
- Commit `bfcfdbf` adds a `preview-simulator` EAS profile that extends `preview`
  and produces an installable iOS Simulator build. The existing Android preview
  profile continues to produce an APK.
- Final automated verification passed under Node 24: Expo dependency validation,
  Expo Doctor (21/21), TypeScript, all 26 Node tests, `git diff --check`, and iOS
  and Android production bundle exports. Bundle exports do not verify native
  builds or device behavior. npm reports 20 dependency vulnerabilities (16
  moderate, 4 high); they have not been assessed and no automatic audit fixes
  were applied.
- On 2026-09-19, the app launched successfully in Expo Go 57.0.9 on an iPhone
  17 simulator and Roberto confirmed the app works. Metro completed the iOS
  development bundle without a runtime error. This verifies the basic SDK 57
  JavaScript launch path, not the app's native splash or SecureStore settings.
- Fresh EAS builds from commit `bfcfdbf` completed successfully: iOS Simulator
  build `da029c6d-e316-46a2-a3f4-8efb379c99dd` and Android preview APK build
  `efb3ef83-42cb-490f-8ece-b092956249d1`. The standalone iOS build was installed
  and launched on the iPhone 17 simulator.
- Roberto completed the native checklist on the iPhone 17 simulator and his
  Android phone and reported that both platforms pass. The checklist covered
  launch/splash, auth persistence, navigation, camera/photo selection, reminder
  permission flow, and replaying onboarding.
- EAS warned that iOS does not declare
  `ios.infoPlist.ITSAppUsesNonExemptEncryption`; App Store Connect will require
  the encryption question until this release metadata is configured. Android
  warned that the ignored local `google-services.json` was not uploaded, but the
  preview APK built and the manual checklist passed. These warnings did not block
  issue #8's native compatibility verification.
- PR #27 merged the follow-up commits into `main` at `6070de7`. Issue #8 is
  closed as completed and its PlantDiary - Prod Launch project item is `Done`.
  No SDK 57 compatibility work remains pending.

### Issue #11 — scheduler authentication correction (2026-09-13)
- PR #24 merged the original issue #11 implementation into `main`: secured POST
  entry points, failure-visible GitHub callers, the service-only delivery ledger
  in migration `00008`, and the first Supabase Cron definitions in migration
  `00009`.
- During the manual hosted rollout, an anon-key request correctly returned `401`.
  A valid, unexpired service-role JWT for the correct project passed the Supabase
  gateway but was rejected by the function's exact comparison with its internal
  `SUPABASE_SERVICE_ROLE_KEY`. The precise reason the two valid representations
  differed was not established; the equality-based trigger authentication was
  treated as brittle and the rollout stopped.
- Roberto had already applied `00009`, then used the documented rollback to
  unschedule both jobs. A follow-up query returned zero matching `cron.job` rows,
  so no Supabase notification schedule is active. Migration `00008` and its
  delivery-ledger table remain valid.
- Corrective work is on branch `fix/11-scheduler-secret-auth`: `334c17d` uses a
  dedicated `PLANTDIARY_SCHEDULER_SECRET` header check and adds side-effect-free
  dry runs; `77a471f` moves GitHub and Cron callers to an anon gateway credential
  plus the scheduler secret and adds migration `00010_use_scheduler_secret.sql`;
  `1a78f2d` adds the gated recovery runbook.
- The service-role credential now stays inside the Edge Functions for database
  access. An authorized request with `x-scheduler-dry-run: true` returns before
  database reads, delivery reservations, external requests, or notifications.
  Migration `00010` supersedes the applied-and-unscheduled `00009` definitions
  without rewriting migration history.
- Verification passed: TypeScript, 26 Node tests, Deno checks for every Edge
  Function, 14 Deno scheduler tests, YAML parsing, whitespace checks, and secret
  scans. The hosted custom-secret, Vault, `pg_net`, and Cron paths remain untested.
- No corrective code has been deployed and migration `00010` has not been
  applied. Next: review and merge the fix PR, then follow `docs/OPERATIONS.md` in
  order. Configure the GitHub secrets before merging, prove both HTTP and
  database-originated dry runs before applying `00010`, and keep GitHub schedules
  enabled until both Supabase jobs complete a real scheduled run successfully.

### Production launch tracking and development workflow (2026-09-12)
- GitHub Project
  [PlantDiary - Prod Launch](https://github.com/users/RobertoCorti/projects/4)
  is now the working queue for production readiness. GitHub Issues describe the
  actionable work; Project fields organize execution; milestones group work by
  release.
- Created production-readiness issues #8-#22 from the code and documentation
  audit. Ten target the `Production beta` milestone and five target `Public v1`.
- Project items use Status (`Todo`, `In Progress`, `Done`), Priority (`P0`, `P1`,
  `P2`), Area, Effort (`XS`, `S`, `M`, `L`), and Target (`Production beta`,
  `Public v1`, `Later`). Area supports Mobile, Backend, Security, Release,
  Product/AI, and Docs. These Project fields are the primary classification
  system; repository labels remain optional.
- Added `docs/WORKFLOW.md` as the operational guide and linked it from
  `README.md`.
  The default delivery unit is one issue -> one branch -> one pull request.
- `docs/WORKFLOW.md` also records the tool-neutral AI coding-agent collaboration
  sequence: approve scope before edits, approve the verified result separately,
  then approve the exact commit message before committing. The agent must stop
  for material scope changes, clearly report blockers and manual steps, and must
  not silently move to the next issue.
- Active supporting documents now live under `docs/`: the PRD, design system,
  tester-feedback log, and development workflow. `docs/README.md` defines their
  responsibilities. `docs/FEEDBACK.md` remains an active log, not an archive.
- `AGENTS.md` is the canonical, tool-neutral coding-agent instruction file.
  `CLAUDE.md` remains as a one-line compatibility pointer to it.
- The initial workflow guide was committed and pushed on branch
  `docs/project-workflow` as `4cde46a`. The follow-up documentation organization
  on the same branch is awaiting review and an approved commit.

### Onboarding step 5 — six-screen flow and app routing (2026-09-06)
- Implemented, reviewed, and approved by Roberto. Split into atomic local commits:
  `c4c53a8` (complete frond draw), `21f7253` (shared Today plant card),
  `24949cb` (onboarding plant form), `c874206` (calm onboarding screens), and
  `2ab1e93` (account routing). These commits have not been pushed.
- App now loads onboarding state for each authenticated account before choosing a
  root route. Eligible accounts enter onboarding; completed accounts go to Today.
  Account switches cannot briefly reuse another user's state. When neither the
  server nor the device cache can determine eligibility, the app shows a retry
  state instead of incorrectly treating a returning account as new.
- Added the six screens from the visual spec: animated Welcome; a swipeable
  Premise / Schedule suggestion / Diary pager; the onboarding variant
  of First Plant; and an honest Done screen. Skip, Later, and Go to Today complete
  onboarding. Each completed pager transition saves the reached screen. Reduced
  motion renders final states and switches pages immediately.
- The Schedule screen uses the approved behavior the app actually supports: an
  explicitly labeled example comparing 7d with a proposed 9d based on six logged
  waterings, plus illustrated Keep/Update choices. It makes no percentage or
  error-range claim. Done shows the real saved plant, `0 waterings logged`, and
  no invented schedule or status.
- AddPlantScreen now accepts a mode while sharing the same upload, identification,
  `createPlant`, first-photo journal event, unknown last-watered default, and retry
  path. Its onboarding layout makes photo/species optional, focuses the name, and
  keeps camera permission behind Take photo. The normal add-plant route retains
  its existing content and behavior.
- Extracted PlantCard from Today's attention/unknown card and reused it on Done.
  Real name, optional species/photo, watering history, and calculated status are
  shown in both places. Day-zero copy now reads `Watered today` when applicable.
- Interrupted `done` state reloads the saved plant by ID and offers retry or a safe
  route to Today if the record cannot be fetched. An already saved plant is not
  inserted again. Add another plant completes onboarding before opening the normal
  form; cancellation returns to Today.
- Verification: `npm run typecheck`, all 26 Node tests, `git diff --check`, and an
  Expo iOS production export pass. The new test ensures an uncached account cannot
  be misclassified during a server failure. Simulator control was denied by the
  computer-use permission system, so layout, gestures, keyboard, larger text,
  reduced motion, camera/gallery, and the real new-account journey remain pending
  manual device review.
- Roberto's first device review found that the welcome mark stopped after the
  spiral and that pager transitions felt rough. The path was measured at 152.86
  SVG units; both launch and onboarding draw animations now use a shared 153-unit
  dash instead of the unsupported 100-unit normalization. Roberto then approved a
  calm overlapping fade: the outgoing page fades for 450ms, the incoming surface
  settles by 3px, and its heading/body appear on separate delays over roughly 1.2s.
  The same transition covers Welcome to the first slide, the three pager pages,
  the last slide to First Plant, and First Plant to Done. The onboarding plant
  header keeps Later but no longer shows the redundant `STEP 1 OF 1` label.
- Final verification: TypeScript, all 26 Node tests, `git diff --check`, and an Expo
  iOS production export pass. Roberto approved the logo, pager motion, boundary
  fades, and First Plant header during simulator review. Larger text, reduced-motion
  device behavior, camera/gallery, and a complete real-account journey still need
  the planned cross-platform verification pass.
- Process note from Roberto: this step grew to roughly 1,000 changed lines. Split
  future implementation into smaller approved and committed slices before editing
  (flow shell, individual content groups, shared components, then wiring), even
  when they belong to one feature.
- Next after approval: step 6 adds minimal Settings with Enable watering reminders
  and Replay onboarding, then the full cross-platform verification pass.

### Onboarding step 4 — account state and interrupted-flow recovery (2026-09-06)
- Approved and committed locally as `f98c9bd` (`feat: persist onboarding progress
  per account`). Migration `00007_onboarding_state.sql` was applied manually by
  Roberto and its four `profiles.onboarding_*` columns were verified. The commit
  has not been pushed.
- Added manual migration `00007_onboarding_state.sql`. It adds the named current
  step, completion timestamp, onboarding plant ID, and state-update timestamp to
  `profiles`. Every auth account that exists when the migration runs is backfilled
  as complete, including accounts that were missing a profile row. A small guarded
  auth trigger creates an eligible profile for each future account. Existing RLS
  continues to restrict each user to their own row.
- Added `src/lib/onboarding.ts` with helpers to load state, save the furthest step
  and recovered plant, and complete/skip onboarding. State is cached per user in
  Expo SecureStore. Server completion and the furthest progress win when local and
  server state differ; local offline completion is pushed to Supabase on the next
  successful load. Replay progress does not clear an existing completion timestamp.
- Added the `onboarding` logger tag and four focused tests covering returning-user
  exemption, offline resume, later completion sync, and plant recovery without
  clearing completion.
- Verification at commit: `npm run typecheck`, all 25 Node tests, and
  `git diff --check` passed. Real offline/device/server behavior remains pending.

### Signup email confirmation and mobile callback (2026-09-06)
- Approved and committed locally as `55b7a9f` (`fix: complete signup email
  confirmation in app`). The commit has not been pushed.
- Signup now supplies `plantdiary://auth/callback` as `emailRedirectTo`. The Expo
  app declares the `plantdiary` scheme, handles both implicit-token and PKCE-code
  callbacks, establishes the Supabase session, and surfaces invalid/expired link
  errors. This native configuration requires a fresh development/preview build;
  Expo Go is not the target for the end-to-end callback test.
- When email confirmation is required and signup returns no session, AuthScreen
  now shows a clear Check your email state with the target address, resend, and
  Use a different email. Resends use the same mobile callback. Passwords are set
  during signup and are never sent by email.
- **Required Supabase configuration:** add the exact URL
  `plantdiary://auth/callback` under Authentication > URL Configuration > Redirect
  URLs before testing. The existing Site URL may stay as the web fallback. If the
  email template was customized, confirm that its confirmation link uses
  `.ConfirmationURL`; otherwise Supabase can still discard the requested redirect.
- During testing, Supabase returned `email rate limit exceeded`. Its built-in mail
  provider currently permits only two auth emails per project per hour and is not
  suitable for production. Wait for the quota to refill for the next test; configure
  custom SMTP before external testing or release. No Supabase dashboard setting or
  SMTP provider was changed in this code step.
- Verification: `npm run typecheck`, all 21 Node tests, `git diff --check`, and
  resolved Expo configuration pass. The callback tests cover unrelated links,
  implicit tokens, PKCE codes, provider errors, and malformed links. A real email,
  OS deep link, and resulting device session remain pending until the Supabase
  redirect allowlist is configured and the mail quota refills.

### Onboarding step 3 — contextual permission timing (2026-09-06)
- Approved and committed locally as `3d5457c` (`refactor: request permissions only
  in context`). No migration or dependency change. The commit has not been pushed.
- App startup now calls `syncPushTokenIfAuthorized()`: it reads notification
  permission without prompting, refreshes the Expo token only when already granted,
  and preserves the existing profile upsert. New users see no push prompt after
  signup. `enablePushNotifications()` is the explicit request path reserved for
  the Settings action in step 6; until then, users who have never granted push
  cannot enable it from the app.
- Automatic Today weather and event weather now use `getHomeCoords()` only.
  Removed `resolveHomeCoords()`, which previously fell back to GPS and could open
  a location prompt. When no home pin exists, Today shows Set home location and
  events save with null weather. Existing home pins still load weather silently.
- `HomeLocationSheet` remains the sole GPS permission path: the prompt follows an
  explicit Use current location tap. City search still needs no GPS permission.
  AddPlantScreen remains the sole camera permission path after Take photo.
- Verification: `npm run typecheck`, `git diff --check`, and all 17 Node tests pass.
  New tests verify silent push sync never calls the permission request, explicit
  enablement can request it, existing authorization refreshes a token, events skip
  weather without a home pin, and saved home coordinates attach weather. Tests use
  mocked native/database calls; real OS prompts, device tokens, and backend writes
  remain unverified. No deployment or native build performed.
- Pending: device checks after the onboarding/Settings flow exists. Step 4 account
  gating and interrupted-flow recovery is next. The merged step 2 reminder change
  still requires a separate Edge Function deployment to affect live notifications.

### Onboarding step 2 — honest starting watering history (2026-09-06)
- Committed as `fed4b7a` (feat: handle unknown watering history honestly) and
  merged to main in PR #6. No migration required.
- AddPlantScreen uses LastWateredField: Today / A few days / Not sure, default null.
  A few days opens the system date picker; only explicit confirmation changes the
  value, cancellation preserves it, and future days cannot be selected. iOS uses
  a spinner sheet with Use this date / Cancel; Android uses its native date dialog.
- createPlant accepts last_watered_at and stores the chosen timestamp or null on
  the plant only. No initial watering event is inserted, so learning counts remain
  based on subsequent logged waterings.
- App and reminder getWateringStatus return unknown when either date or schedule
  is missing. Known schedules retain existing due-date behavior. Unknown plants
  do not enter reminder lists or Water all targets.
- Today keeps unknown plants visible in Getting to know your plants, with a neutral
  No estimate yet badge and the normal Water action. Missing history reads Last
  watering unknown on Today and the profile. The badge also handles a known date
  with no schedule without claiming the plant is thriving or overdue.
- Added Expo 56-compatible @react-native-community/datetimepicker 9.1.0 and its
  app.json plugin (app.config.js inherits it). Expo Go includes it; installed dev
  and preview binaries need a rebuild before using this new native dependency.
- Verification: app TypeScript, all 12 helper/status tests, whitespace check, and
  frozen Deno checks for all five Edge Functions pass. Tests cover date/null
  persistence without events and client/server unknown/overdue/due/tomorrow/later
  behavior. Native picker interaction and real backend writes remain unverified.
- Pending: device confirmation/cancellation, layout/large-text checks, and real
  creation/watering smoke test. send-watering-reminders was changed locally only:
  live notification behavior requires a separate deployment. No deployment or
  build performed. Permission timing is the next planned implementation step;
  transactional saving and unused-photo cleanup remain separate pending proposals.

### Onboarding step 1 — name-only plant creation (2026-09-06)
- Approved and committed as `5fe39dd` (feat: allow adding plants with only a name).
  Roberto agreed to use the simpler form in normal + Plant as well as onboarding.
- AddPlantScreen opens the form immediately: name required, species/location text
  optional, camera/gallery identification optional. Failed identification retains
  an uploaded photo and allows saving; failed upload offers retry or name-only save.
- Identification fills editable species. A corrected/cleared species does not
  inherit the old identification's schedule. Name-only/manual-species plants have
  no invented watering frequency. Existing XHR + FormData upload path retained.
- `createPlant()` in src/lib/plants.ts is the shared saving path. Initial photos
  are also stored in plant_events with identification JSON and weather from the
  saved home pin when available; no location permission request for this event.
- A failed photo-event write keeps the already created plant in the mounted form
  and offers Retry journal photo or Go to Today. Deterministic first-photo event
  ID prevents duplicate photo events on retry. Closing before retry leaves the
  plant/profile photo saved but its journal event missing. Recovery across app
  termination and ambiguous plant-insert responses remains part of step 4.
- Approved cleanup: savedPlant uses React state because it controls the form.
  The immediate double-tap guard remains a ref; a local save result preserves
  accurate error handling before React renders the state update.
- Species edits are tracked explicitly. Any manual edit disables the identification's
  care suggestion for display and saving; typing the original label back does not
  re-enable it. Successful new identification resets this flag. Original AI output
  remains available for journal persistence. JSX formatting cleaned up.
- Removed the homemade React hook/render harness and its three screen-handler tests.
  Retained six focused saving-helper tests with mocked database/weather dependencies;
  these do not verify React rendering, device behavior, or live Supabase guarantees.
- Verification: `npm run typecheck`, `git diff --check`, and all six tests in
  `node --test tests/plants.test.cjs` pass. No new test dependencies.
- Transactional plant/event saving and cleanup of replaced/abandoned photo uploads
  remain separate proposed changes; neither was implemented in this cleanup.
- **Pending verification:** device layout/keyboard, real photo upload/identification,
  and Supabase plant + journal-event writes. No live backend writes or deployments
  performed in step 1. No migration or dependency change in step 1. Step 2 status
  is recorded above.

### One-time onboarding — assessment and agreed plan (2026-09-06)
- **Status: steps 1 and 2 merged to main in PR #6; steps 3, signup confirmation,
  and 4 committed locally; migration 00007 applied; step 5 implemented locally;
  step 6 pending.**
  `dev/onboarding` and `main` both started this step at merge
  commit `4fc0d12`. Roberto
  approved the six decisions below individually, then approved recording them
  here. This does not authorize implementation or commits: continue the atomic
  approval workflow in AGENTS.md for each change.
- Objective: help newly registered users understand why logging matters and start
  their own plant diary. Six screens after signup and before Today: Welcome,
  Premise, Schedule suggestion (revised Honest AI), Diary, First plant, Done.
  Registration was originally outside the onboarding scope. AuthScreen and app
  callback handling now have a separate prerequisite fix for email confirmation,
  documented above. No permission screen.
- Visual reference: `/Users/roberto/Desktop/visual specs.pdf` (six pages, reviewed).
  Preserve its Loam styling, typography, layout direction, gentle motion, and
  accessibility requirements. The approved decisions below supersede conflicting
  copy and behavior in the original brief/PDF. Respect actual safe areas rather
  than reproducing status-bar overlaps in the mockups.

#### 1. Teach the learning capability that exists today
- Current learning proposes a median watering interval after at least five logged
  waterings; confidence is count-based. It does not calculate numerical error
  ranges. Do not present fixed percentages or +/- day ranges as real estimates.
- Screen 03 becomes a clearly labeled example of a schedule suggestion: current
  schedule every 7 days, suggested every 9 days, based on 6 logged waterings, with
  Keep/Update illustrated. Gently reveal the suggestion instead of animating a
  confidence percentage. Explain that the user decides whether to change it.
- Agreed screen 03 copy: "Your diary helps shape your care." / "PlantDiary looks
  for patterns in the waterings you log. When they suggest a different schedule,
  it proposes a change. You decide whether to use it."
- Done replaces numerical confidence with "0 waterings logged" / "Your diary
  starts here. Log waterings as they happen to start building your plant's
  history." Show a starting schedule only when one actually exists; name-only
  plants receive no invented schedule. Meaningful uncertainty calculations are
  a separate future feature, outside this onboarding objective.

#### 2. Allow name-only plant creation
- Name is the only required field. Photo is optional (camera or library);
  identification may suggest species and a starting schedule, but failure must
  not block saving. Species is optional editable text, not a searchable catalog.
- Manually entered species is context only: no automatic schedule without a
  species-care lookup. Extract shared saving logic used by onboarding and normal
  creation. Preserve an added photo as a journal event so it starts the timeline.
- Current database permits these nullable fields, but AddPlantScreen currently
  gates its details form on successful photo identification. No species picker
  exists. The repository schema links plants to auth.users, not profiles; the
  PDF's claimed profile foreign-key prerequisite is not supported by that schema.

#### 3. Preserve honest starting watering information
- Last-watered chips: Today stores today; A few days opens a date selector (never
  silently assumes a number of days); Not sure stores null and is the default.
- Store a selected starting date on the plant without creating a watering event.
  Subsequent Water actions create normal events; initial recollection must not
  count as an observed watering in learning or contradict "0 waterings logged".
- Today shows "Last watering unknown" for missing history, not "Never watered".
  Missing history alone must not declare a plant overdue; reminder logic must
  follow the same rule. Calculate due dates only with a schedule and known date.

#### 4. Ask for permissions after explicit actions
- Push permission: request from Enable watering reminders in Settings. Refresh
  tokens silently when already authorized; no automatic permission ask on login.
- Location permission: request only through Use current location in the existing
  home-location sheet. City search remains an alternative without GPS permission.
- Camera permission: request after Add photo > Take photo; denial leaves name-only
  creation available. Onboarding itself adds no permission gate.
- Weather capture uses the saved home location silently. Without one, events still
  save with weather unavailable; event logging must not trigger a GPS prompt.
  Today's weather card offers Set home location without opening it automatically.
  Weather cannot be captured until home location is set; this tradeoff is agreed.

#### 5. Persist one-time behavior per account
- Store onboarding eligibility/completion in Supabase, with a local fallback for
  offline completion and later sync. Add a manually applied migration exempting
  existing accounts (including those with no plants) and making future accounts
  eligible automatically. Do not infer signup from login timestamps.
- New users enter only after an authenticated session. Skip, Later, and Go to
  Today permanently complete onboarding; updates/reinstalls/other devices respect
  server state. Offline completion cannot reach other devices until it syncs.
- Resume unfinished onboarding after interruption. Recover an already saved plant
  and show Done rather than creating a duplicate; handle save retries explicitly.
- Replay opens deliberately without clearing completion or changing existing plants.

#### 6. Connect Done, Today, and minimal Settings
- Share plant-card presentation between Done and Today using actual name, photo
  (or placeholder), optional species, watering information, and consistent status.
  Never force the example's Pothos / watered today / Thriving onto missing data.
  Keep Today changes limited to the shared presentation and unknown-history rules.
- Go to Today completes onboarding. Add another plant also completes onboarding,
  then opens normal creation; cancelling returns to Today.
- Add a minimal Settings screen accessible from Today with Enable watering
  reminders and Replay onboarding. A plant deliberately added during replay is
  a real record; replay preserves existing plants and completion status.

#### Approved implementation order and verification plan
1. Enable name-only creation, optional identification, editable species, and shared
   saving with photo-event persistence.
2. Handle unknown watering history consistently across Today and reminders.
3. Move permission requests behind explicit actions.
4. Add account-level gating, persistence, and interrupted-flow recovery.
5. Build the six screens, revised schedule example, and shared plant card.
6. Add Settings/replay and verify the complete journey. Wire the agreed Settings
   permission action when Settings is introduced; never leave an intermediate
   change broken or inaccessible.
- Verify signup, returning accounts with no plants, every skip, relaunch, failed
  saves/retries, account switching, permission denial, large text, screen readers,
  reduced motion, and iOS/Android. Run TypeScript checks for each relevant change.
- Measure the under-90-second target on the name-only path with a new user; optional
  upload/identification latency cannot be guaranteed. Check that users understand
  why logging helps, the limits of early advice, and where to log a watering.
- Assessment baseline: clean working tree and passing `npm run typecheck`. No app
  code, database changes, or deployments were made during assessment. Next: review
  this documentation diff, then obtain separate commit-message approval before
  committing; propose the first atomic implementation change afterward.

### Tester fix — Home weather pin (2026-09-05, from FEEDBACK #3)
- Sister's feedback: weather followed the phone, not the plants. Travel
  overwrote `profiles` coords and poisoned `plant_events.weather`.
- `profiles.latitude/longitude` is now a **home pin**, not last-known GPS.
  First successful write seeds it; later Today-screen opens do not overwrite.
- Today weather, event `captureWeather()`, and N3 advisor all read that pin.
  Explicit **Update** is the only overwrite: city search (Open-Meteo geocoding)
  or "Use current location". `resolveHomeCoords()` is the single first-write
  helper used by Today and event logging.
- UI: Today care-bridge card has "Weather at home" + Update. Sheet copy:
  "So we always remember your plants' home while you're away." Search works
  without GPS (usable while away). No new Settings screen. No migration.
- If a profile already has travel coords from before this change, they stay
  until Update is tapped once.
- Committed `8d61c73` on `dev/home-weather`. Local `npm run typecheck` and
  `git diff --check` pass. UI reviewed in Expo Go (iOS).
- **Pending:** open/merge the PR; rebuild the Android preview APK so sister
  gets the home pin (same rebuild already pending for FEEDBACK #2).

### Development workflow — Deno checks (2026-09-05)
- Synced main to `8436edb` after the documentation PR merge; working branch
  is `codex/deno-checks`.
- Added a separate `Deno check` job to `.github/workflows/ci.yml`, using Deno
  2.9.6 and `deno task check` from `supabase/functions`.
- Added `supabase/functions/deno.json`: checks every `*/index.ts`, uses the
  Deno dependency cache instead of app node_modules, and requires a frozen lockfile.
- Added generated `deno.lock` to record resolved dependency versions and integrity.
  To deliberately refresh it, run `deno check --frozen=false */index.ts` from
  `supabase/functions`, then review and commit the lockfile changes.
- Local verification: all five Edge Functions pass; the frozen `deno task check`,
  app `npm run typecheck`, and whitespace check pass. No function code changed.
- Deno was run locally through `npx --yes deno@2.9.6`; no app dependency added.
- Pending: Roberto's change review and separate commit-message approval, then
  push/PR and the first GitHub run. After it passes, require `Deno check` in
  main's branch protection alongside `Typecheck`.
- No functions executed or deployed; these are static checks only.

### Development workflow — first CI check (2026-09-05)
- Goal: a reliable app for real testers, with Google Play a possible later step;
  this is a learning side project, not a commercial launch plan.
- Collaboration approval workflow recorded in AGENTS.md (commit `bccd679`).
- Roberto reports configuring main branch protection to require PRs, with no
  required reviewer approval and no admin bypass. After the first successful CI
  run, he enabled required `Typecheck` status checks and up-to-date branches.
- CI implemented on `codex/typecheck-ci` (commit `1a7d79f`), including the earlier
  collaboration documentation commit. Roberto pushed and merged the PR manually.
- Added `npm run typecheck` (`tsc --noEmit`) and a GitHub Actions workflow on
  PRs targeting main and pushes to main: Node 24, `npm ci`, then typecheck.
- Workflow file: `.github/workflows/ci.yml`, displayed as `CI`, with a
  `Typecheck` job. This general CI workflow can host additional checks later.
- This checks app TypeScript only; Deno Edge Functions remain excluded.
- Local `npm run typecheck` and `git diff --check` passed. Roberto confirmed the
  GitHub CI run passed, including its clean dependency install.
- Local main fast-forwarded to `origin/main` at merge commit `d512a7f`.
  Follow-up documentation branch: `codex/ci-context`.
- First CI step complete. Deno checks, test backend, and deployment automation
  remain future steps; no deployment was performed as part of this change.

### Small win — Delete plant (2026-09-03, from FEEDBACK #2)
- Tester (sister) couldn't find a way to remove a plant — it didn't exist. Built it.
- `src/lib/plants.ts` — `deletePlant()`: deletes `plant_events`, then `plants`, then best-effort
  removes storage photos (profile + check-ins). `storagePathFromPublicUrl()` helper parses the
  public URL back to a bucket path.
- `PlantProfileScreen.tsx`: "Remove plant" button below timeline → destructive confirm Alert →
  delete → `navigation.goBack()`. `removing` loading state.
- **Migration `00006_delete_plant.sql`** — adds `ON DELETE CASCADE` to the `plant_events → plants`
  FK and a `plant-photos` storage DELETE policy. **Applied to Supabase 2026-09-03.**
- `npx tsc --noEmit` passes.
- **Verified end-to-end 2026-09-03** in iOS Simulator (Expo Go, launched via `npx expo start --ios --go`)
  + SQL checks: plant, events, journal entries, and storage photos all removed.
- **Pending:** rebuild the Android preview APK (`eas build --profile preview --platform android`)
  so the tester's device gets Remove plant **and** the home-weather pin (FEEDBACK #2 and #3).
  Pure JS/TS — no dev-client rebuild needed.

### What's done

#### M1 — Foundation (COMPLETE)
- Expo project initialized with TypeScript (blank-typescript template)
- Dependencies installed: @supabase/supabase-js, @react-navigation/native, @react-navigation/native-stack, react-native-screens, react-native-safe-area-context, expo-secure-store
- Supabase client configured with SecureStore for token persistence (`src/lib/supabase.ts`)
- DB migration file created (`supabase/migrations/00001_initial_schema.sql`) with plants + plant_events tables, RLS policies, and indexes
- Auth flow built: AuthScreen with email sign up / log in, toggle between modes
- App.tsx wired with React Navigation, auth state listener, conditional rendering (auth vs home)
- `.env` file created with Supabase credentials (gitignored)
- Supabase project created and linked (project ID: xsqklmpgibpznfbpuyxe)
- Migration run in Supabase SQL Editor — tables and RLS policies live
- Email confirmation disabled in Supabase Auth settings (for faster dev iteration)
- Auth flow tested end-to-end: sign up, log in, HomeScreen displays user email

#### M2 — Add Plant (COMPLETE)
- Installed expo-image-picker and expo-file-system
- Created TypeScript types (`src/types/index.ts`): Plant, PlantEvent, AIIdentificationResult
- Created Supabase Storage bucket `plant-photos` with RLS policies (run via SQL Editor)
- Created `identify-plant` Supabase Edge Function — calls Anthropic API (claude-sonnet-4) with vision, returns structured JSON
- Edge function deployed and ANTHROPIC_API_KEY set as Supabase secret
- Built AddPlantScreen with full flow: photo capture → upload → AI identification → form → save
- Photo upload uses XMLHttpRequest with FormData (only reliable method in React Native / Expo Go)
- HomeScreen updated with "Add Plant" button, fetches plants on focus, renders plant cards
- App.tsx updated with typed RootStackParamList, AddPlant modal screen
- tsconfig.json excludes `supabase/functions` (Deno types)
- Full flow tested end-to-end: photo → AI identification → save → plant appears on HomeScreen

#### M3 — Today Screen (COMPLETE)
- Installed expo-location for device GPS access
- Added `WateringStatus` and `WeatherData` types to `src/types/index.ts`
- Created `src/lib/watering.ts` — `getWateringStatus()` (date math comparing last_watered_at + frequency to today) and `daysSinceWatered()` helper
- Created `src/lib/weather.ts` — `fetchWeather()` calls Open-Meteo API, returns temperature/humidity/precipitation
- Created `src/lib/events.ts` — `logWatering()` inserts into `plant_events` and updates `plants.last_watered_at`
- Redesigned HomeScreen as Today Screen:
  - Header shows "Today" with formatted date (e.g. "Wednesday, June 3")
  - Weather widget at top — requests location permission, shows temperature/humidity/precipitation
  - Graceful fallback if location permission denied ("Location access needed for weather data")
  - Plant cards sorted by urgency — "water_today" first, then "check", then "ok"
  - Status badges: red "Water today", yellow "Check", green "OK"
  - "Last watered Xd ago" subtitle (or "Never watered")
  - One-tap "Water" button on cards needing attention — optimistic UI update, persists to Supabase
- TypeScript compiles cleanly (`npx tsc --noEmit` passes)

#### M4 — Plant Profile (COMPLETE)
- Added `PlantProfile: { plantId: string }` route to `RootStackParamList` (exported from App.tsx)
- Expanded `src/lib/events.ts` with `logEvent()` (generic event insert, updates `last_watered_at` when type is "watered") and `fetchPlantEvents()` (ordered by `created_at` desc)
- Created `src/screens/PlantProfileScreen.tsx`:
  - Hero plant photo with overlaid back button
  - Plant name, species, location, watering status badge (reuses STATUS_CONFIG pattern)
  - Care stats row: average watering interval (computed from watered event timestamps), event count last 30 days
  - Event timeline: FlatList with icon per event type, relative timestamps ("2h ago", "3d ago"), notes display
  - Fixed "+ Log Event" button at bottom opens Modal with event type picker (watered/fertilized/repotted/observation), optional notes TextInput, cancel/save actions
  - New events appear in timeline immediately after logging
- HomeScreen plant cards wrapped in `Pressable` — tapping navigates to PlantProfile with `plantId`
- HomeScreen navigation prop typed with `NativeStackNavigationProp<RootStackParamList, "Home">`
- TypeScript compiles cleanly (`npx tsc --noEmit` passes)
- Tested end-to-end: navigation, display, event logging, back navigation all working

#### M5 — Photo Check-In (COMPLETE)
- Added `AIPhotoAnalysisResult` type to `src/types/index.ts`
- Extended `logEvent()` in `src/lib/events.ts` with optional `photoUrl` and `aiAnalysis` parameters
- Created `analyze-plant` Supabase Edge Function (`supabase/functions/analyze-plant/index.ts`) — calls Anthropic API with vision for plant health analysis
- Added photo check-in flow to PlantProfileScreen:
  - "Photo Check-In" button next to "Log Event" at bottom of screen
  - Camera capture → upload to Supabase Storage → AI analysis via edge function
  - Analysis result modal: status badge (healthy/monitor/concern), observations, recommended action
  - Photo event with AI analysis saved to plant_events timeline
  - AI analysis displayed inline in event timeline with status badge
  - `parseAnalysis()` helper parses JSON ai_analysis from events
  - Loading state with "Analyzing your plant..." spinner
  - Error handling with Alert on failure
- TypeScript compiles cleanly (`npx tsc --noEmit` passes)

#### M6 — Polish (COMPLETE)
- Splash screen (`App.tsx`): replaced blank `return null` during auth loading with centered "PlantDiary" title and spinner
- Auth fix (`AuthScreen.tsx`): removed misleading "Check your email" alert (email confirmation is disabled)
- Empty state (`HomeScreen.tsx`): added "Welcome to PlantDiary" title, descriptive tagline, and prominent "Add Your First Plant" CTA button
- Error handling (`HomeScreen.tsx`):
  - `fetchPlants`: try/catch with error state and "Retry" button
  - `handleWater`: Alert on watering failure before reverting
  - Logout: confirmation dialog before signing out
- Error handling (`PlantProfileScreen.tsx`):
  - `fetchData`: try/catch with Alert on failure
  - `handleLogEvent`: Alert on failure (modal stays open for retry)
- Camera permission (`AddPlantScreen.tsx`): explicit `requestCameraPermissionsAsync()` before launching camera, alert if denied
- TypeScript compiles cleanly (`npx tsc --noEmit` passes)

#### N1 — Push Notifications (COMPLETE — verified end-to-end 2026-06-14)
- Installed `expo-notifications`, `expo-device`, `expo-constants`, `expo-dev-client`
- Created `src/lib/notifications.ts` — `registerForPushNotifications()`:
  - Lazy-requires `expo-notifications` inside the function (NOT at module top level — see "Root cause" below)
  - Early bail when `Constants.appOwnership === "expo"` (Expo Go) — logs and returns null
  - Checks for physical device (push tokens require it)
  - Creates Android notification channel for Android 13+ permission prompt
  - Requests notification permissions
  - Returns Expo push token or null
- App.tsx: after session is confirmed, registers for push and upserts token to `profiles` table
- Created `supabase/migrations/00002_push_tokens.sql`:
  - `profiles` table with `id` (FK to auth.users), `push_token`, `created_at`, `updated_at`
  - RLS policy: users can only access their own profile
  - Migration applied to Supabase (verified via REST API — 200 OK on /rest/v1/profiles)
- Created `supabase/functions/send-watering-reminders/index.ts`:
  - Uses service_role key to bypass RLS and read all profiles + plants
  - Mirrors `getWateringStatus()` logic from `src/lib/watering.ts`
  - For each user: computes which plants need water/check
  - Builds summary notification body (e.g. "Giorgio needs water today · Check on Fern")
  - Sends via Expo Push API (`https://exp.host/--/api/v2/push/send`) with batching (100 per request)
  - Deployed to Supabase (verified via `supabase functions list`)
- GitHub Actions workflow (`.github/workflows/watering-reminders.yml`), `SUPABASE_SERVICE_ROLE_KEY` secret added
- TypeScript compiles cleanly (`npx tsc --noEmit` passes)

#### Root cause discovered (2026-06-09)
- Symptom: app crashed with red error on login: `expo-notifications: Android Push notifications functionality was removed from Expo Go with the release of SDK 53. Use a development build instead`
- Cause: `expo-notifications` throws at module-load time in Expo Go on Android (SDK 53+). The `import * as Notifications from "expo-notifications"` at the top of `notifications.ts` was triggering this before any code ran.
- Fix: changed to lazy `require()` inside `registerForPushNotifications()`, gated behind `Constants.appOwnership === "expo"` early-return. App now boots cleanly in Expo Go (registration is a no-op there).
- Verified: confirmed via dev server log `LOG  Push notifications skipped: Expo Go does not support remote push since SDK 53` after login.

#### N2 — AI Learning, per-plant watering frequency (COMPLETE — verified end-to-end 2026-06-18)
- `src/lib/learning.ts` — `proposeFrequency(supabase, plant)`:
  - Fetches all `event_type = 'watered'` rows for the plant, ordered ascending.
  - Returns `null` when `< 5` waterings OR `plant.watering_frequency_days === null` OR `Math.round(median(intervals)) === current`.
  - Otherwise returns `{ proposed_days, current_days, median_days, count, confidence }`.
  - Confidence buckets are count-based for v1: `<5` low (filtered out), `5–9` medium, `≥10` high. Variance/IQR tightening deferred.
- `src/lib/events.ts` — `acceptFrequencyProposal(supabase, plantId, userId, proposal)`:
  - Inserts a `frequency_updated` `plant_event` with structured notes (`"Schedule updated 7 → 9 days (median 9.2d over 12 waterings, confidence medium)"`).
  - Updates `plants.watering_frequency_days` to the proposed value.
  - Awaits `captureWeather()` like every other event, so this row also carries N1.5 context for future N4 narratives. This is the ~1s latency the user sees on Update.
- `src/types/index.ts`: added `frequency_updated` to `PlantEvent.event_type` union and new `FrequencyProposal` type.
- `src/lib/logger.ts`: added `learning` tag.
- `PlantProfileScreen.tsx`:
  - Calls `proposeFrequency()` inside `fetchData()`, stores result in `proposal` state.
  - Renders "Schedule suggestion" card between care stats and timeline when `proposal && !proposalDismissed`. Shows median (1 decimal), count, current schedule, proposed schedule, and confidence badge.
  - `Keep` flips `proposalDismissed` for the current screen mount only — re-shows on next fresh navigation. No persistent dismissal yet (deferred until it proves annoying).
  - `Update` runs `acceptFrequencyProposal` → updates local `plant` state → clears proposal → refetches events. Timeline picks up the new `frequency_updated` row with the 📊 icon and "Schedule updated" label.
- Verified on device 2026-06-18: tapped Update on a plant proposal, observed ~1s delay (weather capture), `plants.watering_frequency_days` persisted, `frequency_updated` row appeared in `plant_events`.
- **No DB migration** — `event_type` is free text at the SQL layer. No edge function — pure client computation. **The personal model now exists**; N3+ can read from it.

#### N3 — Event-triggered Advisor (CODE-COMPLETE 2026-06-20 — NOT yet verified end-to-end)
- **v1 scope: heatwave trigger only** (decided this session). Humidity-drop trigger deferred — it needs structured species humidity-sensitivity we don't store yet (species is free text).
- **Coords source decision:** store last-known coords on `profiles` (vs per-event JSONB or client-side local notifications). The advisor cron runs server-side with no GPS, and the `weather` JSONB logged per event never captured lat/lon, so location can't be recovered from history.
- Migration `00004_profiles_coords.sql`: adds `latitude`, `longitude`, `coords_updated_at` to `profiles`. Existing "users own their profile" RLS covers the new columns; service_role bypasses RLS. **Must be run manually in Supabase SQL Editor.**
- `HomeScreen.tsx` `loadWeather()`: after getting GPS coords (it already does, for the weather widget), fire-and-forget upserts `{id, latitude, longitude, coords_updated_at}` to `profiles`. Merges without clobbering `push_token`. Weather display never blocks on it; failure only logs a warn. Added `log` import. `loadWeather` dep now `[session.user.id]`.
- `supabase/functions/send-advisor-tips/index.ts` (new): mirrors the `send-watering-reminders` skeleton (service_role, per-user loop, Expo Push batching, silent when nothing to say).
  - Constants: `FORECAST_WINDOW_DAYS = 3`, `PAST_DAYS = 7`, `HEATWAVE_DELTA_C = 5`.
  - `fetchForecast()`: Open-Meteo `daily=temperature_2m_max&past_days=7&forecast_days=4&timezone=auto`. Array has exactly `PAST_DAYS` leading entries → index 7 is today, 8–10 are the next 3 days. `recentAvgHigh` = avg of past 7; `upcomingMaxHigh` = max of next 3 (today excluded).
  - Heatwave = `upcomingMaxHigh − recentAvgHigh >= 5°C`. No heatwave → skip user silently (most uneventful days exit here).
  - `daysUntilWatering(plant)`: reads N2's learned `watering_frequency_days`. null when no frequency/last_watered (those are the watering reminder's job, not the advisor's). At-risk = due within 3 days or overdue.
  - Heatwave but nothing thirsty → still silent. Only pushes when both intersect.
  - Body is specific: `"Up to 32°C over the next 3 days (8° above usual). Giorgio and Fern will dry out faster than normal — check on them soon."` `joinNames()` handles 1 / 2 / >2 ("X, Y and N more").
- `.github/workflows/advisor-tips.yml` (new): daily cron `0 7 * * *` (1h before watering reminders at 08:00 so the two pushes don't collide). Reuses `SUPABASE_SERVICE_ROLE_KEY` secret + `workflow_dispatch` for manual test.
- TypeScript compiles cleanly (`npx tsc --noEmit`). Edge function is Deno (excluded from tsc).
- **Verification status (2026-06-20):**
  - ✅ Migration `00004` run in Supabase.
  - ✅ App opened with location granted → coords persisted to `profiles`.
  - ✅ `send-advisor-tips` deployed.
  - ✅ **Negative path verified live.** Called the function with the anon key (valid gateway JWT; function uses its own injected service_role internally) → `{"sent":0,"message":"No advisor tips today"}`. Critically this is NOT `"No eligible profiles"`, which proves: coords matched the `.not(...is null)` filter, push_token present, Open-Meteo forecast fetched OK, and the trigger then chose silence (no heatwave or no plant due within 3 days). Whole pipeline runs; silent-by-default contract works.
  - 🔲 **Positive path NOT yet confirmed** (deferred — "move on"). To prove a real push fires: temporarily set `HEATWAVE_DELTA_C = -100`, redeploy, `curl`, confirm notification on device, then revert. Requires a plant due within 3 days / overdue as the target.
  - ✅ Committed `626a948` + pushed to `origin/main`, so `advisor-tips.yml` cron is now armed (daily 07:00 UTC + manual `workflow_dispatch`).

#### N4 — Plant Journal View, no-AI half (DONE 2026-06-20 — verified on device, committed `0e392e2` + pushed)
- **Scope decision:** ship the no-AI half first (milestone feed + photo gallery — pure client computation from existing `plant_events`, no migration, no edge function, no API cost, testable in Expo Go). Claude monthly narrative is the next session.
- **Narrative persistence decision (for the follow-up, not built yet):** dedicated `journal_entries` table keyed by (plant_id, year-month), generated once per month and cached. Respects AGENTS "store AI responses", avoids re-billing per view, keeps the event timeline clean. (Rejected: storing as a `plant_event` — pollutes the timeline; regenerate-on-demand — re-bills + drifts.)
- `src/types/index.ts`: added `Milestone` and `JournalStats` types.
- `src/lib/journal.ts` (new, pure functions — no I/O):
  - `computeJournalStats(plant, events)`: days-with-plant (from `created_at`), counts of waterings/fertilizings/repottings/photos, and `scaresSurvived` (a `concern` photo-analysis later followed by a `healthy` one).
  - `computeMilestones(plant, events)`: anniversaries (7d/1mo/100d/6mo/1yr reached so far + yearly beyond), watering-count marks (10/25/50/100/200/365, dated at the crossing event), first feeding / first repot / first photo, each `frequency_updated` event (detail = the N2 "X → Y days" notes), and "Survived a scare" (concern→healthy recovery). Returns newest-first.
- `src/screens/PlantJournalScreen.tsx` (new): top bar + plant name, stats summary card ("N days with X" + counters), 3-column photo gallery (events with `photo_url`, newest first), milestone feed. Fetches plant + events via `fetchPlantEvents` on focus. Session prop unused for now (prefixed `_session`).
- `App.tsx`: added `PlantJournal: { plantId }` route + screen.
- `PlantProfileScreen.tsx`: "📖 Journal" button top-right (mirrors the back button) → navigates to PlantJournal. Bottom action bar (Photo Check-In / Log Event) left untouched to avoid crowding.
- TypeScript compiles cleanly (`npx tsc --noEmit`).
- Verified on device in Expo Go (no push needed). Narrative half (edge function + `journal_entries` migration) is the next session.

#### N4 — Plant Journal View, narrative half (DONE 2026-08-30 — verified in iOS Simulator)
- **Dev environment this session:** returned to the project after a ~2-month gap; set up the **iOS Simulator** (Xcode 26.6 + iOS runtime) as the laptop-based dev loop. Run with `npx expo start --go` then `i` — `expo-dev-client` otherwise forces a dev-build lookup that isn't installed. Added `ios.bundleIdentifier: com.robi29.plantdiary` to `app.json` (was missing; blocked simulator launch). Expo Go covers everything except push (fine for N4). Smoke-tested the whole app — boots and works after the gap.
- Migration `00005_journal_entries.sql` (**run manually in Supabase SQL Editor**): `journal_entries` table — `(id, plant_id FK cascade, user_id FK, period text 'YYYY-MM', narrative text, created_at)`, unique on `(plant_id, period)`, RLS "users own their journal entries", index on `plant_id`. Matches the persistence decision recorded in the no-AI-half section above.
- `supabase/functions/generate-journal/index.ts` (new, deployed): text-only Claude (`claude-sonnet-4-6`). Uses an **RLS-scoped client** (forwards the caller's `Authorization` JWT via `global.headers`, `auth.getUser()` for `user_id`) — not service_role. **Checks the cache first** (`journal_entries` row for the period) and returns it without calling Anthropic — never re-bills on re-view. Fetches that month's events (UTC month range `[start, nextMonth)`), builds a data-grounded prompt (counts, intervals, `weather` JSONB, `ai_analysis`), fence-strips + parses JSON `{ "narrative": string }`, inserts, returns `{ period, narrative, created_at, cached }`. Returns 400 if the month has no events.
- `src/types/index.ts`: added `JournalEntry` type (`period`, `narrative`, `created_at`).
- `src/screens/PlantJournalScreen.tsx`: replaced the placeholder "This month" card with a **Story** section — events grouped by UTC month (`created_at.slice(0,7)`, newest first). Per month: cached narrative if present, else a tap-to-generate affordance (POST to `generate-journal` with the user's access token); `BreathingMark` spinner while generating; errors via `Alert`. Wired the previously-unused `session` prop for the token.
- **Decision — manual generate button, not auto-on-open** (`docs/DESIGN.md` §5.3 floated auto-generation): keeps cost opt-in per CONTEXT's "don't re-bill" rule. `docs/DESIGN.md` permits an affordance either way.
- **`docs/DESIGN.md` §5.3 polish** (same session): month rendered as an editorial Spectral dateline (SemiBold 17); generate button switched to the §4 secondary-outline pattern (`surface` bg, `sageBorder`, radius `md`, forest 15); added an honest mono "Written {date}" footnote under each entry (uses stored `created_at`). Rest of the screen (segmented stats row, horizontal photo strip, milestone context) already conformed.
- Verified in Simulator: generated a real June narrative grounded in actual data (7 waterings, the N2 2→4-day schedule change, weather, the `monitor` photo check-in). TypeScript compiles cleanly (`npx tsc --noEmit`).

#### Housekeeping (2026-08-30)
- `AGENTS.md` model pin updated from the retired `claude-sonnet-4-20250514` to `claude-sonnet-4-6` (edge functions were already bumped in June; the rule was stale). Committed separately.

#### Edge function fixes (2026-06-18, deployed + verified)
- Both edge functions (`identify-plant`, `analyze-plant`) pinned the retired `claude-sonnet-4-20250514` snapshot. API returned 404, our wrapper rewrapped as 502. Bumped both to `claude-sonnet-4-6` (current stable Sonnet).
- Sonnet occasionally wraps structured output in markdown fences (` ```json …``` `) even with "respond ONLY with JSON" in the system prompt. Both functions now strip leading/trailing ` ``` `/` ```json ` before `JSON.parse` — fence-strip regex applied symmetrically in both files. Add this pattern to any new edge function that asks the model for JSON.
- Both fixes verified end-to-end on device after `supabase functions deploy analyze-plant && supabase functions deploy identify-plant`.
- `AGENTS.md` line 78 still says *"AI model: always `claude-sonnet-4-20250514`"* — stale rule, not yet rewritten.

#### Photo analysis modal UX polish (2026-06-18)
- Inline analysis block in the timeline was clamped to 3 lines with no expand affordance — user couldn't read full observations. Now a `Pressable`; tapping opens the existing photo-analysis modal with the full content. Added a "Tap to read more →" hint to make the affordance visible.
- Modal body wrapped in `ScrollView` with `analysisModalContent` capped at `maxHeight: "80%"`. Long observations + recommended action scroll within the sheet instead of pushing controls off-screen on smaller phones.
- Removed the bottom green "Done" bar (read as a confusing primary CTA on a read-only sheet). Replaced with a small 32×32 round `×` close button in the top-right of the modal header — light-green tint (`#f0f4ea`), dark-green glyph, 12pt `hitSlop`, accessibility label "Close". OS back gesture still dismisses via `onRequestClose`.
- **Pattern worth reusing:** read-only info sheets get a top-right `×`, not a bottom CTA bar. Actionable modals (e.g. Log Event) keep the Cancel/Save row because there's a real commit action.

#### N1.5 — Weather column on plant_events (COMPLETE — verified end-to-end 2026-06-14)
- Migration `00003_plant_events_weather.sql`: `alter table plant_events add column weather jsonb;`. Existing rows NULL = "not yet attempted" baseline.
- `src/lib/location.ts` — `getCurrentCoordsOrNull()`. Requests foreground permission if not granted, returns null on any failure. Live GPS per event (Balanced accuracy ≈ <1s on warm cache).
- `src/lib/events.ts` — private `captureWeather()` orchestrates location + fetchWeather, logs result, returns `WeatherData | null`. Both `logWatering` and `logEvent` await it and pass `weather` into the insert. Event always saves, weather is silently NULL on any failure (PRD Principle 1: context cannot be backfilled, but losing the event itself is worse).
- `src/types/index.ts` — `PlantEvent.weather: WeatherData | null`.
- Verified on device 2026-06-14 16:07: observation logged → `[weather] Captured for event {humidity:62, precipitation:0, temperature:16.2}` → row persisted with that JSONB in `plant_events.weather`.
- **Calendar gate cleared.** Day 30 north-star moment is now ~30 days from this point for any plant added now; existing plants will have it from when they get their first post-N1.5 event.

### Session 2026-06-14 — N1 verified end-to-end

- Dev build #2 (Android APK with FCM config) installed on physical device.
- Metro connected via `npx expo start --dev-client`.
- Login → OS permission prompt → Allow → registration succeeded silently.
- Token persisted to `profiles` (userId `77f930ea-e552-486a-ab27-f5338bec1e33`, token `ExponentPushToken[u1H7cNNDSK3MieH60S-An0]`).
- Direct Expo Push API test landed on device.
- `send-watering-reminders` edge function fired via curl with service_role key → `{"sent":1,"total_users":1}` → notification *"Calla needs water today"* arrived → confirms context-aware payload (PRD §7 N1 promise).
- Non-fatal `expo-notifications` WARN observed twice during registration: `"fetch failed: Fetch request has been canceled"` — internal Expo server token-sync retry. Token retrieval still succeeded. Not a blocker; revisit only if it recurs in field use.

### Dev tooling added this session

- `src/lib/logger.ts` — tagged, timestamped logger (`log.info/warn/error("push"|"auth"|"weather"|"ai"|"events"|"nav"|"app", message, data?)`). Wired into `notifications.ts` and `App.tsx` push-registration path. Replaces scattered `console.log`. Pure JS — no native rebuild.
- `app.config.js` — extends `app.json` to let `GOOGLE_SERVICES_JSON` env var override the local Firebase config path during EAS builds. Local default still `./google-services.json`.

### Data cleanup this session

- Orphan plant `Calla` id=`6fcac1f8-ed09-4bbf-99b9-2cfe97def1b9` was owned by an unknown auth user `0bb661bf-cbaf-4457-99b8-ef4a20b9a0c8` (likely from a discarded test signup before email confirmation was disabled). Reassigned to current user `77f930ea-…` via direct SQL update so the edge function had a real overdue plant to push about. The orphan account itself may still exist in `auth.users` — not yet cleaned.

### Phase 3 (deferred) — Sentry crash tracking

Plan agreed: install `@sentry/react-native` + Expo plugin, wire DSN, trigger EAS build #3. Skipped this session in favour of shipping N1.5 first (calendar-gating). Sentry account/DSN not yet created.

### Build #1 history (kept for posterity)

- Build #1 succeeded but failed at runtime: `Unable to get Firebase Messaging instance ... Default FirebaseApp is not initialized`.
- Fix applied before build #2: Firebase project `plantdiary-b4b24` + `google-services.json` in root (gitignored) + FCM V1 service account uploaded to EAS Credentials + `android.googleServicesFile` in `app.json`.

### Files in project root (gitignored)
- `google-services.json` — Firebase Android client config
- `plantdiary-b4b24-firebase-adminsdk.json` — FCM V1 service account key (sensitive — admin-level Firebase access)
- `.env` — Supabase credentials

### Strategic principles (2026-06-09 — revised after roadmap review)

1. **Context cannot be backfilled.** Every signal we don't log today (weather, light, time-of-day) is permanently lost training data. Default to silent rich logging — recording is near-free, missing data is forever.
2. **The personal model precedes the advice.** AI advice built on species defaults is what we are differentiating against. Build the learning loop (N2 — AI Learning) before the advisor (N3 — Event-triggered Advisor).
3. **Honest AI is structural, not cosmetic.** Render confidence as numbers and error bars that tighten with data, not as prose disclaimers. Silence beats padding.
4. **Differentiation compounds.** Prefer features boring on day 1 and uncanny on day 90.

### Revised roadmap (supersedes prior N1–N5)

Build order, not user-facing priority. Full rationale in PRD §7.

- **N1 — Push notifications (context-aware payloads).** ✅ Complete (verified 2026-06-14). Payload body reads from user data ("Calla needs water today"). Next iteration: weather-aware payload bodies once N1.5 lands.
- **N1.5 — Weather column on `plant_events`.** ✅ Complete (verified 2026-06-14). `weather` JSONB populated by `captureWeather()` on every `logEvent`/`logWatering`. Day 30 moment is now calendar-counting from here.
- **N2 — AI Learning (per-plant watering frequency).** ✅ Complete (verified 2026-06-18). Median-based proposal, count-based confidence, structural honesty (numbers not prose), no silent change. Personal model now exists.
- **N3 — Event-triggered Advisor.** 🟡 Code-complete (2026-06-20), pending end-to-end verify. v1 = heatwave trigger only. New `send-advisor-tips` edge function + `advisor-tips.yml` cron + coords on `profiles`. Surfaces only when forecast + plant state intersect; silent otherwise. Reads N2's learned `watering_frequency_days`. See N3 section above for pending manual steps.
- **N4 — Plant Journal View.** ✅ Complete. No-AI half (2026-06-20): milestone feed + photo gallery + stats, client-computed from `plant_events`. Narrative half (2026-08-30): monthly Claude narrative via `generate-journal` edge function + cached `journal_entries` table, tap-to-generate, `docs/DESIGN.md`-aligned Story section. See both N4 sections above.
- **N5 — Slow-drift detector.** Replaces the cut 1–10 health score. Compares latest photo to 4–6 week rolling baseline; direction + evidence, no scalar.
- **Small wins (parallel):** plant ID correction loop ("this isn't right" affordance); care stats milestone cards.
- **Cut:** 1–10 health score (fake precision, violates honest-AI). Daily-cadence advisor (forces padding). **Shared Plants / multi-user ownership (cut 2026-06-18 — keeping app single-user).**

### North star: the Day 30 moment

30 days after a plant is added, app surfaces a single full-screen card: side-by-side first/latest photo, the user's actual watering interval vs species default, a weather sparkline of the dryest week, and a proposed frequency update with confidence label. Full spec in PRD §7.1. Every roadmap item ladders up to this convergence.

### Immediate next action

**N4 is complete.** Tester fix FEEDBACK #3 (home weather pin) is committed on
`dev/home-weather` (`8d61c73`); PR not opened yet (`gh` not installed locally).

The two most natural product next steps:

1. **N5 — Slow-drift detector** (the last major piece before the Day 30 card). Compare the latest photo against a 4–6 week rolling baseline; surface direction + evidence, no scalar score. Replaces the cut 1–10 health score. Depends on accumulated photo check-ins.
2. **N3 positive-path test** (quick, but needs a physical device — push doesn't fire in the Simulator or Expo Go): set `HEATWAVE_DELTA_C = -100`, redeploy `send-advisor-tips`, curl, confirm a real notification on device, then revert. Negative path already verified live (see N3 section).

After N5, the ingredients exist to assemble the **Day 30 moment** full-screen card (first/latest photo, actual vs species interval, weather sparkline, frequency proposal with confidence).

**Then, future N3 expansion:**
- Humidity-drop trigger — blocked on structured species humidity-sensitivity (species is free text today). Needs a species-care lookup or a flag captured at add-time.
- Weather-aware N1 watering-reminder payloads (the "next iteration" noted under N1).
- Defer until real triggers fire: weather-trend-aware adjustment to the N2 proposal itself (recompute median against same-season historicals). Needs more `weather` data accumulated first.

Phase 3 (Sentry) still queued — wire alongside next native-deps change to avoid an extra rebuild.

**Open follow-ups from 2026-06-18 not yet acted on:**
- Persistent dismissal for the N2 proposal card (only matters if "Keep" → re-show on next mount proves annoying in real use).
- Optimistic UI on the N2 Update button (~1s weather-capture latency is visible but harmless).
- `AGENTS.md` line 78 model-pin rule wording — currently pins a now-retired snapshot.
- Photo check-in: model bump + JSON fence-strip both deployed and verified.

**Architectural decision deferred (2026-06-18):** AI workflows stay in Supabase Edge Functions (Deno) through N3-N5. After N5 verified end-to-end, migrate `analyze-plant`, `identify-plant`, and the N3 advisor to a Python backend in a `backend/` subfolder of this repo: `uv` + FastAPI + Anthropic Python SDK + Pydantic v2 + prompt caching, hosted on Fly.io. Supabase keeps auth/DB/storage/push cron. Backend stateless v1; client still writes events. (Originally gated on N3-N6 ship; N6 Shared Plants cut 2026-06-18, so the trigger moves up to N5.) Do not relitigate the stack — full rationale in memory `project_python_backend_deferred.md`.

### Dev workflow

**Primary workflow — EAS dev client (required from N1 onwards because of push):**
1. EAS dev build APK is installed on physical Android device (one-time per native-deps change).
2. Start Metro: `npx expo start --dev-client`
3. Open the installed PlantDiary dev build app on phone → scan QR / enter URL.
4. JS/TS edits hot-reload over Wi-Fi. Native features (push, camera, location) work because the dev build is a real native binary.
5. Both phone and Mac must be on the same Wi-Fi (LAN). Mac IP via `ipconfig getifaddr en0`.

**When to rebuild the dev client (`eas build --profile development --platform android`):**
- New native module added (anything with `ios/` or `android/` folders — e.g. a new `expo-*` package with native code).
- `app.json` plugins, permissions, or package identifier changed.
- Expo SDK upgraded.
- NOT required for pure JS/TS changes, edge function changes, DB migrations, or AI prompt tweaks.

**Fallback — Expo Go** (`npx expo start`, scan QR with Expo Go from Play Store):
- Works for everything EXCEPT push notifications (registration is a no-op).
- Faster iteration when you don't need to test push.
- Acceptable for N2 (AI advisor) and N4 (journal view) since those don't need push.

**Debugging logs from device:**
- JS `console.log` appears in the Metro terminal (the one running `expo start`).
- Native errors (rare) need `adb logcat` (Android) or Xcode Console (iOS).
- Claude Code can monitor `expo start` output in background via the Monitor tool when collaborating live.

### Key decisions made
- Using `expo-secure-store` for auth token persistence on native (falls back to default on web)
- Using `EXPO_PUBLIC_` prefix for env vars (Expo convention for client-side access)
- Auth uses email/password only for MVP (no Google OAuth yet)
- Email confirmation disabled for development
- Navigation uses native stack navigator
- Color scheme: green tones (#2d5016 primary, #f8faf5 background)
- Photo upload: React Native's `fetch`/`Blob`/`ArrayBuffer` APIs don't work for file uploads in Expo Go. Using `XMLHttpRequest` + `FormData` with file URI directly against Supabase Storage REST API is the only reliable approach.
- Edge function base64 conversion: `String.fromCharCode(...spread)` causes stack overflow for large images. Must use a for loop instead.
- `supabase.functions.invoke` swallows error details on non-2xx. Using direct `fetch` to the functions endpoint gives better error visibility.
- Supabase Edge Functions use Deno runtime — excluded from project tsconfig to avoid type conflicts.
- Watering logic: simple date math (`last_watered_at + watering_frequency_days` vs today). No AI recommendations yet (deferred to M5).
- Weather: displayed as context only, does not factor into watering logic yet (deferred to M5).
- Weather is for the plant home pin on `profiles` (`latitude`/`longitude`), not live GPS. First write seeds it; Today does not overwrite on travel. Update (city search or current GPS) is the only explicit change. Event weather and N3 read the same pin.
- Open-Meteo API: free, no API key needed. Forecast: `https://api.open-meteo.com/v1/forecast?latitude=X&longitude=Y&current=temperature_2m,relative_humidity_2m,precipitation`. Place search: `https://geocoding-api.open-meteo.com/v1/search?name=...`
- `RootStackParamList` exported from App.tsx so screens can import it for typed navigation props
- PlantProfileScreen uses a Modal for event logging (no external dependencies)
- `logEvent()` is the generic version; `logWatering()` kept for backward compatibility with HomeScreen's one-tap water flow
- Photo check-in reuses the same XHR upload pattern as AddPlantScreen
- `analyze-plant` edge function receives photo_url, plant info, and previous events for context-aware analysis
- Analysis results stored as JSON string in `plant_events.ai_analysis` column
- Push token stored in `profiles` table, upserted on each app launch (handles token refresh)
- `send-watering-reminders` edge function uses service_role to bypass RLS
- Expo Push API used for delivery — no Firebase/APNs config needed in dev (Expo handles routing)
- **Expo Go SDK 53+ does NOT support remote push notifications on Android.** `expo-notifications` throws at module load if push APIs touched. Always lazy-require `expo-notifications` and gate behind `Constants.appOwnership !== "expo"`. Dev build (EAS) required to test push end-to-end.
- Android package name: `com.robi29.plantdiary` (permanent identifier for Play Store)
- EAS `development` profile uses APK + internal distribution + dev client — install once on device, then load JS from local Metro via `npx expo start --dev-client`

### Project structure
```
plantdiary/
├── App.tsx                  # Root: typed navigator + auth state + splash screen, exports RootStackParamList
├── src/
│   ├── lib/
│   │   ├── supabase.ts      # Supabase client config
│   │   ├── logger.ts        # log.info/warn/error(tag, message, data?) — tagged JS logger
│   │   ├── location.ts      # getCurrentCoordsOrNull(); getHomeCoords()/saveHomeCoords()/resolveHomeCoords() — home pin on profiles
│   │   ├── notifications.ts # registerForPushNotifications() — Expo push token
│   │   ├── watering.ts      # getWateringStatus(), daysSinceWatered()
│   │   ├── weather.ts       # fetchWeather(); searchPlaces() — Open-Meteo forecast + geocoding
│   │   ├── events.ts        # logWatering()/logEvent()/acceptFrequencyProposal() — silently capture weather; fetchPlantEvents()
│   │   ├── learning.ts      # proposeFrequency() — median-interval N2 proposal, count-based confidence
│   │   └── journal.ts       # computeMilestones()/computeJournalStats() — N4 milestone feed + stats (pure)
│   ├── components/
│   │   └── HomeLocationSheet.tsx # Today: set home pin via city search or current GPS
│   ├── screens/
│   │   ├── AuthScreen.tsx    # Sign up / log in
│   │   ├── HomeScreen.tsx    # Today Screen: weather + watering status + tappable plant cards
│   │   ├── AddPlantScreen.tsx # Photo → AI ID → save plant
│   │   ├── PlantProfileScreen.tsx # Plant details, care stats, event timeline, log event, photo check-in
│   │   └── PlantJournalScreen.tsx # N4: stats summary + photo gallery + milestone feed (no-AI half)
│   └── types/
│       └── index.ts          # Plant, PlantEvent, WateringStatus, WeatherData, AIIdentificationResult, AIPhotoAnalysisResult
├── supabase/
│   ├── functions/
│   │   ├── identify-plant/
│   │   │   └── index.ts      # Edge function: Anthropic vision API (plant ID)
│   │   ├── analyze-plant/
│   │   │   └── index.ts      # Edge function: Anthropic vision API (health analysis)
│   │   ├── send-watering-reminders/
│   │   │   └── index.ts      # Edge function: daily push notifications via Expo Push API
│   │   └── send-advisor-tips/
│   │       └── index.ts      # Edge function (N3): heatwave advisor, silent unless forecast+plant intersect
│   ├── migrations/
│   │   ├── 00001_initial_schema.sql
│   │   ├── 00002_push_tokens.sql  # profiles table + pg_cron schedule
│   │   ├── 00003_plant_events_weather.sql  # adds weather jsonb to plant_events
│   │   └── 00004_profiles_coords.sql  # adds latitude/longitude/coords_updated_at to profiles (N3)
│   └── storage-setup.sql     # Bucket + RLS for plant-photos
├── .github/
│   └── workflows/
│       ├── watering-reminders.yml  # Daily cron (08:00 UTC) → send-watering-reminders
│       └── advisor-tips.yml        # Daily cron (07:00 UTC) → send-advisor-tips (N3)
├── app.json                 # Expo config (incl. android.package, eas.projectId)
├── app.config.js            # Wraps app.json; allows GOOGLE_SERVICES_JSON env override for EAS
├── eas.json                 # EAS build profiles: development (APK + dev client), preview, production
├── docs/                    # PRD, design system, tester feedback, and workflow guide
├── .env                     # Supabase credentials (gitignored)
└── CONTEXT.md               # This file
```
