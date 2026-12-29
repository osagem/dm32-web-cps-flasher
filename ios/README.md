# DM32 CPS for iPhone and iPad (experimental)

This native WKWebView shell bundles the existing English DM32 CPS editor, not an independently guessed codeplug format.
File import/export and offline editing use the same editor as the website, and downloads are handed to the iOS share
sheet by `mobile/ios-export.js`. There is no iOS USB-serial implementation for programming cables and WKWebView does
not provide Web Bluetooth, so radio connections on iOS are limited to files; use Android or a desktop browser for USB
or BLE connections to the radio.

## Use

Open the app, edit a codeplug or import a backup file, and export the result through the share sheet. Read and export a
backup before editing. Use a desktop browser or the Android app to read from or write to the DM-32UV over USB or BLE.

## GitHub Actions and TestFlight

Create an explicit App ID and an App Store Connect app record from the web portal:

- Platform: iOS
- Suggested name: DM32 CPS
- Bundle ID: io.github.donttellmeimcute.dm32cps
- SKU: DM32-CPS-IOS-001

Generate an Apple Distribution certificate, a matching App Store Connect provisioning profile for that Bundle ID,
and an App Store Connect team API key. Put secrets in the GitHub environment `testflight` (prefer protection rules
and limit deployment branches; do not send secrets in chat or commit them).

Required secrets:

| Secret | Contents |
|---|---|
| APPLE_TEAM_ID | Your Apple Developer Team ID |
| APPLE_CERTIFICATE_BASE64 | Base64 of the Apple Distribution p12 |
| APPLE_CERTIFICATE_PASSWORD | Password used for the p12 |
| APPLE_PROVISIONING_PROFILE_BASE64 | Base64 of the matching App Store Connect mobileprovision |
| APPSTORE_API_KEY_ID | App Store Connect team key ID |
| APPSTORE_ISSUER_ID | App Store Connect issuer ID |
| APPSTORE_API_PRIVATE_KEY | Raw PEM text from AuthKey_*.p8 |

From Windows/WSL use `base64 -w 0 distribution.p12 | clip.exe` and
`base64 -w 0 profile.mobileprovision | clip.exe` and paste each into the correct secret.

CI first builds the Android APK and the unsigned iOS Simulator app. After the branch is reviewed and merged, run
the Mobile CPS workflow manually with publish_testflight=true on main. This archives, signs, exports and uploads
the build to App Store Connect; processing, export-compliance declarations and adding the build to a TestFlight group
remain subject to Apple and account settings. No production credentials are needed for PR builds.

The editor can handle radio privacy settings and encrypted backups. Review Apple's encryption/export-compliance
questions accurately for your distribution; no automatic claim of exemption is made.

No physical radio or iPhone has been tested by CI. Test file import, editing and share-sheet export on an actual
iPhone or iPad before recommending the beta.
