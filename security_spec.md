# Firestore Security Spec — MovieStream BD Analytics

## Data Invariants
1. `deviceSessions/{deviceId}` contains anonymous device telemetry only (no email, phone, IP, or PII). Only verified admins (`mdsiraj76@gmail.com` or `admins/{uid}`) may read, list, or delete records.
2. Client creates/updates on `deviceSessions/{deviceId}` must match path `{deviceId}`, satisfy exact schema keys (`hasAll` + `hasOnly`), enforce `request.time` timestamps, preserve immutable `deviceId`, `platform`, and `firstSeenAt`, and bound numeric counter increments to `+1` per request.
3. `downloadEvents/{eventId}` is strictly append-only (`allow create` with `createdAt == request.time`, `allow update: if false`, `allow get, list, delete: if isAdmin()`).
4. `admins/{uid}` is readable only by the matching verified user or an existing admin, and writable only by an existing admin.
5. `test/{docId}` allows single-doc `get` solely when `docId == 'connection'` for startup connectivity checks; all other paths fall through to default-deny.

## Dirty Dozen Rejection Targets
1. Non-admin `get` or `list` on `/deviceSessions` -> `PERMISSION_DENIED`
2. Non-admin `get` or `list` on `/downloadEvents` -> `PERMISSION_DENIED`
3. Unverified email claiming admin email (`email_verified == false`) -> `PERMISSION_DENIED`
4. Shadow field injection (`{ ..., isAdmin: true }`) on `deviceSessions` create -> `PERMISSION_DENIED`
5. Shadow field injection on `deviceSessions` update -> `PERMISSION_DENIED`
6. Forged client `lastSeenAt` or `firstSeenAt` not matching `request.time` -> `PERMISSION_DENIED`
7. Oversized ID poisoning (> 128 chars or invalid characters in `{deviceId}`) -> `PERMISSION_DENIED`
8. Counter inflation attack (`sessionsCount: 99999` or `+50` jump on update) -> `PERMISSION_DENIED`
9. Mutating immutable `platform` or `firstSeenAt` on `deviceSessions` update -> `PERMISSION_DENIED`
10. Updating or tampering with an existing `downloadEvents/{eventId}` -> `PERMISSION_DENIED`
11. Self-promotion by creating `/admins/{uid}` as a non-admin -> `PERMISSION_DENIED`
12. Deleting `/deviceSessions/{deviceId}` or `/downloadEvents/{eventId}` as a non-admin -> `PERMISSION_DENIED`
