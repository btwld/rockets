# Changelog

## Unreleased

### Changed

- **Breaking:** Node `^22.14.0 || >=24.11.0` is the minimum supported runtime
  (was `>=20.19.0`). Upgrade Node before updating.

## 0.1.0-alpha.4 - 2026-12-29

### Security

- `FirebaseSessionCookieAdapter` declares itself a cookie adapter and reports
  the session cookie it authenticated with, so core enforces CSRF on its
  writes. **Breaking:** an app using it fails the boot unless the built-in
  `CsrfGuard` is registered globally after `AuthServerGuard`.

## 0.1.0-alpha.3 - 2026-09-23

### Release preparation

- No changes in this package; released in lockstep with
  `@concepta/rockets-core` `0.1.0-alpha.3`.

## 0.1.0-alpha.2 - 2026-09-17

### Documentation

- This package's README examples are complete files, compiled, booted and
  probed by `yarn docs:check`; the published `0.1.0-alpha.1` tarball carried
  the previous text, which npm cannot replace in place.

## 0.1.0-alpha.1 - 2026-09-16

### Release preparation

- Package manifest set to `0.1.0-alpha.1`; registry publication is
  pending.

### Changed

- Synchronous `defineFirebaseAuth()` options are now flat
  (`defineFirebaseAuth({ firebaseApp })`); asynchronous wiring remains the
  explicit `{ forRootAsync }` variant.
- Node.js 20.19 is the minimum supported runtime: the build is CommonJS and
  loads the ESM Nest 12 / `@concepta/nestjs-*` 8 line through `require(esm)`
  (Node 20.18 fails with `ERR_REQUIRE_ESM`; `engines` says `>=20.19.0`).

## 1.0.0-alpha.0

- Initial public alpha release of the Firebase auth adapter.
