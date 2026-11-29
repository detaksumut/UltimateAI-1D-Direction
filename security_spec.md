# Security Specification — JINI Daily Market Direction

## 1. Data Invariants
1. Every `forecasts/{forecastId}` document must belong to a verified authenticated user (`ownerId == request.auth.uid`) and only target `XAUUSD` or `BTCUSDT`.
2. `preLondonSnapshot`, `ownerId`, `instrument`, `tradingDate`, `sessionBoundary`, and `createdAt` are strictly immutable after document creation. London-New York monitoring updates cannot overwrite `preLondonSnapshot`.
3. Terminal state locking: once `status == 'EVALUATED_EOD'`, no further updates are allowed on the forecast document.
4. Every document ID (`forecastId`, `userId`) must match `^[a-zA-Z0-9_\\-]+$` and be `<= 128` characters.
5. `monitoringUpdates` array is strictly bounded to `<= 10` items and checked for element type when non-empty.
6. Every `createdAt` and `updatedAt` timestamp must match `request.time`.

## 2. Dirty Dozen Adversarial Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Create**: Create `/forecasts/f_1` without `request.auth`.
2. **Unverified Email Write**: Create `/forecasts/f_2` with `email_verified: false`.
3. **Identity Spoofing**: Create `/forecasts/f_3` with `ownerId: "victim_uid"` while authenticated as `"attacker_uid"`.
4. **Shadow Ghost Field**: Create `/forecasts/f_4` including extra `"isVerified": true` field not in schema.
5. **Invalid Instrument Expansion**: Create `/forecasts/f_5` with `instrument: "EURUSD"` (only `XAUUSD` and `BTCUSDT` allowed).
6. **Pre-London Tampering on Update**: Update `/forecasts/f_6` trying to modify `preLondonSnapshot.direction` during London-NY session.
7. **Post-Evaluation Mutation**: Update `/forecasts/f_7` when `existing.status == "EVALUATED_EOD"`.
8. **ID Poisoning**: Create `/forecasts/${"A".repeat(300)}` exceeding 128 chars or containing `$` / `/`.
9. **Array Exhaustion**: Update `/forecasts/f_8` with `monitoringUpdates` containing 15 objects (`> 10` limit).
10. **Timestamp Backdating**: Create `/forecasts/f_9` with `createdAt` in the past (`!= request.time`).
11. **Cross-Tenant List Scraping**: List `/forecasts` without filtering `where('ownerId', '==', auth.uid)`.
12. **Bridge Config Cross-User Write**: Write `/bridgeConfigs/other_user_uid` while signed in as `"attacker_uid"`.
