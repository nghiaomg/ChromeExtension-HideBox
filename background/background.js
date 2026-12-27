// Background Service Worker for HideBox Chrome Extension (MV3)
importScripts('/shared/store.js');

class HideBoxBackground {
    constructor() {
        this.initializeEventListeners();
        this.migrateStorage();
        console.log('HideBox: Background service worker initialized');
    }

    initializeEventListeners() {
        // Extension installation/update
        chrome.runtime.onInstalled.addListener((details) => {
            this.handleInstalled(details);
        });

        // Tab updates - apply rules when page loads
        chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
            this.handleTabUpdated(tabId, changeInfo, tab);
        });

        // Command shortcuts
        chrome.commands.onCommand.addListener((command) => {
            this.handleCommand(command);
        });

        // Messages from popup and content scripts
        chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
            this.handleMessage(message, sender, sendResponse);
        });

        // Another computer still on the old version can sync the old key over at any time
        chrome.storage.onChanged.addListener((changes, namespace) => {
            if (namespace === 'sync' && changes[HideBoxStore.LEGACY_KEY]?.newValue) {
                this.migrateStorage();
            }
        });

        // Alarm for snooze cleanup (optional)
        if (chrome.alarms) {
            chrome.alarms.onAlarm.addListener((alarm) => {
                this.handleAlarm(alarm);
            });
        }
    }

    async handleInstalled(details) {
        if (details.reason === 'install') {
            console.log('HideBox: Extension installed');
            await this.initializeStorage();
            this.showWelcomeNotification();
        }
    }

    async initializeStorage() {
        try {
            const result = await chrome.storage.sync.get(['settings']);

            if (!result.settings) {
                const defaultSettings = {
                    showPlaceholders: false,
                    debugMode: false,
                    autoApplyRules: true,
                    notificationEnabled: true,
                    version: chrome.runtime.getManifest().version
                };
                await chrome.storage.sync.set({ settings: defaultSettings });
            }

            console.log('HideBox: Storage initialized');
        } catch (error) {
            console.error('HideBox: Error initializing storage:', error);
        }
    }

    async migrateStorage() {
        try {
            if (await HideBoxStore.migrate()) {
                console.log('HideBox: Storage migration completed');
            }
        } catch (error) {
            // The old key is only removed after the new ones are written, so nothing is lost
            console.error('HideBox: Error migrating storage:', error);
        }
    }

    async handleTabUpdated(tabId, changeInfo, tab) {
        if (changeInfo.status !== 'complete' || !tab.url) {
            return;
        }

        if (!tab.url.startsWith('http://') && !tab.url.startsWith('https://')) {
            return;
        }

        try {
            // The content script loads its own rules, it only has to be there
            const site = await HideBoxStore.resolve(new URL(tab.url).hostname);
            if (site?.data.rules.some(rule => rule.enabled)) {
                await this.ensureContentScriptInjected(tabId);
            }
        } catch (error) {
            console.warn('HideBox: Error handling tab update:', error);
        }
    }

    async ensureContentScriptInjected(tabId) {
        try {
            const response = await chrome.tabs.sendMessage(tabId, { action: 'ping' });
            if (response) {
                return;
            }
        } catch (error) {
            try {
                await chrome.scripting.executeScript({
                    target: { tabId: tabId },
                    files: [
                        'shared/store.js',
                        'content/selector-generator.js',
                        'content/element-hider.js',
                        'content/picker-ui.js',
                        'content/content-script.js'
                    ]
                });

                await chrome.scripting.insertCSS({
                    target: { tabId: tabId },
                    files: ['content/overlay.css']
                });

                console.log('HideBox: Content script injected into tab', tabId);
            } catch (injectionError) {
                console.warn('HideBox: Failed to inject content script:', injectionError);
            }
        }
    }

    async isDomainSnoozed(domain) {
        try {
            const result = await chrome.storage.local.get(['snooze']);
            const snooze = result.snooze || {};
            const snoozeUntil = snooze[domain];

            if (snoozeUntil && Date.now() < snoozeUntil) {
                return true;
            } else if (snoozeUntil) {
                delete snooze[domain];
                await chrome.storage.local.set({ snooze });
            }

            return false;
        } catch (error) {
            console.error('HideBox: Error checking snooze status:', error);
            return false;
        }
    }

    async handleCommand(command) {
        try {
            const [activeTab] = await chrome.tabs.query({ 
                active: true, 
                currentWindow: true 
            });

            if (!activeTab?.id) return;

            switch (command) {
                case 'toggle-selection-mode':
                    chrome.tabs.sendMessage(activeTab.id, {
                        action: 'toggleSelectionMode'
                    });
                    break;

                case 'snooze-domain':
                    if (await this.isDomainSnoozed(new URL(activeTab.url).hostname)) {
                        await this.resumeDomain(activeTab);
                    } else {
                        await this.snoozeDomain(activeTab, 15); // Default 15 minutes
                    }
                    break;
            }
        } catch (error) {
            console.error('HideBox: Error handling command:', error);
        }
    }

    async snoozeDomain(tab, minutes) {
        try {
            const url = new URL(tab.url);
            const domain = url.hostname;
            const until = Date.now() + (minutes * 60 * 1000);

            const result = await chrome.storage.local.get(['snooze']);
            const snooze = result.snooze || {};
            snooze[domain] = until;
            await chrome.storage.local.set({ snooze });

            chrome.tabs.sendMessage(tab.id, {
                action: 'snoozeDomain',
                minutes: minutes
            });

            // Create alarm if API is available
            if (chrome.alarms) {
                chrome.alarms.create(`snooze-${domain}`, { 
                    when: until 
                });
            }

            console.log(`HideBox: Domain ${domain} snoozed for ${minutes} minutes`);
        } catch (error) {
            console.error('HideBox: Error snoozing domain:', error);
        }
    }

    async resumeDomain(tab) {
        const domain = new URL(tab.url).hostname;
        await this.cleanupExpiredSnooze(domain);
        if (chrome.alarms) {
            chrome.alarms.clear(`snooze-${domain}`);
        }
        chrome.tabs.sendMessage(tab.id, { action: 'resumeDomain' }).catch(() => {});
    }

    handleMessage(message, sender, sendResponse) {
        switch (message.action) {
            case 'ping':
                sendResponse({ pong: true });
                break;

            case 'ensureContentScript':
                this.ensureContentScriptInjected(message.tabId)
                    .then(() => sendResponse({ success: true }))
                    .catch(error => sendResponse({ error: error.message }));
                return true; // Keep message channel open

            default:
                sendResponse({ error: 'Unknown action' });
        }
    }

    handleAlarm(alarm) {
        if (alarm.name.startsWith('snooze-')) {
            const domain = alarm.name.replace('snooze-', '');
            this.cleanupExpiredSnooze(domain);
        }
    }

    async cleanupExpiredSnooze(domain) {
        try {
            const result = await chrome.storage.local.get(['snooze']);
            const snooze = result.snooze || {};
            
            if (snooze[domain]) {
                delete snooze[domain];
                await chrome.storage.local.set({ snooze });
                console.log(`HideBox: Cleaned up expired snooze for ${domain}`);
            }
        } catch (error) {
            console.error('HideBox: Error cleaning up snooze:', error);
        }
    }

    showWelcomeNotification() {
        console.log('HideBox: Welcome! Extension is ready to use.');
    }
}

new HideBoxBackground();
