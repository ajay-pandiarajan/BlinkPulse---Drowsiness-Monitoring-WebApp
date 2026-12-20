# BlinkPulse – Live Drowsiness / Eye-Blink Rate Monitor

A minimal web app that watches your eyes through the webcam and tells you when you are
getting drowsy. Everything runs **in your browser**. No video is uploaded anywhere.

ECE mini project · Computer vision + embedded alert (optional Arduino buzzer)

## Features

- Real-time blink counting and **blink rate per minute**
- **PERCLOS** (percentage of time the eyes are closed in the last 60 s)
- Continuous **eye-closure timer** with a drowsiness alarm (sound + vibration on phones)
- **Alertness index** (0 to 100, heuristic) built from PERCLOS and current eye closure
- Status: Alert, Tired, Drowsy
- Per-user **auto calibration** (3 s) and adjustable sensitivity
- **Export session as CSV** for graphs and reports
- Optional **Arduino / ESP32 buzzer** over Web Serial (Chrome / Edge desktop)
- Keeps the screen awake while monitoring (where supported)

### Interface

- Nothing-OS-inspired dot-matrix widgets: dial meters, dot bars, live eye-openness waveform
- macOS-style grouped list for controls and settings
- Transparent glass navigation dock with the project name, theme toggle and a social **Connect** popover
- Responsive: dock moves to the bottom on phones and tablets
- Light and dark theme (follows the system, toggle in the dock)
- Red + purple accent palette with an ambient glow that follows the pointer
- Interactive touches: tile tilt and spotlight, button ripples, magnetic Start button, toasts, scroll reveal
- Extra breakpoints for small phones, tablets and landscape phones

### Keyboard shortcuts

| Key | Action |
|---|---|
| `S` | Start / stop monitoring |
| `C` | Recalibrate |
| `R` | Reset counters |
| `M` | Mute / unmute alarm |

## How it works

```
Webcam -> MediaPipe Face Landmarker (478 landmarks)
       -> Eye Aspect Ratio (EAR)
       -> Blink detection, blink rate, PERCLOS, closure time
       -> Decision logic -> Alarm / Serial (UART) -> Arduino buzzer
```

**EAR** for each eye, using 6 landmarks p1..p6:

```
EAR = ( |p2 - p6| + |p3 - p5| ) / ( 2 * |p1 - p4| )
```

EAR drops towards 0 when the eye closes. During calibration the app takes your own open-eye
EAR as the baseline and treats `EAR < baseline x sensitivity (0.72)` as closed.

| Rule | Default |
|---|---|
| Blink | eyes closed 0.06 s to 0.8 s, then reopen |
| Drowsy | closed >= 1.5 s continuously, or PERCLOS >= 20 % |
| Tired | PERCLOS >= 10 %, or blink rate < 8 or > 30 per min (after 20 s) |
| Alertness index | `100 x (1 - 0.7 x PERCLOS/20% - 0.3 x closure/alarm delay)` |

Tune the values in the `CFG` object at the top of `app.js`.

## Run locally

The camera only works on **HTTPS or localhost**, so do not open `index.html` by double-clicking.

```bash
python -m http.server 8000      # or: npx serve .
```

Open <http://localhost:8000> and press **Start**.

## Deploy

### Vercel (recommended)

1. Push this repo to GitHub.
2. On [vercel.com](https://vercel.com) choose **Add New -> Project** and import the repo.
3. Set **Project Name** to `blinkpulse`, **Framework Preset** to `Other`, leave build settings empty.
4. Deploy. The site is served at `https://blinkpulse.vercel.app` if the name is free.

`vercel.json` already sets the camera permission headers.

### GitHub Pages

**Settings -> Pages -> Source: GitHub Actions**. The workflow in `.github/workflows/pages.yml`
deploys on every push to `main`.

### Upload to GitHub

```bash
git init
git add .
git commit -m "BlinkPulse: drowsiness and blink monitor"
git branch -M main
git remote add origin https://github.com/<your-username>/<repo-name>.git
git push -u origin main
```

## Customising the social links

Open `index.html` and edit the four `<a class="pop-link">` entries inside `#connectPop`.
The GitHub entry points to `https://github.com/` as a placeholder, replace it with your profile URL.

## Optional hardware: Arduino buzzer

Click **Arduino** in the Controls list (shown only in browsers that support Web Serial).
The app sends `D\n` when drowsy and `A\n` otherwise, at 9600 baud.

```cpp
const int BUZZER = 8;

void setup() {
  pinMode(BUZZER, OUTPUT);
  Serial.begin(9600);
}

void loop() {
  if (Serial.available()) {
    char c = Serial.read();
    if (c == 'D') digitalWrite(BUZZER, HIGH);
    if (c == 'A') digitalWrite(BUZZER, LOW);
  }
}
```

Wiring: buzzer (+) to pin 8, buzzer (-) to GND. Close the Arduino Serial Monitor first,
only one program can use the port at a time.

## Tips for good accuracy

- Face the camera with even lighting. Avoid a bright window behind you.
- Keep the camera at eye level, about 40 to 80 cm away.
- Spectacles with glare reduce accuracy. Tilt the screen slightly or soften the light.
- Press **Recalibrate** if you move or change lighting.
- Adjust **Blink sensitivity** if blinks are missed or over-counted.

## Project structure

```
index.html                   Markup, icon sprite, dock, widgets
style.css                    Nothing-OS-style design system
app.js                       Detection logic and UI
vercel.json                  Vercel headers
.github/workflows/pages.yml  GitHub Pages deployment (optional)
```

## Tech

- [MediaPipe Tasks Vision](https://developers.google.com/mediapipe/solutions/vision/face_landmarker) (Face Landmarker, loaded from CDN)
- Vanilla JavaScript (ES modules), no build step
- Web Audio, Web Serial, Screen Wake Lock (optional, where supported)

## Fonts

Body text uses the system stack, which renders **SF Pro** automatically on Apple devices.
SF Pro is Apple-licensed and cannot be redistributed in a public repo, so other platforms fall
back to [Inter](https://rsms.me/inter/). Numbers and headings use [Doto](https://fonts.google.com/specimen/Doto),
an open-source dot-matrix font (loaded from Google Fonts).

## Limitations

- Not a medical or safety-certified device. Do not rely on it while driving.
- Accuracy drops in low light, with sunglasses, or with extreme head angles.
- First load needs internet to fetch the model and library from CDN.

## License

MIT, see [LICENSE](LICENSE).
