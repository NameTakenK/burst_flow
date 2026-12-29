<div align="center">

<img src="extension/icon128.png" width="80" alt="">

# Burst Flow

**Queue a spreadsheet of prompts in Google Flow and get every image saved to the folder and filename you chose.**

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest_V3-1a5fd0)
![Chrome 120+](https://img.shields.io/badge/Chrome-120%2B-1a5fd0)
![No dependencies](https://img.shields.io/badge/runtime_dependencies-0-2a9d4a)
[![License: MIT](https://img.shields.io/badge/license-MIT-2a9d4a)](LICENSE)
![Status: alpha](https://img.shields.io/badge/status-alpha-orange)

**English** | [한국어](README.ko.md)

<img src="docs/screenshot.png" width="380" alt="Burst Flow side panel with a finished job, its preview and a skipped job">

</div>

> [!WARNING]
> **Alpha.** Burst Flow has been tested against a mock of the Flow page, not yet against a live Flow account. Start with the three prompts in `sample.xlsx`.

Generating 100 images in Flow by hand means pasting 100 prompts, waiting 100 times, then downloading and renaming 100 files. Burst Flow does it from one list.

## Features

- **Spreadsheet in, named files out.** Load `.xlsx` or CSV, or paste cells straight from Excel.
- **Image settings.** Choose the model, 1K/2K, aspect ratio and image count. Burst Flow applies them in Flow and checks that they took effect before generating.
- **Original size.** Saves the original image rather than the on-screen thumbnail.
- **Runs in the background.** Close the side panel and it keeps going. You get a notification when it finishes or stops.
- **Multiple job lists.** Keep separate lists, each with its own remaining jobs, model, resolution, ratio and image count, and switch between them when no run is active.
- **Edit as you go.** Edit, skip or regenerate individual jobs, even during a run.
- **Paced.** Randomized gaps, long breaks and a daily cap keep requests from bunching up.
- **Stops when it should.** CAPTCHAs, unusual-activity warnings and usage limits halt the run.
- **Result sheet.** Export status and saved file paths as a CSV that you can load again.

## Installation

Burst Flow is not on the Chrome Web Store. Load it from source:

1. [Download the ZIP](https://github.com/NameTakenK/burst_flow/archive/HEAD.zip) and extract it, or clone the repository:
   ```sh
   git clone https://github.com/NameTakenK/burst_flow.git
   ```
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the `extension` folder.
4. In Chrome's download settings, turn off **Ask where to save each file before downloading**. Otherwise a dialog appears for every image.

After updating the extension, reload the Flow tab.

## Quick start

The interface is in Korean, so each label is given with its translation.

1. Open a project in [Google Flow](https://flow.google.com) and sort the media newest first. Burst Flow closes the agent panel and turns Agent mode off for you.
2. Click the Burst Flow icon to open the side panel.
3. Under **연결 점검** (Connection check), click **점검** (Check).
4. Under **이미지 설정** (Image settings), click **Flow에서 목록 읽기** (Read options from Flow), then choose your settings.
5. Click **엑셀/CSV 파일** (Excel/CSV file) and select `sample.xlsx`.
6. Click **시작** (Start).

Keep the Flow tab open, ideally in its own window, and don't generate anything else in that project during a run. If a hidden tab shows no result, Burst Flow brings it to the front.

## Job list format

| 순서 | 프롬프트 | 폴더 | 파일명 |
|---|---|---|---|
| 1 | A red apple on a white table | fruit/red | apple |

This row is saved as `Downloads/fruit/red/apple.png`.

| Column | Accepted headers include | If empty |
|---|---|---|
| Order | `순서`, `order`, `no` | Row position |
| Prompt | `프롬프트`, `prompt` | Error |
| Folder | `폴더`, `folder`, `path` | `Downloads` |
| Filename | `파일명`, `filename`, `name` | Order number, such as `001` |

- With a header row, columns can be in any order. Without one, use the order above.
- Folders are always inside `Downloads`. Chrome does not let extensions save to absolute paths.
- The file extension follows the actual image type, and existing files are never overwritten.
- Several images per prompt are saved as `apple_1`, `apple_2` and so on.
- Only the first sheet of an `.xlsx` file is read.

## Pacing and limits

| Setting | Default |
|---|---|
| Gap between prompts | 45–120 seconds, random |
| Long break | 5–12 minutes, every 8–12 prompts |
| Daily cap | 100 prompts |
| Result timeout | 240 seconds |

At these defaults, 100 prompts take about four hours.

| When Flow shows | Burst Flow |
|---|---|
| An unusual-activity warning | Stops and blocks restarts for 30 minutes, or 24 hours if it happens again within a day |
| A "too quickly" notice | Waits 10, 20, then 40 minutes and retries the same prompt |
| A CAPTCHA or a usage limit | Stops |
| Three failures in a row | Stops |

> [!IMPORTANT]
> Pacing reduces load. It does **not** guarantee that your account won't be restricted. Burst Flow does not solve CAPTCHAs or bypass limits. Check that your use complies with Google's terms, and use it at your own risk.

## Troubleshooting

| Status | Meaning | What to do |
|---|---|---|
| **실패** (Failed) | Flow refused or failed the prompt | Edit it, or regenerate |
| **확인 필요** (Needs checking) | The prompt may have been sent, but the result is unknown | Look in Flow before regenerating, to avoid paying twice |
| **저장 실패** (Save failed) | The image exists but wasn't saved | Click **시작** (Start) to retry only the download |

**The prompt box or button isn't found.** Flow's page may have changed. Set them by hand under **연결 점검** (Connection check). If that doesn't help, click **진단 정보 복사** (Copy diagnostics) and [open an issue](https://github.com/NameTakenK/burst_flow/issues) with the result. It describes the page structure and leaves out your prompts and account details.

**Flow ignores the automatic click.** Turn on **실제 마우스 클릭 사용** (Use real mouse click). Burst Flow then clicks through Chrome's debugger API, which shows a "started debugging this browser" banner during each click. Don't dismiss it, and don't minimize the Flow window. This is off by default; decide for yourself whether the account risk is acceptable.

**Applying settings fails.** Turn off **시작할 때 Flow에 적용** (Apply to Flow on start), set everything in Flow yourself, and enter the same image count in Burst Flow.

## Privacy

Burst Flow has no server, analytics or third-party code. Your job list and settings stay in Chrome's local extension storage, and prompts are sent only to Google Flow.

| Permission | Used for |
|---|---|
| Access to Flow sites | Entering prompts and reading results |
| `downloads` | Saving images |
| `storage` | Keeping the job list and settings |
| `debugger` | Clicking the generate button, only when real mouse click is on |
| `scripting`, `sidePanel` | Working with the Flow page and showing the panel |
| `alarms`, `power`, `notifications` | Resuming, keeping the computer awake and alerting you |

## Development

There is no build step. Edit the files in `extension/` and reload the extension.

| File | Role |
|---|---|
| `background.js` | Owns the queue; generates, paces and downloads |
| `content.js` | Reads and operates the Flow page; all page selectors live here |
| `panel.js` | Side panel interface |
| `lib.js` | Pure functions for parsing, filenames, pacing and image matching |
| `xlsx.js` | Minimal `.xlsx` reader |

Run the tests with Node.js 22. The end-to-end tests also need Playwright and OpenSSL, and use a local mock page, never the real Flow.

```sh
node --test tests/lib.test.mjs
node tests/e2e.mjs normal
```

Other scenarios: `multi`, `blocked`, `timeout`, `video`, `scroll`, `busy`, `quota`, `moved`, `excel`, `recover`, `killgen`, `noclass`, `agent`, `ignored`, `trusted`, `lists`.

Bug reports and pull requests are welcome.

## License

[MIT](LICENSE) © 2026 NameTakenK

---

Burst Flow is an independent project. It is not affiliated with or endorsed by Google. Google Flow and Chrome are trademarks of Google LLC.
