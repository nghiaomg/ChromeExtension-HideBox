// The only place that reads and writes hidden items. Shared by the background, the page and the popup.
//
// Each site has its own "site:<hostname>" key in chrome.storage.sync:
//   { applyToSubdomains, rules: [{ id, selector, note, box, enabled, createdAt }], updatedAt }
// Chrome allows 8 KB per key and 100 KB in total, which is why sites don't share a key.
//
// Versions before 1.2.0 kept everything under "domains". migrate() splits that key, and until it has
// run, reads still understand it.
const HideBoxStore = {
    PREFIX: 'site:',
    LEGACY_KEY: 'domains',

    /** 'a.b.com' -> ['a.b.com', 'b.com', 'com'], nearest first */
    hostChain(host) {
        const parts = host.split('.');
        return parts.map((_, index) => parts.slice(index).join('.'));
    },

    /**
     * @param {string[]|null} hosts - null reads every site
     * @returns {Promise<Object>} { hostname: data }
     */
    async read(hosts = null) {
        const keys = hosts && [...hosts.map((host) => this.PREFIX + host), this.LEGACY_KEY];
        const items = await chrome.storage.sync.get(keys);

        const sites = {};
        for (const [host, data] of Object.entries(this.repair(items[this.LEGACY_KEY] || {}))) {
            if (data.rules.length && (!hosts || hosts.includes(host))) sites[host] = data;
        }
        for (const [key, data] of Object.entries(items)) {
            if (key.startsWith(this.PREFIX)) sites[key.slice(this.PREFIX.length)] = data;
        }
        return sites;
    },

    /**
     * The data in effect for a host: its own, or else that of the nearest parent domain that
     * includes its subdomains.
     * @returns {Promise<{host: string, data: Object, inherited: boolean}|null>}
     */
    async resolve(host) {
        const chain = this.hostChain(host);
        const sites = await this.read(chain);
        const source = chain.find((name) => sites[name] && (name === host || sites[name].applyToSubdomains));
        return source ? { host: source, data: sites[source], inherited: source !== host } : null;
    },

    /** Writes one site. A site with no items left loses its key, so its parent domain applies again. */
    async save(host, { applyToSubdomains = false, rules }) {
        // The background may not have migrated yet. Merging the old key after this write would bring
        // back an item that was just removed.
        await this.migrate().catch((error) => console.error('HideBox: Error migrating storage:', error));

        const key = this.PREFIX + host;
        if (rules.length === 0) {
            await chrome.storage.sync.remove(key);
            return;
        }
        await chrome.storage.sync.set({ [key]: { applyToSubdomains, rules, updatedAt: Date.now() } });
    },

    /** Replaces everything. Writes first and cleans up after, so a failed write leaves the old data intact. */
    async replaceAll(sites) {
        const items = this.toItems(this.repair(sites));
        const before = Object.keys(await chrome.storage.sync.get(null));
        await chrome.storage.sync.set(items);

        const stale = before.filter((key) =>
            key === this.LEGACY_KEY || (key.startsWith(this.PREFIX) && !(key in items)));
        if (stale.length) await chrome.storage.sync.remove(stale);
    },

    /**
     * Splits the old "domains" key. Safe to run repeatedly, and it has to be: another computer still on
     * an older version can sync that key over at any time.
     * @returns {Promise<boolean>} whether there was anything to migrate
     */
    async migrate() {
        const legacy = (await chrome.storage.sync.get(this.LEGACY_KEY))[this.LEGACY_KEY];
        if (!legacy) return false;

        const sites = this.repair(legacy);
        const current = await chrome.storage.sync.get(Object.keys(this.toItems(sites)));
        for (const [host, data] of Object.entries(sites)) {
            const own = current[this.PREFIX + host];
            if (!own) continue;
            const known = new Set(own.rules.map((rule) => rule.selector));
            sites[host] = { ...own, rules: [...own.rules, ...data.rules.filter((rule) => !known.has(rule.selector))] };
        }

        await chrome.storage.sync.set(this.toItems(sites));
        await chrome.storage.sync.remove(this.LEGACY_KEY);
        return true;
    },

    toItems(sites) {
        return Object.fromEntries(Object.entries(sites)
            .filter(([, data]) => data.rules.length > 0)
            .map(([host, data]) => [this.PREFIX + host, data]));
    },

    /**
     * Older versions saved HideBox's own classes into selectors: a temporary class on <body> (the
     * selector works again without it), and its overlay or dialog (these point at nothing on the page,
     * so the whole item goes).
     */
    repair(sites) {
        return Object.fromEntries(Object.entries(sites).map(([host, data]) => [host, {
            ...data,
            rules: (data.rules || [])
                .map((rule) => ({ ...rule, selector: rule.selector.replaceAll('.hidebox-selection-mode', '') }))
                .filter((rule) => !rule.selector.includes('.hidebox-'))
        }]));
    },

    /** Whether a storage.sync change can alter what is in effect for this host. */
    affects(changes, host) {
        return this.LEGACY_KEY in changes ||
            this.hostChain(host).some((name) => (this.PREFIX + name) in changes);
    },

    /**
     * Turns a Chrome write error into something the user can act on.
     * Depending on the version, Chrome writes "QUOTA_BYTES_PER_ITEM" or "Resource::kQuotaBytesPerItem".
     */
    explain(error) {
        const message = String(error?.message || error).toLowerCase().replaceAll('_', '');
        if (message.includes('quotabytesperitem')) {
            return 'This site is out of storage space. Remove a few of its old items and try again.';
        }
        if (message.includes('maxwriteoperations')) {
            return 'Chrome limits how often data can be saved. Wait a minute and try again.';
        }
        if (message.includes('quotabytes') || message.includes('maxitems')) {
            return 'Chrome sync storage is full. Remove items from sites you no longer use.';
        }
        return 'Couldn\'t save. Reload the page and try again.';
    }
};
