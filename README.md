# DV Share

Lightweight PC ↔ phone transfer app. Files are sent directly over WebRTC, with no cloud upload and no recompression.

```bash
npm install
npm run dev
```

On Windows, install Node.js once from https://nodejs.org/, extract the ZIP, and double-click `START-DV-SHARE.bat`. It installs, builds, and opens the desktop app automatically. For browser mode, double-click `START-DV-SHARE-WEB.bat` and open `http://localhost:5173`.

The `.bat` file does not create an APK. To create the Android APK, install Android Studio, open the project, run `npm run android:init`, then in the generated `android` folder run `./gradlew assembleDebug`. The APK will be in `android/app/build/outputs/apk/debug/app-debug.apk`.

Windows: `npm run build:win` (requires Windows/Wine and Electron Builder). Android: `npm run android:init`, then `npm run android:open` (requires Android Studio/SDK).
