# Pluto Cartridge

**The most refined way to protect your characters.**

Pluto Cartridge is a local-first Chrome Manifest V3 browser extension for storing, versioning, editing, and filling AI character cards, lorebooks, personas, and user notes across character-editing web pages — without requiring an account.

- **Chrome Web Store:** [Pluto Cartridge (`khilgjpdfgilloiiffjcpfhmajkkahgo`)](https://chromewebstore.google.com/detail/pluto-cartridge/khilgjpdfgilloiiffjcpfhmajkkahgo)
- **Product Page & Live Demo:** [thepluto.dev/extension](https://thepluto.dev/extension)
- **License:** [GNU AGPL v3.0 (`AGPL-3.0-only`)](./LICENSE)

---

## Why Pluto Cartridge?

Creators frequently draft long character prompts, lorebooks, and personas directly inside web forms where an accidental overwrite or tab refresh can wipe hours of work. Pluto Cartridge keeps your originals as versioned **Cartridges** inside your browser's local storage and lets you fill or restore forms in one click.

### Core Capabilities

- **Local-First Vault (No Account Required):** Stores characters, lorebooks, personas, user notes, custom fields, and version histories locally in `chrome.storage.local` with standard JSON export/import.
- **Universal Form Auto-Detection:** Recognizes character-editing fields (name, summary, description, system prompt, first message, example chats, tags, lorebook rows) on arbitrary web forms without hardcoding third-party site selectors.
- **Popup & Side Panel Workspace:** Shared React 19 UI (`380×600` popup and docked Chrome Side Panel) with an in-place cartridge editor, click-to-copy rows, custom fields, and revision history.
- **Safe Fill & Instant Undo:** Dispatches native input/change events for React-controlled editors, never clicks publish/submit/draft buttons, and shows an in-page toast with one-click undo that restores previous field values.
- **Optional Pluto Sync:** Users who want cloud sync can connect a personal API key to `https://thepluto.dev` via Bearer token auth.

---

## Security & Permission Model

Pluto Cartridge follows a strict least-privilege MV3 design:

- **Permissions:** `activeTab`, `storage`, `scripting`, `unlimitedStorage`, `sidePanel`
- **Host Permissions (Store Build)** — Chrome grants access to HTTP and HTTPS pages. The inline script runs in the top frame outside Pluto and its subdomains. It offers a picker beside eligible focused fields and a local save prompt on supported forms.
- **No Silent Submissions:** Guarded controls (publish, save, submit, delete) are explicitly blocked from automated clicks.
- **Reproducible Builds:** The store bundle strips all local machine paths and verifies build hygiene automatically.

---

## Repository Layout

```text
├── src/
│   ├── background.ts          # MV3 service worker, storage, message routing
│   ├── pageRunner.ts          # Active-tab inspect / fill / undo / toast runner
│   ├── domEngine.ts           # Deterministic field extraction, fill, and undo
│   ├── koreanAutoDetect.ts    # Universal Korean/general form field detector
│   ├── universalLorebook.ts   # Inline lorebook form detector & picker bridge
│   ├── localVault.ts          # Local-first vault, revisions, JSON export/import
│   ├── cartridgeEdit.ts       # Cartridge editor drafts & custom fields
│   ├── popup/                 # Popup entry (380x600)
│   ├── sidepanel/             # Side panel entry
│   └── ui/                    # Shared React 19 UI components & styles
├── shared/extension/          # Shared types, limits, and first-party form maps
├── _locales/                  # en (default) & ko manifest summaries
├── assets/ & fonts/ & icons/  # Brand silhouette SVG, subset fonts, PNG icons
├── test/                      # Vitest unit & synthetic DOM integration suite
├── build.mjs                  # esbuild MV3 bundler (--store, --zip)
└── manifest.json              # Chrome MV3 manifest
```

---

## Development & Verification

Requires **Node.js 22+**.

```bash
# Install dependencies
npm install

# Type-check
npm run typecheck

# Run test suite
npm test

# Build development extension into dist/
npm run build

# Build Chrome Web Store bundle (restricts API connections to production)
npm run build:store

# Build and pack dist/ into pluto-cartridge-<version>.zip
npm run build:zip
```

### Optional browser checks

Build the store bundle first. With Chrome installed, run these checks from the repository root. They load `dist/` in a temporary headless profile and serve synthetic forms locally. The creator check writes its results to the supplied path.

```sh
npm install --no-save --package-lock=false playwright@1.66.0
node test/lab/neutral-creator.cjs "${TMPDIR:-/tmp}/creator-report.json"
node test/lab/neutral-inline.cjs
node test/lab/ui-flow.cjs
```

To load locally in Chrome:
1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the generated `dist/` directory.

---

## 한국어 요약

**Pluto Cartridge**는 가입 없이 내 브라우저 로컬 금고에 캐릭터, 로어북, 페르소나, 유저 노트를 버전별로 보관하고, 웹 편집 화면에 클릭 한 번으로 채우고 되돌릴 수 있는 **AGPL-3.0 오픈소스 Chrome MV3 확장**입니다.

- **로컬 우선 · 무가입:** 계정 연결 전에는 사용자·작품 데이터의 외부 전송이 0바이트이며(공개 자사 폼 규격 버전의 정적 조회 제외), 표준 JSON 내보내기/가져오기를 지원합니다.
- **범용 폼 자동 감지:** 별도 사이트 종속 지도 없이도 다양한 편집 화면의 칸을 자동으로 인식하고, 등록·임시저장 버튼은 절대 누르지 않습니다.
- **웹페이지 접근 권한** — HTTP와 HTTPS 페이지에서 동작합니다. 플루토와 하위 도메인을 제외한 최상위 화면에서 입력 칸을 선택하면 불러오기 메뉴를 제공하고, 지원하는 양식에서 저장 여부를 묻습니다.
- **라이선스 및 상표권 고지:** 소스코드는 `AGPL-3.0`을 따르나, `Pluto`·`Pluto Cartridge` 명칭과 로고·브랜드 아트워크(`assets/brand/`, `icons/`)에 대한 상표권은 라이선스에 포함되지 않습니다(`AGPL-3.0` 제7조 e항).

---

## Third-Party Notices & License

- Extension source code: **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** — see [LICENSE](./LICENSE).
- **Trademarks & Brand Assets (`AGPL-3.0` Section 7(e)):** The open-source license covers source code only and does **not** grant any trademark rights or permission to distribute modified or forked builds under the **Pluto** or **Pluto Cartridge** names, logos, or brand artwork (`assets/brand/`, `icons/`).
- Bundled third-party software & font subsets (React MIT, Pretendard & Manrope SIL OFL 1.1): see [THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt).
