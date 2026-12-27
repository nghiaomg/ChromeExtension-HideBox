// Runs the page side: applies saved rules, the picker and pausing
const MAX_FILMS = 60;

class HideBoxContentScript {
    constructor() {
        this.currentDomain = window.location.hostname;
        this.selectorGenerator = new SelectorGenerator();
        this.elementHider = new ElementHider();
        this.ui = new HideBoxUI();

        this.isSelectionMode = false;
        this.isSnoozed = false;
        this.snoozeTimer = null;
        this.writes = Promise.resolve();

        this.resetPicker();

        this.handleMessage = this.handleMessage.bind(this);
        this.handleKeyDown = this.handleKeyDown.bind(this);
        this.handleViewportChange = this.handleViewportChange.bind(this);

        this.initialize();
    }

    resetPicker() {
        this.anchor = null;  // deepest element under the pointer
        this.target = null;  // element under the film: the anchor or one of its ancestors
        this.match = null;   // {selector, elements} for the target
        this.pending = null; // element waiting for "just this one or all"
        this.pointer = null;
        this.history = [];
        clearTimeout(this.matchTimer);
        cancelAnimationFrame(this.frame);
        this.frame = 0;
    }

    async initialize() {
        chrome.runtime.onMessage.addListener(this.handleMessage);
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes.snooze) this.applySnooze();
            if (area === 'sync' && HideBoxStore.affects(changes, this.currentDomain)) this.loadAndApplyRules();
        });

        await this.applySnooze();
        if (!this.isSnoozed) await this.loadAndApplyRules();
    }

    /* Saved rules */

    async loadAndApplyRules() {
        try {
            const site = await HideBoxStore.resolve(this.currentDomain);
            if (this.isSnoozed) return;
            this.elementHider.applyRules((site?.data.rules || []).filter((rule) => rule.enabled));
        } catch (error) {
            console.error('HideBox: Error loading rules:', error);
        }
    }

    /**
     * Follows the paused state in storage. When the time is up, hiding starts again.
     */
    async applySnooze() {
        try {
            const { snooze = {} } = await chrome.storage.local.get('snooze');
            const remaining = (snooze[this.currentDomain] || 0) - Date.now();
            clearTimeout(this.snoozeTimer);

            if (remaining > 0) {
                this.isSnoozed = true;
                this.elementHider.setActive(false);
                this.snoozeTimer = setTimeout(() => this.applySnooze(), remaining + 50);
            } else if (this.isSnoozed) {
                this.isSnoozed = false;
                this.elementHider.setActive(true);
                await this.loadAndApplyRules();
            }
        } catch (error) {
            console.error('HideBox: Error reading snooze state:', error);
        }
    }

    async endSnooze() {
        const { snooze = {} } = await chrome.storage.local.get('snooze');
        delete snooze[this.currentDomain];
        await chrome.storage.local.set({ snooze });
        await this.applySnooze();
    }

    /* Messages from the popup and background */

    handleMessage(message, sender, sendResponse) {
        switch (message.action) {
            case 'ping':
                sendResponse({ pong: true });
                break;

            case 'toggleSelectionMode':
                this.toggleSelectionMode(message.enabled);
                sendResponse({ success: true });
                break;

            case 'getSelectionMode':
                sendResponse({ enabled: this.isSelectionMode });
                break;

            case 'reloadRules':
                this.loadAndApplyRules().then(() => sendResponse({ success: true }));
                break;

            case 'snoozeDomain':
                this.toggleSelectionMode(false);
                this.ui.toast(`HideBox is paused on this site for ${message.minutes} minutes`, {
                    label: 'Resume',
                    run: () => this.endSnooze()
                });
                sendResponse({ success: true });
                break;

            case 'resumeDomain':
                this.ui.toast('HideBox is back on for this site');
                sendResponse({ success: true });
                break;

            case 'getStats':
                sendResponse(this.elementHider.getStats());
                break;

            default:
                sendResponse({ error: 'Unknown action' });
        }

        return true;
    }

    /* Picker */

    toggleSelectionMode(enabled = !this.isSelectionMode) {
        if (enabled === this.isSelectionMode) return;
        this.isSelectionMode = enabled;

        if (enabled) this.startSelectionMode();
        else this.stopSelectionMode();

        chrome.runtime.sendMessage({ action: 'selectionModeChanged', enabled }).catch(() => {});
    }

    startSelectionMode() {
        this.resetPicker();
        // Hiding something new means the pause is over
        if (this.isSnoozed) this.endSnooze();

        // Key presses never get here while focus is inside an iframe
        if (document.activeElement?.tagName === 'IFRAME') document.activeElement.blur();
        window.focus();

        window.addEventListener('keydown', this.handleKeyDown, true);
        window.addEventListener('scroll', this.handleViewportChange, true);
        window.addEventListener('resize', this.handleViewportChange, true);

        this.ui.openPicker({
            move: (x, y) => this.handlePointer(x, y),
            leave: () => { if (!this.pending) this.setTarget(null); },
            click: (event) => this.handleClick(event),
            widen: () => this.widen(),
            narrow: () => this.narrow(),
            undo: () => this.undoLast(),
            done: () => this.toggleSelectionMode(false)
        });
    }

    stopSelectionMode() {
        window.removeEventListener('keydown', this.handleKeyDown, true);
        window.removeEventListener('scroll', this.handleViewportChange, true);
        window.removeEventListener('resize', this.handleViewportChange, true);

        const hidden = this.history.length;
        this.resetPicker();
        this.ui.closePicker();
        if (hidden) this.ui.toast(`Saved ${hidden} hidden ${hidden === 1 ? 'item' : 'items'} for ${this.currentDomain}`);
    }

    handleKeyDown(event) {
        const inBar = document.activeElement === this.ui.host;
        const key = event.key.toLowerCase();
        let run = null;

        if (key === 'escape') {
            run = () => this.pending ? this.cancelAsk() : this.toggleSelectionMode(false);
        } else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && (key === 'z' || key === 'u')) {
            run = () => this.undoLast();
        } else if (this.pending) {
            return; // leave Tab and Enter to the buttons in the question
        } else if (key === 'arrowup') {
            run = () => this.widen();
        } else if (key === 'arrowdown') {
            run = () => this.narrow();
        } else if (key === 'enter' && !inBar) {
            run = () => this.requestHide();
        }

        if (!run) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat || key.startsWith('arrow')) run();
    }

    handlePointer(x, y) {
        this.pointer = { x, y };
        this.scheduleUpdate();
    }

    handleViewportChange() {
        this.scheduleUpdate();
    }

    scheduleUpdate() {
        if (this.frame) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            if (!this.pending && this.pointer) this.pickUnderPointer();
            this.renderFilm();
        });
    }

    elementAt({ x, y }) {
        return document.elementsFromPoint(x, y).find((element) =>
            element !== this.ui.host && element !== document.documentElement && element !== document.body);
    }

    pickUnderPointer() {
        const element = this.elementAt(this.pointer) || null;
        // Once widened, keep the target for as long as the pointer stays inside it
        const isWidened = this.target && this.target !== this.anchor;
        if (isWidened && element && this.target.contains(element)) return;
        this.anchor = element;
        this.setTarget(element);
    }

    setTarget(element) {
        if (element === this.target) return;
        this.target = element;
        this.match = null;
        clearTimeout(this.matchTimer);
        this.renderFilm();

        if (!element) {
            this.ui.setHint('Point at something, then click to hide it');
            return;
        }
        this.ui.setHint('Click to hide');
        // Finding a selector is costly, so wait until the pointer settles
        this.matchTimer = setTimeout(() => {
            this.match = this.findMatch(element);
            this.renderFilm();
            const count = this.match.elements.length;
            if (count > 1) this.ui.setHint(`${count} similar elements`);
        }, 60);
    }

    findMatch(element) {
        const result = this.selectorGenerator.generateSelector(element);
        const all = result.selector ? [...document.querySelectorAll(result.selector)] : [];
        const visible = all.filter((item) => item !== element && item.getClientRects().length > 0);
        return { selector: result.selector, elements: [element, ...visible] };
    }

    renderFilm() {
        if (!this.isSelectionMode) return;
        if (!this.target?.isConnected) {
            this.ui.showFilm([]);
            return;
        }
        const rects = (this.match?.elements || [this.target])
            .slice(0, MAX_FILMS)
            .map((element) => element.getBoundingClientRect());
        const [{ width, height }] = rects;
        this.ui.showFilm(rects,
            `${this.selectorGenerator.kindOf(this.target)}  ${Math.round(width)} × ${Math.round(height)}`);
    }

    /* Wider, narrower */

    isSameBox(a, b) {
        const first = a.getBoundingClientRect();
        const second = b.getBoundingClientRect();
        return ['left', 'top', 'width', 'height'].every((side) => Math.abs(first[side] - second[side]) < 1);
    }

    /** Skips wrappers of the same size, so every press visibly changes the film. */
    widen() {
        if (this.pending || !this.target) return;
        let next = this.target.parentElement;
        while (next && next !== document.body && this.isSameBox(next, this.target)) next = next.parentElement;
        if (next && next !== document.body && next !== document.documentElement) this.setTarget(next);
    }

    narrow() {
        if (this.pending || !this.target || this.target === this.anchor) return;
        const path = [];
        for (let item = this.anchor; item && item !== this.target; item = item.parentElement) path.unshift(item);
        this.setTarget(path.find((item) => !this.isSameBox(item, this.target)) || this.anchor);
    }

    /* Hide, undo */

    handleClick(event) {
        this.pointer = { x: event.clientX, y: event.clientY };
        if (this.pending) {
            this.cancelAsk();
            return;
        }
        this.pickUnderPointer();
        if (event.shiftKey) this.widen();
        this.requestHide();
    }

    requestHide() {
        const element = this.target;
        if (!element) return;
        const match = this.match || this.findMatch(element);
        if (!match.selector) {
            this.ui.setHint('This element can\'t be hidden. Try going wider.');
            return;
        }
        if (match.elements.length === 1) {
            this.hide(element, match);
            return;
        }

        this.pending = element;
        this.match = match;
        this.renderFilm();
        this.ui.ask(match.elements.length, {
            one: () => {
                const selector = this.selectorGenerator.generateUniquePath(element);
                this.closeAsk();
                if (selector) this.hide(element, { selector, elements: [element] });
                else this.ui.setHint('This element can\'t be told apart from the others');
            },
            all: () => {
                this.closeAsk();
                this.hide(element, match);
            },
            cancel: () => this.cancelAsk()
        });
    }

    closeAsk() {
        this.pending = null;
        this.ui.showPickerBar();
        this.ui.setUndoCount(this.history.length);
    }

    cancelAsk() {
        this.closeAsk();
        this.setTarget(null);
        this.scheduleUpdate();
    }

    async hide(element, match) {
        const rects = match.elements.slice(0, MAX_FILMS).map((item) => item.getBoundingClientRect());
        const name = this.selectorGenerator.describe(element);
        const rule = {
            id: Date.now().toString(36) + Math.random().toString(36).slice(2),
            selector: match.selector,
            note: name,
            box: this.boxOf(rects[0]),
            enabled: true,
            createdAt: Date.now()
        };

        const saved = await this.saveRule(rule);
        if (saved.error) {
            this.ui.setHint(saved.error);
            return;
        }
        if (!this.isSelectionMode) return;

        this.elementHider.addRule(saved.rule);
        this.history.push(saved);
        this.ui.flash(rects);
        this.ui.setUndoCount(this.history.length);
        this.anchor = null;
        this.setTarget(null);
        this.ui.setHint(`Hidden: ${name}`);
    }

    /** Position as percentages of the viewport, for the thumbnail in the popup. */
    boxOf(rect) {
        const percent = (value, total) => Math.round(Math.min(Math.max(value / total, 0), 1) * 100);
        const left = percent(rect.left, innerWidth);
        const top = percent(rect.top, innerHeight);
        return [left, top, percent(rect.right, innerWidth) - left, percent(rect.bottom, innerHeight) - top];
    }

    async undoLast() {
        const last = this.history.pop();
        if (!last) return;
        if (this.pending) this.closeAsk();
        this.ui.setUndoCount(this.history.length);
        this.elementHider.removeRule(last.rule.selector);
        this.ui.setHint(`Restored: ${last.rule.note}`);

        await this.updateDomain((data) => {
            const index = data.rules.findIndex((rule) => rule.id === last.rule.id);
            if (index === -1) return;
            if (last.wasDisabled) data.rules[index].enabled = false;
            else data.rules.splice(index, 1);
        });
    }

    /* Storage */

    /**
     * Changes this site's data. Writes are queued, so quick actions don't overwrite each other.
     * @returns {Promise<string>} error message, empty when the write succeeded
     */
    updateDomain(change) {
        const host = this.currentDomain;
        const write = this.writes.then(async () => {
            const data = (await HideBoxStore.read([host]))[host] || { applyToSubdomains: false, rules: [] };
            change(data);
            await HideBoxStore.save(host, data);
            return '';
        }).catch((error) => {
            console.error('HideBox: Error writing storage:', error);
            return HideBoxStore.explain(error);
        });
        this.writes = write;
        return write;
    }

    /**
     * @returns {Promise<{rule: Object, wasDisabled: boolean}|{error: string}>}
     */
    async saveRule(rule) {
        let saved = null;
        const error = await this.updateDomain((data) => {
            const existing = data.rules.find((item) => item.selector === rule.selector);
            if (existing) {
                saved = { rule: existing, wasDisabled: !existing.enabled };
                existing.enabled = true;
            } else {
                data.rules.push(rule);
                saved = { rule, wasDisabled: false };
            }
        });
        return error ? { error } : saved;
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => new HideBoxContentScript());
} else {
    new HideBoxContentScript();
}
