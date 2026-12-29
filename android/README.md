# DM32 CPS & Flasher for Android

The app bundles the website from this repository and uses a USB OTG programming cable through `SerialBridge`.
It requires Android 8.0 or later. Saved files go to Downloads/DM32; on Android 8 and 9 they stay in the app's own
Downloads folder.

The editor opens at `en/codeplug/index.html`. Android WebView does not provide Web Bluetooth, so connect to the
DM-32UV over USB in the app, or use Chrome on the phone for the BLE adapters.

## Build

With JDK 17 or later and Android SDK 36 configured, run from this folder:

```sh
./gradlew assembleDebug
```

On Windows, use `gradlew.bat`. The APK is written to `app/build/outputs/apk/debug/app-debug.apk` and is signed for
testing. The build copies the site from the parent folder into the APK.

## Check the insets on a device

```sh
./gradlew assembleDebug assembleDebugAndroidTest
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb shell am instrument -w io.github.donttellmeimcute.dm32cps.test/io.github.donttellmeimcute.dm32cps.WindowInsetsTest
adb uninstall io.github.donttellmeimcute.dm32cps.test
```

The check opens the app and validates the status bar space, camera cutout and keyboard insets on Android 11 or later.
It does not write to the radio.
