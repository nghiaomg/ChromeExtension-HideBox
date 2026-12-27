// HideBox popup: view and manage what is hidden on the current site
const $ = (id) => document.getElementById(id);
const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

class HideBoxPopup {
    constructor() {
        this.tab = null;
        this.domain = '';
        this.rules = [];
        this.applyToSubdomains = false;
        this.inherited = null; // {domain, count} when a parent domain's rules apply
        this.pausedUntil = 0;
        this.isPicking = false;
        this.stats = null; // Map of rule id -> elements matched on the page
        this.noticeTimer = null;

        this.attachEventListeners();
        this.initialize();
    }

    attachEventListeners() {
        $('pick-btn').addEventListener('click', () => this.togglePicking());
        $('clear-btn').addEventListener('click', () => this.askClearAll());
        $('resume-btn').addEventListener('click', () => this.setPause(0));
        $('pause-options').addEventListener('click', (event) => {
            const minutes = Number(event.target.dataset.minutes);
            if (minutes) this.setPause(minutes);
        });
        $('subdomain-switch').addEventListener('click', () => this.toggleSubdomains());
        $('export-btn').addEventListener('click', () => this.exportConfiguration());
        $('import-btn').addEventListener('click', () => $('import-file').click());
        $('import-file').addEventListener('change', (event) => this.readImportFile(event));

        chrome.runtime.onMessage.addListener((message) => {
            if (message.action === 'selectionModeChanged') {
                this.isPicking = message.enabled;
                this.renderPickButton();
            }
        });

        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'sync' && this.domain && HideBoxStore.affects(changes, this.domain)) this.onRulesChanged();
        });
    }

    async initialize() {
        try {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            this.tab = tab;

            if (!this.isSupportedUrl(tab?.url)) {
                $('app').dataset.state = 'blocked';
                return;
            }

            this.domain = new URL(tab.url).hostname;
            $('site-name').textContent = this.domain;
            $('site-name').title = this.domain;
            $('subdomain-pattern').textContent = `*.${this.domain}`;

            await this.loadData();
            $('app').dataset.state = 'ready';
            this.render();
            setInterval(() => this.tickPause(), 1000);

            this.showShortcut();
            await this.refreshPageState();
        } catch (error) {
            console.error('HideBox: Error opening popup:', error);
            this.notify('Couldn\'t read your data. Close this popup and open it again.');
        }
    }

    isSupportedUrl(value) {
        if (!value || !/^https?:/.test(value)) return false;
        const { hostname, pathname } = new URL(value);
        return hostname !== 'chromewebstore.google.com' &&
            !(hostname === 'chrome.google.com' && pathname.startsWith('/webstore'));
    }

    /* Data */

    async loadData() {
        const { snooze = {} } = await chrome.storage.local.get('snooze');
        this.pausedUntil = snooze[this.domain] || 0;
        Object.assign(this, this.stateOf(await HideBoxStore.resolve(this.domain)));
    }

    /** @param site - result of HideBoxStore.resolve */
    stateOf(site) {
        const own = site && !site.inherited ? site.data : null;
        const count = site?.inherited ? site.data.rules.filter((rule) => rule.enabled).length : 0;
        return {
            rules: own?.rules || [],
            applyToSubdomains: Boolean(own?.applyToSubdomains),
            inherited: count ? { domain: site.host, count } : null
        };
    }

    async onRulesChanged() {
        const next = this.stateOf(await HideBoxStore.resolve(this.domain));
        // Same as what is showing means the popup wrote it: redrawing would only lose focus
        if (JSON.stringify([next.rules, next.inherited]) === JSON.stringify([this.rules, this.inherited])) return;
        Object.assign(this, next);
        this.render();
    }

    async save() {
        try {
            await HideBoxStore.save(this.domain, {
                applyToSubdomains: this.applyToSubdomains,
                rules: this.rules
            });
        } catch (error) {
            console.error('HideBox: Error saving:', error);
            await this.loadData();
            this.render();
            this.notify(HideBoxStore.explain(error));
            return false;
        }

        await this.syncPage();
        return true;
    }

    async syncPage() {
        await this.send({ action: 'reloadRules' });
        await this.loadStats();
        this.renderStatus();
        this.renderCounts();
    }

    /* Talking to the page */

    send(message) {
        return chrome.tabs.sendMessage(this.tab.id, message).catch(() => null);
    }

    async ensureContentScript() {
        for (let attempt = 0; attempt < 3; attempt++) {
            if ((await this.send({ action: 'ping' }))?.pong) return true;
            if (attempt === 0) {
                await chrome.runtime.sendMessage({ action: 'ensureContentScript', tabId: this.tab.id })
                    .catch(() => null);
            }
            await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        }
        return false;
    }

    async refreshPageState() {
        if (!await this.ensureContentScript()) return;
        this.isPicking = Boolean((await this.send({ action: 'getSelectionMode' }))?.enabled);
        await this.loadStats();
        this.renderPickButton();
        this.renderStatus();
        this.renderCounts();
    }

    async loadStats() {
        const stats = await this.send({ action: 'getStats' });
        this.stats = stats?.ruleStats
            ? new Map(stats.ruleStats.map((item) => [item.rule.id, item.elementCount]))
            : null;
    }

    async togglePicking() {
        $('pick-btn').disabled = true;
        const ready = await this.ensureContentScript();
        const response = ready && await this.send({
            action: 'toggleSelectionMode',
            enabled: !this.isPicking
        });
        $('pick-btn').disabled = false;

        if (response?.success) {
            window.close(); // give the space and the keyboard back to the page
            return;
        }
        this.notify('This page isn\'t ready. Reload it and try again.', [
            ['Reload page', () => {
                chrome.tabs.reload(this.tab.id);
                window.close();
            }]
        ], 0);
    }

    /* Rendering */

    get isPaused() {
        return this.pausedUntil > Date.now();
    }

    render() {
        this.renderPickButton();
        this.renderList();
        this.renderPause();
        $('subdomain-row').hidden = this.rules.length === 0;
        $('subdomain-switch').setAttribute('aria-checked', String(this.applyToSubdomains));
    }

    renderPickButton() {
        $('pick-label').textContent = this.isPicking ? 'Stop picking' : 'Pick an element to hide';
    }

    async showShortcut() {
        const commands = await chrome.commands.getAll();
        $('pick-key').textContent =
            commands.find((command) => command.name === 'toggle-selection-mode')?.shortcut || '';
    }

    renderStatus() {
        const status = $('site-status');
        if (this.isPaused) {
            status.textContent = `Paused, ${this.remainingText()}`;
            return;
        }

        const enabled = this.rules.filter((rule) => rule.enabled).length;
        const onPage = this.stats ? [...this.stats.values()].reduce((sum, n) => sum + n, 0) : null;

        if (!enabled && !this.inherited) {
            status.textContent = this.rules.length ? 'Everything is showing' : 'Nothing hidden yet';
        } else if (onPage) {
            status.textContent = `Hiding ${plural(onPage, 'element')} on this page`;
        } else if (onPage === 0) {
            status.textContent = 'Nothing to hide on this page';
        } else {
            status.textContent = `${plural(enabled || this.inherited.count, 'item')} turned on`;
        }
    }

    remainingText() {
        const seconds = Math.ceil((this.pausedUntil - Date.now()) / 1000);
        return seconds < 60 ? `${seconds} sec left` : `${Math.ceil(seconds / 60)} min left`;
    }

    renderPause() {
        const paused = this.isPaused;
        $('app').classList.toggle('paused', paused);
        $('pause-options').hidden = paused;
        $('resume-btn').hidden = !paused;
        $('pause-label').textContent = paused ? `Paused, ${this.remainingText()}` : 'Pause';
        $('pause-row').hidden = !paused && this.rules.length === 0 && !this.inherited;
        this.renderStatus();
        this.renderCounts();
    }

    tickPause() {
        if (!this.pausedUntil) return;
        if (!this.isPaused) {
            this.pausedUntil = 0;
            this.refreshPageState();
        }
        this.renderPause();
    }

    renderList() {
        const list = $('rules-list');
        list.replaceChildren(...this.rules.map((rule) => this.createRow(rule)));

        const isEmpty = this.rules.length === 0;
        list.hidden = isEmpty;
        $('rules-head').hidden = isEmpty;
        $('empty').hidden = !isEmpty;
        $('empty-text').textContent = this.inherited
            ? `This page uses ${plural(this.inherited.count, 'hidden item')} from ${this.inherited.domain}. Open that site to make changes.`
            : 'Use the button above, point at an ad, a sidebar or anything else in the way, then click it.';
        this.renderCounts();
    }

    createRow(rule) {
        const row = $('rule-template').content.cloneNode(true).querySelector('.rule');
        const name = this.nameOf(rule);
        row.dataset.id = rule.id;
        row.classList.toggle('off', !rule.enabled);

        this.fillThumb(row.querySelector('.thumb'), rule);

        const nameButton = row.querySelector('.rule-name');
        nameButton.textContent = name;
        nameButton.addEventListener('click', () => this.editName(rule, nameButton));

        const selector = row.querySelector('.rule-selector');
        selector.textContent = rule.selector;
        selector.title = rule.selector;

        const toggle = row.querySelector('.switch');
        toggle.setAttribute('aria-checked', String(rule.enabled));
        toggle.setAttribute('aria-label', `Hide ${name}`);
        toggle.title = rule.enabled ? 'Hidden. Click to show.' : 'Showing. Click to hide.';
        toggle.addEventListener('click', () => this.toggleRule(rule, row, toggle));

        const remove = row.querySelector('.rule-delete');
        remove.setAttribute('aria-label', `Remove ${name}`);
        remove.addEventListener('click', () => this.deleteRule(rule));

        return row;
    }

    fillThumb(thumb, rule) {
        if (!Array.isArray(rule.box)) {
            // Rules from older versions have no position, so show the tag instead
            thumb.textContent = rule.selector.match(/([a-z][a-z0-9]*)[^\s>]*$/i)?.[1].slice(0, 6) || '#';
            return;
        }
        const [x, y, w, h] = rule.box;
        const mark = document.createElement('i');
        Object.assign(mark.style, { left: `${x}%`, top: `${y}%`, width: `${w}%`, height: `${h}%` });
        thumb.append(mark);
    }

    renderCounts() {
        for (const row of $('rules-list').children) {
            const rule = this.rules.find((item) => item.id === row.dataset.id);
            const count = this.stats?.get(row.dataset.id);
            let text = '';
            if (rule?.enabled && !this.isPaused && count !== undefined) {
                if (count === 0) text = 'Not on this page';
                else if (count > 1) text = `${count} matches`;
            }
            row.querySelector('.rule-count').textContent = text;
        }
    }

    nameOf(rule) {
        return rule.note || 'Unnamed';
    }

    /* Actions on one item */

    async toggleRule(rule, row, toggle) {
        rule.enabled = !rule.enabled;
        row.classList.toggle('off', !rule.enabled);
        toggle.setAttribute('aria-checked', String(rule.enabled));
        toggle.title = rule.enabled ? 'Hidden. Click to show.' : 'Showing. Click to hide.';
        await this.save();
    }

    editName(rule, button) {
        const input = document.createElement('input');
        input.className = 'rule-name';
        input.value = rule.note || '';
        input.maxLength = 80;
        input.setAttribute('aria-label', 'New name');
        button.replaceWith(input);
        input.focus();
        input.select();

        let finished = false;
        const finish = async (keep) => {
            if (finished) return;
            finished = true;
            const value = input.value.trim();
            const changed = keep && value !== (rule.note || '');
            if (changed) rule.note = value;
            button.textContent = this.nameOf(rule);
            input.replaceWith(button);
            if (changed) await this.save();
        };

        input.addEventListener('blur', () => finish(true));
        input.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            event.preventDefault(); // don't let Escape close the whole popup
            finish(event.key === 'Enter');
            button.focus();
        });
    }

    async deleteRule(rule) {
        const index = this.rules.indexOf(rule);
        this.rules.splice(index, 1);
        this.render();
        if (!await this.save()) return;

        this.notify(`Removed ${this.nameOf(rule)}`, [
            ['Undo', async () => {
                this.rules.splice(index, 0, rule);
                this.render();
                await this.save();
            }]
        ], 8000);
    }

    askClearAll() {
        this.notify(`Remove ${plural(this.rules.length, 'item')} for ${this.domain}?`, [
            ['Keep', () => {}],
            ['Remove all', async () => {
                this.rules = [];
                this.render();
                if (await this.save()) this.notify('All items removed');
            }]
        ], 0);
    }

    /* Site settings */

    async toggleSubdomains() {
        this.applyToSubdomains = !this.applyToSubdomains;
        $('subdomain-switch').setAttribute('aria-checked', String(this.applyToSubdomains));
        await this.save();
    }

    async setPause(minutes) {
        // The page listens for changes to "snooze", so no message is needed
        const { snooze = {} } = await chrome.storage.local.get('snooze');
        this.pausedUntil = minutes ? Date.now() + minutes * 60 * 1000 : 0;
        if (minutes) snooze[this.domain] = this.pausedUntil;
        else delete snooze[this.domain];
        await chrome.storage.local.set({ snooze });

        this.renderPause();
        (minutes ? $('resume-btn') : $('pause-options').firstElementChild).focus();
        setTimeout(() => this.refreshPageState(), 100);
    }

    /* Export, import */

    async exportConfiguration() {
        // Same file format as older versions, so files from any version can be imported
        const domains = await HideBoxStore.read();
        const data = {
            domains,
            exportedAt: new Date().toISOString(),
            version: chrome.runtime.getManifest().version
        };
        const url = URL.createObjectURL(
            new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
        );
        const link = document.createElement('a');
        link.href = url;
        link.download = `hidebox-config-${data.exportedAt.split('T')[0]}.json`;
        link.click();
        URL.revokeObjectURL(url);
        this.notify(`Exported ${this.summarize(domains)}`);
    }

    async readImportFile(event) {
        const file = event.target.files[0];
        event.target.value = '';
        if (!file) return;

        let domains;
        try {
            domains = JSON.parse(await file.text()).domains;
        } catch {
            domains = null;
        }
        const isValid = domains && typeof domains === 'object' && !Array.isArray(domains) &&
            Object.values(domains).every((data) => Array.isArray(data?.rules) &&
                data.rules.every((rule) => typeof rule?.selector === 'string'));
        if (!isValid) {
            this.notify('That file wasn\'t exported from HideBox.');
            return;
        }

        this.notify(`This file has ${this.summarize(domains)}. Replace all current data?`, [
            ['Cancel', () => {}],
            ['Replace', () => this.importDomains(domains)]
        ], 0);
    }

    async importDomains(domains) {
        try {
            await HideBoxStore.replaceAll(domains);
        } catch (error) {
            console.error('HideBox: Error importing:', error);
            this.notify('Couldn\'t import: the file is over Chrome\'s storage limit. Your current data is unchanged.');
            return;
        }
        if (this.domain) {
            await this.loadData();
            this.render();
            await this.syncPage();
        }
        this.notify(`Imported ${this.summarize(domains)}`);
    }

    summarize(domains) {
        const sites = Object.values(domains);
        const rules = sites.reduce((sum, data) => sum + (data.rules?.length || 0), 0);
        return `${plural(rules, 'item')} from ${plural(sites.length, 'site')}`;
    }

    /**
     * Shows a line at the bottom of the popup.
     * @param {string} text
     * @param {Array<[string, Function]>} actions - button labels and what they do
     * @param {number} duration - ms, 0 keeps it until the user chooses
     */
    notify(text, actions = [], duration = 4000) {
        clearTimeout(this.noticeTimer);
        $('notice-text').textContent = text;
        $('notice-actions').replaceChildren(...actions.map(([label, run]) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.addEventListener('click', () => {
                $('notice').hidden = true;
                run();
            });
            return button;
        }));
        $('notice').hidden = false;
        if (actions.length && !duration) $('notice-actions').firstChild.focus();
        if (duration) this.noticeTimer = setTimeout(() => { $('notice').hidden = true; }, duration);
    }
}

new HideBoxPopup();
