# RDrop Google Play Store Release Checklist

## 1. Automated Verification Gates
- [ ] `bun run quality` (`bunx tsc --noEmit && bun test`) passes 100% with >= 85% coverage.
- [ ] `bun run bundle:web` exports Expo Web assets, passes the offline external-URL audit, and syncs into `modules/local-server/android/src/main/assets/web/`.
- [ ] `bunx expo prebuild --platform android` generates Android project cleanly.
- [ ] `./gradlew test` executes all Kotlin tests (`PathSanitizerTest`, `HttpServerEngineTest`, `StreamingMemoryTest`, `RangeDownloadTest`, `CancelTransferTest`, `DiscoveryCodecTest`, `ZipStreamFolderTest`, `ResumeServerTest`, `AuthFilterTest`).

## 2. Android Release Build & ProGuard/R8
- [ ] Configure release signing keystore (`android/app/build.gradle` + `gradle.properties`).
- [ ] Verify `modules/local-server/android/proguard-rules.pro` keeps `LocalServerModule` and `TransferForegroundService`.
- [ ] Build signed App Bundle: `cd android && ./gradlew bundleRelease`.

## 3. Offline Compatibility Matrix
- [ ] Airplane Mode + Wi-Fi only (no internet route): Start Sharing -> QR Scan -> PIN/Secret Pair -> Approval Modal -> Bidirectional Upload/Download + Text.
- [ ] Android Mobile Hotspot -> PC connected directly to phone hotspot.
- [ ] Large file (`1 GB+`) streaming transfer with screen locked for >= 10 minutes.
- [ ] Browser compatibility: Chrome, Firefox, Edge, Safari.

## 4. Play Console Declarations
- [ ] Data Safety form: "No data collected, no data shared."
- [ ] Foreground service declaration (`dataSync`): user-initiated local-network file transfer.
- [ ] Link [PRIVACY_POLICY.md](file:///home/rudraksh/rsync/doc/PRIVACY_POLICY.md) on Play Console listing.
