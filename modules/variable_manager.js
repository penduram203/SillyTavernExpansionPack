// variable_manager.js
import('./sound_effects.js').catch(err => {
    console.warn('[VarManager] sound_effects.js のロードに失敗:', err);
});

(function () {
    'use strict';
    const LOG = '[VarManager]';
    const PANEL_ID = 'variable-manager-panel';
    const STYLE_ID = 'variable-manager-style';
    const POLL_INTERVAL_MS = 1500;
    const VARIABLE_CHANGE_DURATION_MS = 1000;
    const CHOICE_USER_MESSAGE_HIDE_CLASS = 'varmgr-choice-user-message-hidden';

    const EXT_SETTINGS_KEY = 'variable_manager';
    const BATTLE_START_BTN_CLASS = 'variable-battle-start-btn';
    const BATTLE_COMMANDS_ID = 'variable-battle-commands';
    const TITLE_SCREEN_ID = 'variable-title-screen';
    const COMMON_RULE_ENTRY_NAME = '00_共通ルール';
    const VAR_NAME_RPG_MODE = 'RPGモード';
    const VAR_NAME_CHOICES_MODE = '選択肢モード';
    const VAR_NAME_BATTLE_START = 'バトル開始';
    const VAR_NAME_TITLE_SCREEN = 'タイトル画面';
    const VAR_NAME_CHAT_WINDOW = 'チャットウィンドウ';

    // ============================================================
    // ★ 共通ルールエントリ名のマッチング（モジュールレベル共通関数）
    //   ST が comment に付加する注釈付き表記にも対応する。
    //   "00_共通ルール" / "00_共通ルール（常時有効）" / "00_共通ルール (Constant)" など
    //   - 完全一致 / startsWith / NFKC 正規化 / 括弧注釈の除去 の 4 段階で判定
    // ============================================================
    function tryMatchCommonRule(raw) {
        if (typeof raw !== 'string') return false;
        const t = raw.trim();
        if (!t) return false;
        const target = COMMON_RULE_ENTRY_NAME;
        if (t === target) return true;
        if (t.startsWith(target)) return true;
        try {
            const nt = t.normalize('NFKC');
            const ntarget = target.normalize('NFKC');
            if (nt === ntarget || nt.startsWith(ntarget)) return true;
        } catch (e) { /* ignore */ }
        const stripped = t.replace(/\s*[（(].*?[）)]\s*$/, '').trim();
        if (stripped === target || stripped.startsWith(target)) return true;
        return false;
    }

    // ★ タイミング定数
    const ENEMY_ATTACK_DELAY_MS = 600;   // （現在未使用）
    const ENTRY_999_DELAY_MS = 800;
    const DAMAGE_FLOAT_DELAY_MS = 400;   // （現在未使用）
    const DAMAGE_FLOAT_HOLD_MS = 2300;
    const DAMAGE_FLOAT_FADE_MS = 200;

    // ★ 攻撃シーケンス用タイミング
    const ATTACK_FLOAT_START_DELAY_MS = 0;
    const DAMAGE_FLOAT_START_DELAY_MS = 250;
    const ATTACK_FLOAT_HIDE_MS = 2000;
    const DAMAGE_FLOAT_HIDE_MS = 2250;
    const ATTACK_SEQUENCE_END_MS = 2450;

    // ★ 共通ルールフラグの短時間キャッシュ（連続 render の負荷低減）
    const COMMON_RULE_FLAGS_CACHE_MS = 200;

    // ★ タイミング定数
    //   - 主候補（char.data.extensions.world 等）は fetch が長引くケースを考慮して 10 秒
    //   - 副候補は 3 秒
    const PRIMARY_WORLDBOOK_TIMEOUT_MS = 10000;
    const SECONDARY_WORLDBOOK_TIMEOUT_MS = 3000;

    const BATTLE_DEFAULTS = {
        active: false,
        player_turn: 0,
        enemy_turn: 0,
        player_attack: 60,
        player_defense: 20,
        enemy_attack: 70,
        enemy_defense: 20,
        is_defending: false,
    };

    let _lastRenderKey = '';
    let _renderInFlight = false;
    let _lastChangeDisplayKey = null;
    let _variableRuntimeGeneration = 0;
    let _variableRuntimeResetSnapshot = null;
    let _initialized = false;
    // ★ 追加: 変数名ごとの表示設定と最新の値を保持するグローバルキャッシュ
    let _variableStateCache = {}; 
    let _variableRuntimeValues = {};
    let _variableSubstitutionCache = {};
    let _variableRuntimeExtraNames = {};
    let _explicitVariableActivations = new Map();
    let _variableChangeStates = new Map();
    let _variableChangeSequence = 0;
    // ★ 追加: 変数の表示設定を永続化するためのヘルパー群
    let _saveDisplaySettingsTimer = null;
    
    function saveDisplaySettingsToStorage() {
        const charName = getCurrentCharName();
        if (!charName) return;
        const s = _ensureExtSettings();
        if (!s) return;
        if (!s.displaySettingsByChar || typeof s.displaySettingsByChar !== 'object') {
            s.displaySettingsByChar = {};
        }
        
        const settings = {};
        for (const [name, state] of Object.entries(_variableStateCache)) {
            if (!state || typeof state !== 'object') continue;
            settings[name] = {
                displayType: state.displayType || 'none',
                displayLength: state.displayLength || '',
                displayCoordX: state.displayCoordX || '',
                displayCoordY: state.displayCoordY || '',
                displayFont: state.displayFont || '14',
                displayName: state.displayName === true,
                nameCoordX: state.nameCoordX || '',
                nameCoordY: state.nameCoordY || '',
            };
        }
        s.displaySettingsByChar[charName] = settings;
        try {
            const ctx = getSTContext();
            if (typeof ctx?.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
        } catch (e) { /* ignore */ }
    }
    
    function scheduleSaveDisplaySettings() {
        if (_saveDisplaySettingsTimer) clearTimeout(_saveDisplaySettingsTimer);
        _saveDisplaySettingsTimer = setTimeout(() => {
            _saveDisplaySettingsTimer = null;
            saveDisplaySettingsToStorage();
        }, 500);
    }
    
    function loadDisplaySettingsFromStorage() {
        const charName = getCurrentCharName();
        if (!charName) return;
        const s = _ensureExtSettings();
        if (!s?.displaySettingsByChar?.[charName]) return;
        
        const saved = s.displaySettingsByChar[charName];
        if (!saved || typeof saved !== 'object') return;
        
        let restoredCount = 0;
        for (const [name, settings] of Object.entries(saved)) {
            if (!settings || typeof settings !== 'object') continue;
            if (!_variableStateCache[name]) {
                // ★ 修正: 値は復元せず、表示設定のみを復元
                // 値は loadAllVariableDisplaySettings で全エントリから取得される
                _variableStateCache[name] = {
                    value: null,  // ★ 未設定状態を示す null に変更
                    displayType: settings.displayType || 'none',
                    displayLength: settings.displayLength || '',
                    displayCoordX: settings.displayCoordX || '',
                    displayCoordY: settings.displayCoordY || '',
                    displayFont: settings.displayFont || '14',
                    displayName: settings.displayName === true,
                    nameCoordX: settings.nameCoordX || '',
                    nameCoordY: settings.nameCoordY || '',
                };
            } else {
                // 既存キャッシュの表示設定のみ上書き（値は維持）
                const c = _variableStateCache[name];
                if (settings.displayType) c.displayType = settings.displayType;
                if (settings.displayLength !== undefined) c.displayLength = settings.displayLength;
                if (settings.displayCoordX !== undefined) c.displayCoordX = settings.displayCoordX;
                if (settings.displayCoordY !== undefined) c.displayCoordY = settings.displayCoordY;
                if (settings.displayFont !== undefined) c.displayFont = settings.displayFont;
                if (settings.displayName !== undefined) c.displayName = settings.displayName;
                if (settings.nameCoordX !== undefined) c.nameCoordX = settings.nameCoordX;
                if (settings.nameCoordY !== undefined) c.nameCoordY = settings.nameCoordY;
                restoredCount++;
            }
        }
        if (restoredCount > 0) {
            console.log(LOG, `💾 表示設定を復元: ${charName} (${restoredCount}件)`);
            // 復元後は再描画が必要
            _lastRenderKey = '';
        }
    }
    // ★ バトル状態
    let _battleActive = false;
    let _battlePrevChatHidden = null;
    let _startBattleInProgress = false;
    let _enemyAttackInProgress = false;
    let _battleEndingInProgress = false;
    let _actionInProgress = false;
    let _cachedEnemyName = '敵';

    // ★ 共通ルール（RPGモード / 選択肢モード / タイトル画面 / チャットウィンドウ）のキャッシュ
    //   worldName フィールドには、実際に採用したロアブック名が入る（診断用）
    //   チャットウィンドウは変数が存在しない場合「表示」= true として扱う（後方互換）
    let _commonRuleFlags = { ok: false, rpgMode: false, choicesMode: false, titleScreen: false, chatWindow: true, worldName: null };
    let _commonRuleFlagsLastRefresh = 0;

    // ★ バトル開始変数のキャッシュ
    let _lastBattleStartVar = false;
    // ★ 共通ルールフラグが計算されたキャラ名（キャラ変更検出用）
    let _commonRuleFlagsCharName = null;
    // ★ resetOnChange で直近に検出したキャラ名（UI リセットの発火判定用）
    let _lastResetCharName = null;

    (function injectStyle() {
        if (document.getElementById(STYLE_ID)) return;
        const link = document.createElement('link');
        link.id = STYLE_ID;
        link.rel = 'stylesheet';
        try {
            link.href = new URL('../styles/variable_manager.css', import.meta.url).href;
        } catch (e) {
            link.href = 'styles/variable_manager.css';
        }
        document.head.appendChild(link);
    })();

    function waitForLBE(maxWaitMs = 10000) {
        return new Promise(resolve => {
            const start = Date.now();
            const check = () => {
                if (window.LorebookExpansion?.getDataFor &&
                    window.LorebookExpansion?.loadWorldInfoEntriesByName) {
                    resolve(true);
                } else if (Date.now() - start > maxWaitMs) {
                    resolve(false);
                } else {
                    setTimeout(check, 200);
                }
            };
            check();
        });
    }

    function getSTContext() {
        try {
            if (window.SillyTavern && typeof window.SillyTavern.getContext === 'function') {
                return window.SillyTavern.getContext();
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    // ============================================================
    // ★ worldbook名の候補を優先順位付きで列挙する
    //   1. char.data.extensions.world   (authoritative)
    //   2. char.data.world
    //   3. char.name
    //   4. #world_info の選択値
    //   5. #world_editor_select の選択値（editor dropdown）
    //
    //   includeGlobals=false の場合、4-5 は含めない。
    //   → キャラ切替直後の stale な #world_info を参照しないために使う
    // ============================================================
    function getWorldNameCandidates(includeGlobals = true) {
        const candidates = [];

        // 1〜3. キャラクタ固有のロアブック名
        try {
            const ctx = getSTContext();
            const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
            if (char) {
                const fromExt = char.data?.extensions?.world;
                if (fromExt && typeof fromExt === 'string' && fromExt.trim()) {
                    candidates.push(fromExt.trim());
                }
                const fromData = char.data?.world;
                if (fromData && typeof fromData === 'string' && fromData.trim()) {
                    candidates.push(fromData.trim());
                }
                if (char.name && typeof char.name === 'string' && char.name.trim()) {
                    candidates.push(char.name.trim());
                }
            }
        } catch (e) { /* ignore */ }

        if (includeGlobals) {
            // 4. #world_info（グローバルにアクティブなロアブック、複数選択可）
            try {
                const wi = document.querySelector('#world_info');
                if (wi) {
                    const selected = Array.from(wi.selectedOptions || []);
                    for (const opt of selected) {
                        const v = (opt.value || '').trim();
                        const t = (opt.textContent || '').trim();
                        if (v && !/^\d+$/.test(v)) candidates.push(v);
                        else if (t) candidates.push(t);
                    }
                }
            } catch (e) { /* ignore */ }

            // 5. #world_editor_select（編集ドロップダウン）
            if (window.LorebookExpansion?.getCurrentWorldName) {
                try {
                    const n = window.LorebookExpansion.getCurrentWorldName();
                    if (n) candidates.push(n);
                } catch (e) { /* ignore */ }
            }
        }

        // 重複排除
        const seen = new Set();
        const unique = [];
        for (const c of candidates) {
            if (!c || seen.has(c)) continue;
            seen.add(c);
            unique.push(c);
        }
        return unique;
    }

    // ★ 単一の worldName を返すバージョン（変数取得・保存のパスで使用）
    //   複数候補がある場合は最優先の候補を返す
    function getWorldName() {
        const candidates = getWorldNameCandidates();
        return candidates.length > 0 ? candidates[0] : null;
    }

    function getLastUserText() {
        const ctx = getSTContext();
        if (!ctx?.chat) return null;
        for (let i = ctx.chat.length - 1; i >= 0; i--) {
            const m = ctx.chat[i];
            if (m.is_system || !m.is_user) continue;
            const t = String(m.mes || '').trim();
            return t || null;
        }
        return null;
    }

    function getLastUserMessageIndex() {
        const ctx = getSTContext();
        if (!ctx?.chat) return -1;
        for (let i = ctx.chat.length - 1; i >= 0; i--) {
            const m = ctx.chat[i];
            if (m.is_system || !m.is_user) continue;
            return i;
        }
        return -1;
    }

    function getLastChoiceNumber() {
        const ctx = getSTContext();
        if (!ctx?.chat) return null;

        for (let i = ctx.chat.length - 1; i >= 0; i--) {
            const m = ctx.chat[i];
            if (m.is_system) continue;
            if (!m.is_user) continue;

            const text = m.mes || '';
            let num = null;
            if (window.LorebookExpansion?.extractChoiceNumber) {
                try { num = window.LorebookExpansion.extractChoiceNumber(text); } catch (e) { /* ignore */ }
            }
            if (!num) {
                const match = text.match(/(\d{3,4})/);
                if (match) num = match[1].padStart(3, '0');
            }
            if (num) return num;
        }
        return null;
    }

    function getEntryKeys(entry) {
        if (!entry) return [];
        if (window.LorebookExpansion?.getEntryKeys) {
            try {
                const keys = window.LorebookExpansion.getEntryKeys(entry);
                if (Array.isArray(keys)) return keys;
            } catch (e) { /* ignore */ }
        }
        if (Array.isArray(entry.keys) && entry.keys.length) return entry.keys;
        if (Array.isArray(entry.key) && entry.key.length) return entry.key;
        if (typeof entry.keys === 'string' && entry.keys.trim()) return [entry.keys];
        if (typeof entry.key === 'string' && entry.key.trim()) return [entry.key];
        return [];
    }

    function getEntryUid(entry, entries) {
        if (!entry) return null;
        try {
            const uid = window.LorebookExpansion?.getChoiceEntryUid?.(entries, entry);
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

    function normalizeLegacyVariableName(name) {
        const source = String(name ?? '').trim();
        return source.startsWith('UserName_') ? `<UserName>${source.slice('UserName'.length)}` : source;
    }

    function getOrderedEntryList(entries) {
        try {
            const ordered = window.LorebookExpansion?.getOrderedWorldInfoEntries?.(entries);
            if (Array.isArray(ordered)) return ordered;
        } catch (error) {}
        return Array.isArray(entries) ? entries : Object.values(entries || {});
    }

    function collectVariableRecords(worldName, entries, currentEntry = null, currentData = null) {
        const currentUid = currentEntry ? getEntryUid(currentEntry, entries) : null;
        const currentUidText = currentUid === null || currentUid === undefined ? null : String(currentUid);
        const records = [];
        for (const entry of getOrderedEntryList(entries)) {
            if (!entry) continue;
            const uid = getEntryUid(entry, entries);
            if (uid === null || uid === undefined) continue;
            let data;
            try {
                data = currentEntry && currentUidText !== null && String(uid) === currentUidText && currentData
                    ? currentData
                    : window.LorebookExpansion.getDataFor(worldName, uid, entry);
            } catch (error) {
                continue;
            }
            if (!data || typeof data !== 'object') continue;
            records.push({
                entry,
                uid,
                data: {
                    ...data,
                    variables: Array.isArray(data.variables) ? data.variables : [],
                },
            });
        }
        return records;
    }

    function resolveOrderedVariableRecords(worldName, entries, currentEntry = null, currentData = null) {
        return resolveVariableDeclarationRecords(
            collectVariableRecords(worldName, entries, currentEntry, currentData),
            worldName,
        );
    }

    function getVariableRuntimeScope(worldName = getWorldName()) {
        return JSON.stringify([getCurrentCharName() || '', worldName || '']);
    }

    function getVariableRuntimeStore(worldName) {
        return _variableRuntimeValues[getVariableRuntimeScope(worldName)] || {};
    }

    function getVariableRuntimeState(worldName, name) {
        return getVariableRuntimeStore(worldName)[name];
    }

    function getVariableSubstitutionScope(worldName = getWorldName()) {
        return JSON.stringify([getCurrentCharName() || '', worldName || '']);
    }

    function getVariableMapValue(values, name) {
        if (!values) return undefined;
        const key = String(name ?? '').trim();
        let value;
        if (typeof values.get === 'function') {
            value = values.get(key);
            if (value === undefined) value = values.get(name);
        } else if (Array.isArray(values)) {
            const record = values.find(item => item?.name === key || item?.name === name);
            value = record?.value;
        } else {
            value = values[key];
            if (value === undefined) value = values[name];
        }
        if (value === undefined) {
            const normalizedKey = normalizeLegacyVariableName(key);
            if (normalizedKey !== key) return getVariableMapValue(values, normalizedKey);
        }
        if (value && typeof value === 'object' && 'value' in value) return value.value;
        return value;
    }

    function findVariableCacheValue(cache, name) {
        if (!cache) return undefined;
        const key = String(name ?? '').trim();
        if (Object.prototype.hasOwnProperty.call(cache, key)) return cache[key];
        const lower = key.toLocaleLowerCase();
        const matchingKey = Object.keys(cache).find(candidate =>
            candidate.toLocaleLowerCase() === lower
        );
        return matchingKey === undefined ? undefined : cache[matchingKey];
    }

    function replaceUserNameTokens(text, userName = getChatUserName()) {
        const source = String(text ?? '');
        const replacement = String(userName ?? '').trim();
        if (!replacement) return source;
        return source.replace(/<\s*UserName\s*>/g, () => replacement);
    }

    function substituteUserNameInVariableValue(value) {
        return typeof value === 'string' ? replaceUserNameTokens(value) : value;
    }

    function getVariableSubstitutionValue(worldName, name, values, strict = false) {
        if (String(name ?? '').trim() === 'UserName') return getChatUserName();
        const supplied = getVariableMapValue(values, name);
        if (supplied !== undefined) return substituteUserNameInVariableValue(supplied);
        if (strict) return undefined;
        const runtime = getVariableRuntimeState(worldName, name);
        if (runtime) return substituteUserNameInVariableValue(runtime.value);
        const scope = getVariableSubstitutionScope(worldName);
        const cached = findVariableCacheValue(_variableSubstitutionCache[scope], name);
        if (cached !== undefined) return substituteUserNameInVariableValue(cached);
        if (!worldName && !getCurrentCharName()) {
            const state = findVariableCacheValue(_variableStateCache, name);
            const value = state && typeof state === 'object' && 'value' in state ? state.value : state;
            return substituteUserNameInVariableValue(value);
        }
        return undefined;
    }

    function findAngleExpressionEnd(text, start) {
        let depth = 0;
        for (let i = start; i < text.length; i++) {
            if (text[i] === '<') depth++;
            if (text[i] === '>') {
                depth--;
                if (depth === 0) return i;
            }
        }
        return -1;
    }

    function evaluateVariableExpressions(text, worldName, values, seen = new Set(), strict = false, errors = null) {
        const source = String(text ?? '');
        let result = '';
        let cursor = 0;
        const addError = (expression, message) => {
            if (strict && errors) errors.push({ expression, message });
        };
        while (cursor < source.length) {
            const start = source.indexOf('<', cursor);
            if (start < 0) {
                result += source.slice(cursor);
                break;
            }
            result += source.slice(cursor, start);
            const end = findAngleExpressionEnd(source, start);
            if (end < 0) {
                addError(source.slice(start), 'angle expression is not closed');
                result += source.slice(start);
                break;
            }
            const original = source.slice(start, end + 1);
            const inner = source.slice(start + 1, end);
            if (!inner.trim()) {
                addError(original, 'variable name is empty');
                result += original;
                cursor = end + 1;
                continue;
            }
            const resolvedInner = evaluateVariableExpressions(inner, worldName, values, seen, strict, errors);
            const key = resolvedInner.trim();
            if (!key || seen.has(key)) {
                addError(original, 'variable reference is cyclic or empty');
                result += original;
                cursor = end + 1;
                continue;
            }
            const value = getVariableSubstitutionValue(worldName, key, values, strict);
            if (value === undefined || value === null) {
                addError(original, `variable is not declared yet: ${key}`);
                result += original;
                cursor = end + 1;
                continue;
            }
            const nextSeen = new Set(seen);
            nextSeen.add(key);
            result += evaluateVariableExpressions(String(value), worldName, values, nextSeen, strict, errors);
            cursor = end + 1;
        }
        return result;
    }

    function replaceVariablePlaceholders(text, worldName = getWorldName(), values = null) {
        return evaluateVariableExpressions(text, worldName, values);
    }

    function resolveDeclarationNameExpression(text, worldName, values, seen = new Set(), strict = false, errors = null) {
        const source = normalizeLegacyVariableName(text);
        if (!source) return null;
        const addError = message => {
            if (strict && errors) errors.push({ expression: source, message });
        };
        const firstEnd = source.startsWith('<') ? findAngleExpressionEnd(source, 0) : -1;
        if (firstEnd === source.length - 1) {
            const inner = source.slice(1, -1);
            if (inner.includes('<')) {
                return resolveDeclarationNameExpression(inner, worldName, values, seen, strict, errors);
            }
            const key = inner.trim();
            if (!key || seen.has(key)) {
                addError('variable reference is cyclic or empty');
                return null;
            }
            const value = getVariableSubstitutionValue(worldName, key, values, strict);
            if (value === undefined || value === null) {
                addError(`variable is not declared yet: ${key}`);
                return null;
            }
            const nextSeen = new Set(seen);
            nextSeen.add(key);
            const expressionErrors = [];
            const resolved = evaluateVariableExpressions(String(value), worldName, values, nextSeen, strict, expressionErrors);
            if (strict && expressionErrors.length) {
                if (errors) errors.push(...expressionErrors);
                return null;
            }
            return resolved;
        }
        let result = '';
        let cursor = 0;
        while (cursor < source.length) {
            const start = source.indexOf('<', cursor);
            if (start < 0) {
                result += source.slice(cursor);
                break;
            }
            result += source.slice(cursor, start);
            const end = findAngleExpressionEnd(source, start);
            if (end < 0) {
                addError('angle expression is not closed');
                return null;
            }
            const inner = source.slice(start + 1, end);
            const expressionErrors = [];
            const resolvedInner = evaluateVariableExpressions(inner, worldName, values, seen, strict, expressionErrors);
            if (strict && expressionErrors.length) {
                if (errors) errors.push(...expressionErrors);
                return null;
            }
            const key = resolvedInner.trim();
            if (!key || seen.has(key)) {
                addError('variable reference is cyclic or empty');
                return null;
            }
            const value = getVariableSubstitutionValue(worldName, key, values, strict);
            if (value === undefined || value === null) {
                addError(`variable is not declared yet: ${key}`);
                return null;
            }
            const nextSeen = new Set(seen);
            nextSeen.add(key);
            const valueErrors = [];
            result += evaluateVariableExpressions(String(value), worldName, values, nextSeen, strict, valueErrors);
            if (strict && valueErrors.length) {
                if (errors) errors.push(...valueErrors);
                return null;
            }
            cursor = end + 1;
        }
        return result.trim() || null;
    }

    function resolveVariableReferenceName(text, worldName, values, seen = new Set(), strict = false, errors = null) {
        const source = String(text ?? '').trim();
        if (!source) return null;
        if (source.startsWith('<') && findAngleExpressionEnd(source, 0) === source.length - 1) {
            return resolveDeclarationNameExpression(source.slice(1, -1), worldName, values, seen, strict, errors);
        }
        return resolveDeclarationNameExpression(source, worldName, values, seen, strict, errors);
    }

    function getPotentialVariableNames(variables, worldName = getWorldName()) {
        const list = Array.isArray(variables) ? variables.filter(variable => variable && typeof variable.name === 'string') : [];
        const values = {};
        const names = new Set();
        for (const variable of list) {
            const normalizedName = normalizeLegacyVariableName(variable.name);
            values[variable.name] = variable.value;
            values[normalizedName] = variable.value;
            names.add(variable.name);
            names.add(normalizedName);
        }
        for (const variable of list) {
            const name = resolveDeclarationNameExpression(normalizeLegacyVariableName(variable.name), worldName, values, new Set(), true, []);
            if (name) names.add(name);
        }
        return names;
    }

    function createVariableDeclarationState(initialValues = {}) {
        const state = {
            definitions: new Map(),
            values: {},
            errors: [],
            declared: [],
            calculated: new Map(),
        };
        const entries = typeof initialValues?.get === 'function'
            ? initialValues.entries()
            : Array.isArray(initialValues)
                ? initialValues.map(variable => [variable?.name, variable])
                : Object.entries(initialValues || {});
        for (const [name, value] of entries) {
            if (!name) continue;
            const rawValue = value && typeof value === 'object' && 'value' in value ? value.value : value;
            if (rawValue === undefined || rawValue === null) continue;
            const text = String(rawValue);
            state.values[name] = text;
            state.definitions.set(name, {
                name,
                value: text,
                type: value?.type || (isNumericLiteralValue(text) ? 'number' : 'string'),
            });
        }
        return state;
    }

    function declareVariableInOrder(variable, worldName, state) {
        if (!variable || typeof variable.name !== 'string' || !variable.name.trim()) return null;
        const rawName = variable.name.trim();
        const rawValue = String(variable.value ?? '');
        const nameErrors = [];
        const name = resolveDeclarationNameExpression(rawName, worldName, state.values, new Set(), true, nameErrors);
        if (!name || nameErrors.length) {
            state.errors.push({
                variable,
                rawName,
                message: '変数名を解決できません。先に参照先の変数を宣言してください',
            });
            return null;
        }
        const valueErrors = [];
        let value = evaluateVariableExpressions(rawValue, worldName, state.values, new Set(), true, valueErrors);
        if (valueErrors.length) {
            state.errors.push({
                variable,
                rawName,
                name,
                message: '変数の値を解決できません。先に参照先の変数を宣言してください',
                errors: valueErrors,
            });
            return null;
        }
        const isChange = name.endsWith('_change');
        const type = variable.type === 'number' || variable.type === 'string'
            ? variable.type
            : (isNumericLiteralValue(rawValue) || isFormulaValue(rawValue) ? 'number' : 'string');
        let calculatedValue = null;
        if (type === 'number' || isChange) {
            if (value.trim() === '') {
                value = '0';
            } else if (isNumericLiteralValue(value)) {
                value = String(Number(value));
            } else if (isFormulaValue(value)) {
                const targetName = isChange ? name.slice(0, -'_change'.length) : name;
                const baseValue = state.values[targetName] ?? state.values[name];
                calculatedValue = baseValue === undefined
                    ? null
                    : calculateFormula(baseValue, value, state.definitions, new Set(), true);
                if (calculatedValue === null) {
                    state.errors.push({
                        variable,
                        rawName,
                        name,
                        message: '数値参照または計算式を解決できません。先に参照先の変数を宣言してください',
                    });
                    return null;
                }
                if (!isChange) value = calculatedValue;
            } else {
                const referenceErrors = [];
                const referenceName = resolveVariableReferenceName(value, worldName, state.values, new Set(), true, referenceErrors);
                const referencedValue = referenceName
                    ? resolveNumericVariable(referenceName, state.definitions, new Set(), true, referenceErrors)
                    : null;
                if (!referenceName || referenceErrors.length || referencedValue === null || !isNumericLiteralValue(referencedValue)) {
                    state.errors.push({
                        variable,
                        rawName,
                        name,
                        message: '数値参照を解決できません。先に参照先の変数を宣言してください',
                        errors: referenceErrors,
                    });
                    return null;
                }
                value = String(Number(referencedValue));
            }
        }
        const normalized = { ...variable, name, value, type };
        state.definitions.delete(name);
        state.definitions.set(name, normalized);
        state.values[name] = isChange && calculatedValue !== null ? calculatedValue : value;
        state.values[rawName] = state.values[name];
        if (isChange && calculatedValue !== null) state.calculated.set(name, calculatedValue);
        state.declared.push(normalized);
        return normalized;
    }

    function resolveVariableDeclarationsInOrder(variables, worldName = getWorldName(), initialValues = {}) {
        const state = createVariableDeclarationState(initialValues);
        for (const variable of Array.isArray(variables) ? variables : []) {
            declareVariableInOrder(variable, worldName, state);
        }
        return state;
    }

    function resolveVariableDeclarationRecords(records, worldName = getWorldName(), initialValues = {}) {
        const state = createVariableDeclarationState(initialValues);
        const resolvedRecords = [];
        for (const record of Array.isArray(records) ? records : []) {
            const variables = [];
            for (const variable of Array.isArray(record?.data?.variables) ? record.data.variables : []) {
                const normalized = declareVariableInOrder(variable, worldName, state);
                if (normalized) variables.push(normalized);
            }
            resolvedRecords.push({
                ...record,
                data: { ...record.data, variables },
            });
        }
        return { ...state, records: resolvedRecords };
    }

    function parseVariableDeclarations(text, worldName = getWorldName(), initialVariables = []) {
        const state = createVariableDeclarationState();
        const result = { variables: [], errors: [] };
        for (const variable of Array.isArray(initialVariables) ? initialVariables : []) {
            declareVariableInOrder(variable, worldName, state);
        }
        result.errors.push(...state.errors);
        state.errors.length = 0;
        const lines = String(text ?? '').split(/\r?\n/);
        for (const rawLine of lines) {
            let line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            let type = null;
            const typeMatch = line.match(/^(文字列変数|数値変数)\s*[：:]\s*(.+)$/);
            if (typeMatch) {
                type = typeMatch[1] === '数値変数' ? 'number' : 'string';
                line = typeMatch[2].trim();
            }
            const separator = line.indexOf('=');
            if (separator < 0) {
                result.errors.push({ line: rawLine, message: '宣言に = がありません' });
                continue;
            }
            const rawName = line.slice(0, separator).trim();
            const rawValue = line.slice(separator + 1).trim();
            const inferredType = type || (isNumericLiteralValue(rawValue) || isFormulaValue(rawValue) ? 'number' : 'string');
            const previousDefinitions = new Map(state.definitions);
            const errorStart = state.errors.length;
            const variable = {
                type: inferredType,
                name: rawName,
                value: rawValue,
                displayType: 'none',
                displayLength: '',
                displayCoordX: '',
                displayCoordY: '',
                displayFont: '14',
                displayName: false,
                nameCoordX: '',
                nameCoordY: '',
            };
            const normalized = declareVariableInOrder(variable, worldName, state);
            if (!normalized) {
                const errors = state.errors.splice(errorStart);
                if (errors.length === 0) {
                    result.errors.push({ line: rawLine, message: '変数名を解決できません' });
                } else {
                    result.errors.push(...errors.map(error => ({
                        line: rawLine,
                        message: error.message,
                        variable: error.variable,
                    })));
                }
                continue;
            }
            const previous = previousDefinitions.get(normalized.name);
            if (previous) {
                for (const key of [
                    'displayType', 'displayLength', 'displayCoordX', 'displayCoordY',
                    'displayFont', 'displayName', 'nameCoordX', 'nameCoordY',
                ]) {
                    if (previous[key] !== undefined) normalized[key] = previous[key];
                }
            }
            result.variables.push(normalized);
        }
        return result;
    }

    function cacheVariableSubstitutionValues(worldName, values) {
        if (!values) return;
        const scope = getVariableSubstitutionScope(worldName);
        const target = {};
        const entries = typeof values.get === 'function'
            ? values.entries()
            : Array.isArray(values)
                ? values.map(state => [state?.name, state])
                : Object.entries(values);
        for (const [name, state] of entries) {
            if (!name) continue;
            const value = state && typeof state === 'object' && 'value' in state ? state.value : state;
            if (value !== undefined && value !== null) target[name] = String(value);
        }
        _variableSubstitutionCache[scope] = target;
    }

    async function resolveVariablePlaceholders(text, worldName = getWorldName()) {
        let values = null;
        try {
            const result = await getVariablesForConditions(worldName, null, { includeCurrent: false });
            if (result?.ok) values = result.values || {};
        } catch (error) {}
        return replaceVariablePlaceholders(text, worldName, values);
    }

    function getVariableChangeKey(worldName, name) {
        return `${getVariableRuntimeScope(worldName)}\x1f${name}`;
    }

    function getNumericVariableValue(value) {
        if (value === null || value === undefined || String(value).trim() === '') return null;
        const number = Number(value);
        return Number.isFinite(number) ? number : null;
    }

    function getVariableValueChangeDirection(previousValue, nextValue) {
        const previous = getNumericVariableValue(previousValue);
        const next = getNumericVariableValue(nextValue);
        if (previous === null || next === null || previous === next) return null;
        return next > previous ? 'increase' : 'decrease';
    }

    function clearVariableChangeClasses(key = null) {
        if (typeof document === 'undefined') return;
        document.querySelectorAll('.variable-change-increase, .variable-change-decrease').forEach(element => {
            if (key !== null && element.dataset.variableChangeKey !== key) return;
            element.classList.remove('variable-change-increase', 'variable-change-decrease');
            delete element.dataset.variableChangeKey;
        });
    }

    function clearVariableChangeStates() {
        for (const state of _variableChangeStates.values()) {
            if (state.timer) clearTimeout(state.timer);
        }
        _variableChangeStates.clear();
        clearVariableChangeClasses();
    }

    function scheduleVariableChangeCleanup(key, state) {
        if (state.timer) clearTimeout(state.timer);
        state.timer = setTimeout(() => {
            if (_variableChangeStates.get(key) !== state) return;
            _variableChangeStates.delete(key);
            clearVariableChangeClasses(key);
        }, VARIABLE_CHANGE_DURATION_MS);
    }

    function recordVariableValueChange(worldName, name, direction) {
        const key = getVariableChangeKey(worldName, name);
        const previous = _variableChangeStates.get(key);
        if (previous?.timer) clearTimeout(previous.timer);
        const state = {
            direction,
            sequence: ++_variableChangeSequence,
            expiresAt: Date.now() + VARIABLE_CHANGE_DURATION_MS,
            startedAt: null,
            timer: null,
        };
        _variableChangeStates.set(key, state);
        scheduleVariableChangeCleanup(key, state);
        _lastRenderKey = '';
        if (typeof scheduleRender === 'function') scheduleRender();
    }

    function getVariableChangeState(worldName, names) {
        const now = Date.now();
        let selected = null;
        for (const name of names) {
            if (!name) continue;
            const key = getVariableChangeKey(worldName, name);
            const state = _variableChangeStates.get(key);
            if (!state) continue;
            if (state.expiresAt <= now) {
                if (state.timer) clearTimeout(state.timer);
                _variableChangeStates.delete(key);
                clearVariableChangeClasses(key);
                continue;
            }
            if (!selected || state.sequence > selected.state.sequence) {
                selected = { key, state };
            }
        }
        if (selected && selected.state.startedAt === null) {
            selected.state.startedAt = now;
            selected.state.expiresAt = now + VARIABLE_CHANGE_DURATION_MS;
            scheduleVariableChangeCleanup(selected.key, selected.state);
        }
        return selected ? { key: selected.key, direction: selected.state.direction } : null;
    }

    function applyVariableChangeClasses(element, worldName, names) {
        if (!element) return;
        element.classList.remove('variable-change-increase', 'variable-change-decrease');
        delete element.dataset.variableChangeKey;
        const change = getVariableChangeState(worldName, names);
        if (!change) return;
        element.classList.add(`variable-change-${change.direction}`);
        element.dataset.variableChangeKey = change.key;
    }

    function setVariableRuntimeValue(worldName, name, value, type = 'number', extra = false, trackChange = true) {
        if (!name) return;
        const scope = getVariableRuntimeScope(worldName);
        const previous = getVariableRuntimeState(worldName, name);
        if (!_variableRuntimeValues[scope]) _variableRuntimeValues[scope] = {};
        const text = String(value ?? '');
        const direction = trackChange && previous
            ? getVariableValueChangeDirection(previous.value, text)
            : null;
        const runtimeType = type || 'string';
        _variableRuntimeValues[scope][name] = { value: text, type: runtimeType };
        if (extra) {
            if (!_variableRuntimeExtraNames[scope]) _variableRuntimeExtraNames[scope] = new Set();
            _variableRuntimeExtraNames[scope].add(name);
        }
        _variableStateCache[name] = {
            ..._variableStateCache[name],
            value: text,
            type: runtimeType,
        };
        if (typeof _variableSubstitutionCache !== 'undefined') {
            const substitutionScope = getVariableRuntimeScope(worldName);
            if (!_variableSubstitutionCache[substitutionScope]) _variableSubstitutionCache[substitutionScope] = {};
            _variableSubstitutionCache[substitutionScope][name] = text;
        }
        if ((!previous || previous.value !== text) && typeof window !== 'undefined') {
            try {
                window.dispatchEvent(new CustomEvent('variable-manager-value-changed', {
                    detail: { worldName, name, value: text, type: runtimeType },
                }));
            } catch (error) {}
        }
        if (direction) recordVariableValueChange(worldName, name, direction);
    }

    function getEffectiveVariables(worldName, variables) {
        const result = Array.isArray(variables) ? variables.map(variable => ({
            ...variable,
            value: substituteUserNameInVariableValue(variable.value),
        })) : [];
        const indexes = new Map();
        result.forEach((variable, index) => {
            if (variable?.name) indexes.set(variable.name, index);
        });
        const scope = getVariableRuntimeScope(worldName);
        const store = _variableRuntimeValues[scope] || {};
        for (const [name, state] of Object.entries(store)) {
            if (indexes.has(name)) {
                const index = indexes.get(name);
                result[index] = {
                    ...result[index],
                    value: substituteUserNameInVariableValue(state.value),
                    type: state.type || result[index].type,
                };
            } else if (_variableRuntimeExtraNames[scope]?.has(name)) {
                result.push({
                    name,
                    value: substituteUserNameInVariableValue(state.value),
                    type: state.type || 'number',
                    displayType: 'none',
                });
            }
        }
        return result;
    }

    function resetVariableCacheValues() {
        for (const [name, state] of Object.entries(_variableStateCache)) {
            _variableStateCache[name] = { ...state, value: null };
        }
    }

    function clearAllVariableRuntime() {
        const resetSnapshot = getVariableContextSnapshot();
        if (typeof window !== 'undefined') delete window.__lbeManagementEntryContext;
        clearVariableChangeStates();
        _variableRuntimeGeneration += 1;
        _variableRuntimeValues = {};
        _variableSubstitutionCache = {};
        _variableRuntimeExtraNames = {};
        _explicitVariableActivations.clear();
        resetVariableCacheValues();
        _lastChangeDisplayKey = null;
        _variableRuntimeResetSnapshot = {
            ...resetSnapshot,
            generation: _variableRuntimeGeneration,
        };
    }

    function setManagementEntryContext(worldName, uid, entry) {
        if (typeof window === 'undefined') return;
        const snapshot = getVariableContextSnapshot();
        window.__lbeManagementEntryContext = {
            worldName,
            uid: String(uid),
            entry,
            charName: snapshot.charName,
            messageIndex: snapshot.lastUserMessageIndex,
            lastUserText: snapshot.lastUserText,
        };
    }

    function getManagementEntryContext(snapshot, worldName) {
        if (typeof window === 'undefined') return null;
        const context = window.__lbeManagementEntryContext;
        if (!context) return null;
        const matches = context.worldName === worldName &&
            context.charName === snapshot.charName &&
            context.messageIndex === snapshot.lastUserMessageIndex &&
            context.lastUserText === snapshot.lastUserText;
        if (!matches) {
            delete window.__lbeManagementEntryContext;
            return null;
        }
        return context;
    }

    function invalidateVariableRuntime(worldName) {
        clearVariableChangeStates();
        _variableRuntimeGeneration += 1;
        const scope = getVariableRuntimeScope(worldName);
        delete _variableRuntimeValues[scope];
        delete _variableSubstitutionCache[scope];
        delete _variableRuntimeExtraNames[scope];
        _explicitVariableActivations.clear();
        resetVariableCacheValues();
        _lastChangeDisplayKey = null;
    }

    function getVariableActivationKey(worldName, uid) {
        return `${getVariableRuntimeScope(worldName)}\x1f${String(uid)}`;
    }

    function markVariableEntryActivated(worldName, uid) {
        _explicitVariableActivations.set(getVariableActivationKey(worldName, uid), {
            messageIndex: getLastUserMessageIndex(),
            lastUserText: getLastUserText(),
        });
    }

    function isVariableEntryActivated(worldName, uid) {
        const activation = _explicitVariableActivations.get(getVariableActivationKey(worldName, uid));
        if (!activation) return false;
        return activation.messageIndex === getLastUserMessageIndex() &&
            activation.lastUserText === getLastUserText();
    }

    function clearVariableActivations() {
        _explicitVariableActivations.clear();
    }

    function getVariableContextSnapshot() {
        let chat = null;
        try {
            chat = typeof getSTContext === 'function' ? getSTContext()?.chat || null : null;
        } catch (e) { chat = null; }
        return {
            generation: _variableRuntimeGeneration,
            charName: getCurrentCharName(),
            worldName: getWorldName(),
            lastUserText: getLastUserText(),
            lastUserMessageIndex: getLastUserMessageIndex(),
            choiceNum: getLastChoiceNumber(),
            chat,
            firstMessage: chat?.[0] || null,
        };
    }

    function isSameVariableContext(left, right, includeChat = false) {
        const same = left.charName === right.charName &&
            left.worldName === right.worldName &&
            left.lastUserText === right.lastUserText &&
            left.lastUserMessageIndex === right.lastUserMessageIndex &&
            left.choiceNum === right.choiceNum;
        if (!same || !includeChat) return same;
        return left.chat === right.chat &&
            left.firstMessage === right.firstMessage;
    }

    function isVariableContextSnapshotCurrent(snapshot) {
        return snapshot.generation === _variableRuntimeGeneration &&
            isSameVariableContext(snapshot, getVariableContextSnapshot());
    }

    function buildVarMapFromEntry(worldName, entry) {
        if (!worldName || !entry) return {};
        const uid = getEntryUid(entry, null);
        if (uid === null || uid === undefined) return {};
        try {
            const data = window.LorebookExpansion.getDataFor(worldName, uid, entry);
            const vars = Array.isArray(data?.variables) ? data.variables : [];
            const varMap = {};
            for (const v of vars) {
                if (v && typeof v.name === 'string' && v.name) {
                    const runtime = getVariableRuntimeState(worldName, v.name);
                    varMap[v.name] = runtime
                        ? { ...v, value: runtime.value, type: runtime.type || v.type }
                        : { ...v };
                }
            }
            const scope = getVariableRuntimeScope(worldName);
            for (const [name, state] of Object.entries(getVariableRuntimeStore(worldName))) {
                if (_variableRuntimeExtraNames[scope]?.has(name) && !varMap[name]) {
                    varMap[name] = { name, value: state.value, type: state.type || 'number' };
                }
            }
            return varMap;
        } catch (e) { return {}; }
    }

    function extractCommonRuleFlags(varMap) {
        const rpgRaw = varMap?.[VAR_NAME_RPG_MODE]?.value;
        const choicesRaw = varMap?.[VAR_NAME_CHOICES_MODE]?.value;
        const titleRaw = varMap?.[VAR_NAME_TITLE_SCREEN]?.value;
        const chatWindowRaw = varMap?.[VAR_NAME_CHAT_WINDOW]?.value;

        const rpgMode = String(rpgRaw ?? '').trim() === '1';
        const choicesMode = String(choicesRaw ?? '').trim() === '1';
        const titleScreen = String(titleRaw ?? '').trim() === '1';

        // ★ チャットウィンドウ: 変数が存在しない場合は「表示」= true として扱う
        //   （既存ロアブックとの後方互換のため）
        const chatWindow = (chatWindowRaw === undefined || chatWindowRaw === null)
            ? true
            : String(chatWindowRaw).trim() === '1';

        return { rpgMode, choicesMode, titleScreen, chatWindow };
    }

    // ★ 並行呼び出しの重複排除
    let _commonRuleRefreshInFlight = null;

    // ★ 状態変化検出用（ログ抑制）
    let _lastLoggedState = {
        ok: null,
        rpg: null,
        choices: null,
        title: null,
        chatWindow: null,
        world: null,
    };

    function _logStateIfChanged(flags) {
        if (_lastLoggedState.ok === flags.ok &&
            _lastLoggedState.rpg === flags.rpgMode &&
            _lastLoggedState.choices === flags.choicesMode &&
            _lastLoggedState.title === flags.titleScreen &&
            _lastLoggedState.chatWindow === flags.chatWindow &&
            _lastLoggedState.world === flags.worldName) {
            return;
        }
        _lastLoggedState = {
            ok: flags.ok,
            rpg: flags.rpgMode,
            choices: flags.choicesMode,
            title: flags.titleScreen,
            chatWindow: flags.chatWindow,
            world: flags.worldName,
        };
        console.log(
            `[VarManager] 共通ルール: ok=${flags.ok} rpg=${flags.rpgMode} ` +
            `choices=${flags.choicesMode} title=${flags.titleScreen} ` +
            `chatWindow=${flags.chatWindow} world=${flags.worldName || '?'}`
        );
    }

    // ============================================================
    // ★ 共通ルール変数の取得（キャラ固有ロアブックのみ対象）
    //   globals（#world_info / #world_editor_select）は参照しない。
    //   → キャラ切替時に旧キャラの変数で UI が引き継がれるのを防ぐ。
    // ============================================================
    async function refreshCommonRuleFlags(force = false) {
        const currentCharName = getCurrentCharName();
        const charChanged = (_commonRuleFlagsCharName !== currentCharName);

        // ★ キャラが変わった場合は強制リフレッシュ（キャッシュを無視）
        if (charChanged) {
            force = true;
        }

        if (!force &&
            _commonRuleFlagsLastRefresh > 0 &&
            Date.now() - _commonRuleFlagsLastRefresh < COMMON_RULE_FLAGS_CACHE_MS) {
            return _commonRuleFlags;
        }

        if (_commonRuleRefreshInFlight) {
            return await _commonRuleRefreshInFlight;
        }

        _commonRuleRefreshInFlight = (async () => {
            try {
                if (!currentCharName) {
                    _commonRuleFlags = { ok: false, rpgMode: false, choicesMode: false, titleScreen: false, chatWindow: true, worldName: null };
                    _commonRuleFlagsCharName = null;
                    _logStateIfChanged(_commonRuleFlags);
                    return _commonRuleFlags;
                }

                if (!window.LorebookExpansion?.loadWorldInfoEntriesByName) {
                    _commonRuleFlags = { ok: false, rpgMode: false, choicesMode: false, titleScreen: false, chatWindow: true, worldName: null };
                    _commonRuleFlagsCharName = currentCharName;
                    _logStateIfChanged(_commonRuleFlags);
                    return _commonRuleFlags;
                }

                // ★ globals は常に除外（includeGlobals=false）
                //   → #world_info / #world_editor_select は見ない
                //   → 旧キャラのワールドブックが globals に残っていても影響を受けない
                const candidates = getWorldNameCandidates(false);

                for (const worldName of candidates) {
                    let entries = null;
                    try {
                        entries = await window.LorebookExpansion.loadWorldInfoEntriesByName(worldName);
                    } catch (e) {
                        continue;
                    }

                    if (!entries) continue;

                    const list = getOrderedEntryList(entries);

                    let targetEntry = null;
                    for (const e of list) {
                        if (!e) continue;
                        if (tryMatchCommonRule(e.comment)) { targetEntry = e; break; }
                        const keys = getEntryKeys(e);
                        let keyHit = false;
                        for (const k of keys) {
                            if (tryMatchCommonRule(String(k))) { keyHit = true; break; }
                        }
                        if (keyHit) { targetEntry = e; break; }
                    }

                    if (!targetEntry) continue;

                    const varMap = buildVarMapFromEntry(worldName, targetEntry);
                    const flags = extractCommonRuleFlags(varMap);
                    _commonRuleFlags = { ok: true, ...flags, worldName };
                    _commonRuleFlagsCharName = currentCharName;
                    _logStateIfChanged(_commonRuleFlags);
                    return _commonRuleFlags;
                }

                // ★ キャラ固有のワールドブックに 00_共通ルール が無い
                //   → デフォルト（UI 表示）。globals にはフォールバックしない。
                _commonRuleFlags = { ok: false, rpgMode: false, choicesMode: false, titleScreen: false, chatWindow: true, worldName: null };
                _commonRuleFlagsCharName = currentCharName;
                _logStateIfChanged(_commonRuleFlags);
                return _commonRuleFlags;
            } finally {
                _commonRuleFlagsLastRefresh = Date.now();
            }
        })();

        try {
            return await _commonRuleRefreshInFlight;
        } finally {
            _commonRuleRefreshInFlight = null;
        }
    }

    async function getCommonRuleVariables() {
        await refreshCommonRuleFlags(true);
        return { ..._commonRuleFlags };
    }

    const FORMULA_PATTERN = /^\s*([+\-*/])\s*=\s*(.+?)\s*$/;
    const CHANGE_SUFFIX = '_change';

    function isFormulaValue(value) {
        return FORMULA_PATTERN.test(String(value ?? '').trim());
    }

    function calculateFormula(baseValue, formulaValue, definitions = null, seen = new Set(), strict = false, errors = null) {
        const match = String(formulaValue ?? '').trim().match(FORMULA_PATTERN);
        if (!match) return null;
        const base = parseFloat(baseValue);
        if (isNaN(base)) return null;
        const operandText = match[2].trim();
        let operand;
        if (isNumericLiteralValue(operandText)) {
            operand = parseFloat(operandText);
        } else {
            const referenceErrors = [];
            const referenceName = resolveVariableReferenceName(
                operandText,
                getWorldName(),
                definitions || new Map(),
                new Set(),
                strict,
                referenceErrors,
            );
            const resolved = referenceName && definitions
                ? resolveNumericVariable(referenceName, definitions, seen, strict, referenceErrors)
                : null;
            if (strict && (!referenceName || referenceErrors.length || resolved === null)) {
                if (errors) errors.push(...referenceErrors);
                return null;
            }
            if (strict) {
                operand = parseFloat(resolved);
            } else {
                const runtime = referenceName ? getVariableRuntimeState(undefined, referenceName) : null;
                const cached = referenceName ? _variableStateCache[referenceName]?.value : null;
                operand = parseFloat(resolved ?? runtime?.value ?? cached);
            }
        }
        if (!Number.isFinite(operand)) return null;
        let result;
        switch (match[1]) {
            case '+': result = base + operand; break;
            case '-': result = base - operand; break;
            case '*': result = Math.round(base * operand); break;
            case '/':
                if (operand === 0) return null;
                result = Math.round(base / operand);
                break;
            default: return null;
        }
        return String(result);
    }

    function isNumericLiteralValue(value) {
        const text = String(value ?? '').trim();
        return text !== '' && Number.isFinite(Number(text));
    }

    function isVariableReferenceValue(value) {
        const text = String(value ?? '').trim();
        return text !== '' && !isNumericLiteralValue(text) && !isFormulaValue(text);
    }

    function getVariableDefinitionMap(variables, includeCache = true) {
        const pending = [];
        const add = variable => {
            if (!variable || typeof variable.name !== 'string' || !variable.name) return;
            pending.push({
                ...variable,
                value: typeof variable.value === 'string' ? variable.value : String(variable.value ?? ''),
            });
        };
        if (Array.isArray(variables)) variables.forEach(add);
        const state = resolveVariableDeclarationsInOrder(pending, getWorldName());
        const reservedNames = getPotentialVariableNames(pending, getWorldName());
        for (const error of state.errors) {
            if (error?.rawName) reservedNames.add(error.rawName);
            if (error?.name) reservedNames.add(error.name);
        }
        if (includeCache) {
            for (const [name, cached] of Object.entries(_variableStateCache)) {
                if (reservedNames.has(name) || state.definitions.has(name) ||
                    cached?.value === null || cached?.value === undefined) continue;
                const variable = {
                    ...cached,
                    name,
                    value: String(cached.value),
                    type: cached.type || 'string',
                };
                state.definitions.set(name, variable);
                state.values[name] = variable.value;
            }
        }
        return state.definitions;
    }

    function resolveNumericVariable(name, definitions, seen = new Set(), strict = false, errors = null) {
        const key = String(name ?? '').trim();
        if (!key || seen.has(key) || !definitions) return null;
        const variable = definitions.get(key);
        if (!variable) return null;
        const raw = String(variable.value ?? '').trim();
        if (isNumericLiteralValue(raw)) return String(Number(raw));
        if (isFormulaValue(raw)) {
            const targetName = key.endsWith(CHANGE_SUFFIX) ? key.slice(0, -CHANGE_SUFFIX.length) : key;
            const nextSeen = new Set(seen);
            nextSeen.add(key);
            let base;
            if (strict) {
                const baseVariable = definitions.get(targetName);
                base = baseVariable && baseVariable !== variable
                    ? resolveNumericVariable(targetName, definitions, nextSeen, true, errors)
                    : null;
                if (base === null) return null;
            } else {
                base = _variableStateCache[targetName]?.value ?? _variableStateCache[key]?.value;
                const baseVariable = definitions.get(targetName);
                if (baseVariable && baseVariable !== variable) {
                    const resolvedBase = resolveNumericVariable(targetName, definitions, nextSeen);
                    if (resolvedBase !== null) base = resolvedBase;
                }
            }
            return calculateFormula(base, raw, definitions, nextSeen, strict, errors);
        }
        const referenceErrors = [];
        const referenceName = resolveVariableReferenceName(
            raw,
            getWorldName(),
            definitions,
            new Set(),
            strict,
            referenceErrors,
        ) || raw;
        if (strict && referenceErrors.length) {
            if (errors) errors.push(...referenceErrors);
            return null;
        }
        if (!definitions.has(referenceName) || referenceName === key) return null;
        const nextSeen = new Set(seen);
        nextSeen.add(key);
        return resolveNumericVariable(referenceName, definitions, nextSeen, strict, errors);
    }

    function resolveNumericVariableReferences(variables) {
        const definitions = getVariableDefinitionMap(variables);
        const resolved = new Map();
        for (const [name, variable] of definitions) {
            if (variable.type !== 'number' || name.endsWith(CHANGE_SUFFIX) || !isVariableReferenceValue(variable.value)) continue;
            const value = resolveNumericVariable(name, definitions);
            if (value === null) continue;
            const maxName = name.endsWith('_now') ? `${name.slice(0, -4)}_max` : null;
            const maxValue = maxName && definitions.has(maxName) ? resolveNumericVariable(maxName, definitions) : null;
            const adjusted = clampNowValue(name, value, maxValue);
            resolved.set(name, adjusted);
            definitions.set(name, { ...variable, value: adjusted });
        }
        return resolved;
    }

    function resolveDeclarationVariable(variable, definitions) {
        if (!variable) return null;
        if (variable.type !== 'number') return String(variable.value ?? '');
        const resolved = resolveNumericVariable(variable.name, definitions);
        if (resolved !== null) return resolved;
        const raw = String(variable.value ?? '').trim();
        if (isNumericLiteralValue(raw)) return String(Number(raw));
        return raw || '0';
    }

    function initializeVariableDeclarations(worldName, records, currentRecord, definitions) {
        const initialize = (record, resetCurrent) => {
            for (const variable of record.data.variables) {
                if (!variable || typeof variable.name !== 'string' || !variable.name ||
                    variable.name.endsWith(CHANGE_SUFFIX)) continue;
                if (!resetCurrent && getVariableRuntimeState(worldName, variable.name)) continue;
                const value = resolveDeclarationVariable(variable, definitions);
                if (value !== null) {
                    setVariableRuntimeValue(worldName, variable.name, value, variable.type || 'string', false, false);
                }
            }
        };
        for (const record of records) initialize(record, false);
        if (currentRecord) initialize(currentRecord, true);
    }

    function getNumericValue(value, fallbackValue, definitions = null) {
        const parsed = parseFloat(value);
        if (!isNaN(parsed)) return parsed;
        if (isFormulaValue(value)) {
            const calculated = calculateFormula(fallbackValue, value, definitions);
            if (calculated !== null) return parseFloat(calculated);
        }
        const fallback = parseFloat(fallbackValue);
        return isNaN(fallback) ? null : fallback;
    }

    function clampNowValue(targetName, value, maxValue) {
        if (!targetName.endsWith('_now')) return value;
        const numeric = parseFloat(value);
        if (isNaN(numeric)) return value;
        const max = parseFloat(maxValue);
        const upper = isNaN(max) ? null : Math.max(0, max);
        const clamped = Math.max(0, upper === null ? numeric : Math.min(numeric, upper));
        return String(clamped);
    }

    function getPairedMaxValue(targetName, variables) {
        if (!targetName.endsWith('_now')) return null;
        const maxName = `${targetName.slice(0, -4)}_max`;
        const maxVariable = Array.isArray(variables)
            ? variables.find(v => v?.name === maxName)
            : null;
        const cachedValue = _variableStateCache[maxName]?.value;
        const definitions = getVariableDefinitionMap(Array.isArray(variables) ? variables : [], false);
        return getNumericValue(maxVariable?.value ?? cachedValue, cachedValue, definitions);
    }

    function applyChangeVariables(worldName, entries, currentEntry, currentData, applyChanges = true) {
        if (!worldName || !entries || !currentEntry || !currentData) return false;
        const currentUid = getEntryUid(currentEntry, entries);
        if (currentUid === null || currentUid === undefined) return false;
        const currentUidText = String(currentUid);
        const resolved = resolveOrderedVariableRecords(worldName, entries, currentEntry, currentData);
        const currentRecord = resolved.records.find(record => String(record.uid) === currentUidText);
        if (!currentRecord) return false;

        const resolvedCurrentVariables = currentRecord.data.variables;
        const rawCurrentVariables = Array.isArray(currentData.variables) ? currentData.variables : [];
        const failedCurrentVariables = new Map();
        for (const error of resolved.errors) {
            if (error?.variable && rawCurrentVariables.includes(error.variable)) {
                failedCurrentVariables.set(error.variable, error);
            }
        }
        const currentVariables = [];
        let resolvedIndex = 0;
        for (const rawVariable of rawCurrentVariables) {
            if (!rawVariable || typeof rawVariable.name !== 'string' || !rawVariable.name) continue;
            const error = failedCurrentVariables.get(rawVariable);
            if (error) {
                if (rawVariable.name.endsWith(CHANGE_SUFFIX) && isFormulaValue(rawVariable.value)) {
                    currentVariables.push({ ...rawVariable, name: error.name || rawVariable.name });
                }
                continue;
            }
            const resolvedVariable = resolvedCurrentVariables[resolvedIndex++];
            if (resolvedVariable) currentVariables.push(resolvedVariable);
        }
        currentRecord.data.variables = currentVariables;

        const availableDefinitions = new Map();
        let applied = false;
        const getFormulaDefinitions = () => {
            const definitions = new Map(resolved.definitions);
            for (const [name, variable] of availableDefinitions) definitions.set(name, variable);
            for (const [name, variable] of definitions) {
                const runtime = getVariableRuntimeState(worldName, name);
                if (runtime) {
                    definitions.set(name, { ...variable, value: runtime.value, type: runtime.type || variable.type });
                }
            }
            return definitions;
        };
        const getMaxValue = (maxVariable, definitions = availableDefinitions) => {
            if (!maxVariable) return null;
            const runtimeMax = getVariableRuntimeState(worldName, maxVariable.name);
            if (runtimeMax) return parseFloat(runtimeMax.value);
            const resolvedMax = resolveNumericVariable(maxVariable.name, definitions, new Set(), true);
            if (resolvedMax !== null) return parseFloat(resolvedMax);
            return getNumericVariableValue(maxVariable.value);
        };

        for (const record of resolved.records) {
            const isCurrent = String(record.uid) === currentUidText;
            for (const variable of record.data.variables) {
                if (!variable || typeof variable.name !== 'string' || !variable.name) continue;
                const isChange = variable.name.endsWith(CHANGE_SUFFIX);
                if (!isChange) {
                    const runtime = getVariableRuntimeState(worldName, variable.name);
                    if (isCurrent || !runtime) {
                        const declarationDefinitions = new Map(availableDefinitions);
                        declarationDefinitions.set(variable.name, variable);
                        const value = resolveDeclarationVariable(variable, declarationDefinitions);
                        if (value !== null) {
                            setVariableRuntimeValue(worldName, variable.name, value, variable.type || 'string', false, false);
                        }
                    }
                    const effectiveRuntime = getVariableRuntimeState(worldName, variable.name);
                    availableDefinitions.set(variable.name, effectiveRuntime && !isCurrent
                        ? { ...variable, value: effectiveRuntime.value, type: effectiveRuntime.type || variable.type }
                        : variable);
                    continue;
                }

                availableDefinitions.set(variable.name, variable);
                if (!isCurrent || !applyChanges || !isFormulaValue(variable.value)) continue;
                const targetName = variable.name.slice(0, -CHANGE_SUFFIX.length);
                const availableTarget = availableDefinitions.get(targetName);
                const targetVariable = availableTarget || resolved.definitions.get(targetName);
                if (!targetName || !targetVariable || targetVariable.type !== 'number') {
                    console.warn(LOG, `⚠️ _change の対象変数が見つかりません: ${variable.name}`);
                    continue;
                }
                const formula = variable.value;
                const runtimeTarget = getVariableRuntimeState(worldName, targetName);
                const formulaDefinitions = getFormulaDefinitions();
                const baseValue = runtimeTarget?.value ??
                    resolveNumericVariable(targetName, formulaDefinitions, new Set(), true) ?? targetVariable.value;
                const calculated = calculateFormula(baseValue, formula, formulaDefinitions, new Set(), true);
                if (calculated === null) {
                    console.warn(LOG, `⚠️ _change の計算式を評価できません: ${variable.name}="${formula}", base=${targetVariable.value}`);
                    continue;
                }
                const maxVariable = targetName.endsWith('_now')
                    ? formulaDefinitions.get(`${targetName.slice(0, -4)}_max`)
                    : null;
                const adjusted = clampNowValue(targetName, calculated, getMaxValue(maxVariable, formulaDefinitions));
                const previousValue = runtimeTarget?.value ?? targetVariable.value;
                setVariableRuntimeValue(worldName, targetName, adjusted, 'number');
                availableDefinitions.set(targetName, { ...targetVariable, value: adjusted, type: 'number' });
                _variableStateCache[variable.name] = {
                    ..._variableStateCache[variable.name],
                    value: formula,
                    type: variable.type || 'number',
                };
                applied = true;
                console.log(LOG, `🧮 _change 適用(実行時値): ${targetName} ${previousValue} ${formula} → ${adjusted} (${variable.name}=${formula} を保持)`);
            }
        }
        return applied;
    }

    function activateChangeVariablesForEntry(worldName, entries, currentEntry, currentData, options = {}) {
        const uid = getEntryUid(currentEntry, entries);
        const managementNavigation = typeof window !== 'undefined' && window.__lbeManagementNavigationInFlight === true;
        if (uid !== null && uid !== undefined && (options?.force === true || managementNavigation)) {
            setManagementEntryContext(worldName, uid, currentEntry);
        }
        if (!options?.force && uid !== null && uid !== undefined && isVariableEntryActivated(worldName, uid)) {
            return false;
        }
        const applied = applyChangeVariables(worldName, entries, currentEntry, currentData);
        if (uid !== null && uid !== undefined) markVariableEntryActivated(worldName, uid);
        return applied;
    }

    async function getCurrentVariables() {
        const snapshot = getVariableContextSnapshot();
        const worldName = snapshot.worldName;
        if (!worldName) return { ok: false, reason: 'no-world' };

        const lastUserText = snapshot.lastUserText;
        const choiceNum = snapshot.choiceNum;
        const managementContext = getManagementEntryContext(snapshot, worldName);
        if (!choiceNum && !lastUserText && !managementContext) return { ok: false, reason: 'no-choice' };

        let entries = null;
        try {
            entries = await window.LorebookExpansion.loadWorldInfoEntriesByName(worldName);
        } catch (e) { return { ok: false, reason: 'load-error' }; }
        if (!entries) return { ok: false, reason: 'no-entries' };
        if (!isVariableContextSnapshotCurrent(snapshot)) {
            return { ok: false, reason: 'stale', worldName };
        }

        let entry = null;
        if (managementContext) {
            try {
                entry = Object.values(entries).find(item =>
                    String(getEntryUid(item, entries)) === String(managementContext.uid)
                ) || null;
                if (!entry && managementContext.entry) {
                    const contextUid = getEntryUid(managementContext.entry, entries);
                    if (contextUid !== null && String(contextUid) === String(managementContext.uid)) {
                        entry = managementContext.entry;
                    }
                }
            } catch (e) { /* ignore */ }
        }
        if (!entry) {
            try {
                // ★ 文章方式（発言＝キー）を優先し、見つからなければ番号方式
                if (lastUserText) entry = window.LorebookExpansion.findEntryForUserText?.(entries, lastUserText, worldName) || null;
                if (!entry && choiceNum) entry = window.LorebookExpansion.findEntryByChoice?.(entries, choiceNum);
            } catch (e) { /* ignore */ }
        }
        if (!entry) return { ok: false, reason: 'no-entry', choiceNum, worldName };

        const uid = getEntryUid(entry, entries);
        if (uid === null) return { ok: false, reason: 'no-uid' };
        const lastUserMessageIndex = snapshot.lastUserMessageIndex;

        let data = null;
        try {
            data = window.LorebookExpansion.getDataFor(worldName, uid, entry);
        } catch (e) { return { ok: false, reason: 'data-error' }; }
        if (!isVariableContextSnapshotCurrent(snapshot)) {
            return { ok: false, reason: 'stale', worldName };
        }

        const displayKey = JSON.stringify([
            snapshot.charName,
            worldName,
            uid,
            lastUserMessageIndex,
            lastUserText,
        ]);
        const resetSnapshot = _variableRuntimeResetSnapshot;
        const resetContextMatches = resetSnapshot &&
            isSameVariableContext(snapshot, resetSnapshot, true);
        _variableRuntimeResetSnapshot = null;
        if (resetContextMatches) {
            _lastChangeDisplayKey = displayKey;
            applyChangeVariables(worldName, entries, entry, data, false);
        } else if (_lastChangeDisplayKey !== displayKey) {
            _lastChangeDisplayKey = displayKey;
            if (!isVariableEntryActivated(worldName, uid)) {
                applyChangeVariables(worldName, entries, entry, data);
                markVariableEntryActivated(worldName, uid);
            }
        }
        
        const resolved = resolveOrderedVariableRecords(worldName, entries, entry, data);
        const currentRecord = resolved.records.find(record => String(record.uid) === String(uid));
        const currentVariables = (currentRecord?.data?.variables || data?.variables || []).map(variable => {
            if (!variable?.name) return variable;
            const resolvedName = resolveDeclarationNameExpression(
                variable.name,
                worldName,
                resolved.values,
                new Set(),
                true,
                [],
            );
            if (!resolvedName || resolvedName === variable.name || !resolved.definitions.has(resolvedName)) {
                return variable;
            }
            return { ...variable, name: resolvedName };
        });
        return {
            ok: true,
            variables: getEffectiveVariables(worldName, currentVariables),
            declarationVariables: resolved.declared,
            errors: resolved.errors,
            worldName,
            entry,
            uid,
        };
    }

    // ============================================================
    // ★ バトルステート
    // ============================================================
    function getBattleState() {
        const s = _ensureExtSettings();
        if (!s) return { ...BATTLE_DEFAULTS };
        if (!s.battleState || typeof s.battleState !== 'object') {
            s.battleState = { ...BATTLE_DEFAULTS };
        }
        return s.battleState;
    }

    function saveBattleState() {
        try {
            const ctx = getSTContext();
            if (typeof ctx?.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
        } catch (e) { /* ignore */ }
    }

    async function setBattleModeVar(value) {
        try {
            const result = await getCurrentVariables();
            if (!result.ok || !result.uid) {
                console.warn(LOG, `setBattleModeVar: 変数取得失敗 (${result.reason})`);
                return false;
            }
            setVariableRuntimeValue(result.worldName, 'バトルモード', String(value), 'number', true);
            console.log(LOG, `バトルモード変数を ${value} に更新（実行時値）`);
            return true;
        } catch (e) {
            console.warn(LOG, 'setBattleModeVar error:', e);
            return false;
        }
    }

    function restorePlayerHPFull() {
        try {
            if (!window.UserStatus?.fullHeal) {
                console.warn(LOG, 'restorePlayerHPFull: UserStatus.fullHeal が見つかりません');
                return false;
            }
            window.UserStatus.fullHeal();
            console.log(LOG, '💚 プレイヤーHPを最大値に全回復');
            return true;
        } catch (e) {
            console.warn(LOG, 'restorePlayerHPFull error:', e);
            return false;
        }
    }

    async function restoreEnemyHPFull() {
        try {
            const result = await getCurrentVariables();
            if (!result.ok || !result.uid) {
                console.warn(LOG, `restoreEnemyHPFull: 変数取得失敗 (${result.reason})`);
                return false;
            }
            const vars = result.variables.map(v => ({ ...v }));
            const varMap = {};
            for (const v of vars) if (v && v.name) varMap[v.name] = v;

            const curHPVar = varMap['敵キャラの現在HP'];
            const maxHPVar = varMap['敵キャラの最大HP'];
            if (!curHPVar || !maxHPVar) {
                console.warn(LOG, 'restoreEnemyHPFull: 敵HP変数が見つかりません');
                return false;
            }

            const maxHP = parseFloat(maxHPVar.value);
            if (!isFinite(maxHP) || maxHP <= 0) {
                console.warn(LOG, 'restoreEnemyHPFull: 最大HPが無効です', maxHPVar.value);
                return false;
            }

            setVariableRuntimeValue(result.worldName, '敵キャラの現在HP', String(maxHP), 'number');
            console.log(LOG, `💚 敵HPを最大値(${maxHP})に全回復（実行時値）`);
            return true;
        } catch (e) {
            console.warn(LOG, 'restoreEnemyHPFull error:', e);
            return false;
        }
    }

    // ============================================================
    // ★ 共通ルール変数の書き換え（00_共通ルール エントリを直接対象にする）
    //   バトルモード変数のように「現在の選択肢エントリ」ではなく、
    //   常に 00_共通ルール の変数を書き換える。
    //
    //   ★ 修正: エントリ名の照合を tryMatchCommonRule() に統一した。
    //     以前は c === COMMON_RULE_ENTRY_NAME の完全一致だったため、
    //     ST が comment に付加する "（常時有効）" 等の注釈付き表記を
    //     持つエントリが見つからず、更新が失敗していた。
    // ============================================================
    async function setCommonRuleVariable(varName, value) {
        try {
            const candidates = getWorldNameCandidates();
            console.log(
                LOG,
                `setCommonRuleVariable: ${varName}=${value}, candidates=[${candidates.join(', ')}]`
            );

            for (const worldName of candidates) {
                let entries = null;
                try {
                    entries = await window.LorebookExpansion?.loadWorldInfoEntriesByName?.(worldName);
                } catch (e) { continue; }
                if (!entries) continue;

                const list = getOrderedEntryList(entries);

                // ★ tryMatchCommonRule() で注釈付き表記にもマッチ
                let targetEntry = null;
                for (const e of list) {
                    if (!e) continue;
                    if (tryMatchCommonRule(e.comment)) { targetEntry = e; break; }
                    const keys = getEntryKeys(e);
                    let keyHit = false;
                    for (const k of keys) {
                        if (tryMatchCommonRule(String(k))) { keyHit = true; break; }
                    }
                    if (keyHit) { targetEntry = e; break; }
                }

                if (!targetEntry) {
                    // ★ 診断ログ: comment の先頭数件を出力
                    const sampleComments = list
                        .filter(e => e && typeof e.comment === 'string')
                        .slice(0, 8)
                        .map(e => `"${e.comment}"`)
                        .join(', ');
                    console.log(
                        LOG,
                        `  候補 "${worldName}": ${COMMON_RULE_ENTRY_NAME} に一致するエントリなし ` +
                        `(entries=${list.length}, comments=[${sampleComments}])`
                    );
                    continue;
                }

                const uid = getEntryUid(targetEntry, entries);
                if (uid === null || uid === undefined) {
                    console.log(LOG, `  候補 "${worldName}": uid なし`);
                    continue;
                }

                setVariableRuntimeValue(worldName, varName, String(value), 'number', true);
                const varMap = buildVarMapFromEntry(worldName, targetEntry);
                const flags = extractCommonRuleFlags(varMap);
                _commonRuleFlags = { ok: true, ...flags, worldName };
                _commonRuleFlagsCharName = getCurrentCharName();
                _commonRuleFlagsLastRefresh = Date.now();
                console.log(LOG, `共通ルール変数を更新(実行時値): ${varName}=${value} (world="${worldName}")`);
                return true;
            }
            console.warn(LOG, `setCommonRuleVariable: ${COMMON_RULE_ENTRY_NAME} エントリが見つかりません`);
            return false;
        } catch (e) {
            console.warn(LOG, 'setCommonRuleVariable error:', e);
            return false;
        }
    }

    // ============================================================
    // ★ タイトル画面
    // ============================================================
    // variable_manager.js 内の ensurePanel 関数を以下で置き換え
    function ensurePanel() {
        let panel = document.getElementById(PANEL_ID);
        if (panel) return panel;
        panel = document.createElement('div');
        panel.id = PANEL_ID;
        panel.className = 'variable-manager-panel';
        panel.style.display = 'none';
        // ★ 追加: 子要素を絶対配置で受け入れるためのスタイル
        panel.style.position = 'fixed';
        panel.style.inset = '0';
        panel.style.width = '100vw';
        panel.style.height = '100vh';
        panel.style.pointerEvents = 'none';   // パネル自体はクリック透過
        panel.style.overflow = 'hidden';
        panel.style.zIndex = '3000';
        panel.style.margin = '0';
        panel.style.padding = '0';
        document.body.appendChild(panel);
        return panel;
    }

     function updateTitleScreenVisibility(active) {
         // ★ ensureTitleScreen() を呼び出して要素がなければ作成する
         const container = ensureTitleScreen();
         if (!container) return;
         container.style.display = active ? 'flex' : 'none';
     }

    async function handleTitleScreenStart() {
        console.log(LOG, '▶ スタートボタン押下: タイトル画面を終了');
        try {
            const ok = await setCommonRuleVariable(VAR_NAME_TITLE_SCREEN, 0);
            if (!ok) {
                console.warn(LOG, 'タイトル画面変数の更新に失敗');
                return;
            }

            // ★ 進行中の refresh があれば完了を待つ
            //    （古い値でキャッシュが上書きされるのを防ぐ）
            if (_commonRuleRefreshInFlight) {
                try { await _commonRuleRefreshInFlight; } catch (e) { /* ignore */ }
            }

            // ★ キャッシュを無効化して強制再取得
            _commonRuleFlagsLastRefresh = 0;
            await refreshCommonRuleFlags(true);

            // ★ 取得済みの最新フラグで再描画
            _lastRenderKey = '';
            await forceRenderAsync();
        } catch (e) {
            console.warn(LOG, 'handleTitleScreenStart error:', e);
        }
    }

    async function setTitleScreenVar(value) {
        const ok = await setCommonRuleVariable(VAR_NAME_TITLE_SCREEN, value);
        if (ok) {
            // ★ 進行中の refresh があれば完了を待つ
            if (_commonRuleRefreshInFlight) {
                try { await _commonRuleRefreshInFlight; } catch (e) { /* ignore */ }
            }
            _commonRuleFlagsLastRefresh = 0;
            await refreshCommonRuleFlags(true);
            _lastRenderKey = '';
            await forceRenderAsync();
        }
        return ok;
    }

    function isTitleScreenActive() {
        return _commonRuleFlags.rpgMode === true && _commonRuleFlags.titleScreen === true;
    }

    // ★ チャットウィンドウを非表示にすべきか
    //   RPGモード=1 かつ チャットウィンドウ=0 の時のみ true
    function shouldHideChatWindow() {
        return _commonRuleFlags.rpgMode === true && _commonRuleFlags.chatWindow === false;
    }

    function getTitleScreenButtons() {
        const container = document.getElementById(TITLE_SCREEN_ID);
        if (!container) return [];
        return Array.from(container.querySelectorAll('.variable-title-btn'))
            .filter(el => {
                const cs = window.getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden') return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0;
            });
    }

    function getCurrentCharName() {
        try {
            const ctx = getSTContext();
            const char = ctx?.characters?.[ctx?.characterId];
            if (char?.name) return char.name;
            if (ctx?.character?.name) return ctx.character.name;
            return null;
        } catch (e) { return null; }
    }

    function _ensureExtSettings() {
        try {
            const ctx = getSTContext();
            if (!ctx?.extensionSettings) return null;
            if (!ctx.extensionSettings[EXT_SETTINGS_KEY]) {
                ctx.extensionSettings[EXT_SETTINGS_KEY] = {};
            }
            return ctx.extensionSettings[EXT_SETTINGS_KEY];
        } catch (e) { return null; }
    }

    function isStartButtonEnabledForChar(charName) {
        if (!charName) return false;
        return _commonRuleFlags.choicesMode === true;
    }

    function shouldShowBattleStartButton() {
        if (!_commonRuleFlags.rpgMode) return false;
        if (_battleActive) return false;
        if (_battleEndingInProgress) return false;
        if (!_lastBattleStartVar) return false;
        return true;
    }

    function ensurePanel() {
        let panel = document.getElementById(PANEL_ID);
        if (panel) return panel;

        panel = document.createElement('div');
        panel.id = PANEL_ID;
        panel.className = 'variable-manager-panel';
        panel.style.display = 'none';
        document.body.appendChild(panel);
        return panel;
    }

    function getPlayerName() {
        try {
            if (window.UserStatus?.getUserName) {
                const n = window.UserStatus.getUserName();
                if (n) return n;
            }
        } catch (e) { /* ignore */ }
        try {
            const ctx = getSTContext();
            return ctx?.name1 || ctx?.user_name || 'User';
        } catch (e) { return 'User'; }
    }

    function getPersonaUserName() {
        try {
            const el = document.querySelector('#persona_controls #your_name');
            const value = typeof el?.value === 'string' ? el.value : el?.textContent;
            return String(value || '').trim();
        } catch (e) {
            return '';
        }
    }

    function replaceUserNamePlaceholder(name, userName = getPersonaUserName()) {
        const source = String(name ?? '');
        if (!source.includes('UserName') || !userName) return source;
        return source.replace(/UserName/g, () => userName);
    }

    function getChatUserName() {
        return String(getPersonaUserName() || getPlayerName() || '').trim();
    }

    function updateChoiceModeMessageVisibility() {
        const enabled = _commonRuleFlags.choicesMode === true;
        const userName = enabled ? getChatUserName() : '';
        document.querySelectorAll('#chat .mes').forEach(message => {
            const matches = enabled && userName !== '' &&
                message.getAttribute('is_user') === 'true' &&
                (message.getAttribute('ch_name') || '').trim() === userName;
            message.classList.toggle(CHOICE_USER_MESSAGE_HIDE_CLASS, matches);
        });
    }

    let _choiceMessageObserver = null;
    let _choiceMessageObserverTarget = null;

    function ensureChoiceMessageObserver() {
        const chat = document.getElementById('chat');
        if (!chat || typeof MutationObserver === 'undefined') return;
        if (_choiceMessageObserverTarget === chat && _choiceMessageObserver) return;
        if (_choiceMessageObserver) _choiceMessageObserver.disconnect();
        _choiceMessageObserverTarget = chat;
        _choiceMessageObserver = new MutationObserver(() => {
            updateChoiceModeMessageVisibility();
        });
        _choiceMessageObserver.observe(chat, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['is_user', 'ch_name'],
        });
        updateChoiceModeMessageVisibility();
    }

    let _variableTextObserver = null;
    let _variableTextObserverTarget = null;
    let _variableTextRefreshTimer = null;
    let _variableTextRefreshSequence = 0;
    let _variableTextValueListenerInstalled = false;
    const _variableTextOriginalValues = new WeakMap();
    const _variableTextAppliedValues = new WeakMap();

    function isVariableTextSubstitutionExcluded(node) {
        const element = node?.nodeType === 1 ? node : node?.parentElement;
        return !!element?.closest?.([
            '.lbe-management-user-text',
            '.lbe-choices-block',
            '.game-start-button-container',
            '.variable-manager-panel',
            'script',
            'style',
        ].join(','));
    }

    function replaceVariablePlaceholdersInElement(root, worldName = getWorldName(), values = null) {
        if (!root || typeof document === 'undefined') return false;
        const walker = document.createTreeWalker(root, 4, null);
        const targets = [];
        let node;
        while ((node = walker.nextNode())) {
            const storedOriginal = _variableTextOriginalValues.get(node);
            const hasPlaceholder = node.nodeValue?.includes('<') || storedOriginal?.includes('<') ||
                node.nodeValue?.includes('UserName') || storedOriginal?.includes('UserName');
            if (!hasPlaceholder || isVariableTextSubstitutionExcluded(node)) continue;
            targets.push(node);
        }
        let changed = false;
        for (const target of targets) {
            const applied = _variableTextAppliedValues.get(target);
            const stored = _variableTextOriginalValues.get(target);
            const original = stored === undefined ||
                (target.nodeValue !== applied && target.nodeValue !== stored)
                ? target.nodeValue
                : stored;
            const next = replaceVariablePlaceholders(original, worldName, values);
            _variableTextOriginalValues.set(target, original);
            _variableTextAppliedValues.set(target, next);
            if (next !== target.nodeValue) {
                target.nodeValue = next;
                changed = true;
            }
        }
        return changed;
    }

    function isVariableTextSubstitutionMutation(mutation) {
        if (!mutation || mutation.type !== 'characterData') return false;
        const target = mutation.target;
        const applied = _variableTextAppliedValues.get(target);
        const original = _variableTextOriginalValues.get(target);
        return applied !== undefined && applied === target.nodeValue &&
            original !== undefined && original !== target.nodeValue;
    }

    async function refreshVariableTextSubstitution() {
        const sequence = ++_variableTextRefreshSequence;
        const worldName = getWorldName();
        let values = null;
        try {
            const result = await getVariablesForConditions(worldName, null, { includeCurrent: false });
            if (result?.ok) values = result.values || {};
        } catch (error) {}
        if (sequence !== _variableTextRefreshSequence || typeof document === 'undefined') return;
        document.querySelectorAll('#chat .mes:not([is_user="true"]) .mes_text').forEach(element => {
            replaceVariablePlaceholdersInElement(element, worldName, values);
        });
    }

    function scheduleVariableTextSubstitution() {
        if (typeof document === 'undefined') return;
        const worldName = getWorldName();
        document.querySelectorAll('#chat .mes:not([is_user="true"]) .mes_text').forEach(element => {
            replaceVariablePlaceholdersInElement(element, worldName);
        });
        if (_variableTextRefreshTimer) clearTimeout(_variableTextRefreshTimer);
        _variableTextRefreshTimer = setTimeout(() => {
            _variableTextRefreshTimer = null;
            refreshVariableTextSubstitution().catch(() => {});
        }, 100);
    }

    function ensureVariableTextSubstitutionObserver() {
        const chat = document.getElementById('chat');
        if (!chat || typeof MutationObserver === 'undefined') return;
        if (!_variableTextValueListenerInstalled) {
            _variableTextValueListenerInstalled = true;
            window.addEventListener('variable-manager-value-changed', scheduleVariableTextSubstitution);
            window.addEventListener('lbe-lex-data-updated', scheduleVariableTextSubstitution);
        }
        if (_variableTextObserverTarget === chat && _variableTextObserver) return;
        if (_variableTextObserver) _variableTextObserver.disconnect();
        _variableTextObserverTarget = chat;
        _variableTextObserver = new MutationObserver(scheduleVariableTextSubstitution);
        _variableTextObserver.observe(chat, {
            childList: true,
            subtree: true,
            characterData: true,
        });
        scheduleVariableTextSubstitution();
    }

    function getCachedEnemyName() {
        return _cachedEnemyName || '敵';
    }

    // ============================================================
    // ★ バトルモード制御
    // ============================================================
    function getLastAiMessageIndex() {
        const ctx = getSTContext();
        if (!ctx?.chat || ctx.chat.length === 0) return -1;
        for (let i = ctx.chat.length - 1; i >= 0; i--) {
            const m = ctx.chat[i];
            if (m.is_system) continue;
            if (!m.is_user) return i;
        }
        return -1;
    }

    function isLastMessageAi() {
        const ctx = getSTContext();
        if (!ctx?.chat || ctx.chat.length === 0) return false;
        for (let i = ctx.chat.length - 1; i >= 0; i--) {
            const m = ctx.chat[i];
            if (m.is_system) continue;
            return !m.is_user;
        }
        return false;
    }

    function removeBattleStartButton() {
        document.querySelectorAll('.' + BATTLE_START_BTN_CLASS).forEach(el => el.remove());
    }

    function addBattleStartButton() {
        if (!shouldShowBattleStartButton()) {
            removeBattleStartButton();
            return;
        }

        if (!isLastMessageAi()) {
            removeBattleStartButton();
            return;
        }

        const lastAiIdx = getLastAiMessageIndex();
        if (lastAiIdx < 0) {
            removeBattleStartButton();
            return;
        }

        const mesEl = document.querySelector(`.mes[mesid="${lastAiIdx}"]`);
        if (!mesEl) {
            removeBattleStartButton();
            return;
        }

        const mesTextEl = mesEl.querySelector('.mes_text');
        if (!mesTextEl) {
            removeBattleStartButton();
            return;
        }

        if (mesTextEl.querySelector(':scope > .' + BATTLE_START_BTN_CLASS)) return;

        document.querySelectorAll('.' + BATTLE_START_BTN_CLASS).forEach(el => el.remove());

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = BATTLE_START_BTN_CLASS;
        btn.textContent = 'バトル開始';
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            Promise.resolve(startBattle()).catch(err => console.warn(LOG, err));
        });

        mesTextEl.appendChild(btn);
    }

    async function startBattle() {
        if (_battleActive || _startBattleInProgress) return;
        _startBattleInProgress = true;
        _battleActive = true;

        try {
            await setBattleModeVar(1);
        } catch (e) {
            console.warn(LOG, 'startBattle: setBattleModeVar error', e);
        }

        const s = _ensureExtSettings();
        if (s) {
            s.battleState = {
                active: true,
                player_turn: 1,
                enemy_turn: 0,
                player_attack: BATTLE_DEFAULTS.player_attack,
                player_defense: BATTLE_DEFAULTS.player_defense,
                enemy_attack: BATTLE_DEFAULTS.enemy_attack,
                enemy_defense: BATTLE_DEFAULTS.enemy_defense,
                is_defending: false,
            };
            saveBattleState();
        }

        _battlePrevChatHidden = document.body.classList.contains('variable-battle-active');
        document.body.classList.add('variable-battle-active');
        removeBattleStartButton();
        _lastRenderKey = '';
        console.log(LOG, '⚔️ バトル開始', getBattleState());

        try {
            window.ImageDisplayExtension?.lockBattleImage?.();
        } catch (e) { /* ignore */ }

        updateBattleCommandsState();
        _startBattleInProgress = false;
        render();
    }

    function endBattle() {
        if (!_battleActive) return;
        _battleActive = false;

        const s = _ensureExtSettings();
        if (s && s.battleState) {
            s.battleState.active = false;
            saveBattleState();
        }

        if (!_battlePrevChatHidden) {
            document.body.classList.remove('variable-battle-active');
        }
        _battlePrevChatHidden = null;
        removeBattleStartButton();
        _lastRenderKey = '';
        console.log(LOG, '⚔️ バトル終了');

        try {
            window.ImageDisplayExtension?.unlockBattleImage?.();
        } catch (e) { /* ignore */ }

        updateBattleCommandsState();
    }

    function updateBattleUI(result) {
        const varMap = {};
        if (result.ok && Array.isArray(result.variables)) {
            for (const v of result.variables) {
                if (v && typeof v.name === 'string' && v.name) {
                    varMap[v.name] = v;
                }
            }
        }

        if (!result.ok) {
            //console.debug(LOG, `updateBattleUI: result not ok (${result.reason}) → 前回状態を維持`);
            if (shouldShowBattleStartButton()) {
                addBattleStartButton();
            } else {
                removeBattleStartButton();
            }
            return;
        }

        const battleStartRaw = varMap[VAR_NAME_BATTLE_START]?.value;
        const battleStart = String(battleStartRaw ?? '').trim() === '1';
        _lastBattleStartVar = battleStart;

        const battleModeRaw = varMap['バトルモード']?.value;
        const battleMode = String(battleModeRaw ?? '').trim() === '1';

        if (battleMode && !_battleActive && !_startBattleInProgress && !_battleEndingInProgress) {
            console.log(LOG, 'バトルモード変数=1 を検出 → バトル中に復元');
            _battleActive = true;
            document.body.classList.add('variable-battle-active');
            _lastRenderKey = '';
            updateBattleCommandsState();

            try {
                window.ImageDisplayExtension?.lockBattleImage?.();
            } catch (e) { /* ignore */ }
        } else if (!battleMode && _battleActive && !_startBattleInProgress && !_battleEndingInProgress) {
            console.log(LOG, 'バトルモード変数=0 を検出 → バトル終了');
            endBattle();
        }

        if (shouldShowBattleStartButton()) {
            addBattleStartButton();
        } else {
            removeBattleStartButton();
        }
    }

    // ============================================================
    // ★ 攻撃シーケンスフロート（非同期）
    // ============================================================
    function showAttackSequenceAsync(attackerName, targetName, damage, options = {}) {
        const { onDamageShow = null } = options;

        return new Promise((resolve) => {
            document.querySelectorAll('.variable-damage-float, .variable-attack-float').forEach(el => el.remove());

            const safeAttacker = (attackerName && String(attackerName).trim()) || '誰か';
            const safeTarget = (targetName && String(targetName).trim()) || '相手';
            const safeDamage = Math.max(0, Math.round(Number(damage) || 0));

            const attackEl = document.createElement('div');
            attackEl.className = 'variable-attack-float';
            attackEl.textContent = `${safeAttacker}は${safeTarget}を攻撃した！`;
            document.body.appendChild(attackEl);
            requestAnimationFrame(() => attackEl.classList.add('visible'));

            let damageEl = null;
            setTimeout(() => {
                damageEl = document.createElement('div');
                damageEl.className = 'variable-damage-float';
                damageEl.textContent = `${safeTarget}に${safeDamage}のダメージ！`;
                document.body.appendChild(damageEl);
                requestAnimationFrame(() => damageEl.classList.add('visible'));

                if (typeof onDamageShow === 'function') {
                    try { onDamageShow(); } catch (e) { console.debug(LOG, 'onDamageShow error:', e); }
                }
            }, DAMAGE_FLOAT_START_DELAY_MS);

            setTimeout(() => {
                attackEl.classList.remove('visible');
            }, ATTACK_FLOAT_HIDE_MS);

            setTimeout(() => {
                if (damageEl) damageEl.classList.remove('visible');
            }, DAMAGE_FLOAT_HIDE_MS);

            setTimeout(() => {
                if (attackEl.parentNode) attackEl.parentNode.removeChild(attackEl);
                if (damageEl && damageEl.parentNode) damageEl.parentNode.removeChild(damageEl);
                resolve();
            }, ATTACK_SEQUENCE_END_MS);
        });
    }

    function showBattleEndFloatAsync(message, options = {}) {
        const { delayMs = 0, holdMs = DAMAGE_FLOAT_HOLD_MS } = options;

        return new Promise((resolve) => {
            setTimeout(() => {
                document.querySelectorAll('.variable-damage-float, .variable-attack-float').forEach(el => el.remove());

                const el = document.createElement('div');
                el.className = 'variable-damage-float variable-battle-end-float';
                el.textContent = String(message || '');
                document.body.appendChild(el);

                requestAnimationFrame(() => {
                    el.classList.add('visible');
                });

                setTimeout(() => {
                    el.classList.remove('visible');
                    setTimeout(() => {
                        if (el.parentNode) el.parentNode.removeChild(el);
                        resolve();
                    }, DAMAGE_FLOAT_FADE_MS);
                }, holdMs);
            }, delayMs);
        });
    }

    // ============================================================
    // ★ 敵の自動攻撃
    // ============================================================
    async function enemyAutoAttack() {
        if (_enemyAttackInProgress) return;
        if (!_battleActive) return;

        const bs = getBattleState();
        if (bs.enemy_turn !== 1) return;

        _enemyAttackInProgress = true;

        try {
            const enemyAtk = Number(bs.enemy_attack) || 70;
            const baseDef = Number(bs.player_defense) || 20;
            // ★ 防御中ならこのターンだけ 2 倍
            const playerDef = bs.is_defending === true ? baseDef * 2 : baseDef;
            const damage = Math.max(1, enemyAtk - playerDef);

            const status = window.UserStatus?.getStatus?.();
            if (!status) {
                console.warn(LOG, 'enemyAutoAttack: UserStatus 未取得');
                return;
            }

            const curHP = status.curHP;
            const newHP = Math.max(0, curHP - damage);
            const playerName = getPlayerName();
            const enemyName = getCachedEnemyName();
            const isPlayerDefeated = newHP <= 0;

            if (isPlayerDefeated) _battleEndingInProgress = true;

            try {
                window.SoundEffects?.play?.('enemy_attack');
            } catch (err) {
                console.debug(LOG, '効果音の再生に失敗:', err);
            }

            await showAttackSequenceAsync(enemyName, playerName, damage, {
                onDamageShow: () => {
                    window.UserStatus.setStatus({ curHP: newHP });
                    console.log(
                        LOG,
                        `👹 敵の攻撃: プレイヤーHP ${curHP} → ${newHP} ` +
                        `(ダメージ ${damage} = ${enemyAtk} - ${playerDef})`
                    );
                },
            });

            if (isPlayerDefeated) {
                try {
                    console.log(LOG, '💀 プレイヤーHPが0以下 → バトル終了 + エントリ999ロード');

                    await showBattleEndFloatAsync(`${playerName}は${enemyName}に敗北した！`);

                    await setBattleModeVar(0);
                    try { await window.UserStatus?.refresh?.(); } catch (e) { /* ignore */ }

                    endBattle();
                    await forceRenderAsync();

                    // ★ プレイヤーHPは全回復しない
                    //   リセットボタン押下時のみ回復する（choice_click.js 側で処理）
                    await restoreEnemyHPFull();

                    // ── ⑤ ターンリセット ──
                    bs.is_defending = false;
                    bs.enemy_turn = 0;
                    bs.player_turn = 1;
                    saveBattleState();
                    updateBattleCommandsState();

                    setTimeout(() => {
                        try {
                            loadEntry999();
                        } catch (e) {
                            console.warn(LOG, 'エントリ999ロードエラー:', e);
                        }
                    }, ENTRY_999_DELAY_MS);
                } finally {
                    _battleEndingInProgress = false;
                }
            } else {
                // 生存：ターン切替（プレイヤーへ戻す）
                // ★ 防御効果をリセット（1 ターンのみ有効）
                bs.is_defending = false;
                bs.enemy_turn = 0;
                bs.player_turn = 1;
                saveBattleState();
                updateBattleCommandsState();
                forceRender();
            }
        } catch (e) {
            console.warn(LOG, 'enemyAutoAttack error:', e);
            _battleEndingInProgress = false;
        } finally {
            _enemyAttackInProgress = false;
        }
    }

    function loadEntry999() {
        const textarea = document.getElementById('send_textarea');
        if (!textarea) {
            console.warn(LOG, 'loadEntry999: send_textarea が見つかりません');
            return;
        }

        textarea.value = '999';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));

        const sendBtn = document.getElementById('send_but');
        if (sendBtn) {
            sendBtn.click();
            console.log(LOG, '📨 エントリ999を自動送信しました');
        } else {
            const ev = new KeyboardEvent('keydown', {
                key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
                bubbles: true, cancelable: true,
            });
            textarea.dispatchEvent(ev);
            console.log(LOG, '📨 エントリ999を自動送信しました（Enterキー）');
        }
    }

    // ============================================================
    // ★ バトルコマンド処理
    // ============================================================
    function forceRender() {
        _lastRenderKey = '';
        const tryRender = async () => {
            let attempts = 0;
            while (_renderInFlight && attempts < 60) {
                await new Promise(r => setTimeout(r, 50));
                attempts++;
            }
            await render();
        };
        tryRender().catch(e => console.warn(LOG, e));
    }

    async function forceRenderAsync() {
        _lastRenderKey = '';
        let attempts = 0;
        while (_renderInFlight && attempts < 60) {
            await new Promise(r => setTimeout(r, 50));
            attempts++;
        }
        await render();
    }

    async function handleAttack() {
        if (!_battleActive) return;
        if (_actionInProgress) return;

        const bs = getBattleState();
        if (bs.player_turn !== 1) {
            console.log(LOG, `攻撃スキップ: プレイヤーターンではありません (player_turn=${bs.player_turn})`);
            return;
        }

        _actionInProgress = true;
        updateBattleCommandsState();

        const playerAtk = Number(bs.player_attack) || 60;
        const enemyDef = Number(bs.enemy_defense) || 20;
        const damage = Math.max(1, playerAtk - enemyDef);
        const enemyNameForFloat = getCachedEnemyName();
        const playerName = getPlayerName();

        let result = null;
        let isEnemyDefeated = false;
        let curHP = 0;
        let newHP = 0;

        try {
            const sequencePromise = showAttackSequenceAsync(playerName, enemyNameForFloat, damage);

            try {
                result = await getCurrentVariables();
                if (result.ok && result.uid) {
                    const varMap = {};
                    for (const v of result.variables) if (v && v.name) varMap[v.name] = v;

                    const curHPVar = varMap['敵キャラの現在HP'];
                    if (curHPVar) {
                        curHP = parseFloat(curHPVar.value) || 0;
                        newHP = Math.max(0, curHP - damage);
                        setVariableRuntimeValue(result.worldName, '敵キャラの現在HP', String(newHP), 'number');
                        isEnemyDefeated = newHP <= 0;

                        const nameVal = varMap['敵キャラの名前']?.value;
                        if (nameVal !== undefined && nameVal !== null && String(nameVal).trim()) {
                            _cachedEnemyName = String(nameVal).trim();
                        }

                        console.log(
                            LOG,
                            `⚔️ 攻撃: 敵HP ${curHP} → ${newHP} (ダメージ ${damage} = ${playerAtk} - ${enemyDef}) / ` +
                            `player_turn=0, enemy_turn=1`
                        );
                    }
                }
            } catch (e) {
                console.warn(LOG, 'バトル: 敵HP更新に失敗', e);
            }

            bs.player_turn = 0;
            bs.enemy_turn = 1;
            saveBattleState();
            forceRender();

            await sequencePromise;

            if (isEnemyDefeated) {
                _battleEndingInProgress = true;
                try {
                    await showBattleEndFloatAsync(`${enemyNameForFloat}を倒した！`);

                    if (result?.ok && result.uid) {
                        setVariableRuntimeValue(result.worldName, 'バトルモード', '0', 'number', true);
                        console.log(LOG, 'バトルモード変数を 0 に更新（実行時値）');
                    }

                    try { await window.UserStatus?.refresh?.(); } catch (e) { /* ignore */ }

                    endBattle();
                    await forceRenderAsync();
                    await restoreEnemyHPFull();
                } finally {
                    _battleEndingInProgress = false;
                }
                return;
            }

            await enemyAutoAttack();
        } finally {
            _actionInProgress = false;
            _battleEndingInProgress = false;
            updateBattleCommandsState();
        }
    }

    async function handleDefense() {
        if (!_battleActive) return;
        if (_actionInProgress) return;

        const bs = getBattleState();
        if (bs.player_turn !== 1) {
            console.log(LOG, `防御スキップ: プレイヤーターンではありません (player_turn=${bs.player_turn})`);
            return;
        }

        _actionInProgress = true;
        updateBattleCommandsState();

        try {
            const baseDef = Number(bs.player_defense) || 20;
            // ★ 防御はこのターンだけ有効。player_defense 自体は変更せず、
            //    is_defending フラグで一時的に防御力を 2 倍にする。
            bs.is_defending = true;
            bs.player_turn = 0;
            bs.enemy_turn = 1;
            saveBattleState();

            console.log(
                LOG,
                `🛡️ 防御: player_defense ${baseDef} → ${baseDef * 2}（このターンのみ） / ` +
                `player_turn=0, enemy_turn=1`
            );

            await enemyAutoAttack();
        } finally {
            _actionInProgress = false;
            _battleEndingInProgress = false;
            updateBattleCommandsState();
        }
    }

    async function handleEscape() {
        if (!_battleActive) return;
        if (_actionInProgress) return;

        _actionInProgress = true;
        updateBattleCommandsState();

        try {
            await setBattleModeVar(0);
            try { await window.UserStatus?.refresh?.(); } catch (e) { /* ignore */ }
            endBattle();
            await forceRenderAsync();
            await restoreEnemyHPFull();

            console.log(LOG, '🏃 逃走: バトルモードを終了し、敵HPを全回復しました');
        } finally {
            _actionInProgress = false;
            _battleEndingInProgress = false;
            updateBattleCommandsState();
        }
    }

    // ============================================================
    // ★ バトルコマンドUI
    // ============================================================
    function ensureBattleCommands() {
        let container = document.getElementById(BATTLE_COMMANDS_ID);
        if (container) return container;

        container = document.createElement('div');
        container.id = BATTLE_COMMANDS_ID;
        container.className = 'variable-battle-commands';
        container.style.display = 'none';

        const buttons = [
            { label: '攻撃', color: 'attack', handler: handleAttack },
            { label: '防御', color: 'defense', handler: handleDefense },
            { label: '道具', color: 'item', handler: null },
            { label: '逃走', color: 'escape', handler: handleEscape },
        ];
        for (const b of buttons) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `variable-command-btn variable-command-${b.color}`;
            btn.textContent = b.label;

            btn.addEventListener('mouseenter', () => {
                try {
                    window.SoundEffects?.play?.('interface7');
                } catch (err) { /* ignore */ }
            });

            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();

                try {
                    window.SoundEffects?.play?.(b.color);
                } catch (err) {
                    console.debug(LOG, '効果音の再生に失敗:', err);
                }

                if (typeof b.handler === 'function') {
                    Promise.resolve(b.handler()).catch(err => console.warn(LOG, err));
                }
            });
            container.appendChild(btn);
        }

        document.body.appendChild(container);
        return container;
    }

    function updateBattleCommandsState() {
        const container = document.getElementById(BATTLE_COMMANDS_ID);
        if (!container) return;
        
        // ★ 修正: isVisibleForChar を削除し、_battleActive のみで判定
        const shouldShow = _battleActive;
        
        container.style.display = shouldShow ? '' : 'none';
        if (!shouldShow) {
            container.classList.remove('variable-battle-commands-waiting');
            return;
        }
        const bs = getBattleState();
        const isPlayerTurn = Number(bs.player_turn) === 1;
        const shouldBeWaiting = !isPlayerTurn || _actionInProgress;
        container.classList.toggle('variable-battle-commands-waiting', shouldBeWaiting);
    }

    function restoreVariableStatesFromRecords(resolved, worldName, overwrite = true) {
        let updatedCount = 0;
        for (const record of resolved.records) {
            for (const variable of record.data.variables) {
                if (!variable || typeof variable.name !== 'string' || !variable.name) continue;
                const isChange = variable.name.endsWith(CHANGE_SUFFIX);
                const runtimeValue = getVariableRuntimeState(worldName, variable.name)?.value;
                const value = runtimeValue ?? (isChange ? variable.value : resolved.values[variable.name] ?? variable.value);
                const existing = _variableStateCache[variable.name];
                if (!overwrite && existing) {
                    existing.value = value;
                    existing.type = variable.type || existing.type || 'string';
                    updatedCount++;
                    continue;
                }
                const useVariableDisplay = overwrite || !existing;
                _variableStateCache[variable.name] = {
                    ...existing,
                    value,
                    type: variable.type || 'string',
                    displayType: useVariableDisplay ? variable.displayType || 'none' : existing.displayType || variable.displayType || 'none',
                    displayLength: useVariableDisplay ? variable.displayLength || '' : existing.displayLength ?? variable.displayLength ?? '',
                    displayCoordX: useVariableDisplay ? variable.displayCoordX || '' : existing.displayCoordX ?? variable.displayCoordX ?? '',
                    displayCoordY: useVariableDisplay ? variable.displayCoordY || '' : existing.displayCoordY ?? variable.displayCoordY ?? '',
                    displayFont: useVariableDisplay ? variable.displayFont || '14' : existing.displayFont || variable.displayFont || '14',
                    displayName: useVariableDisplay ? variable.displayName === true : existing.displayName === true,
                    nameCoordX: useVariableDisplay ? variable.nameCoordX || '' : existing.nameCoordX ?? variable.nameCoordX ?? '',
                    nameCoordY: useVariableDisplay ? variable.nameCoordY || '' : existing.nameCoordY ?? variable.nameCoordY ?? '',
                };
                updatedCount++;
            }
        }
        return updatedCount;
    }

    // ★ 修正: 全エントリをスキャンして、表示設定と値の両方を復元
    let _displaySettingsLoaded = false;
    
    async function loadAllVariableDisplaySettings() {
        const worldName = getWorldName();
        if (!worldName) return;
        try {
            const entries = await window.LorebookExpansion.loadWorldInfoEntriesByName(worldName);
            if (!entries) return;
            const resolved = resolveOrderedVariableRecords(worldName, entries);
            restoreVariableStatesFromRecords(resolved, worldName, false);
            _displaySettingsLoaded = true;
            console.log(LOG, '💾 全エントリの変数値を表示設定とともに復元しました');
        } catch (e) {
            console.warn(LOG, '全変数値の復元に失敗:', e);
        }
    }

    // ★ 追加: ロアブック上に存在しない変数をキャッシュ＆ストレージから一掃する
    async function purgeOrphanedVariables() {
        const charName = getCurrentCharName();
        if (!charName) return 0;
        
        const worldName = getWorldName();
        if (!worldName) return 0;
        
        // 1. ロアブックの全エントリをスキャンして変数名のホワイトリストを作成
        const validVarNames = new Set();
        try {
            const entries = await window.LorebookExpansion.loadWorldInfoEntriesByName(worldName);
            if (entries) {
                const resolved = resolveOrderedVariableRecords(worldName, entries);
                for (const name of resolved.definitions.keys()) validVarNames.add(name);
                const runtimeScope = getVariableRuntimeScope(worldName);
                for (const name of _variableRuntimeExtraNames[runtimeScope] || []) validVarNames.add(name);
            }
        } catch (e) {
            console.warn(LOG, 'purgeOrphanedVariables: エントリ取得失敗', e);
            return 0;
        }
        
        // 2. メモリキャッシュから残骸を削除
        let removedFromCache = 0;
        for (const cachedName of Object.keys(_variableStateCache)) {
            if (!validVarNames.has(cachedName)) {
                delete _variableStateCache[cachedName];
                removedFromCache++;
            }
        }
        
        // 3. 永続化ストレージからも残骸を削除
        let removedFromStorage = 0;
        try {
            const s = _ensureExtSettings();
            if (s?.displaySettingsByChar?.[charName]) {
                const saved = s.displaySettingsByChar[charName];
                for (const savedName of Object.keys(saved)) {
                    if (!validVarNames.has(savedName)) {
                        delete saved[savedName];
                        removedFromStorage++;
                    }
                }
                if (removedFromStorage > 0) {
                    try {
                        const ctx = getSTContext();
                        if (typeof ctx?.saveSettingsDebounced === 'function') {
                            ctx.saveSettingsDebounced();
                        }
                    } catch (e) { /* ignore */ }
                }
            }
        } catch (e) {
            console.warn(LOG, 'purgeOrphanedVariables: ストレージクリーニング失敗', e);
        }
        
        const totalRemoved = removedFromCache + removedFromStorage;
        if (totalRemoved > 0) {
            invalidateVariableRuntime(worldName);
            console.log(
                LOG,
                `🧹 孤立した変数を削除: キャッシュ=${removedFromCache}件, ` +
                `ストレージ=${removedFromStorage}件 (char="${charName}", world="${worldName}", ` +
                `有効変数=${validVarNames.size}件)`
            );
            _lastRenderKey = '';
            scheduleRender();
        }
        
        return totalRemoved;
    }
    
    // ★ 追加: キャッシュから特定の変数を削除する関数
    function _removeFromCache(varName) {
        if (!varName) return;
        delete _variableStateCache[varName];
        const worldName = getWorldName();
        if (worldName) invalidateVariableRuntime(worldName);
        console.log(LOG, `🗑️ 変数をキャッシュから削除: "${varName}"`);
        _lastRenderKey = '';
        scheduleRender();
    }
    
    // ★ 追加: 全エントリの変数状態をキャッシュに反映する
    async function refreshAllVariableStates() {
        const worldName = getWorldName();
        if (!worldName) return;
        invalidateVariableRuntime(worldName);
        try {
            const entries = await window.LorebookExpansion.loadWorldInfoEntriesByName(worldName);
            if (!entries) return;
            const resolved = resolveOrderedVariableRecords(worldName, entries);
            const updatedCount = restoreVariableStatesFromRecords(resolved, worldName, true);
            if (typeof scheduleSaveDisplaySettings === 'function') scheduleSaveDisplaySettings();
            _lastRenderKey = '';
            scheduleRender();
            console.log(LOG, `🔄 全エントリの変数状態をキャッシュに反映しました (${updatedCount}件)`);
        } catch (e) {
            console.warn(LOG, 'refreshAllVariableStates エラー:', e);
        }
    }
    
     function renderPanel(panel, result) {
         if (!panel) return;
    
         // パネルを絶対配置コンテナとして再設定
         panel.style.position = 'fixed';
         panel.style.inset = '0';
         panel.style.width = '100vw';
         panel.style.height = '100vh';
         panel.style.pointerEvents = 'none';
         panel.style.overflow = 'hidden';
         panel.style.zIndex = '3000';
         panel.style.display = '';
    
         if (!result.ok) {
             panel.innerHTML = '';
             panel.style.display = 'none';
             _lastRenderKey = '';
             return;
         }
    
         const evaluateFormula = calculateFormula;
         const personaUserName = getPersonaUserName();
    
         const updateRuntimeValue = (worldName, varName, newValue) => {
             setVariableRuntimeValue(worldName, varName, newValue, 'number');
         };
         const resolvedReferences = resolveNumericVariableReferences(result.declarationVariables || result.variables);
         for (const [name, value] of resolvedReferences) {
             setVariableRuntimeValue(result.worldName, name, value, 'number');
         }
    
         // 1. 現在表示中のエントリの変数でキャッシュを更新（計算式も評価して値を確定）
         if (Array.isArray(result.variables)) {
             for (const v of result.variables) {
                 if (v && typeof v.name === 'string' && v.name) {
                     let value = substituteUserNameInVariableValue(
                        getVariableRuntimeState(result.worldName, v.name)?.value ?? v.value
                    );
                     
                     // ★ 追加: 変数の状態をコンソールに出力して原因を特定する
                     //console.log(LOG, `🔍 変数チェック: name="${v.name}", type="${v.type}", value="${value}"`);
                     
                     // ★ 数値変数で計算式形式の場合は評価して値を確定
                     if (v.type === 'number' && value && !v.name.endsWith(CHANGE_SUFFIX)) {
                         const cachedValue = getVariableRuntimeState(result.worldName, v.name)?.value ??
                             _variableStateCache[v.name]?.value;
                         const isFormula = isFormulaValue(value);
                         const resolvedReference = resolvedReferences.get(v.name);
                         const isReference = isVariableReferenceValue(value);
                         
                         // ★ 追加: 条件分岐の状況を出力
                         console.log(LOG, `  -> isFormula=${isFormula}, cachedValue="${cachedValue}"`);
                         
                         if (isReference && resolvedReference !== undefined) {
                             value = resolvedReference;
                             if (result.worldName && result.uid != null && result.entry) {
                                 updateRuntimeValue(result.worldName, v.name, value);
                             }
                         } else if (isFormula) {
                             // 計算式が入力されている場合
                             if (cachedValue !== undefined && cachedValue !== null && !isNaN(parseFloat(cachedValue))) {
                                 // ベース値がある場合：計算を実行
                                 const calculated = evaluateFormula(cachedValue, value);
                                 if (calculated !== null) {
                                     value = clampNowValue(v.name, calculated, getPairedMaxValue(v.name, result.declarationVariables || result.variables));
                                     // 実行時値に書き戻し
                                     if (result.worldName && result.uid != null && result.entry) {
                                         updateRuntimeValue(result.worldName, v.name, value);
                                     }
                                     console.log(LOG, `🧮 計算式適用成功: ${v.name} = ${cachedValue} ${v.value} → ${value}`);
                                 } else {
                                     console.warn(LOG, `計算式評価失敗: ${v.name} (base=${cachedValue}, formula=${value})`);
                                     value = cachedValue;
                                 }
                             } else {
                                 // ベース値がない場合：計算式をそのまま保持し、警告を出す
                                 console.warn(LOG, `⚠️ ベース値がないため計算式を保留: ${v.name}="${value}"。別エントリで初期値を設定してください。`);
                                 // value は計算式文字列のまま保持される
                             }
                         } else {
                             // 計算式ではない場合：数値としてパース
                             const numVal = parseFloat(value);
                             if (!isNaN(numVal)) {
                                 value = String(numVal);
                             } else {
                                 console.warn(LOG, `⚠️ 数値として解釈できない値: ${v.name}="${value}" → 0に設定`);
                                 value = '0';
                             }
                         }
                     } else {
                         // ★ 追加: 計算式評価がスキップされた理由を出力
                         //console.log(LOG, `  ⏭️ 計算式評価をスキップ: typeが'number'ではない、または値が空です`);
                     }
                     
                     _variableStateCache[v.name] = {
                         value: value,
                         type: v.type || 'string',
                         displayType: v.displayType || 'none',
                         displayLength: v.displayLength || '',
                         displayCoordX: v.displayCoordX || '',
                         displayCoordY: v.displayCoordY || '',
                         displayFont: v.displayFont || '14',
                         displayName: v.displayName === true,
                         nameCoordX: v.nameCoordX || '',
                         nameCoordY: v.nameCoordY || '',
                     };
                 }
             }
         }
    
         // 2. キャッシュからすべての変数を抽出（ペアリング用）
         const allVars = [];
         for (const [name, state] of Object.entries(_variableStateCache)) {
             if (/[<>]/.test(name)) continue;
             allVars.push({
                 name: name,
                 value: state.value,
                 type: state.type,
                 displayType: state.displayType,
                 displayLength: state.displayLength,
                 displayCoordX: state.displayCoordX,
                 displayCoordY: state.displayCoordY,
                 displayFont: state.displayFont,
                 displayName: state.displayName,
                 nameCoordX: state.nameCoordX,
                 nameCoordY: state.nameCoordY,
             });
         }
    
         // 3. ペアリング処理
         const maxVars = new Map();
         const nowVars = new Map();
         const singles = [];
    
         for (const v of allVars) {
             if (v.name.endsWith(CHANGE_SUFFIX)) {
                 continue;
             }
             if (v.type !== 'number') {
                 singles.push(v);
                 continue;
             }
             if (v.name.endsWith('_max')) {
                 const prefix = v.name.slice(0, -4);
                 if (prefix) maxVars.set(prefix, v);
                 else singles.push(v);
             } else if (v.name.endsWith('_now')) {
                 const prefix = v.name.slice(0, -4);
                 if (prefix) nowVars.set(prefix, v);
                 else singles.push(v);
             } else if (v.name.endsWith(CHANGE_SUFFIX)) {
                 continue;
             } else {
                 singles.push(v);
             }
         }
    
         const variablesToRender = [];
    
         for (const [prefix, maxVar] of maxVars) {
             if (nowVars.has(prefix)) {
                 const nowVar = nowVars.get(prefix);
                 // ペア成立: _max の表示設定を優先
                 variablesToRender.push({
                     name: maxVar.name,
                     value: maxVar.value,
                     type: maxVar.type,
                     displayType: maxVar.displayType,
                     displayLength: maxVar.displayLength,
                     displayCoordX: maxVar.displayCoordX,
                     displayCoordY: maxVar.displayCoordY,
                     displayFont: maxVar.displayFont,
                     displayName: maxVar.displayName,
                     nameCoordX: maxVar.nameCoordX,
                     nameCoordY: maxVar.nameCoordY,
                     _isPaired: true,
                     _pairPrefix: prefix,
                     _nowValue: nowVar.value,
                     _nowName: nowVar.name,
                 });
             } else {
                 variablesToRender.push(maxVar);
             }
         }
    
         // 残った _now 単独の変数と、数値以外の変数を追加
         for (const v of singles) {
             variablesToRender.push(v);
         }
         for (const v of nowVars.values()) {
             variablesToRender.push(v);
         }
    
         // 4. 描画対象をフィルタリング（displayType が 'none' でないもののみ）
         const finalVariablesToRender = variablesToRender.filter(v => 
             v.displayType && v.displayType !== 'none'
         );
    
         // シグネチャ計算（再描画抑制用）
         const signature = JSON.stringify({
             vars: finalVariablesToRender.map(v => ({
                 name: v.name,
                 value: v.value,
                 displayType: v.displayType,
                 _isPaired: v._isPaired || false,
                 _nowValue: v._nowValue || null,
             })),
             battleActive: _battleActive,
             cachedEnemyName: _cachedEnemyName,
             personaUserName,
         });
         if (signature === _lastRenderKey) {
             return;
         }
         _lastRenderKey = signature;
    
         panel.innerHTML = '';
         let renderedCount = 0;
    
         for (const v of finalVariablesToRender) {
             if (!v || !v.name) continue;
    
             const dt = v.displayType;
             const changeVariableNames = v._isPaired ? [v._nowName, v.name] : [v.name];
             if (dt === 'none') continue;
    
             const coordX = parseFloat(v.displayCoordX) || 0;
             const coordY = parseFloat(v.displayCoordY) || 0;
             const fontSize = parseInt(v.displayFont, 10);
             const validFont = (Number.isFinite(fontSize) && fontSize >= 1 && fontSize <= 100) ? fontSize : 14;
    
             // ============================================================
             // ★ displayType === 'display' : テキスト表示
             // ============================================================
             if (dt === 'display') {
                 let displayValue;
                 if (v._isPaired) {
                     // ペアの場合は現在値のみ表示
                     const nowVal = parseFloat(v._nowValue) || 0;
                     displayValue = String(Math.round(nowVal));
                 } else {
                     const numVal = parseFloat(v.value);
                     displayValue = (v.value !== undefined && v.value !== null && !isNaN(numVal)) 
                         ? String(Math.round(numVal)) 
                         : String(v.value); 
                         
                     if (v.name === '敵キャラの名前' && _cachedEnemyName) {
                         displayValue = _cachedEnemyName;
                     }
                 }
    
                 const el = document.createElement('div');
                 el.className = 'variable-manager-value-text variable-display-value';
                 el.textContent = displayValue;
                 el.style.cssText = `
                     position: absolute;
                     left: ${coordX}px;
                     top: ${coordY}px;
                     font-size: ${validFont}px;
                     margin: 0;
                     padding: 4px 8px;
                     white-space: nowrap;
                     pointer-events: auto;
                     color: #fff;
                     background: rgba(0, 0, 0, 0);
                     border-radius: 4px;
                 `;
                 applyVariableChangeClasses(el, result.worldName, changeVariableNames);
                 panel.appendChild(el);
                 renderedCount++;
    
                 if (v.displayName === true) {
                     const nameEl = document.createElement('div');
                     nameEl.className = 'variable-manager-value-text variable-name-label';
                     nameEl.textContent = replaceUserNamePlaceholder(v._isPaired ? v._pairPrefix : v.name, personaUserName);
                     const nx = parseFloat(v.nameCoordX) || 0;
                     const ny = parseFloat(v.nameCoordY) || 0;
                     
                     if (v._isPaired) {
                         nameEl.style.cssText = `
                             position: absolute;
                             left: ${nx}px;
                             top: ${ny}px;
                             font-size: ${validFont}px;
                             margin: 0;
                             padding: 0;
                             white-space: nowrap;
                             pointer-events: auto;
                             color: #ffffff;
                             font-weight: bold;
                             text-shadow: 
                                 -1px -1px 0 #000,
                                 1px -1px 0 #000,
                                 -1px 1px 0 #000,
                                 1px 1px 0 #000,
                                 0 0 4px rgba(0,0,0,0.8);
                         `;
                     } else {
                         nameEl.style.cssText = `
                             position: absolute;
                             left: ${nx}px;
                             top: ${ny}px;
                             font-size: ${validFont}px;
                             margin: 0;
                             padding: 0;
                             white-space: nowrap;
                             pointer-events: auto;
                             color: #ffffff;
                             font-weight: bold;
                         `;
                     }
                     applyVariableChangeClasses(nameEl, result.worldName, changeVariableNames);
                     panel.appendChild(nameEl);
                 }
             }
             // ============================================================
             // ★ displayType === 'bar' : バー表示
             // ============================================================
             else if (dt === 'bar') {
                 let barOuterWidthPx;
                 let barInnerWidthPx;
                 let displayText;
    
                 if (v._isPaired) {
                     const maxVal = parseFloat(v.value) || 0;
                     const nowVal = parseFloat(v._nowValue) || 0;
                     barOuterWidthPx = parseFloat(v.displayLength) || 200;
                     const ratio = maxVal > 0 ? Math.max(0, Math.min(1, nowVal / maxVal)) : 0;
                     barInnerWidthPx = barOuterWidthPx * ratio;
                     displayText = String(Math.round(nowVal));
                     console.log(`[VarManager] 📊 バー描画 (ペア): 変数名="${v._pairPrefix}", _max=${maxVal}, _now=${nowVal}, length=${barOuterWidthPx}px, ratio=${ratio.toFixed(4)}, 計算幅=${barInnerWidthPx}px`);
                 } else {
                     const curVal = parseFloat(v.value) || 0;
                     const maxValForRatio = parseFloat(v.displayLength) || 100;
                     barOuterWidthPx = 200;
                     const ratio = maxValForRatio > 0 ? Math.max(0, Math.min(1, curVal / maxValForRatio)) : 0;
                     barInnerWidthPx = barOuterWidthPx * ratio;
                     displayText = String(Math.round(curVal));
                     console.log(`[VarManager] 📊 バー描画 (単体): 変数名="${v.name}", value=${curVal}, length=${maxValForRatio}, ratio=${ratio.toFixed(4)}, 計算幅=${barInnerWidthPx}px`);
                 }
    
                 const wrap = document.createElement('div');
                 wrap.className = 'variable-hp-bar-wrap variable-display-bar';
                 wrap.style.cssText = `
                     position: absolute;
                     left: ${coordX}px;
                     top: ${coordY}px;
                     width: ${barOuterWidthPx}px;
                     height: 20px;
                     background: rgba(0,0,0,0.5);
                     border: 2px solid #fff;
                     border-radius: 4px;
                     pointer-events: auto;
                 `;
                 const bar = document.createElement('div');
                 bar.className = 'variable-hp-bar';
                 bar.style.width = `${barInnerWidthPx}px`;
                 bar.style.height = '100%';
                 bar.style.background = '#4caf50';
                 wrap.appendChild(bar);
                 applyVariableChangeClasses(wrap, result.worldName, changeVariableNames);
                 applyVariableChangeClasses(bar, result.worldName, changeVariableNames);
                 panel.appendChild(wrap);
    
                 const valText = document.createElement('div');
                 valText.className = 'variable-hp-text';
                 valText.textContent = displayText;
                 valText.style.cssText = `
                     position: absolute;
                     left: ${coordX}px;
                     top: ${coordY + 24}px;
                     font-size: ${validFont}px;
                     color: #fff;
                     pointer-events: auto;
                 `;
                 applyVariableChangeClasses(valText, result.worldName, changeVariableNames);
                 panel.appendChild(valText);
                 renderedCount++;
    
                 if (v.displayName === true) {
                     const nameEl = document.createElement('div');
                     nameEl.className = 'variable-manager-value-text variable-name-label';
                     nameEl.textContent = replaceUserNamePlaceholder(v._isPaired ? v._pairPrefix : v.name, personaUserName);
                     const nx = parseFloat(v.nameCoordX) || 0;
                     const ny = parseFloat(v.nameCoordY) || 0;
                     
                     if (v._isPaired) {
                         nameEl.style.cssText = `
                             position: absolute;
                             left: ${nx}px;
                             top: ${ny}px;
                             font-size: ${validFont}px;
                             margin: 0;
                             padding: 0;
                             white-space: nowrap;
                             pointer-events: auto;
                             color: #ffffff;
                             font-weight: bold;
                             text-shadow: 
                                 -1px -1px 0 #000,
                                 1px -1px 0 #000,
                                 -1px 1px 0 #000,
                                 1px 1px 0 #000,
                                 0 0 4px rgba(0,0,0,0.8);
                         `;
                     } else {
                         nameEl.style.cssText = `
                             position: absolute;
                             left: ${nx}px;
                             top: ${ny}px;
                             font-size: ${validFont}px;
                             margin: 0;
                             padding: 0;
                             white-space: nowrap;
                             pointer-events: auto;
                             color: #ffffff;
                             font-weight: bold;
                         `;
                     }
                     applyVariableChangeClasses(nameEl, result.worldName, changeVariableNames);
                     panel.appendChild(nameEl);
                 }
             }
         }
     }

    async function render() {
        ensureBattleCommands();
        updateBattleCommandsState();
        if (_renderInFlight) return;
        _renderInFlight = true;
        try {
            // ★ 修正: RPGモードに依存するUI制御（hideUserMessages, titleActive, hideChat）を削除
            
            const panel = ensurePanel();
            
            // ★ 修正: 常に変数パネルを表示状態にする
            panel.style.display = '';
            
            // 現在の変数を取得し、UIとパネルを更新する
            const result = await getCurrentVariables();
            updateBattleUI(result);
            renderPanel(panel, result);
        } catch (e) {
            console.warn(LOG, 'render error:', e);
        } finally {
            _renderInFlight = false;
            ensureChoiceMessageObserver();
            ensureVariableTextSubstitutionObserver();
            updateChoiceModeMessageVisibility();
        }
    }

    // ★ 正しいデバウンス（連続呼び出しを 1 回にまとめる）
    let _scheduleRenderTimer = null;
    function scheduleRender() {
        if (_scheduleRenderTimer) clearTimeout(_scheduleRenderTimer);
        _scheduleRenderTimer = setTimeout(() => {
            _scheduleRenderTimer = null;
            render();
        }, 150);
    }

    function setupEventListeners() {
        try {
            const ctx = getSTContext();
            if (ctx?.eventSource && ctx?.eventTypes) {
                const et = ctx.eventTypes;
                const es = ctx.eventSource;

                const resetOnChange = () => {
                    _lastChangeDisplayKey = null;
                    clearAllVariableRuntime();
                    const currentCharName = getCurrentCharName();
                    const charChanged = (_lastResetCharName !== currentCharName);
                    const prevCharName = _lastResetCharName;
                    _lastResetCharName = currentCharName;
                    if (_battleActive && !_battleEndingInProgress && !_actionInProgress) endBattle();
                    // ★ キャラが変わった場合は即座にフラグと UI をリセット
                    if (charChanged) {
                        if (prevCharName !== null || currentCharName !== null) {
                            console.log(
                                `${LOG} 🔄 キャラ変更を検知 → 共通ルールフラグと UI をリセット ` +
                                `(旧="${prevCharName || '(none)'}", 新="${currentCharName || '(none)'}")`
                            );
                        }
                        // 1) フラグを即座にデフォルトへ（UI 表示状態）
                        _commonRuleFlags = { ok: false, rpgMode: false, choicesMode: false, titleScreen: false, chatWindow: true, worldName: null };
                        _commonRuleFlagsLastRefresh = 0;
                        _commonRuleFlagsCharName = null;
                        _lastBattleStartVar = false;

                        // ★ キャラ変更時にキャッシュをクリア
                        _variableStateCache = {};
                        _variableSubstitutionCache = {};
                        
                        // ★ 新しいキャラクターの表示設定と値を復元し、孤立変数を掃除
                        loadDisplaySettingsFromStorage();
                        loadAllVariableDisplaySettings()
                            .then(() => purgeOrphanedVariables())
                            .then(() => scheduleRender())
                            .catch(e => console.warn(LOG, e));

                        // 2) body の UI 制御クラスをすべて解除
                        //    （これがないと旧キャラの hide 設定が残る）
                        document.body.classList.remove(
                            'varmgr-hide-user-messages',
                            'varmgr-title-screen',
                            'varmgr-hide-chat-window'
                        );
                        updateChoiceModeMessageVisibility();

                        // 3) タイトル画面・バトル UI も非表示
                        try { updateTitleScreenVisibility(false); } catch (e) { /* ignore */ }
                        const battleCommands = document.getElementById(BATTLE_COMMANDS_ID);
                        if (battleCommands) {
                            battleCommands.style.display = 'none';
                            battleCommands.classList.remove('variable-battle-commands-waiting');
                        }
                        removeBattleStartButton();

                        // 4) パネル内容もクリア（次回 render で再構築）
                        _lastRenderKey = '';
    
                        // ★ 5) body クラス変更後の再レイアウトを他拡張に促す
                        //    chat_window_onoff.js / gic.js などが resize をリッスンして
                        //    #toggle-chat-button / 🎨 / 💡 の位置を再計算する。
                        //    body クラス変更（varmgr-hide-chat-window 等）で
                        //    #sheld の表示状態が変わり、ボタン位置がズレるのを防ぐ。
                        requestAnimationFrame(() => {
                            try { window.dispatchEvent(new Event('resize')); } catch (e) { /* ignore */ }
                        });
                        setTimeout(() => {
                            try { window.dispatchEvent(new Event('resize')); } catch (e) { /* ignore */ }
                        }, 100);
                        setTimeout(() => {
                            try { window.dispatchEvent(new Event('resize')); } catch (e) { /* ignore */ }
                        }, 300);
                    }

                    // 新キャラのフラグを非同期で再計算
                    refreshCommonRuleFlags(true).catch(e => console.warn(LOG, e));
                    scheduleRender();
                };

                const events = [
                    'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED',
                    'MESSAGE_EDITED', 'MESSAGE_DELETED', 'MESSAGE_SWIPED',
                    'CHAT_LOADED', 'GENERATION_ENDED',
                ];
                for (const name of events) {
                    if (et[name] && typeof es.on === 'function') es.on(et[name], scheduleRender);
                }

                if (et['MESSAGE_SENT'] && typeof es.on === 'function') {
                    es.on(et['MESSAGE_SENT'], () => {
                        setTimeout(render, 100);
                    });
                }

                const resetEvents = ['CHAT_CHANGED', 'CHARACTER_SELECTED', 'CHARACTER_PAGE_LOADED'];
                for (const name of resetEvents) {
                    if (et[name] && typeof es.on === 'function') es.on(et[name], resetOnChange);
                }
            }
        } catch (e) { /* ignore */ }

        window.addEventListener('lbe-lex-data-updated', (e) => {
            const { data, worldName } = e.detail || {};
            if (worldName && data && Array.isArray(data.variables) && data.variables.length > 0) {
                invalidateVariableRuntime(worldName);
            }
            if (data && Array.isArray(data.variables)) {
                for (const v of data.variables) {
                    if (v && typeof v.name === 'string' && v.name) {
                        _variableStateCache[v.name] = {
                            value: v.value,
                            type: v.type || 'string',  // ★ 追加
                            displayType: v.displayType || 'none',
                            displayLength: v.displayLength || '',
                            displayCoordX: v.displayCoordX || '',
                            displayCoordY: v.displayCoordY || '',
                            displayFont: v.displayFont || '14',
                            displayName: v.displayName === true,
                            nameCoordX: v.nameCoordX || '',
                            nameCoordY: v.nameCoordY || '',
                        };
                    }
                }
            }
            
            // ★ 追加: キャッシュ更新後に永続化をスケジュール
            if (data && Array.isArray(data.variables) && data.variables.length > 0) {
                scheduleSaveDisplaySettings();
            }
            
            const shouldRefreshCommonRules = Array.isArray(data?.variables) &&
                data.variables.some(variable => variable?.name === VAR_NAME_CHOICES_MODE);
            if (shouldRefreshCommonRules) {
                refreshCommonRuleFlags(true)
                    .catch(e => console.warn(LOG, '共通ルール更新エラー:', e))
                    .finally(() => scheduleRender());
            } else {
                scheduleRender();
            }
        });
    }
    
    async function init() {
        if (_initialized) return;
        _initialized = true;
        const ready = await waitForLBE();
        if (!ready) { _initialized = false; setTimeout(init, 1000); return; }
        ensurePanel();
        ensureBattleCommands();
        setupEventListeners();
        await refreshCommonRuleFlags(true).catch(e => console.warn(LOG, '共通ルール更新エラー:', e));
        ensureChoiceMessageObserver();
        ensureVariableTextSubstitutionObserver();
        updateChoiceModeMessageVisibility();
        
        // ★ 追加: 起動時に表示設定を復元し、孤立した変数を掃除
        loadDisplaySettingsFromStorage();
        await loadAllVariableDisplaySettings();
        await purgeOrphanedVariables();
        
        await render();
        setInterval(render, POLL_INTERVAL_MS);
        console.log(LOG, '初期化完了');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // ★ 追加: 指定した変数名が _now 側としてペアリングされているか判定する
    function isVariablePairedNow(varName) {
        if (!varName || typeof varName !== 'string' || !varName.endsWith('_now')) return false;
        const prefix = varName.slice(0, -4);
        if (!prefix) return false;
        const maxVar = _variableStateCache[`${prefix}_max`];
        const nowVar = _variableStateCache[varName];
        // 両方が存在し、かつ数値型の場合のみ true
        // ★ 修正: type が未定義の場合は number として扱う（古いキャッシュとの互換性）
        const maxType = maxVar?.type || 'number';
        const nowType = nowVar?.type || 'number';
        return !!(maxVar && nowVar && maxType === 'number' && nowType === 'number');
    }
    
    function resolveVariableValuesInOrder(resolved, worldName) {
        const available = new Map();
        const values = {};
        for (const variable of resolved.declared) {
            if (!variable?.name) continue;
            const name = variable.name;
            if (!name.endsWith(CHANGE_SUFFIX)) {
                const runtime = getVariableRuntimeState(worldName, name);
                const value = runtime?.value ?? variable.value;
                available.set(name, { ...variable, value, type: runtime?.type || variable.type });
                values[name] = value;
                continue;
            }
            const targetName = name.slice(0, -CHANGE_SUFFIX.length);
            const target = available.get(targetName);
            const runtimeTarget = getVariableRuntimeState(worldName, targetName);
            let value = resolved.values[name] ?? variable.value;
            if (target && isFormulaValue(variable.value)) {
                const calculated = calculateFormula(
                    runtimeTarget?.value ?? target.value,
                    variable.value,
                    available,
                    new Set(),
                    true,
                );
                if (calculated !== null) value = calculated;
            }
            available.set(name, { ...variable, value });
            values[name] = value;
        }
        return values;
    }

    async function getVariablesForConditions(worldName, entry, options = {}) {
        let current = null;
        if (options?.includeCurrent !== false) {
            try {
                current = await getCurrentVariables();
            } catch (error) {}
        }

        let entries = null;
        try {
            entries = await window.LorebookExpansion?.loadWorldInfoEntriesByName?.(worldName);
        } catch (error) {}
        const rawRecords = entries ? collectVariableRecords(worldName, entries) : [];
        if (current?.ok && current.worldName === worldName && current.entry && entries) {
            const currentUid = getEntryUid(current.entry, entries);
            const exists = rawRecords.some(record => String(record.uid) === String(currentUid));
            if (!exists && currentUid !== null && currentUid !== undefined) {
                rawRecords.push({
                    entry: current.entry,
                    uid: currentUid,
                    data: { variables: Array.isArray(current.variables) ? current.variables : [] },
                });
            }
        }
        const rawNames = new Set();
        for (const record of rawRecords) {
            for (const variable of record.data.variables) {
                if (variable?.name) rawNames.add(variable.name);
            }
        }
        const resolved = resolveVariableDeclarationRecords(rawRecords, worldName);
        const invalidNames = new Set();
        for (const error of resolved.errors) {
            if (error?.rawName) invalidNames.add(error.rawName);
            if (error?.name) invalidNames.add(error.name);
        }
        const potentialNames = getPotentialVariableNames(
            rawRecords.flatMap(record => record.data.variables),
            worldName,
        );
        for (const name of potentialNames) invalidNames.add(name);

        const appendCachedVariable = (name, state) => {
            if (!name || resolved.definitions.has(name) || rawNames.has(name) || invalidNames.has(name)) return;
            if (state?.value === null || state?.value === undefined) return;
            const variable = {
                ...state,
                name,
                value: String(state.value),
                type: state.type || 'string',
            };
            resolved.definitions.set(name, variable);
            resolved.values[name] = variable.value;
            resolved.declared.push(variable);
        };
        for (const [name, state] of Object.entries(_variableStateCache)) appendCachedVariable(name, state);

        const runtimeScope = getVariableRuntimeScope(worldName);
        for (const name of _variableRuntimeExtraNames[runtimeScope] || []) {
            const state = _variableRuntimeValues[runtimeScope]?.[name];
            if (state) appendCachedVariable(name, state);
        }

        for (const [name, variable] of resolved.definitions) {
            const runtime = getVariableRuntimeState(worldName, name);
            if (!runtime) continue;
            variable.value = runtime.value;
            variable.type = runtime.type || variable.type;
            resolved.values[name] = runtime.value;
        }

        const values = resolveVariableValuesInOrder(resolved, worldName);
        for (const [name, value] of Object.entries(values)) {
            values[name] = substituteUserNameInVariableValue(value);
            const variable = resolved.definitions.get(name);
            if (variable && !name.endsWith(CHANGE_SUFFIX)) variable.value = values[name];
        }
        cacheVariableSubstitutionValues(worldName, values);
        return {
            ok: true,
            worldName,
            entry,
            values,
            variables: Array.from(resolved.definitions.values()),
            errors: resolved.errors,
        };
    }

    window.VariableManager = {
        refresh: render,
        getCurrentVariables,
        getVariableRuntimeValue: (name, worldName = getWorldName()) =>
            substituteUserNameInVariableValue(getVariableRuntimeState(worldName, name)?.value ?? null),
        applyChangeVariablesForEntry: activateChangeVariablesForEntry,
        getVariablesForConditions,
        replaceVariablePlaceholders,
        replaceUserNameTokens,
        evaluateVariableExpressions,
        resolveDeclarationNameExpression,
        resolveVariableReferenceName,
        parseVariableDeclarations,
        resolveVariableDeclarationsInOrder,
        resolveVariableDeclarationRecords,
        getVariableDefinitionMap,
        getOrderedEntryList,
        resolveVariablePlaceholders,
        replaceVariablePlaceholdersInElement,
        refreshVariableTextSubstitution,
        isVariableTextSubstitutionMutation,
        getCommonRuleVariables,
        refreshCommonRuleFlags,
        getCommonRuleFlags: () => ({ ..._commonRuleFlags }),
        isTitleScreenActive,
        shouldHideChatWindow,
        getTitleScreenButtons,
        setTitleScreenVar,
        setCommonRuleVariable,
        tryMatchCommonRule,
        getWorldNameCandidates,
        getWorldName,
        isStartButtonEnabledForChar,
        shouldShowBattleStartButton,
        // ★ バトル開始変数のキャッシュを返す（keyconfig.js が参照）
        getBattleStartVar: () => _lastBattleStartVar,
        isBattleActive: () => _battleActive,
        isEnemyAttackInProgress: () => _enemyAttackInProgress,
        isBattleEndingInProgress: () => _battleEndingInProgress,
        isActionInProgress: () => _actionInProgress,
        startBattle,
        endBattle,
        getBattleState,
        setBattleState: (patch) => {
            const s = _ensureExtSettings();
            if (!s) return;
            if (!s.battleState) s.battleState = { ...BATTLE_DEFAULTS };
            Object.assign(s.battleState, patch || {});
            saveBattleState();
            updateBattleCommandsState();
            forceRender();
        },
        handleAttack,
        handleDefense,
        handleEscape,
        enemyAutoAttack,
        setBattleModeVar,
        restoreEnemyHPFull,
        loadEntry999,
        getPlayerName,
        getCachedEnemyName,
        showAttackSequenceAsync,
        showBattleEndFloatAsync,
        updateBattleCommandsState,
        purgeOrphanedVariables,
        refreshAllVariableStates,  // ★ この行を追加
        _removeFromCache,          // ★ この行を追加
        isVariablePairedNow,
        _debug: () => ({
            worldName: getWorldName(),
            worldNameCandidates: getWorldNameCandidates(),
            choiceNum: getLastChoiceNumber(),
            currentChar: getCurrentCharName(),
            commonRuleFlags: { ..._commonRuleFlags },
            lastBattleStartVar: _lastBattleStartVar,
            shouldShowBattleStartButton: shouldShowBattleStartButton(),
            isTitleScreenActive: isTitleScreenActive(),
            shouldHideChatWindow: shouldHideChatWindow(),
            battleActive: _battleActive,
            battleEndingInProgress: _battleEndingInProgress,
            actionInProgress: _actionInProgress,
            cachedEnemyName: _cachedEnemyName,
            battleState: getBattleState(),
            startBattleInProgress: _startBattleInProgress,
            enemyAttackInProgress: _enemyAttackInProgress,
        }),
        debugBattleButton: async () => {
            const charName = getCurrentCharName();
            const visible = isVisibleForChar(charName);
            const choicesEnabled = isStartButtonEnabledForChar(charName);
            const shouldShow = shouldShowBattleStartButton();
            const result = await getCurrentVariables();
            const varMap = {};
            if (result.ok) {
                for (const v of result.variables) {
                    if (v && v.name) varMap[v.name] = v;
                }
            }
            const lastAiIdx = getLastAiMessageIndex();
            const hasBtn = !!document.querySelector('.' + BATTLE_START_BTN_CLASS);
            const userStatus = window.UserStatus?.getStatus?.();
            const info = {
                charName,
                worldNameCandidates: getWorldNameCandidates(),
                resolvedWorldName: _commonRuleFlags.worldName,
                RPGモード: _commonRuleFlags.rpgMode,
                選択肢モード: _commonRuleFlags.choicesMode,
                タイトル画面: _commonRuleFlags.titleScreen,
                チャットウィンドウ: _commonRuleFlags.chatWindow,
                バトル開始変数: _lastBattleStartVar,
                パネル表示: visible,
                ゲーム開始ボタン有効: choicesEnabled,
                タイトル画面表示: isTitleScreenActive(),
                チャットウィンドウ非表示: shouldHideChatWindow(),
                バトル開始ボタン表示条件: shouldShow,
                result_ok: result.ok,
                reason: result.reason,
                選択肢番号: result.choiceNum,
                バトルモード: varMap['バトルモード']?.value,
                敵現在HP: varMap['敵キャラの現在HP']?.value,
                敵最大HP: varMap['敵キャラの最大HP']?.value,
                プレイヤーHP: userStatus ? `${userStatus.curHP}/${userStatus.maxHP}` : null,
                _battleActive,
                _battleEndingInProgress,
                _actionInProgress,
                _startBattleInProgress,
                _enemyAttackInProgress,
                battleState: getBattleState(),
                最後のAIメッセージ_idx: lastAiIdx,
                ボタン存在: hasBtn,
            };
            console.log(LOG, 'debugBattleButton:', info);
            return info;
        },
        // ★ worldbook 解決の診断用 API
        debugWorldbookResolution: async () => {
            const charName = getCurrentCharName();
            const candidates = getWorldNameCandidates();
            const results = [];

            for (const w of candidates) {
                let entryCount = 0;
                let hasCommonRule = false;
                let sampleComments = [];
                let error = null;
                try {
                    const entries = await window.LorebookExpansion?.loadWorldInfoEntriesByName?.(w);
                    if (entries) {
                        const list = getOrderedEntryList(entries);
                        entryCount = list.length;
                        sampleComments = list.slice(0, 8).map(e => e?.comment || '(none)');
                        hasCommonRule = list.some(e => {
                            if (!e) return false;
                            const c = typeof e.comment === 'string' ? e.comment.trim() : '';
                            const keys = getEntryKeys(e).map(k => String(k).trim());
                            return tryMatchCommonRule(c) || keys.some(k => tryMatchCommonRule(k));
                        });
                    }
                } catch (e) {
                    error = String(e);
                }
                results.push({ worldName: w, entryCount, hasCommonRule, sampleComments, error });
            }

            return {
                charName,
                candidates,
                results,
                currentFlags: { ..._commonRuleFlags },
                lastRefreshAt: _commonRuleFlagsLastRefresh,
                inFlight: !!_commonRuleRefreshInFlight,
            };
        },
        clearWorldInfoEntriesCache: (worldName) => {
            window.LorebookExpansion?.clearWorldInfoEntriesCache?.(worldName);
            _commonRuleFlagsLastRefresh = 0;
        },
    };
})();
