// choice_click.js
(function () {
    'use strict';
    const LOG = '[ChoiceClick]';
    const CLICK_DEBOUNCE_MS = 1200;
    const GAME_START_NUMBER = '000';
    const STATE_KEY = 'choice_click';

    // ---- CSS 注入 ----
    (function injectStyle() {
        if (document.getElementById('choice-click-style')) return;
        const link = document.createElement('link');
        link.id = 'choice-click-style';
        link.rel = 'stylesheet';
        try {
            link.href = new URL('../styles/choice_click.css', import.meta.url).href;
        } catch (e) {
            link.href = 'styles/choice_click.css';
        }
        document.head.appendChild(link);
    })();

    let _lastClickTime = 0;

    // ============================================================
    // コンテキスト・状態ヘルパー
    // ============================================================
    function _getCtx() {
        try {
            return window.SillyTavern?.getContext?.() || null;
        } catch (e) { return null; }
    }

    function _getCurrentCharName() {
        try {
            const ctx = _getCtx();
            return ctx?.characters?.[ctx?.characterId]?.name || null;
        } catch (e) { return null; }
    }

    function getStartState(charName) {
        if (!charName) return 'initial';
        const ctx = _getCtx();
        if (!ctx?.extensionSettings) return 'initial';
        const m = ctx.extensionSettings[STATE_KEY]?.startStateByChar || {};
        return m[charName] === 'clicked' ? 'clicked' : 'initial';
    }

    function setStartState(charName, state) {
        if (!charName) return;
        const ctx = _getCtx();
        if (!ctx?.extensionSettings) return;
        if (!ctx.extensionSettings[STATE_KEY]) ctx.extensionSettings[STATE_KEY] = {};
        if (!ctx.extensionSettings[STATE_KEY].startStateByChar) {
            ctx.extensionSettings[STATE_KEY].startStateByChar = {};
        }
        ctx.extensionSettings[STATE_KEY].startStateByChar[charName] =
            state === 'clicked' ? 'clicked' : 'initial';
        if (typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
    }

    function isStartButtonEnabledForCurrentChar() {
        try {
            const charName = _getCurrentCharName();
            if (!charName) return false;
            if (window.VariableManager?.isStartButtonEnabledForChar) {
                return window.VariableManager.isStartButtonEnabledForChar(charName) === true;
            }
            return false;
        } catch (e) { return false; }
    }

    async function resolveGameStartValue() {
        try {
            const startEntry = await window.LorebookExpansion?.getStartEntry?.();
            const name = typeof startEntry === 'string' ? startEntry : startEntry?.name;
            if (typeof name === 'string' && name.trim()) {
                const resolved = await window.VariableManager?.resolveVariablePlaceholders?.(name) || name;
                return resolved.trim();
            }
        } catch (error) {
            console.warn(LOG, '開始エントリ名の取得に失敗しました:', error);
        }
        return GAME_START_NUMBER;
    }

    async function updateGameStartButtonTitle(btn) {
        if (!btn || btn.classList.contains('game-reset-choice')) return;
        const value = await resolveGameStartValue();
        if (btn.isConnected === false) return;
        btn.title = `クリックで「${value}」を送信`;
    }

    function updateGameStartButtonTitles() {
        document.querySelectorAll('.game-start-choice:not(.game-reset-choice)').forEach(btn => {
            updateGameStartButtonTitle(btn);
        });
    }

    // ============================================================
    // 汎用ヘルパー
    // ============================================================
    // ★ 全角数字 → 半角数字
    function toHalfWidthDigits(str) {
        return String(str || '').replace(/[\uFF10-\uFF19]/g,
            c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
    }

    // ★ 選択肢テキストから「先頭の番号」を取り出す（番号方式の旧データ互換）
    //   - 「001 森へ行く」「００１ 森へ」「【001】森へ」「・002」「1. はい」「選択肢「003」」
    //   - 「3人で行く」「射程400…」のように文章の一部である数字は番号扱いしない
    function extractNumFromItem(item) {
        if (!item) return null;
        const text = toHalfWidthDigits((item.textContent || '').trim());
        if (!text) return null;
        let m = text.match(/^[\s\-・*#>【\[「『(（]*(\d{1,4})(?=$|[\s.:：、。)）】\]」』\-])/);
        if (m) return m[1].padStart(3, '0');
        m = text.match(/^選択肢[「『"']?(\d{1,4})/);
        if (m) return m[1].padStart(3, '0');
        return null;
    }

    // ★ 送信する文字列: 番号があれば番号、なければ選択肢の文章そのもの
    function getSendValue(item) {
        const num = extractNumFromItem(item);
        if (num) return num;
        const text = (item?.textContent || '').replace(/\s+/g, ' ').trim();
        return text || null;
    }

    function setTextareaValue(textarea, value) {
        textarea.value = value;
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }

    function isGenerating() {
        const stop = document.getElementById('mes_stop');
        if (!stop) return false;
        const cs = getComputedStyle(stop);
        return cs.display !== 'none' && cs.visibility !== 'hidden';
    }

    function sendMessage(textarea, skipManagementGuard = false) {
        const skipGuard = skipManagementGuard && window.__lbeManagementSendGuardInstalled === true;
        if (skipGuard) textarea.dataset.choiceClickSkipManagementGuard = 'true';
        try {
            const sendBtn = document.getElementById('send_but');
            if (sendBtn) { sendBtn.click(); return true; }
            const ev = new KeyboardEvent('keydown', {
                key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
                bubbles: true, cancelable: true,
            });
            textarea.dispatchEvent(ev);
            return false;
        } finally {
            if (skipGuard) delete textarea.dataset.choiceClickSkipManagementGuard;
        }
    }

    function flashItem(item, mode) {
        if (!item) return;
        item.classList.remove('choice-click-flash');
        void item.offsetWidth;
        item.classList.add('choice-click-flash');
        item.dataset.choiceClickMode = mode || '';
        setTimeout(() => {
            item.classList.remove('choice-click-flash');
            delete item.dataset.choiceClickMode;
        }, 600);
    }

    (function injectSelectedStyle() {
        if (document.getElementById('choice-click-hidden-style')) return;
        const style = document.createElement('style');
        style.id = 'choice-click-hidden-style';
        style.textContent = `
            .lbe-choices-block.choice-click-hidden > .lbe-choices-list,
            .lbe-choices-block.choice-click-hidden > .rb-dummy,
            .lbe-choice-item.choice-click-selected {
                display: none !important;
                pointer-events: none !important;
            }
        `;
        document.head.appendChild(style);
    })();
    
    const MANAGEMENT_PROCESSED_ATTR = 'data-choice-management-processed';
    const MANAGEMENT_PROCESSING_ATTR = 'data-choice-management-processing';
    const _managementEntryIndexes = new Map();
    const _managementEntrySources = new Map();
    let _managementNavigationInFlight = false;

    function _normalizeManagementValue(value) {
        return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
    }

    function _getManagementEntryUid(lbe, entries, entry) {
        if (!entry) return null;
        try {
            const uid = lbe?.getChoiceEntryUid?.(entries, entry);
            if (uid !== null && uid !== undefined) return uid;
        } catch (error) {}
        if (entry.uid !== null && entry.uid !== undefined) return entry.uid;
        if (entry.id !== null && entry.id !== undefined) return entry.id;
        if (Array.isArray(entries)) {
            const index = entries.indexOf(entry);
            if (index >= 0) return index;
        }
        const key = Object.keys(entries || {}).find(key => entries[key] === entry);
        return key ?? null;
    }

    function _setManagementEntryIndex(entries, worldName, force = false) {
        if (!worldName) return;
        if (!force && _managementEntrySources.get(worldName) === entries && _managementEntryIndexes.has(worldName)) return;
        const lbe = window.LorebookExpansion;
        const values = new Set();
        for (const entry of Object.values(entries || {})) {
            if (!entry) continue;
            const uid = _getManagementEntryUid(lbe, entries, entry);
            let data = null;
            let fallback = null;
            try { data = lbe?.getDataFor?.(worldName, uid, entry); } catch (error) {}
            try { fallback = lbe?.getData?.(entry); } catch (error) {}
            const managed = lbe?.isManagementEntry?.(data) || data?.choiceManager?.enabled === true ||
                lbe?.isManagementEntry?.(fallback) || fallback?.choiceManager?.enabled === true;
            if (!managed) continue;
            const keys = lbe?.getEntryKeys?.(entry) ||
                (Array.isArray(entry.keys) ? entry.keys : Array.isArray(entry.key) ? entry.key : []);
            const addName = name => {
                const normalized = _normalizeManagementValue(name);
                if (!normalized) return;
                values.add(normalized);
                values.add(normalized.replace(/\s*[（(].*?[）)]\s*$/, '').trim());
            };
            const addDisplayName = name => {
                addName(name);
                const replaced = window.VariableManager?.replaceVariablePlaceholders?.(name, worldName);
                if (replaced !== undefined && replaced !== name) addName(replaced);
            };
            addDisplayName(entry.comment);
            addDisplayName(uid);
            for (const key of keys) addDisplayName(key);
        }
        _managementEntryIndexes.set(worldName, values);
        _managementEntrySources.set(worldName, entries);
    }

    async function _refreshManagementEntryIndex(force = false) {
        try {
            const lbe = window.LorebookExpansion;
            const worldName = lbe?.getChoicesWorldName?.() || lbe?.getCurrentWorldName?.();
            if (!worldName) return;
            const entries = await lbe?.loadWorldInfoEntriesByName?.(worldName);
            if (entries) _setManagementEntryIndex(entries, worldName, force);
        } catch (error) {}
    }

    function _isManagementEntryValue(value) {
        const lbe = window.LorebookExpansion;
        const worldName = lbe?.getChoicesWorldName?.() || lbe?.getCurrentWorldName?.();
        let values = _managementEntryIndexes.get(worldName);
        if (!values) {
            const cachedEntries = window.world_info?.[worldName]?.entries ||
                window.SillyTavern?.getContext?.()?.world_info?.[worldName]?.entries;
            if (cachedEntries) {
                _setManagementEntryIndex(cachedEntries, worldName);
                values = _managementEntryIndexes.get(worldName);
            }
        }
        if (!values) return false;
        const normalized = _normalizeManagementValue(value);
        if (values.has(normalized)) return true;
        const withoutNumber = normalized.replace(/^\d{1,4}\s*/, '').trim();
        return withoutNumber !== normalized && values.has(withoutNumber);
    }

    function _managementSendGuard(event) {
        const textarea = document.getElementById('send_textarea');
        if (!textarea || textarea.dataset.choiceClickSkipManagementGuard === 'true') return;
        if (!_isManagementEntryValue(textarea.value)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        _tryManagementNavigation(textarea.value, null);
    }

    function _installManagementSendGuard() {
        if (window.__lbeManagementSendGuardInstalled) return;
        window.__lbeManagementSendGuardInstalled = true;
        document.addEventListener('click', event => {
            if (event.target?.closest?.('#send_but')) _managementSendGuard(event);
        }, true);
        document.addEventListener('keydown', event => {
            if (event.target?.id === 'send_textarea' && event.key === 'Enter' &&
                !event.shiftKey && !event.isComposing) {
                _managementSendGuard(event);
            }
        }, true);
    }

    async function _managementGetBlockContext(blockEl) {
        const lbe = window.LorebookExpansion;
        if (!lbe) return null;
        const worldName = blockEl.dataset.lbeWorldName ||
            lbe.getChoicesWorldName?.() || lbe.getCurrentWorldName?.();
        if (!worldName) return null;
        const entries = await lbe.loadWorldInfoEntriesByName?.(worldName);
        if (!entries) return null;
        _setManagementEntryIndex(entries, worldName);
        const list = Object.values(entries);
        const uid = blockEl.dataset.lbeUid;
        let entry = null;
        if (uid !== undefined && uid !== '') {
            entry = Object.values(entries).find(item =>
                String(_getManagementEntryUid(lbe, entries, item)) === String(uid)
            ) || null;
        }
        if (!entry) {
            const mesEl = blockEl.closest('.mes');
            let userText = '';
            let previous = mesEl?.previousElementSibling;
            while (previous) {
                if (previous.getAttribute('is_user') === 'true') {
                    userText = previous.querySelector('.mes_text')?.textContent || '';
                    break;
                }
                previous = previous.previousElementSibling;
            }
            if (userText) entry = lbe.findEntryForUserText?.(list, userText, worldName) || null;
        }
        if (!entry) return null;
        const entryUid = _getManagementEntryUid(lbe, entries, entry);
        const data = lbe.getDataFor?.(worldName, entryUid, entry);
        return { worldName, entry, uid: entryUid, data, entries: list };
    }

    async function _managementGetVariables(context) {
        if (window.VariableManager?.getVariablesForConditions) {
            const result = await window.VariableManager.getVariablesForConditions(
                context.worldName,
                context.entry
            );
            if (result?.ok) return result.values || {};
        }
        const values = {};
        for (const entry of context.entries) {
            if (!entry) continue;
            const uid = _getManagementEntryUid(window.LorebookExpansion, context.entries, entry);
            if (uid === null || uid === undefined) continue;
            try {
                const data = window.LorebookExpansion.getDataFor(context.worldName, uid, entry);
                for (const variable of data?.variables || []) {
                    if (variable?.name) values[variable.name] = variable.value;
                }
            } catch (error) {}
        }
        return values;
    }

    function _managementEntryCandidates(value, sourceElement) {
        const itemText = _normalizeManagementValue(sourceElement?.textContent || '');
        const withoutNumber = itemText.replace(/^\d{1,4}\s*/, '').trim();
        return [...new Set([_normalizeManagementValue(value), itemText, withoutNumber].filter(Boolean))];
    }

    function _findManagementTarget(entries, worldName, value, sourceElement) {
        const lbe = window.LorebookExpansion;
        const list = Object.values(entries);
        const targets = [];
        for (const candidate of _managementEntryCandidates(value, sourceElement)) {
            const entry = lbe.findEntryForUserText?.(list, candidate, worldName) || null;
            if (entry && !targets.includes(entry)) targets.push(entry);
        }
        const choiceNumber = lbe.extractChoiceNumber?.(value) || extractNumFromItem(sourceElement);
        if (choiceNumber) {
            const entry = lbe.findEntryByChoice?.(list, choiceNumber) || null;
            if (entry && !targets.includes(entry)) targets.push(entry);
        }
        for (const entry of targets) {
            const uid = _getManagementEntryUid(lbe, entries, entry);
            let data = null;
            let fallback = null;
            try { data = lbe.getDataFor?.(worldName, uid, entry); } catch (error) {}
            try { fallback = lbe.getData?.(entry); } catch (error) {}
            if (lbe.isManagementEntry?.(data) || data?.choiceManager?.enabled === true) {
                return { entry, data, uid };
            }
            if (lbe.isManagementEntry?.(fallback) || fallback?.choiceManager?.enabled === true) {
                return { entry, data: fallback, uid };
            }
        }
        return null;
    }

    async function _managementNavigateToEntry(value, sourceElement) {
        const lbe = window.LorebookExpansion;
        if (!lbe || !value) return false;
        const sourceBlock = sourceElement?.closest?.('.lbe-choices-block') || null;
        const worldName = sourceBlock?.dataset.lbeWorldName ||
            lbe.getChoicesWorldName?.() || lbe.getCurrentWorldName?.();
        if (!worldName) return false;
        const entries = await lbe.loadWorldInfoEntriesByName?.(worldName);
        if (!entries) return _isManagementEntryValue(value);
        _setManagementEntryIndex(entries, worldName);
        const target = _findManagementTarget(entries, worldName, value, sourceElement);
        if (!target) return _isManagementEntryValue(value);
        const targetEntry = target.entry.uid === null || target.entry.uid === undefined
            ? { ...target.entry, uid: target.uid }
            : target.entry;
        try {
            window.VariableManager?.applyChangeVariablesForEntry?.(
                worldName,
                entries,
                target.entry,
                target.data
            );
        } catch (error) {
            console.warn(LOG, '管理エントリの変数更新に失敗しました:', error);
        }
        const canResolve = typeof lbe.resolveChoicesForDisplay === 'function';
        const autoOptions = {
            allowAutoSelect: !sourceBlock || sourceBlock.dataset.lbeAutoManage !== 'false',
            resolveRootManagement: true,
            autoSelect: {},
        };
        const variablesCache = new Map();
        const displayChoices = canResolve
            ? await lbe.resolveChoicesForDisplay(worldName, entries, target.entry, target.data, variablesCache, autoOptions)
            : target.data.choices;
        let userTextVariableValues = null;
        if (typeof lbe.getChoiceUserTextVariables === 'function') {
            try {
                userTextVariableValues = await lbe.getChoiceUserTextVariables(
                    worldName, entries, target.entry, target.data, variablesCache
                );
            } catch (error) {}
        }
        const source = {
            worldName,
            entry: targetEntry,
            autoManage: true,
            managementResolved: canResolve,
            preserveUserTextOnEntryChange: true,
            userText: target.data?.userText || target.data?.choiceManager?.userText || '',
            userTextVariableValues,
            userTextPosition: target.data?.userTextPosition || target.data?.choiceManager?.userTextPosition || 'before',
        };

        const blocks = Array.from(document.querySelectorAll('.lbe-choices-block'));
        const currentBlock = blocks.reverse().find(block => block.dataset.lbeAutoManage === 'true');
        let block = sourceBlock && sourceBlock.dataset.lbeAutoManage !== 'false'
            ? sourceBlock
            : currentBlock || sourceBlock;
        let rendered = false;
        if (!block && lbe.renderChoicesBlock) {
            const ctx = _getCtx();
            let messageIndex = -1;
            for (let i = (ctx?.chat?.length || 0) - 1; i >= 0; i--) {
                const message = ctx.chat[i];
                if (!message.is_system && !message.is_user) {
                    messageIndex = i;
                    break;
                }
            }
            if (messageIndex >= 0) {
                block = lbe.renderChoicesBlock(messageIndex, displayChoices, source);
                rendered = !!block;
            }
        }
        if (!block) return true;
        if (!rendered) {
            if (!lbe.updateChoicesBlock) return true;
            const updated = lbe.updateChoicesBlock(block, displayChoices, source);
            if (!updated) return true;
        }
        unlockChoices();
        await _managementProcessBlock(block, {
            worldName,
            entry: targetEntry,
            data: target.data,
            entries: Object.values(entries),
        });
        if (block) block.dataset.lbeManagementManaged = 'true';
        if (block && autoOptions.allowAutoSelect && autoOptions.autoSelect?.choice !== undefined && lbe.clickAutoChoice) {
            const choice = autoOptions.autoSelect.choice;
            setTimeout(() => {
                if (block.isConnected === false) return;
                lbe.clickAutoChoice(block, choice);
            }, 0);
        }
        return true;
    }

    async function _tryManagementNavigation(value, sourceElement) {
        if (_managementNavigationInFlight) return true;
        window.__lbeManagementNavigationGeneration = (window.__lbeManagementNavigationGeneration || 0) + 1;
        _managementNavigationInFlight = true;
        window.__lbeManagementNavigationInFlight = true;
        try {
            return await _managementNavigateToEntry(value, sourceElement);
        } catch (error) {
            console.warn(LOG, '管理エントリ遷移エラー:', error);
            return _isManagementEntryValue(value);
        } finally {
            _managementNavigationInFlight = false;
            window.__lbeManagementNavigationInFlight = false;
        }
    }

    function _managementClearBlock(blockEl) {
        blockEl.querySelectorAll('.rb-dummy').forEach(element => element.remove());
        blockEl.querySelectorAll('.lbe-choices-list > .lbe-choice-item').forEach(item => {
            item.style.display = '';
            item.classList.remove('rb-hidden');
        });
    }

    async function _managementRandomClick(element, event) {
        event.preventDefault();
        event.stopPropagation();
        let values = [];
        try { values = JSON.parse(element.getAttribute('data-rb-vals') || '[]'); } catch (error) { return; }
        if (!Array.isArray(values) || values.length === 0) return;
        const pick = values[Math.floor(Math.random() * values.length)];
        if (!pick) return;
        if (await _tryManagementNavigation(pick, element)) return;
        const textarea = document.getElementById('send_textarea');
        if (!textarea) return;
        const now = Date.now();
        if (now - _lastClickTime < CLICK_DEBOUNCE_MS) return;
        if (isGenerating()) {
            try { window.toastr?.warning?.('応答生成中です'); } catch (error) {}
            return;
        }
        _lastClickTime = now;
        hideChoicesAfterClick();
        setTextareaValue(textarea, pick);
        flashItem(element, 'sending');
        sendMessage(textarea);
    }

    async function _managementProcessBlock(blockEl, preloadedContext = null) {
        if (!blockEl || blockEl.getAttribute(MANAGEMENT_PROCESSING_ATTR) === '1') return;
        if (blockEl.dataset.lbeManagementResolved === 'true') return;
        blockEl.setAttribute(MANAGEMENT_PROCESSING_ATTR, '1');
        try {
            const context = preloadedContext || await _managementGetBlockContext(blockEl);
            if (!context?.data) return;
            const manager = context.data.choiceManager;
            const isCurrentMessage = blockEl.dataset.lbeAutoManage !== 'false';
            if (!manager?.enabled || !isCurrentMessage) {
                _managementClearBlock(blockEl);
                blockEl.removeAttribute(MANAGEMENT_PROCESSED_ATTR);
                return;
            }
            const items = Array.from(blockEl.querySelectorAll('.lbe-choices-list > .lbe-choice-item'));
            if (items.length === 0) return;
            const variables = await _managementGetVariables(context);
            const resolution = window.LorebookExpansion.resolveChoiceManager?.(context.data, variables);
            if (!resolution) return;
            const signature = JSON.stringify({ uid: context.uid ?? context.entry.uid ?? context.entry.id, resolution });
            if (blockEl.getAttribute(MANAGEMENT_PROCESSED_ATTR) === signature) return;
            blockEl.setAttribute(MANAGEMENT_PROCESSED_ATTR, signature);
            _managementClearBlock(blockEl);

            if (resolution.mode === 'random') {
                const values = resolution.randomIndexes
                    .map(index => getSendValue(items[index]))
                    .filter(Boolean);
                if (values.length === 0) return;
                items.forEach(item => {
                    item.style.display = 'none';
                    item.classList.add('rb-hidden');
                });
                const dummy = document.createElement('div');
                dummy.className = 'lbe-choice-item rb-dummy management-random-dummy';
                const randomLabel = String(manager.randomLabel || 'ランダム選択').trim() || 'ランダム選択';
                dummy.textContent = `${randomLabel} (${values.length}通り)`;
                dummy.setAttribute('data-rb-vals', JSON.stringify(values));
                dummy.setAttribute('role', 'button');
                dummy.setAttribute('tabindex', '0');
                dummy.title = 'クリックでランダムに1つ選択';
                dummy.addEventListener('click', event => _managementRandomClick(dummy, event));
                dummy.addEventListener('keydown', event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        _managementRandomClick(dummy, event);
                    }
                });
                blockEl.appendChild(dummy);
                return;
            }

            const visible = new Set(resolution.mode === 'auto' && Number.isInteger(resolution.autoIndex)
                ? [resolution.autoIndex]
                : resolution.visibleIndexes || []);
            items.forEach((item, index) => {
                const show = visible.has(index);
                item.style.display = show ? '' : 'none';
                item.classList.toggle('rb-hidden', !show);
            });
        } catch (error) {
            console.warn('[ChoiceClick] Management Entry Error:', error);
        } finally {
            blockEl.removeAttribute(MANAGEMENT_PROCESSING_ATTR);
        }
    }

    let _managementRefreshTimer = null;

    function _managementScheduleRefresh() {
        const navigationGeneration = window.__lbeManagementNavigationGeneration || 0;
        if (_managementNavigationInFlight) return;
        if (_managementRefreshTimer) clearTimeout(_managementRefreshTimer);
        _managementRefreshTimer = setTimeout(() => {
            _managementRefreshTimer = null;
            if (_managementNavigationInFlight ||
                (window.__lbeManagementNavigationGeneration || 0) !== navigationGeneration) return;
            _managementRefreshBlocks();
        }, 100);
    }

    function _managementRefreshBlocks() {
        document.querySelectorAll('.lbe-choices-block').forEach(block => {
            block.removeAttribute(MANAGEMENT_PROCESSED_ATTR);
            _managementProcessBlock(block);
        });
    }

    function _managementSetupObserver() {
        const observer = new MutationObserver(mutations => {
            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    if (node.classList?.contains('lbe-choices-block')) {
                        _managementProcessBlock(node);
                    } else if (node.querySelectorAll) {
                        node.querySelectorAll('.lbe-choices-block').forEach(block => _managementProcessBlock(block));
                    }
                }
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }

    // ============================================================
    // 選択肢クリック処理
    // ============================================================
    async function handleChoiceClick(item, event) {
        if (!item) return;
        const isAutoSelect = item.dataset?.lbeAutoSelect === 'true';
        if (isAutoSelect && item.dataset) delete item.dataset.lbeAutoSelect;
        const num = getSendValue(item);
        if (!num) {
            console.warn(LOG, '選択肢テキストが空です');
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (await _tryManagementNavigation(num, item)) return;
    
        const textarea = document.getElementById('send_textarea');
        if (!textarea) {
            console.warn(LOG, '#send_textarea が見つかりません');
            return;
        }
    
        if (event.shiftKey) {
            setTextareaValue(textarea, num);
            textarea.focus();
            flashItem(item, 'input-only');
            return;
        }
    
        const now = Date.now();
        if (!isAutoSelect && now - _lastClickTime < CLICK_DEBOUNCE_MS) {
            console.debug(LOG, '連打防止のためスキップ');
            return;
        }
        if (isGenerating()) {
            console.warn(LOG, '応答生成中のため送信できません');
            try { window.toastr?.warning?.('応答生成中です。完了してから選択してください'); } catch (e) { /* ignore */ }
            return;
        }
        hideChoicesAfterClick();
        _lastClickTime = now;
        setTextareaValue(textarea, num);
        flashItem(item, 'sending');
        sendMessage(textarea);
    }

    // ★ 属性付与のみ（リスナーは installDelegatedHandlers で document に 1 つだけ）
    //   - 要素の作り直し・innerHTML 複製でリスナーが失われても動作する
    //   - テキストが後から変わっても毎回番号を取り直す
    function bindChoiceItems() {
        document.querySelectorAll('.lbe-choice-item').forEach(item => {
            if (item.classList.contains('rb-dummy')) return;
            const val = getSendValue(item);
            if (!val) return;
            if (item.dataset.choiceNum === val && item.dataset.choiceClickBound === '1') return;
            item.dataset.choiceClickBound = '1';
            item.dataset.choiceNum = val;
            item.setAttribute('role', 'button');
            item.setAttribute('tabindex', '0');
            item.setAttribute('title', `クリックで「${val}」を送信（Shift+クリックで入力のみ）`);
        });
    }

    function installDelegatedHandlers() {
        if (window.__choiceClickDelegated) return;
        window.__choiceClickDelegated = true;
        document.addEventListener('click', (e) => {
            const item = e.target?.closest?.('.lbe-choice-item');
            if (!item) return;
            if (item.classList.contains('rb-dummy')) return;
            handleChoiceClick(item, e);
        }, true);
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            const item = e.target?.closest?.('.lbe-choice-item');
            if (!item) return;
            if (item.classList.contains('rb-dummy')) return;
            e.preventDefault();
            handleChoiceClick(item, e);
        }, true);
    }

    // ============================================================
    // ★ ST「Start new chat?」ダイアログ自動解決
    //   - armDialogAutoResolver() で数秒間だけ MutationObserver を有効化
    //   - #del_chat_checkbox を持つダイアログ（= Start new chat?）を検出したら
    //     チェックを ON にして .popup-button-ok[data-result="1"] をクリック
    //   - 解決済みダイアログは WeakSet で記録し二重クリックを防止
    // ============================================================
    const _resolvedDialogs = new WeakSet();
    let _dialogResolverObserver = null;
    let _dialogResolverTimer = null;

    function isNewChatDialog(dialog) {
        if (!dialog) return false;
        // #del_chat_checkbox を持つ = 「Start new chat?」確定
        if (dialog.querySelector('#del_chat_checkbox')) return true;
        // フォールバック: テキストで判定
        const text = (dialog.textContent || '').toLowerCase();
        return /start new chat|新しいチャット/.test(text) &&
               dialog.querySelector('.popup-button-ok[data-result="1"]') !== null;
    }

    function resolveNewChatDialog(dialog) {
        if (!dialog) return false;

        // チェックボックスを ON
        const cb = dialog.querySelector('#del_chat_checkbox');
        if (cb && !cb.checked) {
            cb.checked = true;
            try {
                cb.dispatchEvent(new Event('input', { bubbles: true }));
                cb.dispatchEvent(new Event('change', { bubbles: true }));
            } catch (e) { /* ignore */ }
        }

        // 「はい」をクリック
        const ok = dialog.querySelector('.popup-button-ok[data-result="1"]')
                || dialog.querySelector('.popup-controls [data-result="1"]');
        if (ok) {
            ok.click();
            return true;
        }
        return false;
    }

    function scanAndResolveDialogs() {
        const dialogs = document.querySelectorAll('dialog.popup[open], dialog[open]');
        for (const d of dialogs) {
            if (_resolvedDialogs.has(d)) continue;
            if (!isNewChatDialog(d)) continue;
            if (resolveNewChatDialog(d)) {
                _resolvedDialogs.add(d);
                console.log(LOG, 'Start new chat ダイアログを自動解決しました');
            }
        }
    }

    function armDialogAutoResolver(durationMs = 5000) {
        if (_dialogResolverObserver) {
            _dialogResolverObserver.disconnect();
            _dialogResolverObserver = null;
        }
        if (_dialogResolverTimer) {
            clearTimeout(_dialogResolverTimer);
            _dialogResolverTimer = null;
        }

        // 即座に 1 回スキャン
        scanAndResolveDialogs();

        // DOM 変化を監視
        _dialogResolverObserver = new MutationObserver(() => {
            scanAndResolveDialogs();
        });
        _dialogResolverObserver.observe(document.body, { childList: true, subtree: true });

        // 一定時間後に停止
        _dialogResolverTimer = setTimeout(() => {
            if (_dialogResolverObserver) {
                _dialogResolverObserver.disconnect();
                _dialogResolverObserver = null;
            }
            _dialogResolverTimer = null;
        }, durationMs);
    }

    // ============================================================
    // ゲーム開始 / リセットボタン
    // ============================================================
    function createGameButton(isReset) {
        const btn = document.createElement('div');
        btn.className = 'game-start-choice';
        if (isReset) btn.classList.add('game-reset-choice');
        btn.textContent = isReset ? 'リセット' : 'ゲーム開始';
        btn.setAttribute('role', 'button');
        btn.setAttribute('tabindex', '0');
        btn.setAttribute('title', isReset
            ? 'クリックでチャットをリセットしてゲームを最初からやり直す'
            : `クリックで「${GAME_START_NUMBER}」を送信`);

        const handler = async (e) => {
            if (e) { e.preventDefault(); e.stopPropagation(); }
            const now = Date.now();
            if (now - _lastClickTime < CLICK_DEBOUNCE_MS) return;
            _lastClickTime = now;

            if (isReset) {
                handleResetClick(btn);
            } else {
                const charName = _getCurrentCharName();
                if (charName) {
                    setStartState(charName, 'clicked');
                    try { setupFirstMessageAsChoice(); } catch (err) { /* ignore */ }
                }

                const value = await resolveGameStartValue();
                if (charName && _getCurrentCharName() !== charName) return;
                const textarea = document.getElementById('send_textarea');
                if (!textarea) {
                    console.warn(LOG, '#send_textarea が見つかりません');
                    return;
                }
                setTextareaValue(textarea, value);
                flashItem(btn, 'sending');
                sendMessage(textarea, true);
            }
        };

        btn.addEventListener('click', handler);
        btn.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handler(e);
            }
        });

        if (!isReset) updateGameStartButtonTitle(btn);
        return btn;
    }

    async function handleResetClick(btn) {
        const charName = _getCurrentCharName();
        if (!charName) return;

        // バトル中なら終了させておく
        try {
            if (window.VariableManager?.isBattleActive?.()) {
                window.VariableManager.endBattle();
            }
        } catch (e) { /* ignore */ }

        // ★ リセットボタン押下時のみプレイヤーHPを全回復
        //   バトル中の敗北などでは HP を維持する
        try {
            if (window.UserStatus?.fullHeal) {
                window.UserStatus.fullHeal();
                console.log(LOG, '💚 リセットボタン押下: プレイヤーHPを全回復');
            }
        } catch (e) { /* ignore */ }

        // ボタンを一時的に隠す
        btn.style.display = 'none';

        const success = await triggerNewChat();

        if (!success) {
            console.warn(LOG, 'リセットに失敗しました。ボタンを復元します');
            try { setupFirstMessageAsChoice(); } catch (e) { /* ignore */ }
            return;
        }

        // state 更新とボタン再生成は CHAT_CHANGED ハンドラ
        // (checkAndResetStateOnChatChanged) に一任する。
        // ただし 5 秒経っても反映されない場合は明示的に再生成。
        const startTime = Date.now();
        const watch = () => {
            if (getStartState(charName) === 'initial') {
                try { setupFirstMessageAsChoice(); } catch (e) { /* ignore */ }
                return;
            }
            if (Date.now() - startTime > 5000) {
                console.warn(LOG, 'リセット完了を検出できませんでした。ボタンを復元します');
                try { setupFirstMessageAsChoice(); } catch (e) { /* ignore */ }
                return;
            }
            setTimeout(watch, 200);
        };
        setTimeout(watch, 200);
    }

    async function triggerNewChat() {
        // ★ ダイアログ自動解決を有効化（メニューアイテム経由で
        //   「Start new chat?」ダイアログが出ても自動で「はい」まで進める）
        armDialogAutoResolver(5000);

        // ① メニューアイテム経由（ST 標準のリセットフロー。ダイアログは resolver が解決）
        try {
            const menuItem = document.getElementById('option_start_new_chat');
            if (menuItem) {
                menuItem.click();
                return true;
            }
        } catch (e) { /* fall through */ }

        // ② Slash command 経由（ダイアログを出さずに直接実行できる場合）
        try {
            const ctx = _getCtx();
            if (ctx?.executeSlashCommandsWithOptions) {
                await ctx.executeSlashCommandsWithOptions('/newchat delete=true');
                return true;
            }
        } catch (e) { /* fall through */ }

        // ③ Slash command 経由（window グローバル）
        try {
            if (typeof window.executeSlashCommandsWithOptions === 'function') {
                await window.executeSlashCommandsWithOptions('/newchat delete=true');
                return true;
            }
        } catch (e) { /* fall through */ }

        return false;
    }

    function removeGameStartButtons() {
        document.querySelectorAll('.game-start-choice').forEach(el => el.remove());
        const c = document.getElementById('game-start-button-container');
        if (c) c.remove();
        document.querySelectorAll('.gic-game-start-fallback').forEach(el => el.remove());
    }

    // ============================================================
    // first_mes 末尾へのボタン配置
    // ============================================================
    function setupFirstMessageAsChoice() {
        const enabled = isStartButtonEnabledForCurrentChar();

        if (!enabled) {
            removeGameStartButtons();
            return;
        }

        const charName = _getCurrentCharName();
        const state = getStartState(charName);
        const needsReset = state === 'clicked';

        const mesEl = document.querySelector('.mes[mesid="0"]');
        const isUser = mesEl?.getAttribute('is_user') === 'true';
        const mesTextEl = (mesEl && !isUser) ? mesEl.querySelector('.mes_text') : null;
        const existingContainer = document.getElementById('game-start-button-container');

        // 対象要素に正しい種別のボタンが入っていることを保証するヘルパ
        const ensureButton = (target) => {
            if (!target) return;
            const existing = target.querySelector(':scope > .game-start-choice');
            if (existing) {
                const isReset = existing.classList.contains('game-reset-choice');
                if (isReset === needsReset) {
                    // 既に正しい種別 → display:none だけクリア
                    existing.style.removeProperty('display');
                    return;
                }
                existing.remove();
            }
            target.querySelectorAll(':scope > .game-start-choice').forEach(el => el.remove());
            target.appendChild(createGameButton(needsReset));
        };

        // ── ① mes_text が存在する → その末尾に配置 ──
        if (mesTextEl) {
            if (existingContainer) existingContainer.remove();
            document.querySelectorAll('.game-start-choice').forEach(el => {
                if (!mesTextEl.contains(el)) el.remove();
            });
            document.querySelectorAll('.gic-game-start-fallback').forEach(el => el.remove());
            ensureButton(mesTextEl);
            return;
        }

        // ── ② mesid=0 はあるが mes_text が無い → フォールバックを作成 ──
        if (mesEl && !isUser) {
            if (existingContainer) existingContainer.remove();

            let fallback = mesEl.querySelector('.gic-game-start-fallback');
            if (!fallback) {
                fallback = document.createElement('div');
                fallback.className = 'mes_text gic-game-start-fallback';
                const contentEl = mesEl.querySelector('.mes_block') || mesEl;
                contentEl.appendChild(fallback);
            }

            document.querySelectorAll('.game-start-choice').forEach(el => {
                if (!fallback.contains(el)) el.remove();
            });
            document.querySelectorAll('.gic-game-start-fallback').forEach(el => {
                if (el !== fallback) el.remove();
            });

            ensureButton(fallback);
            return;
        }

        // ── ③ mesid=0 自体が無い → #chat 直下にコンテナを作成 ──
        document.querySelectorAll('.mes .game-start-choice').forEach(el => el.remove());
        document.querySelectorAll('.gic-game-start-fallback').forEach(el => el.remove());

        if (existingContainer) {
            ensureButton(existingContainer);
            return;
        }

        const chatEl = document.getElementById('chat');
        if (!chatEl) return;

        const container = document.createElement('div');
        container.id = 'game-start-button-container';
        container.className = 'game-start-button-container';
        container.appendChild(createGameButton(needsReset));

        const firstMes = chatEl.querySelector('.mes');
        if (firstMes && firstMes.parentNode === chatEl) {
            chatEl.insertBefore(container, firstMes);
        } else {
            chatEl.appendChild(container);
        }
    }

    // ============================================================
    // セリフ色 (#q-text-color) からホバー配色を動的に導出
    // ============================================================
    function hexToHsl(hex) {
        hex = String(hex || '').replace('#', '').trim();
        if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
        if (hex.length !== 6) return null;
        const r = parseInt(hex.slice(0, 2), 16) / 255;
        const g = parseInt(hex.slice(2, 4), 16) / 255;
        const b = parseInt(hex.slice(4, 6), 16) / 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const l = (max + min) / 2;
        let h = 0, s = 0;
        if (max !== min) {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
                case r: h = (g - b) / d + (g < b ? 6 : 0); break;
                case g: h = (b - r) / d + 2; break;
                case b: h = (r - g) / d + 4; break;
            }
            h /= 6;
        }
        return { h: h * 360, s: s * 100, l: l * 100 };
    }

    function hslCss(h, s, l, a) {
        if (a === undefined) {
            return `hsl(${h.toFixed(1)}, ${s.toFixed(1)}%, ${l.toFixed(1)}%)`;
        }
        return `hsla(${h.toFixed(1)}, ${s.toFixed(1)}%, ${l.toFixed(1)}%, ${a})`;
    }

    let _qColorInputEl = null;

    function updateChoiceColorsFromQ() {
        const input = document.getElementById('q-text-color');
        if (!input || !input.value) return;
        const hsl = hexToHsl(input.value);
        if (!hsl) return;

        const baseS = Math.max(hsl.s, 55);
        const accentS = Math.min(Math.max(hsl.s, 75), 100);
        const hue = hsl.h;

        const bg = hslCss(hue, baseS, 42);
        const border = hslCss(hue, accentS, 65);
        const bar = border;
        const glowSoft = hslCss(hue, accentS, 65, 0.55);
        const glowRing = hslCss(hue, accentS, 65, 0.40);
        const activeBg = hslCss(hue, baseS, 34);
        const sendingBg = hslCss(hue, baseS, 50);
        const sendingFl = hslCss(hue, baseS, 62);

        const root = document.documentElement.style;
        root.setProperty('--choice-hover-bg', bg);
        root.setProperty('--choice-hover-border', border);
        root.setProperty('--choice-hover-bar', bar);
        root.setProperty('--choice-hover-glow-soft', glowSoft);
        root.setProperty('--choice-hover-glow-ring', glowRing);
        root.setProperty('--choice-active-bg', activeBg);
        root.setProperty('--choice-sending-bg', sendingBg);
        root.setProperty('--choice-sending-flash-bg', sendingFl);
    }

    function watchQColorInput() {
        let _lastValue = null;
        let _logged = false;

        const check = () => {
            const input = document.getElementById('q-text-color');
            if (!input) return;
            const v = input.value || '';
            if (!v) return;
            if (v === _lastValue) return;
            _lastValue = v;
            if (!_logged) {
                _logged = true;
                console.log(LOG, '#q-text-color を検出:', v);
            }
            updateChoiceColorsFromQ();
        };

        const tryBind = () => {
            const input = document.getElementById('q-text-color');
            if (!input) return;
            if (_qColorInputEl !== input) {
                if (_qColorInputEl) {
                    _qColorInputEl.removeEventListener('input', check);
                    _qColorInputEl.removeEventListener('change', check);
                }
                input.addEventListener('input', check);
                input.addEventListener('change', check);
                _qColorInputEl = input;
            }
        };

        setInterval(() => { tryBind(); check(); }, 200);

        const obs = new MutationObserver(() => { tryBind(); check(); });
        obs.observe(document.body, { childList: true, subtree: true });

        tryBind();
        check();
    }

    // ============================================================
    // 新規チャット検出時の state リセット
    // ============================================================
    function checkAndResetStateOnChatChanged() {
        try {
            const ctx = _getCtx();
            if (!ctx?.chat) return;
            const charName = _getCurrentCharName();
            if (!charName) return;

            const nonSystem = ctx.chat.filter(m => !m.is_system).length;
            if (nonSystem <= 1) {
                if (getStartState(charName) !== 'initial') {
                    setStartState(charName, 'initial');
                    console.log(LOG, `新しいチャットを検出: state を initial にリセット (char="${charName}")`);
                    setTimeout(() => {
                        try { setupFirstMessageAsChoice(); } catch (e) { /* ignore */ }
                    }, 100);
                }
            }
        } catch (e) { /* ignore */ }
    }

    (function setupChatChangedListeners() {
        const tryInstall = () => {
            const ctx = _getCtx();
            if (!ctx?.eventSource || !ctx?.eventTypes) {
                setTimeout(tryInstall, 500);
                return;
            }
            const et = ctx.eventTypes;
            const es = ctx.eventSource;
            const on = (name, fn) => {
                if (et[name] && typeof es.on === 'function') es.on(et[name], fn);
            };
            on('CHAT_CHANGED', () => {
                _refreshManagementEntryIndex(true);
                setTimeout(checkAndResetStateOnChatChanged, 200);
            });
            on('CHARACTER_SELECTED', () => {
                _refreshManagementEntryIndex(true);
                setTimeout(() => {
                    checkAndResetStateOnChatChanged();
                    updateGameStartButtonTitles();
                }, 300);
            });
        };
        tryInstall();
    })();

    // ============================================================
    // MutationObserver + 初期化
    // ============================================================
    let _pending = false;
    function scheduleBind() {
        if (_pending) return;
        _pending = true;
        requestAnimationFrame(() => {
            _pending = false;
            try {
                bindChoiceItems();
                setupFirstMessageAsChoice();
            } catch (e) { console.warn(LOG, e); }
        });
    }

    function setupObserver() {
        const observer = new MutationObserver(() => scheduleBind());
        observer.observe(document.body, { childList: true, subtree: true });
        console.log(LOG, 'MutationObserver を設置');
    }

function hideChoicesAfterClick() {
    document.querySelectorAll('.lbe-choices-block').forEach(block => {
        block.classList.add('choice-click-hidden');
    });
    document.querySelectorAll('.lbe-choice-item').forEach(el => {
        el.classList.add('choice-click-selected');
        el.setAttribute('aria-disabled', 'true');
    });
    try {
        window.LorebookExpansion?.hideChoicesAfterClick?.();
    } catch (error) {
        console.warn(LOG, '選択肢の非表示に失敗しました:', error);
    }
}

function unlockChoices() {
    document.querySelectorAll('.lbe-choice-item').forEach(el => {
        if (el.closest('.choice-click-hidden')) return;
        el.classList.remove('choice-click-selected');
        el.removeAttribute('aria-disabled');
    });
}

function setupGenerationEndListeners() {
    // GIC の画像生成完了イベント
    window.addEventListener('gic-image-generation-ended', () => {
        unlockChoices();
    });
    
    // ST のテキスト生成完了イベント
    try {
        const ctx = typeof SillyTavern !== 'undefined' ? SillyTavern.getContext() : null;
        if (ctx?.eventSource && ctx?.eventTypes?.GENERATION_ENDED) {
            ctx.eventSource.on(ctx.eventTypes.GENERATION_ENDED, () => {
                setTimeout(unlockChoices, 500); // 少し遅らせて解除
            });
        }
    } catch (e) { /* ignore */ }
}

function init() {
    installDelegatedHandlers();
    _installManagementSendGuard();
    _refreshManagementEntryIndex(true);
    bindChoiceItems();
    setupFirstMessageAsChoice();
    watchQColorInput();
    setupGenerationEndListeners();
    _managementSetupObserver();
    document.querySelectorAll('.lbe-choices-block').forEach(block => _managementProcessBlock(block));
    
    window.addEventListener('variable-manager-start-changed', () => {
        setTimeout(() => {
            setupFirstMessageAsChoice();
            _managementScheduleRefresh();
        }, 50);
    });
    window.addEventListener('lbe-lex-data-updated', () => {
        _refreshManagementEntryIndex(true);
        _managementScheduleRefresh();
        setupFirstMessageAsChoice();
        updateGameStartButtonTitles();
    });
    window.addEventListener('variable-manager-value-changed', () => {
        _refreshManagementEntryIndex(true);
        updateGameStartButtonTitles();
    });
    setupObserver();
    console.log(LOG, '初期化完了');
}
    
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // ============================================================
    // 公開 API
    // ============================================================
    window.ChoiceClick = {
        bind: bindChoiceItems,
        extractNum: extractNumFromItem,
        getSendValue,
        isManagementEntryValue: _isManagementEntryValue,
        updateColors: updateChoiceColorsFromQ,
        setupGameStart: setupFirstMessageAsChoice,
        getStartState,
        setStartState,
        // ★ デバッグ用: ダイアログを手動でスキャンして解決
        _resolveDialogOnce: () => {
            scanAndResolveDialogs();
        },
    };
})();
