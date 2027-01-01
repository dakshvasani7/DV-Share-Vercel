LANTERN LOCAL SHARE

This is the simple same-Wi-Fi edition. It does not use Vercel, Redis, cloud upload, or an account.

WINDOWS
1. Unzip the folder.
2. Double-click start_windows.bat. The first launch installs the small QR-code dependency if needed; Python 3.10 or newer is required.
3. The host page opens on the computer. Leave the terminal window open.
4. Connect your phone to the same Wi-Fi and scan the QR shown on the computer screen.
5. The host approves the phone. Choose the recipient, then choose files or a folder. The receiver sees the transfer and taps Save.

MAC / LINUX
1. Install Python 3.10 or newer.
2. In Terminal, open this folder and run: ./start_unix.sh
3. Open the host page on the computer and scan its QR from each phone/computer on the same Wi-Fi.

Each device can join from its browser. PC-to-PC, PC-to-phone, and phone-to-phone transfers work in the same room. For phone-to-phone, the host computer is the local transfer hub: files go over Wi-Fi to the host and then to the selected phone. Nothing is uploaded to the internet. Keep the host computer and terminal running until the transfer finishes.

The host can approve devices, set an optional PIN, and open the received folder. Files are stored on the host PC in received/. Other devices save received files using their browser's Save button. Folder paths are kept in the list.

If Windows Firewall asks, allow Python on your private network. Guest Wi-Fi that blocks device-to-device access will not work. After the QR dependency is installed, transfers work without internet.
