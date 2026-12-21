// character_store.js
//
// character.data.extensions.{namespace} への読み書きを一元化するヘルパー。
//
// ★ 重要な設計:
//   - saveCharacterExtension 呼出時に avatar/name をキャプチャ
//     → debounce fire 時にキャラが切り替わっていても正しいキャラへ保存
//   - _backup は avatar キーで管理（キャラ間の混入を構造的に排除）
//   - export 系は document/window の capture で全イベント種を傍受

import { getContext } from '../../../../extensions.js';
import { getRequestHeaders } from '../../../../../script.js';

const LOG = '[CharStore]';
const SAVE_DEBOUNCE_MS = 100;
const SAVE_RETRY_DELAYS_MS = [0, 1000, 2000, 5000];
const UNSET_VALUE = '__@@UNSET@@__';
const SKIP_BACKUP_INJECT = '__charStoreSkipBackupInject';

const _saveTimers = new Map();
const _pendingPayloads = new Map();
const _saveInFlight = new Map();
let _replaceUnsupportedWarned = false;
// avatarKey -> { namespace -> payload }
const _backup = {};

function _getCtx() {
    try { return getContext(); } catch (e) { return null; }
}

function _getCurrentChar() {
    const ctx = _getCtx();
    if (!ctx) return null;
    return ctx.characters?.[ctx.characterId] || null;
}

function _charKey(char) {
    if (!char) return '';
    return char.avatar || char.name || '';
}

function _isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function _cloneValue(value) {
    if (value === undefined) return undefined;
    return JSON.parse(JSON.stringify(value));
}

function _cardExtension(card, namespace) {
    if (!card || typeof card !== 'object') return null;
    const value = card.data?.extensions?.[namespace] ?? card.extensions?.[namespace];
    return value === undefined ? null : value;
}

function _mergeRecords(target, source) {
    for (const [key, value] of Object.entries(source)) {
        if (_isRecord(value) && _isRecord(target[key])) {
            _mergeRecords(target[key], value);
        } else {
            target[key] = _cloneValue(value);
        }
    }
    return target;
}

function _capturePreviousPayload(char, namespace) {
    const result = {};
    const append = (value) => {
        if (_isRecord(value)) _mergeRecords(result, value);
    };
    append(char?.data?.extensions?.[namespace]);
    append(_backup[_charKey(char)]?.[namespace]);
    if (char?.json_data) {
        try {
            append(_cardExtension(JSON.parse(char.json_data), namespace));
        } catch (e) {}
    }
    return result;
}

function _buildReplacementPayload(previous, payload, unsetValue) {
    if (!_isRecord(payload)) return payload;
    const result = _cloneValue(payload);
    if (!_isRecord(previous)) return result;
    for (const [key, previousValue] of Object.entries(previous)) {
        const hasNext = Object.prototype.hasOwnProperty.call(payload, key)
            && payload[key] !== undefined
            && payload[key] !== null;
        if (!hasNext) {
            result[key] = unsetValue;
            continue;
        }
        if (_isRecord(previousValue) && _isRecord(payload[key])) {
            result[key] = _buildReplacementPayload(previousValue, payload[key], unsetValue);
        }
    }
    return result;
}

function _updateJsonData(char, namespace, payload) {
    if (!char?.json_data) return;
    try {
        const card = JSON.parse(char.json_data);
        const targets = [];
        if (_isRecord(card.data)) targets.push(card.data);
        if (_isRecord(card.extensions)) targets.push(card);
        if (targets.length === 0) {
            if (!_isRecord(card.data)) card.data = {};
            targets.push(card.data);
        }
        for (const target of targets) {
            if (_isRecord(char.data?.extensions)) {
                target.extensions = _cloneValue(char.data.extensions);
            } else if (!_isRecord(target.extensions)) {
                target.extensions = {};
            }
            target.extensions[namespace] = _cloneValue(payload);
        }
        char.json_data = JSON.stringify(card);
        const ctx = _getCtx();
        if (typeof document !== 'undefined' && ctx?.characters?.[ctx.characterId] === char) {
            const input = document.getElementById('character_json_data');
            if (input) input.value = char.json_data;
        }
    } catch (e) {}
}

function _getUnsetValue() {
    const ctx = _getCtx();
    return ctx?.constants?.unset || (typeof ctx?.writeExtensionField === 'function' ? UNSET_VALUE : null);
}

// ---- backup ----
function _updateBackup(char, namespace, payload) {
    const key = _charKey(char);
    if (!key) return;
    if (!_backup[key]) _backup[key] = {};
    try {
        // ★ image_display_extension / lorebook_expansion / meta 系は null を除去
        //    merge-attributes の深いマージで null 値が残り続けるのを防ぐため、
        //    バックアップには null を保存しない。
        let cleaned = payload;
        if ((namespace === 'image_display_extension' ||
             namespace === 'image_display_extension_meta' ||
             namespace === 'lorebook_expansion') &&
            payload && typeof payload === 'object' && !Array.isArray(payload)) {
            cleaned = {};
            for (const [k, v] of Object.entries(payload)) {
                if (v !== null && v !== undefined) {
                    cleaned[k] = v;
                }
            }
        }
        _backup[key][namespace] = JSON.parse(JSON.stringify(cleaned));
    } catch (e) { _backup[key][namespace] = payload; }
}

// ============================================================
// ★ _backup から無効なキーワードを削除
//   - forceCleanAllDataSourcesOnLoad から呼び出される
//   - _backup に残っている古い残骸データを除去し、
//     エクスポート時の復活を防止する
// ============================================================
function _cleanupBackupForChar(char, validKeywords) {
    const key = _charKey(char);
    if (!key || !_backup[key]) return 0;
    
    let removed = 0;
    
    // image_display_extension のクリーニング
    if (_backup[key].image_display_extension && typeof _backup[key].image_display_extension === 'object') {
        const ext = _backup[key].image_display_extension;
        for (const k of Object.keys(ext)) {
            if (k === 'default' || k === 'thumbnail') continue;
            if (!validKeywords.has(k)) {
                delete ext[k];
                removed++;
            }
        }
    }
    
    // image_display_bag_state のクリーニング
    if (_backup[key].image_display_bag_state && typeof _backup[key].image_display_bag_state === 'object') {
        const bag = _backup[key].image_display_bag_state;
        for (const k of Object.keys(bag)) {
            if (k === '__default__') continue;
            const match = k.match(/^(?:kw|ek)::(.+)$/);
            if (match) {
                const kw = match[1];
                if (!validKeywords.has(kw)) {
                    delete bag[k];
                    removed++;
                }
            }
        }
    }
    
    // lorebook_expansion のクリーニング
    if (_backup[key].lorebook_expansion && typeof _backup[key].lorebook_expansion === 'object') {
        const lex = _backup[key].lorebook_expansion;
        for (const k of Object.keys(lex)) {
            const sepIdx = k.indexOf('\x1f');
            if (sepIdx > 0) {
                const charKey = k.slice(sepIdx + 1);
                if (!validKeywords.has(charKey)) {
                    delete lex[k];
                    removed++;
                }
            }
        }
    }
    
    // ★ 追加: random_prompt_wildcard のクリーニング（?? キーを除外）
    if (_backup[key].random_prompt_wildcard && typeof _backup[key].random_prompt_wildcard === 'object') {
        const rpw = _backup[key].random_prompt_wildcard;
        if (rpw.wildcards && typeof rpw.wildcards === 'object') {
            for (const k of Object.keys(rpw.wildcards)) {
                if (k.endsWith('??')) {
                    delete rpw.wildcards[k];
                    removed++;
                }
            }
        }
        // rawText から ?? 行を削除
        if (typeof rpw.rawText === 'string') {
            rpw.rawText = rpw.rawText.split(/\r?\n/)
                .filter(line => {
                    const trimmed = line.trim();
                    if (!trimmed || trimmed.startsWith('#')) return true;
                    const m = trimmed.match(/^([^=]+?)\s*=/);
                    if (m && m[1].trim().endsWith('??')) return false;
                    return true;
                })
                .join('\n');
        }
    }
    
    // ★ 追加: random_prompt_wildcard_manual のクリーニング（空の場合削除）
    if (_backup[key].random_prompt_wildcard_manual && typeof _backup[key].random_prompt_wildcard_manual === 'object') {
        const manual = _backup[key].random_prompt_wildcard_manual;
        if (!manual.wildcards || Object.keys(manual.wildcards).length === 0) {
            delete _backup[key].random_prompt_wildcard_manual;
            removed++;
        }
    }
    
    if (removed > 0) {
        console.log(`${LOG} 🧹 _backup から ${removed} 件の残骸を削除 (char=${key})`);
    }
    
    return removed;
}

// ============================================================
// ★ char.data.extensions から null / undefined を除去
//    merge-attributes は null を「削除」ではなく「nullで上書き」
//    として扱うため、STJ Editor の削除マーカー (null) が
//    char.data に残り続ける。エクスポート直前に除去する。
// ============================================================
function _stripNullsFromExtensions(char) {
    if (!char?.data?.extensions) return 0;
    const ext = char.data.extensions;
    let removed = 0;

    const cleanObject = (obj) => {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
        const cleaned = {};
        for (const [k, v] of Object.entries(obj)) {
            if (v === null || v === undefined) {
                removed++;
            } else {
                cleaned[k] = v;
            }
        }
        return cleaned;
    };

    if (ext.image_display_extension) {
        ext.image_display_extension = cleanObject(ext.image_display_extension);
    }
    if (ext.image_display_extension_meta) {
        ext.image_display_extension_meta = cleanObject(ext.image_display_extension_meta);
    }
    if (ext.lorebook_expansion) {
        ext.lorebook_expansion = cleanObject(ext.lorebook_expansion);
    }

    return removed;
}

// ============================================================
// ★ lorebook_expansion: per-world store の内容を char.data にマージ
//   - エクスポート直前に呼ぶ。RPGモード/選択肢モード等の
//     共通ルール変数が確実に JSON に含まれるようになる。
//   - per-world store が権威ソースなので、char.data の内容を
//     上書きする。
// ============================================================
async function _syncLorebookExpansionFromWorldStore(char) {
    if (!char) return;
    
    // ★ エクスポート前に重複キーをクリーンアップ
    try {
        window.LorebookExpansion?.cleanupLexDuplicateKeys?.();
    } catch (e) { /* ignore */ }

    // ★ エクスポート前に孤立したデータをクリーンアップ (非同期)
    try {
        const assocWorld =
            (typeof char.data?.extensions?.world === 'string' && char.data.extensions.world) ||
            (typeof char.data?.world === 'string' && char.data.world) ||
            '';
        const ownWorld = assocWorld || (typeof char.name === 'string' ? char.name : '');
        if (ownWorld && window.LorebookExpansion?.cleanupOrphanedLexData) {
            await window.LorebookExpansion.cleanupOrphanedLexData(ownWorld);
        }
    } catch (e) {
        console.warn('[CharStore] cleanupOrphanedLexData failed:', e);
    }

    try {
        const ctx = _getCtx();
        const store = ctx?.extensionSettings?.lorebook_expansion?.data;
        if (!store || typeof store !== 'object') return;
        const charName = char.name || '';
        const assocWorld =
            (typeof char.data?.extensions?.world === 'string' && char.data.extensions.world) ||
            (typeof char.data?.world === 'string' && char.data.world) ||
            '';
        const ownWorld = assocWorld || charName;
        if (!ownWorld) return;
        const worldData = store[ownWorld];
        if (!worldData || typeof worldData !== 'object') return;
        if (!char.data) char.data = {};
        if (!char.data.extensions) char.data.extensions = {};
        if (!char.data.extensions.lorebook_expansion ||
            typeof char.data.extensions.lorebook_expansion !== 'object') {
            char.data.extensions.lorebook_expansion = {};
        }
        const target = char.data.extensions.lorebook_expansion;
        let merged = 0;
        for (const [charKey, value] of Object.entries(worldData)) {
            if (!value || typeof value !== 'object') continue;
            const storageKey = `${ownWorld}\x1f${charKey}`;
            target[storageKey] = JSON.parse(JSON.stringify(value));
            merged++;
        }
        if (merged > 0) {
            _updateBackup(char, 'lorebook_expansion', target);
            console.debug(`[CharStore] lorebook_expansion: ${merged}件を per-world store からマージ`);
        }
    } catch (e) {
        console.warn('[CharStore] lorebook_expansion sync failed:', e);
    }
}

function _getBackupsForChar(char) {
    const key = _charKey(char);
    return _backup[key] || {};
}

function _getAllBackupsForCurrentChar() {
    return _getBackupsForChar(_getCurrentChar());
}

// ---- memory ----
function _updateMemory(char, namespace, payload, syncJsonData = false) {
    if (!char) return;
    if (!char.data) char.data = {};
    if (!char.data.extensions) char.data.extensions = {};
    char.data.extensions[namespace] = payload;
    if (syncJsonData) _updateJsonData(char, namespace, payload);
    const ctx = _getCtx();
    if (ctx?.character && ctx.character !== char) {
        if (!ctx.character.data) ctx.character.data = {};
        if (!ctx.character.data.extensions) ctx.character.data.extensions = {};
        ctx.character.data.extensions[namespace] = payload;
        if (syncJsonData) _updateJsonData(ctx.character, namespace, payload);
    }
}

// ---- server ----
async function _fetchServerCard(avatar) {
    try {
        const response = await fetch('/api/characters/get', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar_url: avatar }),
        });
        if (!response.ok) return null;
        return await response.json();
    } catch (e) {
        return null;
    }
}

function _buildEditCharacterBody(card, currentChar, serverCard, namespace, payload, avatarUrl, capturedName) {
    const cleanCard = _cloneValue(serverCard || card);
    if (currentChar && serverCard) {
        for (const [key, value] of Object.entries(currentChar)) {
            if (key !== 'data' && key !== 'json_data') cleanCard[key] = _cloneValue(value);
        }
        const serverData = _isRecord(cleanCard.data) ? cleanCard.data : {};
        const currentData = _isRecord(currentChar.data) ? currentChar.data : {};
        const mergedData = { ...serverData, ..._cloneValue(currentData) };
        mergedData.extensions = _mergeRecords(
            _isRecord(serverData.extensions) ? _cloneValue(serverData.extensions) : {},
            _isRecord(currentData.extensions) ? currentData.extensions : {}
        );
        cleanCard.data = mergedData;
    }
    if (!_isRecord(cleanCard.data)) cleanCard.data = {};
    if (!_isRecord(cleanCard.data.extensions)) cleanCard.data.extensions = {};
    cleanCard.data.extensions[namespace] = _cloneValue(payload);
    if (_isRecord(cleanCard.extensions)) cleanCard.extensions[namespace] = _cloneValue(payload);
    delete cleanCard.json_data;
    const extensions = cleanCard.data.extensions;
    const currentExtensions = currentChar?.data?.extensions || {};
    return {
        ch_name: capturedName,
        avatar_url: avatarUrl,
        chat: currentChar?.chat ?? cleanCard.chat ?? '',
        create_date: currentChar?.create_date ?? cleanCard.create_date,
        description: cleanCard.description ?? currentChar?.description ?? cleanCard.data.description ?? '',
        personality: cleanCard.personality ?? currentChar?.personality ?? cleanCard.data.personality ?? '',
        scenario: cleanCard.scenario ?? currentChar?.scenario ?? cleanCard.data.scenario ?? '',
        first_mes: cleanCard.first_mes ?? currentChar?.first_mes ?? cleanCard.data.first_mes ?? '',
        mes_example: cleanCard.mes_example ?? currentChar?.mes_example ?? cleanCard.data.mes_example ?? '',
        creator_notes: cleanCard.creator_notes ?? cleanCard.data.creator_notes ?? currentChar?.creatorcomment ?? currentChar?.data?.creator_notes ?? '',
        character_version: cleanCard.character_version ?? cleanCard.data.character_version ?? currentChar?.character_version ?? '',
        system_prompt: cleanCard.system_prompt ?? cleanCard.data.system_prompt ?? currentChar?.system_prompt ?? currentChar?.data?.system_prompt ?? '',
        post_history_instructions: cleanCard.post_history_instructions ?? cleanCard.data.post_history_instructions ?? currentChar?.post_history_instructions ?? currentChar?.data?.post_history_instructions ?? '',
        tags: cleanCard.tags ?? cleanCard.data.tags ?? currentChar?.tags ?? currentChar?.data?.tags ?? [],
        creator: cleanCard.creator ?? cleanCard.data.creator ?? currentChar?.creator ?? currentChar?.data?.creator ?? '',
        alternate_greetings: cleanCard.alternate_greetings ?? cleanCard.data.alternate_greetings ?? currentChar?.alternate_greetings ?? currentChar?.data?.alternate_greetings ?? [],
        talkativeness: cleanCard.talkativeness ?? extensions.talkativeness ?? currentChar?.talkativeness ?? 0.5,
        fav: String(cleanCard.fav ?? extensions.fav ?? currentChar?.fav ?? false),
        world: extensions.world ?? currentExtensions.world ?? cleanCard.data.world ?? '',
        depth_prompt_prompt: extensions.depth_prompt?.prompt ?? currentChar?.depth_prompt_prompt ?? '',
        depth_prompt_depth: extensions.depth_prompt?.depth ?? currentChar?.depth_prompt_depth ?? 4,
        depth_prompt_role: extensions.depth_prompt?.role ?? currentChar?.depth_prompt_role ?? 'system',
        group_only_greetings: cleanCard.data.group_only_greetings ?? currentChar?.group_only_greetings ?? [],
        json_data: JSON.stringify(cleanCard),
    };
}

async function _pushReplacementViaEdit(card, currentChar, serverCard, namespace, payload, avatarUrl, capturedName) {
    try {
        const body = _buildEditCharacterBody(card, currentChar, serverCard, namespace, payload, avatarUrl, capturedName);
        const init = {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(body),
        };
        init[SKIP_BACKUP_INJECT] = true;
        const response = await fetch('/api/characters/edit', init);
        if (!response.ok) {
            const text = await response.text().catch(() => '');
            console.warn(`${LOG} character edit 失敗 (${response.status}): ${text.slice(0, 300)}`);
            return false;
        }
        return true;
    } catch (e) {
        console.warn(`${LOG} character edit 例外:`, e);
        return false;
    }
}

async function _pushToServer(namespace, payload, capturedAvatar, capturedName, options = {}) {
    let avatarUrl = capturedAvatar || '';
    if (!avatarUrl || avatarUrl === 'none') avatarUrl = `${capturedName}.png`;
    if (!avatarUrl.match(/\.(png|webp|jpg)$/i) && !avatarUrl.includes('/')) {
        avatarUrl = `${avatarUrl}.png`;
    }
    const body = {
        avatar: avatarUrl,
        avatar_url: avatarUrl,
        ch_name: capturedName,
        data: { extensions: { [namespace]: payload } },
    };
    try {
        const replace = options.replace === true;
        if (replace) {
            const serverCard = await _fetchServerCard(avatarUrl);
            const previous = _cardExtension(serverCard, namespace) || options.previousPayload || {};
            const unsetValue = _getUnsetValue();
            if (unsetValue) {
                const replacement = _buildReplacementPayload(previous, payload, unsetValue);
                if (_isRecord(replacement)) {
                    for (const key of Array.from(options.unsetKeys || [])) {
                        if (!Object.prototype.hasOwnProperty.call(payload, key) || payload[key] == null) {
                            replacement[key] = unsetValue;
                        }
                    }
                }
                body.data.extensions[namespace] = replacement;
            } else {
                const card = options.character || serverCard;
                if (card) {
                    return await _pushReplacementViaEdit(card, options.character, serverCard, namespace, payload, avatarUrl, capturedName);
                }
                if (!_replaceUnsupportedWarned) {
                    _replaceUnsupportedWarned = true;
                    console.warn(`${LOG} replace: true の保存先を取得できませんでした`);
                }
            }
        }
        const init = {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(body),
        };
        if (replace) init[SKIP_BACKUP_INJECT] = true;
        const resp = await fetch('/api/characters/merge-attributes', init);
        if (!resp.ok) {
            const text = await resp.text().catch(() => '');
            console.warn(`${LOG} merge-attributes 失敗 (${resp.status}): ${text.slice(0, 300)}`);
            return false;
        }
        //console.log(`${LOG} ✅ ${namespace} を ${capturedName} に保存`);
        return true;
    } catch (e) {
        console.warn(`${LOG} merge-attributes 例外:`, e);
        return false;
    }
}

async function _retrySave(namespace, payload, avatar, name, attempt = 0, options = {}) {
    const ok = await _pushToServer(namespace, payload, avatar, name, options);
    if (ok) return true;
    if (attempt >= SAVE_RETRY_DELAYS_MS.length - 1) {
        console.error(`${LOG} ${namespace} 保存 ${SAVE_RETRY_DELAYS_MS.length} 回失敗`);
        return false;
    }
    await new Promise(r => setTimeout(r, SAVE_RETRY_DELAYS_MS[attempt + 1]));
    return _retrySave(namespace, payload, avatar, name, attempt + 1, options);
}

// ============================================================
// 公開 API
// ============================================================
export function getCharacterExtension(namespace) {
    const char = _getCurrentChar();
    const ext = char?.data?.extensions?.[namespace];
    return ext && typeof ext === 'object' ? ext : null;
}

export function getCharacterExtensionRaw() {
    return _getCurrentChar()?.data?.extensions || {};
}

export function saveCharacterExtension(namespace, payload, options = {}) {
    const normalizedOptions = typeof options === 'boolean' ? { immediate: options } : (options || {});
    const { immediate = false, replace = false, unsetKeys = [] } = normalizedOptions;
    const char = _getCurrentChar();
    if (!char) {
        console.warn(`${LOG} saveCharacterExtension: 現在キャラなし`);
        return Promise.resolve(false);
    }

    // ★ 呼出時の char をキャプチャ（debounce fire 時のズレ防止）
    const capturedAvatar = char.avatar || '';
    const capturedName = char.name || '';
    const previousPayload = replace ? _capturePreviousPayload(char, namespace) : null;

    _updateBackup(char, namespace, payload);
    _updateMemory(char, namespace, payload, replace);
    let replacementCharacter = null;
    if (replace) {
        try { replacementCharacter = _cloneValue(char); } catch (e) {}
    }

    if (_saveTimers.has(namespace)) {
        clearTimeout(_saveTimers.get(namespace));
        _saveTimers.delete(namespace);
    }
    const saveOptions = {
        replace,
        unsetKeys: Array.from(unsetKeys || []),
        previousPayload,
        character: replacementCharacter,
    };
    _pendingPayloads.set(namespace, {
        payload,
        avatar: capturedAvatar,
        name: capturedName,
        options: saveOptions,
    });

    const fire = () => {
        const entry = _pendingPayloads.get(namespace);
        if (!entry) return Promise.resolve(true);
        _pendingPayloads.delete(namespace);
        _saveTimers.delete(namespace);
        const promise = _retrySave(namespace, entry.payload, entry.avatar, entry.name, 0, entry.options);
        _saveInFlight.set(namespace, promise);
        promise.finally(() => {
            if (_saveInFlight.get(namespace) === promise) _saveInFlight.delete(namespace);
        });
        return promise;
    };

    if (immediate) return fire();
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(fire()), SAVE_DEBOUNCE_MS);
        _saveTimers.set(namespace, timer);
    });
}

export async function flushCharacterExtension(namespace) {
    const inflight = _saveInFlight.get(namespace);
    if (inflight) await inflight;
    const pending = _pendingPayloads.get(namespace);
    if (!pending) return;
    if (_saveTimers.has(namespace)) {
        clearTimeout(_saveTimers.get(namespace));
        _saveTimers.delete(namespace);
    }
    _pendingPayloads.delete(namespace);
    await _retrySave(namespace, pending.payload, pending.avatar, pending.name, 0, pending.options);
}

export async function flushAll() {
    const namespaces = new Set([
        ..._saveTimers.keys(),
        ..._saveInFlight.keys(),
        ..._pendingPayloads.keys(),
    ]);
    await Promise.all([...namespaces].map(ns => flushCharacterExtension(ns)));
    return true;
}

// ============================================================
// キャラ切替時: _backup は avatar キーで分離済みなので保持不要
// pending のみクリア（旧キャラ宛の保留保存が新キャラに紛れないように）
// ============================================================
(function setupCharSwitchCleanup() {
    if (window.__charStoreSwitchCleanupInstalled) return;
    window.__charStoreSwitchCleanupInstalled = true;
    const tryInstall = () => {
        const ctx = _getCtx();
        if (!ctx?.eventSource || !ctx?.eventTypes) { setTimeout(tryInstall, 1000); return; }

        const clearPending = () => {
            for (const k of _pendingPayloads.keys()) _pendingPayloads.delete(k);
            for (const [k, t] of _saveTimers.entries()) { clearTimeout(t); _saveTimers.delete(k); }
            //console.log('[CharStore] キャラ切替: pending をクリア');
        };

        const es = ctx.eventSource;
        const et = ctx.eventTypes;
        let installed = 0;
        if (et.CHARACTER_SELECTED && typeof es.on === 'function') {
            es.on(et.CHARACTER_SELECTED, clearPending);
            installed++;
        }
        if (et.CHAT_CHANGED && typeof es.on === 'function') {
            es.on(et.CHAT_CHANGED, () => setTimeout(clearPending, 200));
            installed++;
        }
        if (installed === 0) {
            console.warn('[CharStore] 利用可能な切替イベントが見つかりません（スキップ）');
        } else {
            //console.log(`[CharStore] 🎯 キャラ切替クリーンアップフックを設置 (${installed} events)`);
        }
    };
    tryInstall();
})();

// ============================================================
// export 前ガード（memory 復元）
// ============================================================
(function installExportGuard() {
    if (window.__charStoreExportGuardInstalled) return;
    window.__charStoreExportGuardInstalled = true;

    function isExportButton(btn) {
        if (!btn) return false;
        const combined = [btn.id, btn.textContent, btn.title, btn.className,
                          btn.getAttribute?.('data-i18n')].filter(Boolean).join(' ').toLowerCase();
        if (/stj|_ext/.test(combined)) return false;
        if (/import|cancel|close/.test(combined)) return false;
        return /export|download|ダウンロード|エクスポート|json|\.png/.test(combined);
    }

    function restoreBackup() {
        const char = _getCurrentChar();
        if (!char) return 0;
        const backups = _getBackupsForChar(char);
        let restored = 0;
        for (const [ns, payload] of Object.entries(backups)) {
            if (!char.data) char.data = {};
            if (!char.data.extensions) char.data.extensions = {};
            char.data.extensions[ns] = JSON.parse(JSON.stringify(payload));
            restored++;
        }
        if (restored > 0) //console.log(`${LOG} 🎯 export 直前に ${restored} ns を復元`);
        return restored;
    }

    const trigger = (e) => {
        const btn = e.target?.closest?.('button, [role="button"], a, div[id*="export"]');
        if (!btn) return;
        if (!isExportButton(btn)) return;
        restoreBackup();
    };
    ['click', 'pointerdown', 'mousedown'].forEach(evt =>
        document.addEventListener(evt, trigger, true));
})();

// ============================================================
// ★ Shift+export_button と同一の JSON を生成する共通関数
//    手動ダウンロードと自動出力の両方がこれを使う
// ============================================================
// character_store.js 内の _buildJsonExport 関数の冒頭を以下のように置き換え
function _buildJsonExport() {
    const char = _getCurrentChar();
    if (!char) return null;

    // ★ エクスポート直前に bag_state と lorebook_expansion の残骸を強制クリーニング
    try {
        if (window.ImageDisplayExtension?.cleanBagState) {
            window.ImageDisplayExtension.cleanBagState(
                char.name,
                char.data?.extensions?.image_display_extension
            );
        }
        if (window.LorebookExpansion?.cleanupOrphanedLexData) {
            const assocWorld =
                (typeof char.data?.extensions?.world === 'string' && char.data.extensions.world) ||
                (typeof char.data?.world === 'string' && char.data.world) ||
                char.name || '';
            if (assocWorld) {
                window.LorebookExpansion.cleanupOrphanedLexData(assocWorld);
            }
        }
    } catch (e) {
        console.warn('[CharStore] エクスポート前クリーニングエラー:', e);
    }

    // ★ per-world store の内容を char.data にマージ
    _syncLorebookExpansionFromWorldStore(char);

    const backups = _getBackupsForChar(char);
    for (const [ns, payload] of Object.entries(backups)) {
        if (!char.data) char.data = {};
        if (!char.data.extensions) char.data.extensions = {};
        char.data.extensions[ns] = JSON.parse(JSON.stringify(payload));
    }

    // ★ null 値除去（バックアップ注入後）
    const removed = _stripNullsFromExtensions(char);
    if (removed > 0) {
        //console.log(`${LOG} 🧹 export 前に null 値を ${removed} 件除去`);
    }

    const exportData = JSON.parse(JSON.stringify(char));
    exportData.create_date = exportData.create_date || new Date().toISOString();
    exportData.avatar_url = char.avatar || '';
    exportData.ch_name = char.name || '';

    // ★ エクスポートに不要なメタデータを削除
    delete exportData.json_data;
    delete exportData.chat;
    delete exportData.chat_size;
    delete exportData.date_last_chat;
    delete exportData.data_size;
    delete exportData.date_added;

    const jsonStr = JSON.stringify(exportData, null, 4);
    const filename = `${char.name || 'character'}.json`;
    return { char, exportData, jsonStr, filename };
}

// ★ 手動ダウンロードと同じく（パッチ済み）window.Blob を通してバイト列を得る
async function _buildJsonExportBytes() {
    const built = _buildJsonExport();
    if (!built) return null;
    const blob = new Blob([built.jsonStr], { type: 'application/json' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { ...built, blob, bytes };
}

function _bytesToBase64(bytes) {
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(bin);
}

// /api/files/upload は [A-Za-z0-9_-.] 以外のファイル名を拒否するため ASCII 名に変換
function _makeSafeExportFileName(charName, ext = 'json') {
    const name = String(charName || 'character');
    const asciiPart = name.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    const hash = Array.from(name).reduce((acc, ch) => ((acc * 31 + ch.charCodeAt(0)) >>> 0), 0).toString(36);
    return asciiPart ? `${asciiPart}_${hash}_card.${ext}` : `char_${hash}_card.${ext}`;
}

// ★ user/files へバイト列をそのまま書き出す
async function _uploadToUserFiles(name, bytes) {
    const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ name, data: _bytesToBase64(bytes) }),
    });
    if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} ${t}`.trim());
    }
    const { path } = await res.json().catch(() => ({}));
    return { ok: true, path: path || name, bytes: bytes.length };
}

// ★ 通常クリック（PNG export）と同一の PNG バイト列を作る関数
//    installExportButtonHijack 内で fetchAvatarPngBytes + patchPng を登録する
let _pngExportBuilder = null;

let _fileExportInFlight = false;

// ★ Shift+export_button と同一内容を user/files に書き出す
export async function exportCurrentCharacterJsonToFiles(options = {}) {
    const { fileName = '', expectedCharName = '' } = options;
    const char = _getCurrentChar();
    if (!char) return { ok: false, reason: 'no_char' };
    if (expectedCharName && char.name !== expectedCharName) {
        return { ok: false, reason: 'char_switched' };
    }
    if (_fileExportInFlight) return { ok: false, reason: 'in_flight' };
    _fileExportInFlight = true;
    try {
        const built = await _buildJsonExportBytes();
        if (!built) return { ok: false, reason: 'no_char' };
        if (_getCurrentChar() !== char) return { ok: false, reason: 'char_switched' };

        const name = fileName || _makeSafeExportFileName(char.name, 'json');
        const r = await _uploadToUserFiles(name, built.bytes);
        //console.log(`${LOG} ✅ 自動 JSON 出力: ${r.path} (${r.bytes} bytes)`);
        return { ...r, format: 'json' };
    } catch (e) {
        console.warn(`${LOG} 自動 JSON 出力エラー:`, e);
        return { ok: false, error: String(e) };
    } finally {
        _fileExportInFlight = false;
    }
}

// ★ 通常クリック（PNG export）と同一内容を user/files に書き出す
//    アバター PNG が取得できない場合は、手動と同じく JSON にフォールバック
export async function exportCurrentCharacterPngToFiles(options = {}) {
    const { fileName = '', expectedCharName = '', jsonFallback = true } = options;
    const char = _getCurrentChar();
    if (!char) return { ok: false, reason: 'no_char' };
    if (expectedCharName && char.name !== expectedCharName) {
        return { ok: false, reason: 'char_switched' };
    }
    if (_fileExportInFlight) return { ok: false, reason: 'in_flight' };
    _fileExportInFlight = true;
    try {
        const pngBytes = _pngExportBuilder ? await _pngExportBuilder() : null;
        if (_getCurrentChar() !== char) return { ok: false, reason: 'char_switched' };
        if (pngBytes) {
            const name = fileName || _makeSafeExportFileName(char.name, 'png');
            const r = await _uploadToUserFiles(name, pngBytes);
            //console.log(`${LOG} ✅ 自動 PNG 出力: ${r.path} (${r.bytes} bytes)`);
            return { ...r, format: 'png' };
        }
    } catch (e) {
        console.warn(`${LOG} 自動 PNG 出力エラー:`, e);
        return { ok: false, error: String(e) };
    } finally {
        _fileExportInFlight = false;
    }
    if (!jsonFallback) return { ok: false, reason: 'no_avatar_png' };
    //console.log(`${LOG} PNG 不可 → JSON にフォールバック`);
    return exportCurrentCharacterJsonToFiles({ expectedCharName });
}

// ============================================================
// ★ export_button 完全乗っ取り
//    - 全イベント種 (click/pointerdown/pointerup/mousedown/mouseup) を capture で傍受
//    - MutationObserver で button 再生成を検知
//    - window にもキャプチャを張る（ST が window capture で bind する場合対策）
// ============================================================
(function installExportButtonHijack() {
    if (window.__charStoreExportHijackInstalled) return;
    window.__charStoreExportHijackInstalled = true;

    // ---- 共通ロジック ----
    function isExportBtn(el) {
        if (!el) return false;
        return el.id === 'export_button';
    }

    function doJsonExport() {
        try {
            const built = _buildJsonExport();
            if (!built) return false;
            const { jsonStr, filename } = built;
            const blob = new Blob([jsonStr], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url; a.download = filename; a.style.display = 'none';
            document.body.appendChild(a); a.click(); document.body.removeChild(a);
            setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 2000);
            //console.log(`${LOG} 🎯 自前 JSON export 完了: ${filename} (${jsonStr.length} chars)`);
            return true;
        } catch (e) {
            console.error(`${LOG} JSON export エラー:`, e);
            return false;
        }
    }

    // ---- PNG export (chara/ccv3 チャンクパッチ) ----
    const CRC_TABLE = (() => {
        const t = new Uint32Array(256);
        for (let i = 0; i < 256; i++) {
            let c = i;
            for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
            t[i] = c;
        }
        return t;
    })();
    function crc32(bytes) {
        let crc = -1;
        for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xFF];
        return (crc ^ -1) >>> 0;
    }
    function makeChunk(type, data) {
        const tb = new TextEncoder().encode(type);
        const lb = new ArrayBuffer(4); new DataView(lb).setUint32(0, data.length, false);
        const ci = new Uint8Array(4 + data.length);
        ci.set(tb, 0); ci.set(data, 4);
        const cb = new ArrayBuffer(4); new DataView(cb).setUint32(0, crc32(ci), false);
        const out = new Uint8Array(12 + data.length);
        out.set(new Uint8Array(lb), 0); out.set(tb, 4); out.set(data, 8);
        out.set(new Uint8Array(cb), 8 + data.length);
        return out;
    }
    function u2b(s) { return btoa(unescape(encodeURIComponent(s))); }
    function b2u(b) { return decodeURIComponent(escape(atob(b))); }

    async function fetchAvatarPngBytes() {
        const char = _getCurrentChar();
        if (!char) return null;
        const t = Date.now();
        const c = [];
        if (char.avatar && char.avatar !== 'none') {
            c.push(`/characters/${encodeURIComponent(char.avatar)}?t=${t}`);
            c.push(`/user/characters/${encodeURIComponent(char.avatar)}?t=${t}`);
            c.push(`/user/avatars/${encodeURIComponent(char.avatar)}?t=${t}`);
        }
        if (char.name) {
            const n = `${char.name}.png`;
            c.push(`/characters/${encodeURIComponent(n)}?t=${t}`);
            c.push(`/user/characters/${encodeURIComponent(n)}?t=${t}`);
            c.push(`/user/avatars/${encodeURIComponent(n)}?t=${t}`);
        }
        for (const url of c) {
            try {
                const r = await fetch(url, { cache: 'no-store' });
                if (!r.ok) continue;
                const b = new Uint8Array(await r.arrayBuffer());
                if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) {
                    //console.log(`${LOG} avatar PNG 取得: ${url}`);
                    return b;
                }
            } catch (e) {}
        }
        return null;
    }

    // character_store.js 内の patchPng 関数の冒頭を以下のように置き換え
    function patchPng(bytes) {
        const char = _getCurrentChar();
        if (!char) return bytes;
    
        // ★ エクスポート直前に bag_state と lorebook_expansion の残骸を強制クリーニング
        try {
            if (window.ImageDisplayExtension?.cleanBagState) {
                window.ImageDisplayExtension.cleanBagState(
                    char.name,
                    char.data?.extensions?.image_display_extension
                );
            }
            if (window.LorebookExpansion?.cleanupOrphanedLexData) {
                const assocWorld =
                    (typeof char.data?.extensions?.world === 'string' && char.data.extensions.world) ||
                    (typeof char.data?.world === 'string' && char.data.world) ||
                    char.name || '';
                if (assocWorld) {
                    window.LorebookExpansion.cleanupOrphanedLexData(assocWorld);
                }
            }
        } catch (e) {
            console.warn('[CharStore] PNGエクスポート前クリーニングエラー:', e);
        }
    
        // ★ per-world store の内容を char.data にマージ
        _syncLorebookExpansionFromWorldStore(char);

        // ★ null 値除去
        const removed = _stripNullsFromExtensions(char);
        if (removed > 0) {
            //console.log(`${LOG} 🧹 PNG export 前に null 値を ${removed} 件除去`);
        }

        const backups = _getBackupsForChar(char);
        if (Object.keys(backups).length === 0) {
            //console.log(`${LOG} PNG: 現在キャラの backup なし → パッチスキップ`);
            return bytes;
        }
        const chunks = []; let pos = 8; const patchIdx = [];
        const KEYS = new Set(['chara', 'ccv3']);
        while (pos + 12 <= bytes.length) {
            const len = (bytes[pos] << 24) | (bytes[pos+1] << 16) | (bytes[pos+2] << 8) | bytes[pos+3];
            const type = String.fromCharCode(bytes[pos+4], bytes[pos+5], bytes[pos+6], bytes[pos+7]);
            const ds = pos + 8, de = ds + len, ce = de + 4;
            if (ce > bytes.length || len < 0) break;
            chunks.push({ type, ds, de, raw: bytes.slice(pos, ce) });
            if (type === 'tEXt') {
                const td = bytes.slice(ds, de);
                const ni = td.indexOf(0);
                if (ni > 0 && ni < 8) {
                    const k = String.fromCharCode(...td.slice(0, ni));
                    if (KEYS.has(k)) patchIdx.push({ i: chunks.length - 1, k });
                }
            }
            if (type === 'IEND') break;
            pos = ce;
        }
        if (patchIdx.length === 0) return bytes;
        const out = [...chunks];
        for (const { i, k } of patchIdx) {
            const cd = chunks[i];
            const td = bytes.slice(cd.ds, cd.de);
            const ni = td.indexOf(0);
            const b64 = String.fromCharCode(...td.slice(ni + 1));
            let json; try { json = JSON.parse(b2u(b64)); } catch (e) { continue; }

            // ★ エクスポートに不要なメタデータを削除
            //    json_data: インポート時の生 JSON 文字列（肥大化の主因）
            //    chat, chat_size, date_last_chat, data_size, date_added: チャット関連メタ
            delete json.json_data;
            delete json.chat;
            delete json.chat_size;
            delete json.date_last_chat;
            delete json.data_size;
            delete json.date_added;

            const data = json.data || json;
            // ★ V1/V2 形式で data === json の場合に備えて再度削除
            if (data !== json) {
                delete data.json_data;
                delete data.chat;
                delete data.chat_size;
                delete data.date_last_chat;
                delete data.data_size;
                delete data.date_added;
            }
            if (!data.extensions) data.extensions = {};
            let inj = 0;
            for (const [ns, p] of Object.entries(backups)) {
                data.extensions[ns] = JSON.parse(JSON.stringify(p));
                inj++;
            }
            if (inj === 0) continue;
            const nt = new TextEncoder().encode(k + '\0' + u2b(JSON.stringify(json)));
            out[i] = { type: 'tEXt', raw: makeChunk('tEXt', nt) };
            //console.log(`${LOG} 🎯 PNG ${k} パッチ (${inj} ns)`);
        }
        const total = 8 + out.reduce((s, c) => s + c.raw.length, 0);
        const res = new Uint8Array(total);
        res.set(bytes.slice(0, 8), 0);
        let off = 8;
        for (const c of out) { res.set(c.raw, off); off += c.raw.length; }
        return res;
    }

    async function doPngExport() {
        const char = _getCurrentChar();
        if (!char) return false;
        //console.log(`${LOG} 🎯 自前 PNG export 開始`);
        const bytes = await fetchAvatarPngBytes();
        if (!bytes) { console.warn(`${LOG} PNG: avatar 取得失敗`); return false; }
        const patched = patchPng(bytes);
        const blob = new Blob([patched], { type: 'image/png' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = `${char.name || 'character'}.png`; a.style.display = 'none';
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 5000);
        //console.log(`${LOG} 🎯 PNG export 完了: ${patched.length} bytes`);
        return true;
    }

    // ★ 自動出力用に PNG 生成処理を登録（手動 PNG export と同じ関数を使う）
    _pngExportBuilder = async () => {
        const bytes = await fetchAvatarPngBytes();
        return bytes ? patchPng(bytes) : null;
    };

    // ---- ハンドラ: click のみ実行、他の種は事前阻止 ----
    function handler(e) {
        const target = e.target?.closest?.('#export_button, button, [role="button"]');
        if (!target || !isExportBtn(target)) return;

        if (e.type === 'click') {
            e.preventDefault();
            e.stopImmediatePropagation();
            if (e.shiftKey) {
                doJsonExport();
            } else {
                doPngExport().then(ok => {
                    if (!ok) {
                        //console.log(`${LOG} PNG 不可 → JSON にフォールバック`);
                        doJsonExport();
                    }
                });
            }
            return;
        }
        // pointerdown/up, mousedown/up は ST のハンドラ発火を阻止するだけ
        e.stopImmediatePropagation();
    }

    ['click', 'pointerdown', 'pointerup', 'mousedown', 'mouseup'].forEach(t => {
        document.addEventListener(t, handler, true);
        try { window.addEventListener(t, handler, true); } catch (e) {}
    });

    //console.log(`${LOG} 🎯 export_button 完全乗っ取り完了 (click=PNG / Shift+click=JSON)`);
})();

// ============================================================
// Blob パッチ（ST 内部の JSON 生成対策・保険）
// ============================================================
(function patchBlobForExport() {
    if (window.__charStoreBlobPatched) return;
    window.__charStoreBlobPatched = true;
    const OrigBlob = window.Blob;
    function tryPatch(text) {
        try {
            const json = JSON.parse(text);
            if (!json || typeof json !== 'object') return text;
            const data = json.data || json;
            if (!data) return text;
            if (!data.extensions) data.extensions = {};
            const backups = _getAllBackupsForCurrentChar();
            let inj = 0;
            for (const [ns, p] of Object.entries(backups)) {
                data.extensions[ns] = JSON.parse(JSON.stringify(p));
                inj++;
            }
            if (inj === 0) return text;
            return JSON.stringify(json, null, 4);
        } catch (e) { return text; }
    }
    window.Blob = function(parts, options) {
        try {
            const type = options?.type || '';
            if (type.includes('application/json') && Array.isArray(parts)) {
                const text = parts.map(p => (typeof p === 'string' ? p : '')).join('');
                if (text && text.trim().startsWith('{')) parts = [tryPatch(text)];
            }
        } catch (e) {}
        return new OrigBlob(parts, options);
    };
    Object.setPrototypeOf(window.Blob, OrigBlob);
    window.Blob.prototype = OrigBlob.prototype;
    //console.log(`${LOG} 🎯 Blob パッチをインストール`);
})();

// ============================================================
// /api/characters/edit への注入（キャプチャ済み avatar で送信）
// ============================================================
(function installEditFetchInterceptor() {
    if (window.__charStoreEditFetchInstalled) return;
    window.__charStoreEditFetchInstalled = true;
    const origFetch = window.fetch;
    window.fetch = async function(input, init) {
        try {
            const url = typeof input === 'string' ? input : (input?.url || '');
            const method = (init?.method || 'GET').toUpperCase();
            if (method !== 'POST') return origFetch.apply(this, arguments);
            if (init?.[SKIP_BACKUP_INJECT]) return origFetch.apply(this, arguments);
            if (!url.includes('/api/characters/edit') && !url.includes('/api/characters/merge-attributes')) {
                return origFetch.apply(this, arguments);
            }
            let body = null;
            try { body = init?.body ? JSON.parse(init.body) : null; } catch (e) { body = null; }
            if (!body || typeof body !== 'object') return origFetch.apply(this, arguments);

            // ★ body が要求する avatar/name と一致する backup のみ注入
            const bodyAvatar = body.avatar_url || body.avatar || '';
            const bodyName = body.ch_name || '';
            const matchKey = (bodyAvatar && bodyAvatar !== 'none') ? bodyAvatar : `${bodyName}.png`;
            const backups = _backup[matchKey] || {};
            let inj = 0;
            for (const [ns, p] of Object.entries(backups)) {
                if (!body.data) body.data = {};
                if (!body.data.extensions) body.data.extensions = {};
                body.data.extensions[ns] = JSON.parse(JSON.stringify(p));
                inj++;
            }
            if (inj === 0) return origFetch.apply(this, arguments);
            //console.log(`${LOG} 🎯 ${url.includes('merge') ? 'merge' : 'edit'} に backup 注入 (${inj} ns, key=${matchKey})`);
            return await origFetch.call(this, input, { ...init, body: JSON.stringify(body) });
        } catch (e) {
            return origFetch.apply(this, arguments);
        }
    };
    //console.log(`${LOG} 🎯 edit fetch インターセプタを設置`);
})();

// ============================================================
// CHARACTER_EDITED 同期は撤去（キャラ切替との競合で誤注入の原因になるため）
// memory 同期は export ガード + fetch interceptor で十分カバーされる
// ============================================================

// ============================================================
// 外部公開
// ============================================================
window.CharStore = {
    getCharacterExtension,
    getCharacterExtensionRaw,
    saveCharacterExtension,
    flushCharacterExtension,
    flushAll,
    cleanupBackupForChar: _cleanupBackupForChar,  // ★ この行を追加
    // ★ Shift+export_button と同一 JSON の取得／自動出力
    buildExportJson: () => _buildJsonExport()?.jsonStr ?? null,
    exportCurrentCharacterJsonToFiles,
    exportCurrentCharacterPngToFiles,
    // ★ 手動クリーンアップ用
    stripNullsFromExtensions: () => {
        const char = _getCurrentChar();
        if (!char) return 0;
        return _stripNullsFromExtensions(char);
    },
    _dumpBackup: () => {
        const out = {};
        for (const [key, ns] of Object.entries(_backup)) {
            out[key] = Object.fromEntries(Object.entries(ns).map(([k, v]) => [k, `[${Object.keys(v || {}).length} keys]`]));
        }
        return out;
    },
};
//console.log(`${LOG} 公開APIを window.CharStore に登録`);
