// Everything HideBox draws on the page: the red film, the control bar and toasts.
// It all lives in a Shadow DOM, so page CSS can't reach it and it can't leak into the page.
const HIDEBOX_CSS = `
.layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
    font: 13px/1.4 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
    color: #fff;
    -webkit-font-smoothing: antialiased;
}
[hidden] { display: none !important; }

/* Takes every mouse action instead of the page, even over iframes and disabled buttons */
.catcher {
    position: absolute;
    inset: 0;
    pointer-events: auto;
    cursor: crosshair;
}

.film {
    position: absolute;
    background: rgb(212 22 60 / 0.3);
}
.film.main {
    background: rgb(212 22 60 / 0.38);
    outline: 2px solid #d4163c;
    box-shadow: 0 0 0 3px rgb(255 255 255 / 0.85);
}
.film.leaving {
    background: #d4163c;
    animation: leave 0.26s ease-out forwards;
}
@keyframes leave {
    to { opacity: 0; }
}

.tag {
    position: absolute;
    padding: 2px 7px 3px;
    background: #d4163c;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
}

.bar {
    position: absolute;
    left: 50%;
    bottom: 16px;
    transform: translateX(-50%);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 4px;
    box-sizing: border-box;
    width: max-content;
    max-width: calc(100% - 24px);
    padding: 6px;
    border-radius: 10px;
    background: #1c1a20;
    box-shadow: 0 0 0 1px rgb(255 255 255 / 0.22), 0 6px 20px rgb(0 0 0 / 0.28);
    pointer-events: auto;
}
.bar.top { top: 16px; bottom: auto; }

.text {
    margin: 0;
    padding: 0 10px 0 8px;
    max-width: 440px;
}
/* Fixed width, so the buttons stay put when the text changes */
.picking .text { width: 270px; box-sizing: border-box; }

button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 10px;
    border: 0;
    border-radius: 6px;
    background: none;
    color: inherit;
    font: inherit;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
}
button:hover { background: rgb(255 255 255 / 0.14); }
button:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
button:disabled { color: #8b8794; background: none; cursor: default; }
button.solid { background: #fff; color: #1c1a20; }
button.solid:hover { background: #dedbe3; }
button.solid:focus-visible { outline-color: #1c1a20; outline-offset: -4px; }
button.film-btn { background: #d4163c; }
button.film-btn:hover { background: #b51233; }
kbd { font: 11px/1 ui-monospace, "Cascadia Mono", Consolas, monospace; font-weight: 400; opacity: 0.7; }

@media (max-width: 720px) {
    .picking .text { width: auto; flex-basis: 100%; padding: 4px 8px; text-align: center; }
}
@media (prefers-reduced-motion: reduce) {
    .film.leaving { display: none; }
}
`;

class HideBoxUI {
    constructor() {
        this.host = null;
        this.layer = null;
        this.films = [];
        this.tag = null;
        this.bar = null;
        this.catcher = null;
        this.toastTimer = null;
    }

    /* Container */

    mount() {
        if (!this.host) {
            this.host = document.createElement('hidebox-ui');
            this.host.style.cssText =
                'all: initial !important; position: fixed !important; inset: 0 !important;' +
                'display: block !important; width: 100% !important; height: 100% !important;' +
                'z-index: 2147483647 !important; pointer-events: none !important;';
            this.host.popover = 'manual';

            const sheet = new CSSStyleSheet();
            sheet.replaceSync(HIDEBOX_CSS);
            const root = this.host.attachShadow({ mode: 'closed' });
            root.adoptedStyleSheets = [sheet];
            this.layer = this.create('div', 'layer');
            // Keep these from the page, or an open menu would close before it can be picked
            for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick', 'dblclick']) {
                this.layer.addEventListener(type, (event) => event.stopPropagation());
            }
            root.append(this.layer);
        }

        // A modal dialog makes the rest of the page inert, so the UI has to sit inside it
        const parent = [...document.querySelectorAll('dialog:modal')].pop() || document.documentElement;
        if (this.host.parentNode !== parent) parent.append(this.host);
        // A popover sits above even the highest z-index
        if (!this.host.matches(':popover-open')) this.host.showPopover();
    }

    unmountIfIdle() {
        if (this.bar || !this.host) return;
        this.host.remove();
    }

    create(tag, className = '', text = '') {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text) element.textContent = text;
        return element;
    }

    createButton(label, run, { key = '', className = '' } = {}) {
        const button = this.create('button', className, label);
        button.type = 'button';
        if (key) button.append(this.create('kbd', '', key));
        button.addEventListener('click', run);
        return button;
    }

    /* Picker */

    /**
     * @param {Object} on - {move(x, y), leave(), click(event), widen(), narrow(), undo(), done()}
     */
    openPicker(on) {
        this.hideBar();
        this.mount();

        this.catcher = this.create('div', 'catcher');
        this.catcher.addEventListener('pointermove', (event) => on.move(event.clientX, event.clientY));
        this.catcher.addEventListener('pointerleave', () => on.leave());
        this.catcher.addEventListener('click', (event) => on.click(event));
        this.catcher.addEventListener('contextmenu', (event) => event.preventDefault());
        this.catcher.addEventListener('wheel', (event) => this.forwardWheel(event), { passive: false });
        this.tag = this.create('div', 'tag');
        this.tag.hidden = true;
        this.layer.append(this.catcher, this.tag);

        this.pickerControls = on;
        this.showPickerBar();
        this.bar.classList.toggle('top', this.isEdgeTaken('bottom') && !this.isEdgeTaken('top'));
    }

    closePicker() {
        this.showFilm([]);
        this.catcher?.remove();
        this.tag?.remove();
        this.catcher = this.tag = this.pickerControls = null;
        this.hideBar();
    }

    showPickerBar() {
        const on = this.pickerControls;
        this.undoButton = this.createButton('Undo', on.undo, { key: 'Ctrl Z' });
        this.undoButton.disabled = true;
        this.setBar('Point at something, then click to hide it', [
            this.createButton('Wider', on.widen, { key: '↑' }),
            this.createButton('Narrower', on.narrow, { key: '↓' }),
            this.undoButton,
            this.createButton('Done', on.done, { key: 'Esc', className: 'solid' })
        ], 'picking');
    }

    /** Asks what to do when the selector matches several elements. */
    ask(count, { one, all, cancel }) {
        const first = this.createButton('Just this one', one, { className: 'solid' });
        this.setBar(`${count} similar elements. Hide which?`, [
            first,
            this.createButton(`All ${count}`, all, { className: 'film-btn' }),
            this.createButton('Cancel', cancel, { key: 'Esc' })
        ]);
        first.focus();
    }

    setHint(text) {
        const line = this.bar?.querySelector('.text');
        if (line && line.textContent !== text) line.textContent = text;
    }

    setUndoCount(count) {
        if (!this.undoButton) return;
        this.undoButton.disabled = count === 0;
        this.undoButton.firstChild.textContent = count ? `Undo (${count})` : 'Undo';
    }

    /* Control bar */

    setBar(text, buttons, className = '') {
        const wasTop = this.bar?.classList.contains('top');
        this.bar?.remove();
        this.bar = this.create('div', `bar ${className}`);
        this.bar.classList.toggle('top', Boolean(wasTop));
        const line = this.create('p', 'text', text);
        line.setAttribute('role', 'status');
        this.bar.append(line, ...buttons);
        this.layer.append(this.bar);
    }

    hideBar() {
        clearTimeout(this.toastTimer);
        this.bar?.remove();
        this.bar = this.undoButton = null;
        this.unmountIfIdle();
    }

    /** Short message shown outside the picker. */
    toast(text, action = null) {
        this.hideBar();
        this.mount();
        const buttons = action
            ? [this.createButton(action.label, () => { this.hideBar(); action.run(); })]
            : [];
        this.setBar(text, buttons);
        this.toastTimer = setTimeout(() => this.hideBar(), action ? 6000 : 3500);
    }

    /** Whether a sticky bar (cookie notice, menu) is on this edge. The control bar avoids it, so it can still be picked. */
    isEdgeTaken(edge) {
        const y = edge === 'bottom' ? innerHeight - 36 : 36;
        let element = document.elementsFromPoint(innerWidth / 2, y).find((item) => item !== this.host);
        for (; element && element !== document.body; element = element.parentElement) {
            if (['fixed', 'sticky'].includes(getComputedStyle(element).position)) return true;
        }
        return false;
    }

    /** The catcher blocks scrolling inside nested panes, so scroll the one under the pointer for the user. */
    forwardWheel(event) {
        if (event.ctrlKey) return;
        let element = document.elementsFromPoint(event.clientX, event.clientY)
            .find((item) => item !== this.host);
        for (; element && element !== document.body && element !== document.documentElement;
            element = element.parentElement) {
            const { overflowY } = getComputedStyle(element);
            if (!['auto', 'scroll'].includes(overflowY)) continue;
            const before = element.scrollTop;
            element.scrollTop += event.deltaY;
            if (element.scrollTop !== before) {
                event.preventDefault();
                return;
            }
        }
    }

    /* Film */

    /**
     * @param {DOMRect[]} rects - the target first, then the elements similar to it
     * @param {string} label
     */
    showFilm(rects, label = '') {
        while (this.films.length > rects.length) this.films.pop().remove();
        while (this.films.length < rects.length) {
            const film = this.create('div', this.films.length ? 'film' : 'film main');
            this.films.push(film);
            this.catcher.before(film);
        }
        rects.forEach((rect, index) => this.place(this.films[index], rect));

        if (!this.tag) return;
        this.tag.hidden = rects.length === 0;
        if (!rects.length) return;
        this.tag.textContent = label;
        const [rect] = rects;
        const height = this.tag.offsetHeight;
        const top = rect.top >= height + 3 ? rect.top - height - 2 : Math.max(0, rect.top);
        const left = Math.min(Math.max(0, rect.left - 2), innerWidth - this.tag.offsetWidth);
        this.tag.style.top = `${Math.min(top, innerHeight - height)}px`;
        this.tag.style.left = `${left}px`;
    }

    place(film, rect) {
        Object.assign(film.style, {
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`
        });
    }

    /** The film turns solid and fades, so the eye can follow what just disappeared. */
    flash(rects) {
        for (const rect of rects) {
            const film = this.create('div', 'film leaving');
            this.place(film, rect);
            this.layer.prepend(film);
            film.addEventListener('animationend', () => film.remove());
            setTimeout(() => film.remove(), 600);
        }
    }
}

window.HideBoxUI = HideBoxUI;
