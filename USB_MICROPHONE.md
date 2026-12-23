# Using a USB microphone

LumaLab records from any input the system exposes, including class-compliant USB microphones and audio interfaces.

## Connect

- **USB-C phones:** plug the mic in directly (USB-C cable) or through a USB-C → USB-A adapter.
- **Micro-USB phones:** use a USB **OTG** adapter. The phone must support USB host mode (most Android 8+ phones do; LumaLab shows `usbHost` support in **Settings → Audio engine**).
- Bus-powered mics that draw a lot of current may need a powered hub or an adapter with power pass-through.

## Select it in LumaLab

1. Plug the mic in. In the Android app you'll see a toast such as *"Audio input connected: <name>"* (from the native `AudioManager` device callback).
2. In **Studio**, tap the mic icon on a voice track (or **Settings → Recording → Default input**).
3. Pick the device — USB devices are marked **USB ·**. The Android app also lists every input Android reports with its type (USB, USB headset, built-in mic, Bluetooth …) and supported sample rates.
4. Set **Input gain** so the meter peaks in the yellow and never lights the red clip LED. Turn on **Monitor** (with headphones) to hear yourself through the track's effects.
5. Choose **Mono** or **Stereo** (stereo only if the device provides two channels).

Many Android phones also route the default input to a USB mic automatically as soon as it is connected, so recording with "System default" usually picks it up too.

## Disconnects and reconnects

- If the mic is unplugged **while recording**, LumaLab stops, keeps the audio captured up to that moment as a take, and tells you.
- When the same device comes back (matched by name), it is selected again automatically.

## Sample rate and channels

The audio engine runs at the device's default rate (usually 48 kHz) unless you pick 44.1/48 kHz in **Settings → Audio engine**; the browser/WebView resamples the mic if its native rate differs. LumaLab disables echo cancellation, noise suppression and automatic gain so you get the raw signal.

## Known limitations

- Not every Android device supports every USB audio configuration (multi-channel interfaces may expose only their first two inputs; some phones only support 48 kHz).
- The Android app records through the WebView audio path, not Oboe/AAudio, so latency depends on the phone. Use **Settings → Latency compensation** if takes land late.
- In a desktop browser, device names appear only after microphone permission is granted. Some mobile browsers expose only a single "default" input — use the Android app for full device selection.
- Bluetooth headset mics work but are low-quality (8–16 kHz) and add latency; prefer USB or wired.
