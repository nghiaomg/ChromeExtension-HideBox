<p align="center">
  <img src="icons/icon128.png" width="96" height="96" alt="HideBox icon">
</p>

<h1 align="center">HideBox</h1>

<p align="center">
  Point at anything on a web page and click to hide it.<br>
  HideBox remembers your choices for each site.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4" alt="Manifest V3">
  <img src="https://img.shields.io/badge/Chrome-114%2B-555555" alt="Chrome 114 or later">
  <img src="https://img.shields.io/badge/license-MIT-2ea44f" alt="MIT license">
</p>

![Hiding a banner, three ads, a video frame, a newsletter box and a cookie bar, leaving a clean article](docs/images/demo.gif)

## Contents

- [Features](#features)
- [Installation](#installation)
- [Usage](#usage)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Privacy and permissions](#privacy-and-permissions)
- [How it works](#how-it-works)
- [Known limitations](#known-limitations)
- [Development](#development)
- [Roadmap](#roadmap)
- [Changelog](#changelog)

## Features

### See what will disappear before you click

The element under your pointer is covered in a red film, along with everything else the same rule would hide. A label shows what it is and how big it is. Use `↑` and `↓` to widen or narrow the selection.

![Three sponsored cards highlighted together while picking](docs/images/picker-preview.png)

### Hide one, or all of them

When a rule would match more than one element, HideBox asks first. While you pick, your clicks land on HideBox instead of the page, so selecting an ad or a link doesn't open it.

![The control bar asking whether to hide just this element or all three](docs/images/picker-choose.png)

### Keep the page clean on every visit

Hidden items are saved per site and applied again each time you come back, including to content that loads later.

![A news page before and after hiding the ads, newsletter box and cookie bar](docs/images/before-after.png)

### Manage everything from the toolbar

Each item has a readable name, a miniature showing where it was on the page, and a switch to bring it back. Click a name to rename it. The popup follows your system's light or dark theme.

![The HideBox popup in light and dark themes](docs/images/popup.png)

### Pause, undo and start over

Pause HideBox on a site for 5, 15 or 60 minutes; hiding resumes by itself when the time is up. A removed item can be restored right away, and removing everything asks for confirmation.

![The popup while paused, after removing an item, and with nothing hidden](docs/images/popup-states.png)

### Also included

- **Subdomains:** optionally apply a site's items to all of its subdomains.
- **Export and import:** back up every site to a JSON file, or move it to another browser. Import shows what the file contains and asks before replacing your data.

## Installation

HideBox isn't on the Chrome Web Store yet, so load it unpacked. It needs Chrome 114 or later.

1. Clone the repository:

   ```bash
   git clone https://github.com/nghiaomg/ChromeExtension-HideBox.git
   ```

2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the `ChromeExtension-HideBox` folder.
4. Pin HideBox to the toolbar, then reload any tabs that were already open.

**Updating:** pull the latest code, click the reload icon on the HideBox card in `chrome://extensions`, then reload your tabs. Data saved by older versions is converted automatically.

## Usage

1. Click the HideBox icon, then **Pick an element to hide**, or press `Alt+X`.
2. Point at what you want gone and click it. It's hidden and saved at once.
3. Keep picking. **Undo** brings back the last item.
4. Press **Done** or `Esc` to finish.

To change something later, open the popup on that site:

| To | Do this |
| --- | --- |
| Show an item again | Turn its switch off |
| Rename an item | Click its name, type, press `Enter` |
| Delete an item | Click the trash icon (**Undo** appears briefly) |
| Delete all items for the site | Click **Remove all** and confirm |
| Stop hiding for a while | Choose a time next to **Pause** |

## Keyboard shortcuts

| Shortcut | Where | Action |
| --- | --- | --- |
| `Alt+X` | Any website | Start or stop picking |
| `Alt+Z` | Any website | Pause the site for 15 minutes, or resume |
| `↑` / `↓` | While picking | Select wider / narrower |
| `Enter` | While picking | Hide the highlighted element |
| `Shift` + click | While picking | Hide the surrounding element |
| `Ctrl+Z` or `Ctrl+U` | While picking | Undo the last item |
| `Esc` | While picking | Cancel the question, or finish |

On macOS, `Cmd` also works for undo. You can change `Alt+X` and `Alt+Z` at `chrome://extensions/shortcuts`.

## Privacy and permissions

HideBox makes no network requests and has no analytics.

It stores the hostnames where you hid something and, for each item, a CSS selector, its position and a name. The name can include up to 40 characters of the element's visible text. This lives in `chrome.storage.sync`, so **with Chrome sync on, Chrome may sync it through your Google account**. To move items between computers reliably, use export and import.

| Permission | Why it's needed |
| --- | --- |
| Access to all sites | Hide elements on whichever sites you choose |
| `storage` | Save your items and the pause state |
| `scripting` | Load HideBox into tabs that were open before it was installed |
| `tabs`, `activeTab` | Read the current site's hostname and talk to the page |
| `alarms` | Clean up after a pause ends |

## How it works

### Choosing a selector

HideBox builds a CSS selector for what you pick, preferring the most stable option available:

1. A unique `id`
2. Attributes such as `data-*`, `name`, `role` or `aria-label`
3. A combination of class names
4. The element's path in the page
5. Its position among siblings

Values that look generated, such as hashes and timestamps, are skipped.

### Storage

Each site has its own key, `site:<hostname>`. Chrome limits sync storage to 8 KB per key and 100 KB in total, which is roughly **36 items per site and 450 overall** with short selectors, and fewer with long ones. HideBox tells you when a limit is reached.

### Project structure

```text
background/background.js       Service worker: shortcuts, script injection, data migration
content/content-script.js      Picker logic, applying saved items, pausing
content/picker-ui.js           In-page interface, isolated in a Shadow DOM
content/selector-generator.js  Builds selectors and readable names
content/element-hider.js       Hides matches and watches for new content
content/overlay.css            Styles applied to the page's own elements
popup/                         Toolbar popup
shared/store.js                The only code that reads and writes saved items
icons/                         icon.svg and the PNG sizes Chrome uses
docs/images/                   Screenshots for this README
```

## Known limitations

- Chrome doesn't allow extensions to change `chrome://` pages or the Chrome Web Store.
- Content inside an iframe can't be picked separately. Hide the whole frame instead.
- Parts inside a web component's shadow root can't be picked separately either.
- Elements that look alike but share only class names are usually hidden one at a time.
- If a site changes its layout, a saved item may stop matching. Delete it and pick the element again.

## Development

There is no build step and there are no dependencies. Load the folder unpacked, and after editing, reload the extension and the page you're testing.

```bash
npm run validate   # check that manifest.json parses
npm run pack       # create hidebox-extension.zip (needs the zip command)
```

Contributions are welcome: fork the repository, create a branch, and open a pull request. Please report bugs in [GitHub Issues](https://github.com/nghiaomg/ChromeExtension-HideBox/issues).

## Roadmap

- [ ] Score selectors by how stable they are
- [ ] Ready-made templates for popular sites
- [ ] Rules that depend on screen size
- [ ] Filtering by text content and attributes
- [ ] Rule groups (ads, social, navigation)
- [ ] Firefox and Edge support
- [ ] Sync through Google Drive or Dropbox
- [ ] Sharing rules between users

## Changelog

### 1.2.0

- Redesigned popup, in-page picker and icon, with a dark theme
- Interface is now in English
- Each site is stored separately instead of sharing a single 8 KB key
- `Enter` now hides the highlighted element, `Alt+Z` also resumes, and `Ctrl` + click was removed
- Fixed the confirmation dialog that couldn't be clicked when a selector matched several elements
- Fixed hiding an iframe saving HideBox's own overlay instead
- Fixed rules that stopped working after leaving the picker
- Fixed one `Ctrl+U` undoing several items

### 1.1.0

- Confirmation before applying a broad selector
- Better compatibility with Tailwind CSS
- Better error handling and notifications

### 1.0.0 (2025-08-25)

- First release: element picker, per-site rules, iframe protection, export and import, snooze

## License

Released under the [MIT License](LICENSE).
