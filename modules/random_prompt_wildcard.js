import { getContext } from '../../../../extensions.js';

import './i18n.js';

function _t(k, fb, p) {
    try { if (window.ExpI18n?.t) return window.ExpI18n.t(k, fb, p); } catch (e) {}
    let s = fb !== undefined ? String(fb) : k;
    if (p) for (const kk of Object.keys(p)) s = s.split(`{${kk}}`).join(String(p[kk]));
    return s;
}

const LOG = '[RandomPromptWildcard]';
const NAMESPACE = 'random_prompt_wildcard';
const BUTTON_ID = 'rpw-open-button';
const MODAL_ID = 'rpw-modal';
const HELP_MODAL_ID = 'rpw-help-modal';
const TEXTAREA_ID = 'rpw-textarea';
const CLOSE_BTN_ID = 'rpw-close-button';
const HELP_BTN_ID = 'rpw-help-button';
const HELP_CLOSE_BTN_ID = 'rpw-help-close-button';
const STYLE_ID = 'rpw-style';
const TARGET_HEADER_ID = 'WIEntryHeaderTitlesPC';

// ★ Manual Wildcard 関連の定数
const MANUAL_NAMESPACE = 'random_prompt_wildcard_manual';
const MANUAL_LS_PREFIX = 'random_prompt_wildcard_manual_v2:';
const MANUAL_DELETED_LS_PREFIX = 'random_prompt_wildcard_deleted_v1:';
const MANUAL_MODAL_ID = 'rpw-manual-modal';
const MANUAL_CHANGE_BTN_ID = 'rpw-manual-change-btn';
// ★ Manual Wildcard の状態
let _currentManualCharName = null;

// ★ 追加: キャラ推奨LoRA関連の定数
const LORA_NAMESPACE = 'character_recommended_lora';
const LORA_BUTTON_ID = 'crl-open-button';
const LORA_MODAL_ID = 'crl-modal';
const LORA_CLOSE_BTN_ID = 'crl-close-button';
const LORA_LIST_ID = 'crl-lora-list';
const LORA_ADD_BTN_ID = 'crl-add-button';
const BUTTON_CONTAINER_ID = 'rpw-button-container';

// ============================================================
// 状態
// ============================================================
let _currentCharName = null;
let _currentLoraCharName = null;

// ============================================================
// ユーティリティ
// ============================================================
function getSTContext() {
    try {
        if (window.SillyTavern && typeof window.SillyTavern.getContext === 'function') {
            return window.SillyTavern.getContext();
        }
    } catch (e) { /* ignore */ }
    return null;
}

function getCurrentCharName() {
    try {
        const ctx = getSTContext();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        return char?.name || null;
    } catch (e) { return null; }
}

// ============================================================
// パーサー: テキスト → wildcards オブジェクト
// ============================================================
function parseWildcardText(text) {
    const result = {};
    if (typeof text !== 'string') return result;
    const lines = text.split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('#')) continue;
        const m = line.match(/^([^=]+?)\s*=\s*(.*)$/);
        if (!m) continue;
        
        // ★ 追加: 全角の「？」を半角の「?」に正規化
        let name = m[1].trim().replace(/[？]/g, '?');
        const valuesStr = m[2].trim();
        if (!name || !valuesStr) continue;
        
        // ★ 追加: ?? で終わるキーは Manual Wildcard 用なので除外
        if (name.endsWith('??')) {
            continue;
        }
        
        const values = splitValues(valuesStr);
        if (values.length === 0) continue;
        result[name] = values;
    }
    return result;
}

function splitValues(str) {
    const values = [];
    let current = '';
    let inQuote = null;

    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (inQuote) {
            if (ch === inQuote) {
                inQuote = null;
            } else {
                current += ch;
            }
        } else if (ch === '"' || ch === "'") {
            inQuote = ch;
        } else if (ch === ',') {
            const v = current.trim();
            if (v) values.push(v);
            current = '';
        } else {
            current += ch;
        }
    }
    const last = current.trim();
    if (last) values.push(last);

    return values;
}

// ============================================================
// プロンプトへの適用
// ============================================================
function applyWildcards(prompt, wildcards, manualSelections = {}) {
    if (!prompt || typeof prompt !== 'string') return prompt;
    if (!wildcards || typeof wildcards !== 'object') return prompt;
    
    const normalizedMap = {};
    for (const [k, rawVal] of Object.entries(wildcards)) {
        if (!k) continue;
        let list = [];
        if (Array.isArray(rawVal)) {
            list = rawVal.map(v => String(v).trim()).filter(Boolean);
        } else if (typeof rawVal === 'string') {
            list = splitValues(rawVal);
        }
        if (list.length > 0) {
            normalizedMap[k] = list;
        }
    }
    
    const allKeys = Object.keys(normalizedMap);
    if (allKeys.length === 0) return prompt;
    
    // ★ Manual Wildcard (??) を先に処理
    const doubleKeys = allKeys
        .filter(k => k.endsWith('??'))
        .sort((a, b) => b.length - a.length);
    
    for (const key of doubleKeys) {
        const values = normalizedMap[key];
        // 選択値があればそれを使う、なければ先頭
        const selected = (manualSelections && manualSelections[key]) || values[0];
        const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(escapedKey, 'g');
        prompt = prompt.replace(re, () => selected);
    }
    
    // ★ 通常 Wildcard (?) を処理（?? を除く）
    const singleKeys = allKeys
        .filter(k => k.endsWith('?') && !k.endsWith('??'))
        .sort((a, b) => b.length - a.length);
    
    const selections = {};
    for (const key of singleKeys) {
        const values = normalizedMap[key];
        selections[key] = values[Math.floor(Math.random() * values.length)];
    }
    
    for (const key of singleKeys) {
        const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(escapedKey, 'g');
        prompt = prompt.replace(re, () => selections[key]);
    }
    
    return prompt;
}

// ============================================================
// Wildcard 永続化
// ============================================================
function loadWildcardsForChar(charName) {
    if (!charName) return { rawText: '', wildcards: {} };
    try {
        const ctx = getSTContext();
        
        // ★ 修正: 両方の char オブジェクトから読み込む
        const charFromList = ctx?.characters?.[ctx?.characterId];
        const charFromContext = ctx?.character;
        
        const char = charFromList || charFromContext;
        if (!char || char.name !== charName) return { rawText: '', wildcards: {} };
        
        const ext = char?.data?.extensions?.[NAMESPACE];
        if (ext && typeof ext === 'object') {
            let rawText = typeof ext.rawText === 'string' ? ext.rawText : '';
            const wildcards = (ext.wildcards && typeof ext.wildcards === 'object') ? ext.wildcards : {};
            if (!rawText && Object.keys(wildcards).length > 0) {
                rawText = Object.entries(wildcards)
                    .map(([k, v]) => `${k} = ${Array.isArray(v) ? v.join(',') : v}`)
                    .join('\n');
            }
            return { rawText, wildcards };
        }
    } catch (e) {
        console.warn(LOG, 'loadWildcardsForChar error:', e);
    }
    return { rawText: '', wildcards: {} };
}

function saveWildcardsForChar(charName, rawText, wildcards) {
    if (!charName) return false;
    try {
        const ctx = getSTContext();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        if (char?.name !== charName) {
            console.warn(LOG, 'saveWildcardsForChar: char mismatch');
            return false;
        }
        
        // ★ 追加: rawText を正規化（全角「？」→半角「?」）
        const normalizedRawText = (rawText || '').replace(/[？]/g, '?');
        
        // ★ 追加: wildcards のキーを正規化
        const normalizedWildcards = {};
        for (const [key, values] of Object.entries(wildcards || {})) {
            const normalizedKey = key.replace(/[？]/g, '?');
            normalizedWildcards[normalizedKey] = values;
        }
        
        // ★ 追加: wildcards から ?? キーを除外
        const filteredWildcards = {};
        for (const [key, values] of Object.entries(normalizedWildcards)) {
            if (!key.endsWith('??')) {
                filteredWildcards[key] = values;
            }
        }
        
        // ★ 追加: rawText から ?? 行を削除
        const filteredRawText = normalizedRawText.split(/\r?\n/)
            .filter(line => {
                const trimmed = line.trim();
                if (!trimmed || trimmed.startsWith('#')) return true;
                const m = trimmed.match(/^([^=]+?)\s*=/);
                if (m && m[1].trim().endsWith('??')) return false;
                return true;
            })
            .join('\n');
        
        const newData = { rawText: filteredRawText, wildcards: filteredWildcards };
        
        if (!char.data) char.data = {};
        if (!char.data.extensions) char.data.extensions = {};
        char.data.extensions[NAMESPACE] = newData;
        
        if (window.CharStore?.saveCharacterExtension) {
            window.CharStore.saveCharacterExtension(NAMESPACE, newData, { immediate: true });
        }
        
        console.log(LOG, `✅ 通常 wildcard を保存 (?? 行を除去): ${charName}`, {
            originalRawTextLength: (rawText || '').length,
            filteredRawTextLength: filteredRawText.length,
        });
        
        return true;
    } catch (e) {
        console.warn(LOG, 'saveWildcardsForChar error:', e);
        return false;
    }
}

// ============================================================
// ★ Manual Wildcard 永続化
// ============================================================
function _loadManualFromLocalStorage(charName) {
    try {
        const raw = localStorage.getItem(MANUAL_LS_PREFIX + charName);
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object') return null;
        return {
            rawText: typeof data.rawText === 'string' ? data.rawText : '',
            wildcards: (data.wildcards && typeof data.wildcards === 'object') ? data.wildcards : {},
            selected: (data.selected && typeof data.selected === 'object') ? data.selected : {},
        };
    } catch (e) { return null; }
}

function _saveManualToLocalStorage(charName, rawText, wildcards, selected) {
    try {
        localStorage.setItem(
            MANUAL_LS_PREFIX + charName,
            JSON.stringify({ rawText, wildcards, selected })
        );
        return true;
    } catch (e) {
        console.warn(LOG, 'Manual Wildcard localStorage 保存エラー:', e);
        return false;
    }
}

function _loadDeletedManualKeys(charName) {
    try {
        const raw = localStorage.getItem(MANUAL_DELETED_LS_PREFIX + charName);
        const arr = raw ? JSON.parse(raw) : [];
        return new Set(Array.isArray(arr) ? arr.map(String) : []);
    } catch (e) { return new Set(); }
}

function _unmarkManualKeyDeleted(charName, key) {
    try {
        const set = _loadDeletedManualKeys(charName);
        set.delete(String(key));
        localStorage.setItem(MANUAL_DELETED_LS_PREFIX + charName, JSON.stringify([...set]));
    } catch (e) { /* ignore */ }
}

function _markManualKeyDeleted(charName, key) {
    try {
        const set = _loadDeletedManualKeys(charName);
        set.add(String(key));
        localStorage.setItem(MANUAL_DELETED_LS_PREFIX + charName, JSON.stringify([...set]));
    } catch (e) { /* ignore */ }
}

async function saveManualWildcardsForChar(charName, rawText, wildcards, selected) {
    if (!charName) return false;
    try {
        const ctx = getSTContext();
        
        // ★ 両方の char オブジェクトを取得
        const charFromList = ctx?.characters?.[ctx?.characterId];
        const charFromContext = ctx?.character;
        
        const charForCheck = charFromList || charFromContext;
        if (!charForCheck || charForCheck.name !== charName) {
            console.warn(LOG, 'saveManualWildcardsForChar: char mismatch', { 
                expected: charName, 
                actual: charForCheck?.name 
            });
            return false;
        }
        
        const newData = { rawText, wildcards, selected };

        _saveManualToLocalStorage(charName, rawText, wildcards, selected);
        
        // ★ デバッグログ: 削除前の状態
        console.log(LOG, `🔍 Manual Wildcard 保存前:`, {
            charFromList: !!charFromList,
            charFromContext: !!charFromContext,
            sameObject: charFromList === charFromContext,
            wildcardsKeys: Object.keys(wildcards || {}),
            selectedKeys: Object.keys(selected || {}),
        });
        
        // ★ 両方の char オブジェクトを更新
        if (charFromList) {
            if (!charFromList.data) charFromList.data = {};
            if (!charFromList.data.extensions) charFromList.data.extensions = {};
            charFromList.data.extensions[MANUAL_NAMESPACE] = newData;
        }
        
        if (charFromContext && charFromContext !== charFromList) {
            if (!charFromContext.data) charFromContext.data = {};
            if (!charFromContext.data.extensions) charFromContext.data.extensions = {};
            charFromContext.data.extensions[MANUAL_NAMESPACE] = newData;
        }
        
        if (window.CharStore?.saveCharacterExtension) {
            window.CharStore.saveCharacterExtension(
                MANUAL_NAMESPACE,
                newData,
                { immediate: true }
            );
        }
        
        // ★ 追加: 通常の wildcard テキストからも ?? 行を削除
        try {
            const normalData = charFromList?.data?.extensions?.[NAMESPACE];
            if (normalData && typeof normalData === 'object') {
                const normalRawText = normalData.rawText || '';
                const filteredRawText = normalRawText.split(/\r?\n/)
                    .filter(line => {
                        const trimmed = line.trim();
                        if (!trimmed || trimmed.startsWith('#')) return true;
                        const m = trimmed.match(/^([^=]+?)\s*=/);
                        if (m && m[1].trim().endsWith('??')) return false;
                        return true;
                    })
                    .join('\n');
                
                if (filteredRawText !== normalRawText) {
                    normalData.rawText = filteredRawText;
                    normalData.wildcards = parseWildcardText(filteredRawText);
                    
                    // ★ 両方の char オブジェクトを更新
                    if (charFromList) {
                        charFromList.data.extensions[NAMESPACE] = normalData;
                    }
                    if (charFromContext && charFromContext !== charFromList) {
                        charFromContext.data.extensions[NAMESPACE] = normalData;
                    }
                    
                    if (window.CharStore?.saveCharacterExtension) {
                        window.CharStore.saveCharacterExtension(NAMESPACE, normalData, { immediate: true });
                    }
                    console.log(LOG, '✅ 通常の wildcard テキストから ?? 行を削除しました');
                }
            }
        } catch (e) {
            console.warn(LOG, '通常の wildcard テキストのクリーニングに失敗:', e);
        }
        
        // ★ 追加: CharStore._backup も全キーでクリア
        try {
            if (window.CharStore?._backup) {
                for (const charKey of Object.keys(window.CharStore._backup)) {
                    if (charKey !== charName && !charKey.startsWith(charName + '.')) continue;
                    if (window.CharStore._backup[charKey]) {
                        delete window.CharStore._backup[charKey][MANUAL_NAMESPACE];
                    }
                }
                console.log(LOG, `✅ CharStore._backup から ${MANUAL_NAMESPACE} を削除`);
            }
        } catch (e) {
            console.warn(LOG, 'CharStore._backup のクリアに失敗:', e);
        }
        
        // ★ flushAll を確実に待機
        if (window.CharStore?.flushAll) {
            await window.CharStore.flushAll();
            console.log(LOG, '✅ CharStore.flushAll() 完了');
        } else if (typeof window.saveCharacterDebounced === 'function') {
            window.saveCharacterDebounced();
        }
        
        console.log(LOG, `✅ Manual Wildcard を保存しました: ${charName}`);
        return true;
    } catch (e) {
        console.warn(LOG, 'saveManualWildcardsForChar error:', e);
        return false;
    }
}

function loadManualWildcardsForChar(charName) {
    if (!charName) return { rawText: '', wildcards: {}, selected: {} };
    try {
        // ★ localStorage を最優先。ここに存在すればキャラカード側は読まない。
        const fromLS = _loadManualFromLocalStorage(charName);
        if (fromLS) {
            const deleted = _loadDeletedManualKeys(charName);
            for (const key of Object.keys(fromLS.wildcards)) {
                if (deleted.has(String(key))) {
                    delete fromLS.wildcards[key];
                    delete fromLS.selected[key];
                }
            }
            return fromLS;
        }

        const ctx = getSTContext();
        
        // ★ 両方の char オブジェクトから読み込む
        const charFromList = ctx?.characters?.[ctx?.characterId];
        const charFromContext = ctx?.character;
        
        // ★ デバッグログ: 読み込み元
        console.log(LOG, `🔍 Manual Wildcard 読み込み:`, {
            charFromList: !!charFromList,
            charFromContext: !!charFromContext,
            sameObject: charFromList === charFromContext,
        });
        
        // charFromList を優先
        const char = charFromList || charFromContext;
        if (!char || char.name !== charName) return { rawText: '', wildcards: {}, selected: {} };
        
        const ext = char?.data?.extensions?.[MANUAL_NAMESPACE];
        if (ext && typeof ext === 'object') {
            const result = {
                rawText: typeof ext.rawText === 'string' ? ext.rawText : '',
                wildcards: (ext.wildcards && typeof ext.wildcards === 'object') ? ext.wildcards : {},
                selected: (ext.selected && typeof ext.selected === 'object') ? ext.selected : {},
            };

            // ★ 削除済みキーは旧キャラカードから復元しない
            const deleted = _loadDeletedManualKeys(charName);
            for (const key of Object.keys(result.wildcards)) {
                if (deleted.has(String(key))) {
                    delete result.wildcards[key];
                    delete result.selected[key];
                }
            }

            // 旧データを localStorage 正本へ移行
            _saveManualToLocalStorage(
                charName,
                result.rawText,
                result.wildcards,
                result.selected
            );
            
            // ★ デバッグログ: 読み込んだ内容
            console.log(LOG, `📂 Manual Wildcard 読み込み完了:`, {
                wildcardsKeys: Object.keys(result.wildcards),
                selectedKeys: Object.keys(result.selected),
            });
            
            return result;
        }
    } catch (e) {
        console.warn(LOG, 'loadManualWildcardsForChar error:', e);
    }
    return { rawText: '', wildcards: {}, selected: {} };
}

// ============================================================
// 公開 API（wildcard）
// ============================================================
function applyToPrompt(prompt) {
    if (!prompt || typeof prompt !== 'string') return prompt;
    const charName = getCurrentCharName();
    if (!charName) return prompt;
    
    // 通常のwildcard
    const { wildcards } = loadWildcardsForChar(charName);
    // Manual Wildcard
    const manualData = loadManualWildcardsForChar(charName);
    
    return applyWildcards(prompt, wildcards, manualData.selected);
}

function getCurrentWildcards() {
    const charName = getCurrentCharName();
    if (!charName) return {};
    return loadWildcardsForChar(charName).wildcards;
}

function getCurrentRawText() {
    const charName = getCurrentCharName();
    if (!charName) return '';
    return loadWildcardsForChar(charName).rawText;
}

// ============================================================
// ★ 追加: キャラ推奨LoRA 永続化
// ============================================================
function normalizeLoraEntry(raw) {
    if (!raw || typeof raw !== 'object') {
        return { name: '', downloadUrl: '', triggerWords: '', description: '' };
    }
    return {
        name: typeof raw.name === 'string' ? raw.name : '',
        downloadUrl: typeof raw.downloadUrl === 'string' ? raw.downloadUrl : '',
        triggerWords: typeof raw.triggerWords === 'string' ? raw.triggerWords : '',
        description: typeof raw.description === 'string' ? raw.description : '',
    };
}

function loadLorasForChar(charName) {
    if (!charName) return [];
    try {
        const ctx = getSTContext();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        if (char?.name !== charName) return [];

        const ext = char?.data?.extensions?.[LORA_NAMESPACE];
        if (ext && typeof ext === 'object' && Array.isArray(ext.recommendedLoras)) {
            return ext.recommendedLoras
                .filter(v => v && typeof v === 'object')
                .map(normalizeLoraEntry);
        }
    } catch (e) {
        console.warn(LOG, 'loadLorasForChar error:', e);
    }
    return [];
}

function saveLorasForChar(charName, loras) {
    if (!charName) return false;
    try {
        const ctx = getSTContext();
        const char = ctx?.characters?.[ctx?.characterId] || ctx?.character;
        if (char?.name !== charName) {
            console.warn(LOG, 'saveLorasForChar: char mismatch');
            return false;
        }

        if (!char.data) char.data = {};
        if (!char.data.extensions) char.data.extensions = {};
        char.data.extensions[LORA_NAMESPACE] = {
            recommendedLoras: (Array.isArray(loras) ? loras : []).map(normalizeLoraEntry),
        };

        if (window.CharStore?.saveCharacterExtension) {
            window.CharStore.saveCharacterExtension(
                LORA_NAMESPACE,
                char.data.extensions[LORA_NAMESPACE],
                { immediate: true }
            );
        }
        return true;
    } catch (e) {
        console.warn(LOG, 'saveLorasForChar error:', e);
        return false;
    }
}

// ============================================================
// ★ キャラ名に応じたボタンラベル / モーダルタイトル
//   キャラ未選択時は「キャラ推奨LoRA」/「キャラ推奨 LoRA 設定」
//   キャラ選択時は「{キャラ名} 推奨LoRA」/「{キャラ名} 推奨 LoRA 設定」
// ============================================================
function getLoraButtonLabel() {
    const n = (getCurrentCharName() || '').trim();
    return n ? _t('crl.btn_label', '{name} 推奨LoRA', { name: n })
             : _t('crl.btn_label_default', 'キャラ推奨LoRA');
}

function getLoraModalTitle() {
    const n = (getCurrentCharName() || '').trim();
    return n ? _t('crl.modal_title', '{name} 推奨 LoRA 設定', { name: n })
             : _t('crl.modal_title_default', 'キャラ推奨 LoRA 設定');
}

// ============================================================
// CSS 注入
// ============================================================
function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
        /* ★ ボタンコンテナ（中央配置） */
        #${BUTTON_CONTAINER_ID} {
            display: flex;
            justify-content: center;
            align-items: center;
            gap: 8px;
            margin: 6px 0;
            width: 100%;
            box-sizing: border-box;
            visibility: collapse;
        }

        /* Random_Prompt_Wildcard ボタン */
        #${BUTTON_ID},
        #${LORA_BUTTON_ID} {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex: 0 0 auto;
            margin: 0;
            padding: 6px 16px;
            font-size: 13px;
            font-weight: bold;
            background-color: #4a5568;
            color: #ffffff;
            border: 1px solid #718096;
            border-radius: 4px;
            cursor: pointer;
            white-space: nowrap;
            box-sizing: border-box;
            min-width: max-content;
        }
        #${BUTTON_ID}:hover {
            background-color: #2d3748;
        }
        #${LORA_BUTTON_ID} {
            background-color: #6b46c1;
            border-color: #9f7aea;
        }
        #${LORA_BUTTON_ID}:hover {
            background-color: #553c9a;
        }
        
        /* ============================================================
           Manual Wildcard モーダル専用レイアウト
           ============================================================ */
        #${MANUAL_MODAL_ID} {
            display: none;
            flex-direction: column;
            overflow: hidden;
            box-sizing: border-box;
        }
        #${MANUAL_MODAL_ID}.visible {
            display: flex;
        }
        .rpw-manual-footer {
            flex: 0 0 auto;
            display: flex;
            align-items: center;
            justify-content: flex-start;
            width: 100%;
            padding: 10px 16px;
            background-color: #700;
            border-top: 1px solid #4a5568;
            gap: 12px;
            box-sizing: border-box;
        }
        .rpw-manual-footer > div:first-child {
            display: flex;
            align-items: center;
            gap: 8px;
            flex: 1 1 auto;
            min-width: 0;
        }
        #rpw-manual-body {
            flex: 1 1 auto;
            width: 100%;
            min-height: 0;
            overflow-y: auto;
            overflow-x: hidden;
            padding: 12px;
            background-color: #0d1117;
            color: #e2e8f0;
            font-family: monospace;
            font-size: 14px;
            line-height: 1.6;
            box-sizing: border-box;
        }
        #rpw-manual-body::-webkit-scrollbar {
            width: 10px;
        }
        #rpw-manual-body::-webkit-scrollbar-track {
            background: #0d1117;
        }
        #rpw-manual-body::-webkit-scrollbar-thumb {
            background: #4a5568;
            border-radius: 5px;
        }
        .rpw-manual-title {
            font-size: calc(var(--exp-scale, 1) * 16px);
            font-weight: bold;
            color: #ffffff;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }
        #${MANUAL_CHANGE_BTN_ID} {
            flex: 0 0 auto;
            height: calc(var(--exp-scale, 1) * 28px);
            padding: 0 14px;
            background-color: #4299e1;
            color: #ffffff;
            border: 1px solid #63b3ed;
            border-radius: 4px;
            cursor: pointer;
            font-size: calc(var(--exp-scale, 1) * 14px);
            font-weight: bold;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            line-height: 1;
            white-space: nowrap;
            box-sizing: border-box;
        }
        #${MANUAL_CHANGE_BTN_ID}:hover {
            background-color: #fff;
            color: #2c5282
        }
        
        /* モーダル共通 */
        #${MODAL_ID}, #${HELP_MODAL_ID}, #${LORA_MODAL_ID} {
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            width: 50vw;
            height: 60vh;
            max-width: calc(100vw - 40px);
            max-height: calc(100vh - 40px);
            background-color: #1a202c;
            border: 2px solid #4a5568;
            border-radius: 8px;
            box-shadow: 0 10px 40px rgba(0, 0, 0, 0.8);
            display: none;
            flex-direction: column;
            overflow: hidden;
            box-sizing: border-box;
        }
        #${MODAL_ID} { z-index: 25000; }
        #${HELP_MODAL_ID} { z-index: 25100; border-color: #64b5f6; }
        #${LORA_MODAL_ID} { z-index: 25000; border-color: #9f7aea; }
        #${MODAL_ID}.visible,
        #${HELP_MODAL_ID}.visible,
        #${LORA_MODAL_ID}.visible {
            display: flex;
        }

        /* ヘッダー */
        #${MODAL_ID} .rpw-header,
        #${HELP_MODAL_ID} .rpw-header,
        #${LORA_MODAL_ID} .rpw-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            padding: 0px 16px;
            background-color: #2d3748;
            border-bottom: 1px solid #4a5568;
            flex: 0 0 auto;
            gap: 12px;
        }
        #${MODAL_ID} .rpw-header-left,
        #${HELP_MODAL_ID} .rpw-header-left,
        #${LORA_MODAL_ID} .rpw-header-left {
            display: flex;
            align-items: center;
            gap: 8px;
            min-width: 0;
            flex: 1 1 auto;
        }
        #${MODAL_ID} .rpw-title,
        #${HELP_MODAL_ID} .rpw-title,
        #${LORA_MODAL_ID} .rpw-title {
            font-size: calc(var(--exp-scale, 1) * 16px);
            font-weight: bold;
            color: #ffffff;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }

        /* ヘルプボタン */
        #${HELP_BTN_ID} {
            flex: 0 0 auto;
            height: calc(var(--exp-scale, 1) * 28px);
            padding: 0 14px;
            background-color: #4299e1;
            color: #ffffff;
            border: 1px solid #63b3ed;
            border-radius: 4px;
            cursor: pointer;
            font-size: calc(var(--exp-scale, 1) * 16px);
            font-weight: bold;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            line-height: 1;
            white-space: nowrap;
            box-sizing: border-box;
            letter-spacing: 0.05em;
        }
        #${HELP_BTN_ID}:hover {
            background-color: #fff;
            color: #2c5282
        }

        /* 閉じるボタン */
        #${CLOSE_BTN_ID},
        #${HELP_CLOSE_BTN_ID},
        #${LORA_CLOSE_BTN_ID} {
            flex: 0 0 auto;
            width: calc(var(--exp-scale, 1) * 28px);
            height: calc(var(--exp-scale, 1) * 28px);
            padding: 0;
            background-color: #e53e3e;
            color: #ffffff;
            border: none;
            border-radius: 4px;
            cursor: pointer;
            font-size: 18px;
            font-weight: bold;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        #${CLOSE_BTN_ID}:hover,
        #${HELP_CLOSE_BTN_ID}:hover,
        #${LORA_CLOSE_BTN_ID}:hover {
            background-color: #c53030;
        }

        /* テキストエリア（wildcard用） */
        #${TEXTAREA_ID} {
            flex: 1 1 auto;
            width: 100%;
            height: 100%;
            padding: 12px;
            background-color: #0d1117;
            color: #e2e8f0;
            border: none;
            outline: none;
            resize: none;
            font-family: monospace;
            font-size: calc(var(--exp-scale, 1) * 14px);
            line-height: 1.6;
            box-sizing: border-box;
            overflow-y: scroll;
            overflow-x: auto;
            white-space: pre;
            tab-size: 4;
        }
        #${TEXTAREA_ID}::placeholder {
            color: #4a5568;
        }

        /* ヘルプモーダル本文 */
        #${HELP_MODAL_ID} .rpw-help-body {
            flex: 1 1 auto;
            overflow-y: auto;
            padding: 20px 24px;
            background-color: #1a202c;
            color: #e2e8f0;
            font-size: 14px;
            line-height: 1.7;
        }
        #${HELP_MODAL_ID} .rpw-help-body::-webkit-scrollbar {
            width: 12px;
        }
        #${HELP_MODAL_ID} .rpw-help-body::-webkit-scrollbar-track {
            background: #0d1117;
        }
        #${HELP_MODAL_ID} .rpw-help-body::-webkit-scrollbar-thumb {
            background: #4a5568;
            border-radius: 6px;
        }

        .rpw-help-section {
            margin-bottom: 24px;
            padding: 14px 18px;
            background-color: #2d3748;
            border-left: 4px solid #64b5f6;
            border-radius: 4px;
        }
        .rpw-help-section-highlight {
            background-color: #3a2d4d;
            border-left-color: #b794f4;
        }
        .rpw-help-section h3 {
            margin: 0 0 12px 0;
            font-size: 17px;
            color: #64b5f6;
            font-weight: bold;
            border-bottom: 1px solid #4a5568;
            padding-bottom: 6px;
        }
        .rpw-help-section-highlight h3 {
            color: #d6bcfa;
            border-bottom-color: #b794f4;
        }
        .rpw-help-section p { margin: 8px 0; color: #e2e8f0; }
        .rpw-help-section ul { margin: 8px 0; padding-left: 24px; color: #e2e8f0; }
        .rpw-help-section li { margin: 4px 0; }
        .rpw-help-section strong { color: #ffffff; font-weight: bold; }
        .rpw-help-section code {
            background-color: #0d1117;
            color: #fbd38d;
            padding: 1px 6px;
            border-radius: 3px;
            font-family: monospace;
            font-size: 13px;
            border: 1px solid #4a5568;
        }
        .rpw-help-section .rpw-code-block {
            margin: 8px 0;
            padding: 10px 14px;
            background-color: #0d1117;
            color: #aed581;
            border: 1px solid #2d3748;
            border-radius: 4px;
            font-family: monospace;
            font-size: 13px;
            line-height: 1.6;
            white-space: pre-wrap;
            word-break: break-all;
            overflow-x: auto;
        }
        .rpw-example-def,
        .rpw-example-usage,
        .rpw-example-result {
            margin: 8px 0;
        }
        .rpw-example-label {
            display: inline-block;
            font-size: 12px;
            font-weight: bold;
            color: #90cdf4;
            background-color: #2c5282;
            padding: 2px 10px;
            border-radius: 3px;
            margin-bottom: 4px;
        }
        .rpw-example-result .rpw-example-label {
            color: #c6f6d5;
            background-color: #276749;
        }
        .rpw-note {
            margin: 10px 0 0 0;
            padding: 8px 12px;
            background-color: #1a202c;
            border-left: 3px solid #fbd38d;
            color: #fbd38d;
            font-size: 13px;
            border-radius: 3px;
        }

        /* ============================================================
           キャラ推奨LoRA モーダル
           ============================================================ */
        #${LORA_MODAL_ID} .crl-body {
            flex: 1 1 auto;
            display: flex;
            flex-direction: column;
            overflow: hidden;
        }
        #${LORA_MODAL_ID} .crl-top-section {
            flex: 1 1 55%;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            border-bottom: 2px solid #4a5568;
        }
        #${LORA_MODAL_ID} .crl-top-header {
            flex: 0 0 auto;
            padding: 8px 16px;
            background-color: #2d3748;
            color: #d6bcfa;
            font-size: 14px;
            font-weight: bold;
            border-bottom: 1px solid #4a5568;
        }
        #${LORA_MODAL_ID} .crl-list {
            flex: 1 1 auto;
            overflow-y: auto;
            padding: 12px 16px;
            background-color: #1a202c;
        }
        #${LORA_MODAL_ID} .crl-list::-webkit-scrollbar { width: 10px; }
        #${LORA_MODAL_ID} .crl-list::-webkit-scrollbar-track { background: #0d1117; }
        #${LORA_MODAL_ID} .crl-list::-webkit-scrollbar-thumb { background: #4a5568; border-radius: 5px; }

        #${LORA_MODAL_ID} .crl-entry {
            display: flex;
            gap: 8px;
            margin-bottom: 12px;
            padding: 10px;
            background-color: #2d3748;
            border: 1px solid #4a5568;
            border-radius: 6px;
            align-items: stretch;
        }
        #${LORA_MODAL_ID} .crl-entry-fields {
            flex: 1 1 auto;
            display: flex;
            flex-direction: column;
            gap: 6px;
            min-width: 0;
        }
        #${LORA_MODAL_ID} .crl-label {
            display: block;
            font-size: 12px;
            font-weight: bold;
            color: #e2e8f0;
            margin-bottom: 2px;
        }
        #${LORA_MODAL_ID} .crl-label-required {
            color: #fbd38d;
        }
        #${LORA_MODAL_ID} .crl-name,
        #${LORA_MODAL_ID} .crl-url,
        #${LORA_MODAL_ID} .crl-trigger {
            width: 100%;
            padding: 6px 10px;
            background-color: #0d1117;
            color: #ffffff;
            border: 1px solid #4a5568;
            border-radius: 4px;
            font-size: 13px;
            box-sizing: border-box;
            outline: none;
        }
        #${LORA_MODAL_ID} .crl-name:focus,
        #${LORA_MODAL_ID} .crl-url:focus,
        #${LORA_MODAL_ID} .crl-trigger:focus,
        #${LORA_MODAL_ID} .crl-description:focus {
            border-color: #9f7aea;
            box-shadow: 0 0 0 2px rgba(159, 122, 234, 0.3);
        }
        #${LORA_MODAL_ID} .crl-name {
            font-weight: bold;
            font-size: 14px;
            color: #fbd38d;
        }
        #${LORA_MODAL_ID} .crl-description {
            width: 100%;
            min-height: 50px;
            padding: 6px 10px;
            background-color: #0d1117;
            color: #ffffff;
            border: 1px solid #4a5568;
            border-radius: 4px;
            font-size: 13px;
            box-sizing: border-box;
            resize: vertical;
            font-family: inherit;
            outline: none;
        }
        #${LORA_MODAL_ID} .crl-delete {
            flex: 0 0 auto;
            width: 48px;
            padding: 0;
            background-color: #e53e3e;
            color: #ffffff;
            border: 1px solid #c53030;
            border-radius: 4px;
            cursor: pointer;
            font-size: 16px;
            font-weight: bold;
            display: flex;
            align-items: center;
            justify-content: center;
            align-self: stretch;
        }
        #${LORA_MODAL_ID} .crl-delete:hover {
            background-color: #c53030;
        }

        #${LORA_MODAL_ID} .crl-add-row {
            flex: 0 0 auto;
            padding: 8px 16px;
            background-color: #2d3748;
            border-top: 1px solid #4a5568;
            text-align: center;
        }
        #${LORA_ADD_BTN_ID} {
            padding: 8px 24px;
            background-color: #38a169;
            color: #ffffff;
            border: 1px solid #2f855a;
            border-radius: 4px;
            cursor: pointer;
            font-size: 13px;
            font-weight: bold;
        }
        #${LORA_ADD_BTN_ID}:hover {
            background-color: #2f855a;
        }

        #${LORA_MODAL_ID} .crl-help-section {
            flex: 1 1 45%;
            overflow-y: auto;
            padding: 14px 20px;
            background-color: #1a202c;
            color: #e2e8f0;
            font-size: 13px;
            line-height: 1.7;
        }
        #${LORA_MODAL_ID} .crl-help-section::-webkit-scrollbar { width: 10px; }
        #${LORA_MODAL_ID} .crl-help-section::-webkit-scrollbar-track { background: #0d1117; }
        #${LORA_MODAL_ID} .crl-help-section::-webkit-scrollbar-thumb { background: #4a5568; border-radius: 5px; }

        .crl-help-block {
            margin-bottom: 14px;
            padding: 10px 14px;
            background-color: #2d3748;
            border-left: 4px solid #9f7aea;
            border-radius: 4px;
        }
        .crl-help-block h4 {
            margin: 0 0 8px 0;
            font-size: 14px;
            color: #d6bcfa;
            font-weight: bold;
            border-bottom: 1px solid #4a5568;
            padding-bottom: 4px;
        }
        .crl-help-block p { margin: 6px 0; }
        .crl-help-block ul { margin: 6px 0; padding-left: 20px; }
        .crl-help-block li { margin: 3px 0; }
        .crl-help-block strong { color: #ffffff; }
        .crl-help-block code {
            background-color: #0d1117;
            color: #fbd38d;
            padding: 1px 6px;
            border-radius: 3px;
            font-family: monospace;
            font-size: 12px;
            border: 1px solid #4a5568;
        }
        .crl-code-block {
            margin: 6px 0;
            padding: 8px 12px;
            background-color: #0d1117;
            color: #aed581;
            border: 1px solid #2d3748;
            border-radius: 4px;
            font-family: monospace;
            font-size: 12px;
            line-height: 1.5;
            white-space: pre-wrap;
            word-break: break-all;
        }
        .crl-warn {
            margin: 8px 0 0 0;
            padding: 6px 10px;
            background-color: #1a202c;
            border-left: 3px solid #fbd38d;
            color: #fbd38d;
            font-size: 12px;
            border-radius: 3px;
        }
    `;
    document.head.appendChild(style);
}

// ============================================================
// ヘルプ本文 HTML（wildcard）
// ============================================================
function getHelpContentHTML() {
    return `
        <section class="rpw-help-section">
            <h3>${_t('rpw.help.overview.h')}</h3>
            <p>${_t('rpw.help.overview.p')}</p>
        </section>

        <section class="rpw-help-section">
            <h3>${_t('rpw.help.syntax.h')}</h3>
            <pre class="rpw-code-block">${_t('rpw.help.syntax.code')}</pre>
            <ul>
                <li>${_t('rpw.help.syntax.li1')}</li>
                <li>${_t('rpw.help.syntax.li2')}</li>
                <li>${_t('rpw.help.syntax.li3')}</li>
                <li>${_t('rpw.help.syntax.li4')}</li>
            </ul>
        </section>

        <section class="rpw-help-section">
            <h3>${_t('rpw.help.ex1.h')}</h3>
            <div class="rpw-example-def">
                <div class="rpw-example-label">${_t('rpw.help.label.def')}</div>
                <pre class="rpw-code-block">color1? = black,brown,orange,yellow,pink</pre>
            </div>
            <div class="rpw-example-usage">
                <div class="rpw-example-label">${_t('rpw.help.label.lore_prompt')}</div>
                <pre class="rpw-code-block">1girl,color1? hair, miniskirt,</pre>
            </div>
            <div class="rpw-example-result">
                <div class="rpw-example-label">${_t('rpw.help.label.result')}</div>
                <pre class="rpw-code-block">1girl,black hair, miniskirt,
1girl,brown hair, miniskirt,
1girl,pink hair, miniskirt,</pre>
            </div>
        </section>

        <section class="rpw-help-section rpw-help-section-highlight">
            <h3>${_t('rpw.help.ex2.h')}</h3>
            <p>${_t('rpw.help.ex2.p')}</p>
            <div class="rpw-example-usage">
                <div class="rpw-example-label">${_t('rpw.help.label.prompt')}</div>
                <pre class="rpw-code-block">color1? hair, color1? eyes, 1girl</pre>
            </div>
            <div class="rpw-example-result">
                <div class="rpw-example-label">${_t('rpw.help.ex2.result_label')}</div>
                <pre class="rpw-code-block">pink hair, pink eyes, 1girl
brown hair, brown eyes, 1girl</pre>
            </div>
            <p class="rpw-note">${_t('rpw.help.ex2.note')}</p>
        </section>

        <section class="rpw-help-section">
            <h3>${_t('rpw.help.ex3.h')}</h3>
            <p>${_t('rpw.help.ex3.p')}</p>
            <div class="rpw-example-def">
                <div class="rpw-example-label">${_t('rpw.help.label.def')}</div>
                <pre class="rpw-code-block">style? = "soft, pastel", "sharp, realistic"</pre>
            </div>
        </section>

        <section class="rpw-help-section">
            <h3>${_t('rpw.help.notes.h')}</h3>
            <ul>
                <li>${_t('rpw.help.notes.li1')}</li>
                <li>${_t('rpw.help.notes.li2')}</li>
                <li>${_t('rpw.help.notes.li3')}</li>
                <li>${_t('rpw.help.notes.li4')}</li>
                <li>${_t('rpw.help.notes.li5')}</li>
                <li>${_t('rpw.help.notes.li6')}</li>
            </ul>
        </section>
    `;
}

// ============================================================
// キャラ推奨LoRA ヘルプ本文 HTML
// ============================================================
function getLoraHelpHTML() {
    return `
        <div class="crl-help-block">
            <h4>${_t('crl.help.what.h')}</h4>
            <p>${_t('crl.help.what.p')}</p>
        </div>

        <div class="crl-help-block">
            <h4>${_t('crl.help.place.h')}</h4>
            <p>${_t('crl.help.place.p')}</p>
            <ul>
                <li>${_t('crl.help.place.li1')}</li>
                <li>${_t('crl.help.place.li2')}</li>
                <li>${_t('crl.help.place.li3')}</li>
            </ul>
            <p class="crl-warn">${_t('crl.help.place.warn')}</p>
        </div>

        <div class="crl-help-block">
            <h4>${_t('crl.help.write.h')}</h4>
            <p>${_t('crl.help.write.p1')}</p>
            <pre class="crl-code-block">&lt;lora:${_t('crl.help.write.syntax_name')}:${_t('crl.help.write.syntax_strength')}&gt;</pre>
            <p>${_t('crl.help.write.example')}</p>
            <pre class="crl-code-block">&lt;lora:myCharacterLora.safetensors:0.8&gt; 1girl, school uniform</pre>
            <p>${_t('crl.help.write.p2')}</p>
        </div>

        <div class="crl-help-block">
            <h4>${_t('crl.help.trigger.h')}</h4>
            <p>${_t('crl.help.trigger.p')}</p>
            <pre class="crl-code-block">&lt;lora:myLora:0.8&gt;, myStyle, 1girl</pre>
        </div>

        <div class="crl-help-block">
            <h4>${_t('crl.help.strength.h')}</h4>
            <ul>
                <li>${_t('crl.help.strength.li1')}</li>
                <li>${_t('crl.help.strength.li2')}</li>
                <li>${_t('crl.help.strength.li3')}</li>
                <li>${_t('crl.help.strength.li4')}</li>
            </ul>
        </div>

        <div class="crl-help-block">
            <h4>${_t('crl.help.compat.h')}</h4>
            <p>${_t('crl.help.compat.p')}</p>
            <p class="crl-warn">${_t('crl.help.compat.warn')}</p>
        </div>

        <div class="crl-help-block">
            <h4>${_t('crl.help.multi.h')}</h4>
            <p>${_t('crl.help.multi.p1')}</p>
            <pre class="crl-code-block">&lt;lora:styleA:0.7&gt; &lt;lora:styleB:0.5&gt; 1girl, ...</pre>
            <p>${_t('crl.help.multi.p2')}</p>
        </div>

        <div class="crl-help-block">
            <h4>${_t('crl.help.verify.h')}</h4>
            <ul>
                <li>${_t('crl.help.verify.li1')}</li>
                <li>${_t('crl.help.verify.li2')}</li>
                <li>${_t('crl.help.verify.li3')}</li>
                <li>${_t('crl.help.verify.li4')}</li>
            </ul>
        </div>
    `;
}

// ============================================================
// メインモーダル生成（wildcard）
// ============================================================
function ensureModal() {
    let modal = document.getElementById(MODAL_ID);
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = MODAL_ID;

    const header = document.createElement('div');
    header.className = 'rpw-header';

    const headerLeft = document.createElement('div');
    headerLeft.className = 'rpw-header-left';

    const title = document.createElement('div');
    title.className = 'rpw-title';
    title.textContent = _t('rpw.title');
    headerLeft.appendChild(title);

    const helpBtn = document.createElement('button');
    helpBtn.id = HELP_BTN_ID;
    helpBtn.type = 'button';
    helpBtn.textContent = _t('rpw.help_btn');
    helpBtn.title = _t('rpw.help_btn_title');
    helpBtn.addEventListener('click', () => openHelpModal());
    headerLeft.appendChild(helpBtn);

    header.appendChild(headerLeft);

    const closeBtn = document.createElement('button');
    closeBtn.id = CLOSE_BTN_ID;
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    closeBtn.title = _t('rpw.close_title');
    closeBtn.addEventListener('click', () => closeModal());
    header.appendChild(closeBtn);

    modal.appendChild(header);

    const textarea = document.createElement('textarea');
    textarea.id = TEXTAREA_ID;
    textarea.spellcheck = false;
    textarea.placeholder = _t('rpw.placeholder');
    textarea.addEventListener('input', () => {
        const charName = _currentCharName;
        if (!charName) return;
        const rawText = textarea.value;
        const wildcards = parseWildcardText(rawText);
        saveWildcardsForChar(charName, rawText, wildcards);
    });
    modal.appendChild(textarea);

    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });

    document.body.appendChild(modal);
    return modal;
}

// ============================================================
// ヘルプモーダル生成（wildcard）
// ============================================================
function ensureHelpModal() {
    let modal = document.getElementById(HELP_MODAL_ID);
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = HELP_MODAL_ID;

    // ★ ヘルプは通常Wildcardの子ウィンドウとして扱う。
    //   外部の「外側クリックで閉じる」処理から見ても
    //   独立した有効ウィンドウになるように属性を付与する。
    modal.setAttribute('data-stj-external-window', '1');
    modal.setAttribute('data-stj-outside-close-bound', '1');
    modal.setAttribute('data-stj-child-modal', '1');

    const header = document.createElement('div');
    header.className = 'rpw-header';

    const headerLeft = document.createElement('div');
    headerLeft.className = 'rpw-header-left';

    const title = document.createElement('div');
    title.className = 'rpw-title';
    title.textContent = _t('rpw.help_title');
    headerLeft.appendChild(title);

    header.appendChild(headerLeft);

    const closeBtn = document.createElement('button');
    closeBtn.id = HELP_CLOSE_BTN_ID;
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    closeBtn.title = _t('rpw.close_title');
    closeBtn.addEventListener('click', () => closeHelpModal());
    header.appendChild(closeBtn);

    modal.appendChild(header);

    const body = document.createElement('div');
    body.className = 'rpw-help-body';
    body.innerHTML = getHelpContentHTML();
    modal.appendChild(body);

    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeHelpModal();
    });

    // ★ ヘルプ内のクリックを外側クリック判定へ伝播させない。
    ['pointerdown', 'mousedown', 'click'].forEach(evtName => {
        modal.addEventListener(evtName, (e) => {
            e.stopPropagation();
        }, false);
    });

    document.body.appendChild(modal);
    return modal;
}

// ============================================================
// ★ 追加: キャラ推奨LoRA モーダル
// ============================================================
function ensureLoraModal() {
    let modal = document.getElementById(LORA_MODAL_ID);
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = LORA_MODAL_ID;

    const header = document.createElement('div');
    header.className = 'rpw-header';

    const headerLeft = document.createElement('div');
    headerLeft.className = 'rpw-header-left';

    const title = document.createElement('div');
    title.className = 'rpw-title';
    title.textContent = getLoraModalTitle();
    headerLeft.appendChild(title);

    header.appendChild(headerLeft);

    const closeBtn = document.createElement('button');
    closeBtn.id = LORA_CLOSE_BTN_ID;
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    closeBtn.title = _t('rpw.close_title');
    closeBtn.addEventListener('click', () => closeLoraModal());
    header.appendChild(closeBtn);

    modal.appendChild(header);

    const body = document.createElement('div');
    body.className = 'crl-body';

    // ── 上部: 推奨LoRA入力エリア ──
    const topSection = document.createElement('div');
    topSection.className = 'crl-top-section';

    const topHeader = document.createElement('div');
    topHeader.className = 'crl-top-header';
    topHeader.textContent = _t('crl.top_header');
    topSection.appendChild(topHeader);

    const list = document.createElement('div');
    list.className = 'crl-list';
    list.id = LORA_LIST_ID;
    topSection.appendChild(list);

    const addRow = document.createElement('div');
    addRow.className = 'crl-add-row';

    const addBtn = document.createElement('button');
    addBtn.id = LORA_ADD_BTN_ID;
    addBtn.type = 'button';
    addBtn.textContent = _t('crl.add');
    addBtn.addEventListener('click', () => addLoraEntry());
    addRow.appendChild(addBtn);

    topSection.appendChild(addRow);
    body.appendChild(topSection);

    // ── 下部: LoRA使用法ヘルプ ──
    const helpSection = document.createElement('div');
    helpSection.className = 'crl-help-section';
    helpSection.innerHTML = getLoraHelpHTML();
    body.appendChild(helpSection);

    modal.appendChild(body);

    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeLoraModal();
    });

    document.body.appendChild(modal);
    return modal;
}

// ============================================================
// ★ Manual Wildcard モーダル
// ============================================================
function ensureManualModal() {
    let modal = document.getElementById(MANUAL_MODAL_ID);
    if (modal) return modal;
    
    modal = document.createElement('div');
    modal.id = MANUAL_MODAL_ID;
    
    // ★ ヘッダー（タイトル + change ボタン）
    const header = document.createElement('div');
    header.className = 'rpw-manual-header';
    header.style.cssText = `
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0px 16px;
        background-color: #a00;
        border-bottom: 1px solid #4a5568;
        gap: 12px;
    `;
    
    const headerLeft = document.createElement('div');
    headerLeft.style.cssText = `
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1 1 auto;
    `;
    
    const title = document.createElement('div');
    title.className = 'rpw-manual-title';
    title.textContent = 'Manual Wildcard';
    title.style.cssText = `
        font-size: calc(var(--exp-scale, 1) * 16px);
        font-weight: bold;
        color: #ffffff;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    `;
    headerLeft.appendChild(title);
    
    const changeBtn = document.createElement('button');
    changeBtn.id = MANUAL_CHANGE_BTN_ID;
    changeBtn.type = 'button';
    changeBtn.textContent = 'change';
    changeBtn.title = 'すべての Manual Wildcard をランダムに変更';
    changeBtn.style.cssText = `
        flex: 0 0 auto;
        height: calc(var(--exp-scale, 1) * 28px);
        padding: 0 14px;
        background-color: #4299e1;
        color: #ffffff;
        border: 1px solid #63b3ed;
        border-radius: 4px;
        cursor: pointer;
        font-size: calc(var(--exp-scale, 1) * 14px);
        font-weight: bold;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        line-height: 1;
        white-space: nowrap;
        box-sizing: border-box;
    `;
    changeBtn.addEventListener('mouseenter', () => {
        changeBtn.style.backgroundColor = '#fff';
        changeBtn.style.color = '#2c5282';
    });
    changeBtn.addEventListener('mouseleave', () => {
        changeBtn.style.backgroundColor = '#4299e1';
        changeBtn.style.color = '#fff';
    });
    changeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        console.log(LOG, 'change ボタンがクリックされました');
        changeAllManualWildcards();
    });
    headerLeft.appendChild(changeBtn);
    
    header.appendChild(headerLeft);
    modal.appendChild(header);
    
    // ★ 本文（スクロール可能なカードリスト）
    const body = document.createElement('div');
    body.id = 'rpw-manual-body';
    body.className = 'rpw-manual-body';
    body.style.cssText = `
        flex: 1 1 auto;
        overflow-y: auto;
        overflow-x: hidden;
        padding: 6px;
        background-color: #0d1117;
        color: #e2e8f0;
        font-family: monospace;
        font-size: calc(var(--exp-scale, 1) * 14px);
        line-height: 1.0;
        min-height: 0;
        box-sizing: border-box;
    `;
    modal.appendChild(body);
    
    // モーダル背景クリックでは閉じない
    modal.addEventListener('click', (e) => {
        if (e.target === modal) {
            e.stopPropagation();
            e.preventDefault();
        }
    });
    
    document.body.appendChild(modal);
    console.log(LOG, 'Manual Wildcard モーダルを生成しました');
    return modal;
}

// ============================================================
// ★ 値の表示部分だけを更新（DOM 再構築なし）
//   input 入力中にフォーカスを維持するため、完全再描画を避ける
// ============================================================
function updateValuesDisplayOnly() {
    const modal = document.getElementById(MANUAL_MODAL_ID);
    if (!modal) return;
    const charName = _currentManualCharName || getCurrentCharName();
    if (!charName) return;
    
    const manualData = loadManualWildcardsForChar(charName);
    const wildcards = manualData.wildcards || {};
    const selected = manualData.selected || {};
    
    const cards = modal.querySelectorAll('.rpw-manual-card');
    cards.forEach(card => {
        const keyLabel = card.querySelector('.rpw-manual-key');
        if (!keyLabel) return;
        const key = keyLabel.textContent;
        const values = wildcards[key] || [];
        const currentSelected = selected[key] || values[0] || '';
        
        const valuesDiv = card.querySelector('.rpw-manual-values');
        if (!valuesDiv) return;
        
        valuesDiv.innerHTML = '';
        if (values.length === 0) {
            valuesDiv.innerHTML = '<span style="color:#718096;font-style:italic;">(値が未設定)</span>';
        } else {
            values.forEach((v, idx) => {
                const span = document.createElement('span');
                if (v === currentSelected) {
                    span.style.cssText = 'background-color: #d69e2e; color: #000; padding: 2px 6px; border-radius: 3px; font-weight: bold; display: inline-block; margin: 1px 2px;';
                    span.textContent = v;
                } else {
                    span.style.cssText = 'display: inline-block; margin: 1px 2px;';
                    span.textContent = v;
                }
                valuesDiv.appendChild(span);
                if (idx < values.length - 1) {
                    valuesDiv.appendChild(document.createTextNode(', '));
                }
            });
        }
    });
}

// ============================================================
// ★ rawText から指定キーの行を削除するヘルパー
// ============================================================
// random_prompt_wildcard.js 内の removeLineFromRawText 関数を以下のように置き換え

function removeLineFromRawText(rawText, keyToRemove) {
    const lines = (rawText || '').split(/\r?\n/);
    // ★ 追加: 削除対象のキーも正規化
    const normalizedKeyToRemove = keyToRemove.replace(/[？]/g, '?');
    const newLines = lines.filter(line => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return true;
        const m = trimmed.match(/^([^=]+?)\s*=\s*(.*)$/);
        if (m) {
            // ★ 追加: キー名を正規化して比較
            const normalizedKey = m[1].trim().replace(/[？]/g, '?');
            if (normalizedKey === normalizedKeyToRemove) return false;
        }
        return true;
    });
    return newLines.join('\n');
}

function renderManualWildcardList() {
    const modal = document.getElementById(MANUAL_MODAL_ID);
    if (!modal) return;
    const body = modal.querySelector('#rpw-manual-body');
    if (!body) return;
    
    const charName = _currentManualCharName || getCurrentCharName();
    if (!charName) {
        body.innerHTML = '<div style="color:#a0aec0;padding:20px;text-align:center;">キャラクターが選択されていません</div>';
        return;
    }
    
    const manualData = loadManualWildcardsForChar(charName);
    const wildcards = manualData.wildcards || {};
    const selected = manualData.selected || {};
    
    // ?? キーのみ抽出し、全角/半角の正規化後に重複を排除する。
    // 同じ表示名のキーが複数あってもカードは1枚だけにする。
    const manualKeyMap = new Map();
    for (const rawKey of Object.keys(wildcards)) {
        const canonical = String(rawKey).replace(/[？]/g, '?').trim();
        if (!canonical.endsWith('??')) continue;
        if (!manualKeyMap.has(canonical)) {
            manualKeyMap.set(canonical, rawKey);
        }
    }
    const manualKeys = [...manualKeyMap.keys()].sort();
    
    body.innerHTML = '';
    
    if (manualKeys.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'color:#a0aec0;padding:20px;text-align:center;';
        empty.innerHTML = 'Manual Wildcard (??) が定義されていません<br><span style="font-size:12px;color:#718096;">下の「＋ 新しい Manual Wildcard を追加」ボタンから追加してください</span>';
        body.appendChild(empty);
    }

    // ★ 各 ?? キーごとに1行のカードを生成
    for (const key of manualKeys) {
        const actualKey = manualKeyMap.get(key) || key;
        const values = wildcards[actualKey] || [];
        const currentSelected = selected[actualKey] || values[0] || '';

        const row = document.createElement('div');
        row.style.cssText = `
            display: flex;
            align-items: center;
            gap: 8px;
            margin-bottom: -6px;
            padding: 0px 12px;
            border: 0px solid #4a5568;
            border-left: 0px solid #d69e2e;
            border-radius: 0px;
        `;

        // キー名
        const keyLabel = document.createElement('span');
        keyLabel.className = 'rpw-manual-key';
        keyLabel.textContent = key;
        keyLabel.style.cssText = `
            color: #90cdf4;
            font-weight: bold;
            font-size: calc(var(--exp-scale, 1) * 14px);
            white-space: nowrap;
            min-width: 80px;
            flex: 0 0 auto;
        `;
        row.appendChild(keyLabel);
        
        // 値の表示（クリックで編集）
        const valuesDisplay = document.createElement('span');
        valuesDisplay.className = 'rpw-manual-values-display';
        valuesDisplay.style.cssText = `
            flex: 1;
            color: #e2e8f0;
            word-break: break-word;
            cursor: pointer;
            padding: 4px 8px;
            border-radius: 3px;
            transition: background-color 0.15s ease;
            min-width: 0;
            font-size: calc(var(--exp-scale, 1) * 14px);
        `;
        valuesDisplay.title = 'クリックして編集';
        
        // ホバー効果
        valuesDisplay.addEventListener('mouseenter', () => {
            valuesDisplay.style.backgroundColor = '#2d3748';
        });
        valuesDisplay.addEventListener('mouseleave', () => {
            valuesDisplay.style.backgroundColor = 'transparent';
        });
        
        // 値を強調表示付きで表示
        if (values.length === 0) {
            valuesDisplay.innerHTML = '<span style="color:#718096;font-style:italic;">(値が未設定)</span>';
        } else {
            values.forEach((v, idx) => {
                const span = document.createElement('span');
                if (v === currentSelected) {
                    // 選択中の単語を黄色背景で強調
                    span.style.cssText = 'background-color: #d69e2e; color: #000; padding: 2px 6px; border-radius: 3px; font-weight: bold; display: inline-block; margin: 1px 2px;';
                    span.textContent = v;
                } else {
                    span.style.cssText = 'display: inline-block; margin: 1px 2px;';
                    span.textContent = v;
                }
                valuesDisplay.appendChild(span);
                if (idx < values.length - 1) {
                    valuesDisplay.appendChild(document.createTextNode(', '));
                }
            });
        }
        
        // クリックで編集モード
        valuesDisplay.addEventListener('click', () => {
            // input[type="text"]に置き換え
            const editInput = document.createElement('input');
            editInput.type = 'text';
            editInput.className = 'rpw-manual-edit-input';
            editInput.value = values.join(', ');
            editInput.style.cssText = `
                flex: 1;
                padding: 4px 8px;
                background-color: #0d1117;
                color: #e2e8f0;
                border: 1px solid #63b3ed;
                border-radius: 3px;
                font-family: monospace;
                font-size: 14px;
                outline: none;
                box-sizing: border-box;
                min-width: 0;
            `;
            
            valuesDisplay.replaceWith(editInput);
            editInput.focus();
            // ★ 全選択ではなくカーソルを末尾に移動（複数選択問題を防止）
            editInput.setSelectionRange(editInput.value.length, editInput.value.length);
            
            // blurで保存
            const saveAndRestore = () => {
                const newValues = editInput.value.split(',').map(v => v.trim()).filter(Boolean);
                const currentData = loadManualWildcardsForChar(charName);
                const newWildcards = { ...currentData.wildcards, [key]: newValues };
                const newSelected = { ...currentData.selected };
                
                // 選択値が新しい値のリストに存在しない場合は先頭にリセット
                if (newValues.length === 0 || !newValues.includes(newSelected[key])) {
                    newSelected[key] = newValues[0] || '';
                }
                
                // rawText を再構築
                const newRawText = rebuildManualRawText(currentData.rawText, key, newValues);
                saveManualWildcardsForChar(charName, newRawText, newWildcards, newSelected);
                renderManualWildcardList();
            };
            editInput.addEventListener('input', () => {
                const newValues = editInput.value.split(',').map(v => v.trim()).filter(Boolean);
                const currentData = loadManualWildcardsForChar(charName);
                const newWildcards = { ...currentData.wildcards, [key]: newValues };
                const newSelected = { ...currentData.selected };
                
                if (newValues.length === 0 || !newValues.includes(newSelected[key])) {
                    newSelected[key] = newValues[0] || '';
                }
                
                const newRawText = rebuildManualRawText(currentData.rawText, key, newValues);
                saveManualWildcardsForChar(charName, newRawText, newWildcards, newSelected);
                
                // ★ 重要: DOM を再構築せず、値の表示部分だけを更新
                updateValuesDisplayOnly();
            });

            editInput.addEventListener('blur', async () => {
                const newValues = editInput.value.split(',').map(v => v.trim()).filter(Boolean);
                const currentData = loadManualWildcardsForChar(charName);
                const newWildcards = { ...currentData.wildcards, [key]: newValues };
                const newSelected = { ...currentData.selected };
                if (newValues.length === 0 || !newValues.includes(newSelected[key])) {
                    newSelected[key] = newValues[0] || '';
                }
                const newRawText = rebuildManualRawText(currentData.rawText, key, newValues);
                await saveManualWildcardsForChar(charName, newRawText, newWildcards, newSelected);
            });
            
            // Enterで保存、Escapeでキャンセル
            editInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    editInput.blur();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    renderManualWildcardList(); // 編集をキャンセル
                }
            });
        });
        
        row.appendChild(valuesDisplay);
        
        // ❌削除ボタン
        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.textContent = '✕';
        deleteBtn.title = `Manual Wildcard "${key}" を削除`;
        deleteBtn.style.cssText = `
            flex: 0 0 auto;
            width: 28px;
            height: 28px;
            padding: 0;
            background-color: #e53e3e;
            color: #ffffff;
            border: 1px solid #c53030;
            border-radius: 4px;
            cursor: pointer;
            font-size: 16px;
            font-weight: bold;
            display: flex;
            align-items: center;
            justify-content: center;
        `;
        deleteBtn.addEventListener('mouseenter', () => {
            deleteBtn.style.backgroundColor = '#c53030';
        });
        deleteBtn.addEventListener('mouseleave', () => {
            deleteBtn.style.backgroundColor = '#e53e3e';
        });

        deleteBtn.addEventListener('click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!confirm(`Manual Wildcard "${key}" を削除しますか？\nこの操作は取り消せません。`)) return;
            
            const ctx = getSTContext();
            const charFromList = ctx?.characters?.[ctx?.characterId];
            const charFromContext = ctx?.character;
            
            console.log(LOG, `🗑️ Manual Wildcard 削除開始: "${key}"`, {
                charFromList_data: charFromList?.data?.extensions?.[MANUAL_NAMESPACE],
                charFromContext_data: charFromContext?.data?.extensions?.[MANUAL_NAMESPACE],
                sameObject: charFromList === charFromContext,
            });
            
            const currentData = loadManualWildcardsForChar(charName);
            const newWildcards = { ...currentData.wildcards };
            const newSelected = { ...currentData.selected };

            const canonicalToDelete = String(key).replace(/[？]/g, '?').trim();
            for (const actualKey of Object.keys(newWildcards)) {
                if (String(actualKey).replace(/[？]/g, '?').trim() === canonicalToDelete) {
                    delete newWildcards[actualKey];
                    delete newSelected[actualKey];
                    _markManualKeyDeleted(charName, actualKey);
                }
            }
            _markManualKeyDeleted(charName, canonicalToDelete);

            const newRawText = removeLineFromRawText(currentData.rawText, canonicalToDelete);
            console.log(LOG, `📝 新しい rawText:`, newRawText);
            
            // ★ async/await を使用
            const success = await saveManualWildcardsForChar(charName, newRawText, newWildcards, newSelected);
            if (success) {
                console.log(LOG, `✅ 削除と保存に成功しました`);
            } else {
                console.warn(LOG, `❌ 削除または保存に失敗しました`);
            }
            
            console.log(LOG, `🔍 削除後の状態:`, {
                charFromList_data: charFromList?.data?.extensions?.[MANUAL_NAMESPACE],
                charFromContext_data: charFromContext?.data?.extensions?.[MANUAL_NAMESPACE],
            });
            
            renderManualWildcardList();
        });
        row.appendChild(deleteBtn);
        
        body.appendChild(row);
    }
    
    // ★ 新規キー追加ボタン
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.textContent = '＋ New Manual Wildcard Add';
    addBtn.style.cssText = `
        display: block;
        margin: 16px auto 8px auto;
        padding: 8px 20px;
        background-color: #38a169;
        color: #ffffff;
        border: 1px solid #2f855a;
        border-radius: 4px;
        cursor: pointer;
        font-size: calc(var(--exp-scale, 1) * 14px);
        font-weight: bold;
    `;
    addBtn.addEventListener('mouseenter', () => {
        addBtn.style.backgroundColor = '#2f855a';
    });
    addBtn.addEventListener('mouseleave', () => {
        addBtn.style.backgroundColor = '#38a169';
    });
    addBtn.addEventListener('click', () => {
        const keyName = prompt('Enter New Manual Wildcard Name\n(for example: color2??)');
        if (!keyName) return;
        const trimmed = keyName.trim().replace(/[？]/g, '?');
        if (!trimmed) return;
        if (!trimmed.endsWith('??')) {
            alert('Name must ends with ??\nfor example: color2??');
            return;
        }
        const currentData = loadManualWildcardsForChar(charName);

        // ★ 全角/半角を正規化した上で同名キーを禁止する
        const exists = Object.keys(currentData.wildcards || {}).some(
            k => String(k).replace(/[？]/g, '?').trim() === trimmed
        );
        if (exists) {
            alert(`キー "${trimmed}" は既に存在します`);
            return;
        }
        const defaultValues = ['value1', 'value2'];
        const newWildcards = { ...currentData.wildcards, [trimmed]: defaultValues };
        const newSelected = { ...currentData.selected, [trimmed]: defaultValues[0] };
        const newRawText = rebuildManualRawText(currentData.rawText, trimmed, defaultValues);

        // ★ 過去に削除した同名キーのトゥームストーンを解除する。
        //   これをしないと、新規作成したキーが削除済みとして除外され、
        //   保存は成功しているのに一覧へ表示されない。
        _unmarkManualKeyDeleted(charName, trimmed);

        saveManualWildcardsForChar(charName, newRawText, newWildcards, newSelected);
        renderManualWildcardList();
    });
    body.appendChild(addBtn);
}

function rebuildManualRawText(rawText, changedKey, newValues) {
    const lines = (rawText || '').split(/\r?\n/);
    const newLines = [];
    let found = false;
    // ★ 追加: 変更対象のキーも正規化
    const normalizedChangedKey = changedKey.replace(/[？]/g, '?');
    
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) {
            newLines.push(line);
            continue;
        }
        const m = trimmed.match(/^([^=]+?)\s*=\s*(.*)$/);
        if (m) {
            // ★ 追加: キー名を正規化して比較
            const normalizedKey = m[1].trim().replace(/[？]/g, '?');
            if (normalizedKey === normalizedChangedKey) {
                newLines.push(`${normalizedChangedKey} = ${newValues.join(', ')}`);
                found = true;
                continue;
            }
        }
        newLines.push(line);
    }
    if (!found) {
        newLines.push(`${normalizedChangedKey} = ${newValues.join(', ')}`);
    }
    return newLines.join('\n');
}

function changeAllManualWildcards() {
    const charName = _currentManualCharName || getCurrentCharName();
    if (!charName) {
        console.warn(LOG, 'Manual Wildcard: キャラクターが選択されていません');
        return;
    }
    
    // ★ 修正: textarea を参照せず、loadManualWildcardsForChar() から直接読み込む
    const manualData = loadManualWildcardsForChar(charName);
    const wildcards = manualData.wildcards || {};
    const newSelected = { ...manualData.selected };
    
    let changed = false;
    for (const key of Object.keys(wildcards)) {
        if (!key.endsWith('??')) continue;
        
        const values = wildcards[key];
        if (values.length === 0) continue;
        
        const currentVal = newSelected[key] || values[0];
        // 現在の値を除いた候補からランダム選択
        let candidates = values.filter(v => v !== currentVal);
        if (candidates.length === 0) candidates = values;
        
        const newVal = candidates[Math.floor(Math.random() * candidates.length)];
        if (newVal !== currentVal) {
            newSelected[key] = newVal;
            changed = true;
            console.log(LOG, `Manual Wildcard 変更: ${key} = ${newVal}`);
        }
    }
    
    if (changed) {
        saveManualWildcardsForChar(charName, manualData.rawText, wildcards, newSelected);
        console.log(LOG, 'Manual Wildcard を変更:', newSelected);
    }
    
    // ★ 重要: 完全な再描画で新しい選択値を強調表示
    renderManualWildcardList();
}

function openManualModal() {
    const charName = getCurrentCharName();
    if (!charName) {
        console.warn(LOG, 'Manual Wildcard: キャラクターが選択されていません');
        return;
    }
    _currentManualCharName = charName;
    const modal = ensureManualModal();
    renderManualWildcardList();
    modal.classList.add('visible');
}

function closeManualModal() {
    const modal = document.getElementById(MANUAL_MODAL_ID);
    if (modal) modal.classList.remove('visible');
    _currentManualCharName = null;
}

// ============================================================
// ★ 追加: LoRAエントリ行の生成
// ============================================================
function createLoraEntryRow(entry, index) {
    const row = document.createElement('div');
    row.className = 'crl-entry';
    row.dataset.index = String(index);

    const fields = document.createElement('div');
    fields.className = 'crl-entry-fields';

    // ① Lora名
    const nameLabel = document.createElement('label');
    nameLabel.className = 'crl-label crl-label-required';
    nameLabel.textContent = _t('crl.label.name');
    fields.appendChild(nameLabel);

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'crl-name';
    nameInput.placeholder = _t('crl.ph.name');
    nameInput.value = entry.name || '';
    nameInput.addEventListener('input', () => {
        entry.name = nameInput.value;
        saveCurrentLoras();
    });
    fields.appendChild(nameInput);

    // ② ダウンロードURL
    const urlLabel = document.createElement('label');
    urlLabel.className = 'crl-label';
    urlLabel.textContent = _t('crl.label.url');
    fields.appendChild(urlLabel);

    const urlInput = document.createElement('input');
    urlInput.type = 'text';
    urlInput.className = 'crl-url';
    urlInput.placeholder = _t('crl.ph.url');
    urlInput.value = entry.downloadUrl || '';
    urlInput.addEventListener('input', () => {
        entry.downloadUrl = urlInput.value;
        saveCurrentLoras();
    });
    fields.appendChild(urlInput);

    // ③ トリガーワード
    const triggerLabel = document.createElement('label');
    triggerLabel.className = 'crl-label';
    triggerLabel.textContent = _t('crl.label.trigger');
    fields.appendChild(triggerLabel);

    const triggerInput = document.createElement('input');
    triggerInput.type = 'text';
    triggerInput.className = 'crl-trigger';
    triggerInput.placeholder = _t('crl.ph.trigger');
    triggerInput.value = entry.triggerWords || '';
    triggerInput.addEventListener('input', () => {
        entry.triggerWords = triggerInput.value;
        saveCurrentLoras();
    });
    fields.appendChild(triggerInput);

    // ④ 説明
    const descLabel = document.createElement('label');
    descLabel.className = 'crl-label';
    descLabel.textContent = _t('crl.label.desc');
    fields.appendChild(descLabel);

    const descInput = document.createElement('textarea');
    descInput.className = 'crl-description';
    descInput.placeholder = _t('crl.ph.desc');
    descInput.value = entry.description || '';
    descInput.addEventListener('input', () => {
        entry.description = descInput.value;
        saveCurrentLoras();
    });
    fields.appendChild(descInput);

    row.appendChild(fields);

    // 削除ボタン（右端）
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'crl-delete';
    delBtn.textContent = '✕';
    delBtn.title = _t('crl.delete_title');
    delBtn.addEventListener('click', () => {
        if (!confirm(_t('crl.delete_confirm'))) return;
        const charName = _currentLoraCharName;
        if (!charName) return;

        const loras = loadLorasForChar(charName);
        loras.splice(index, 1);
        saveLorasForChar(charName, loras);
        renderLoraEntries();
        console.log(`${LOG} LoRA ${index} を削除`);
    });
    row.appendChild(delBtn);

    return row;
}

function renderLoraEntries() {
    const modal = document.getElementById(LORA_MODAL_ID);
    if (!modal) return;
    const list = modal.querySelector('#' + LORA_LIST_ID);
    if (!list) return;

    list.innerHTML = '';

    const charName = _currentLoraCharName;
    if (!charName) {
        const empty = document.createElement('div');
        empty.style.cssText = 'color: #a0aec0; text-align: center; padding: 20px;';
        empty.textContent = _t('crl.no_char');
        list.appendChild(empty);
        return;
    }

    const loras = loadLorasForChar(charName);
    if (loras.length === 0) {
        const empty = document.createElement('div');
        empty.style.cssText = 'color: #a0aec0; text-align: center; padding: 20px; font-size: 13px;';
        empty.textContent = _t('crl.empty');
        list.appendChild(empty);
        return;
    }

    loras.forEach((entry, idx) => {
        const row = createLoraEntryRow(entry, idx);
        list.appendChild(row);
    });
}

function addLoraEntry() {
    const charName = _currentLoraCharName;
    if (!charName) return;

    const loras = loadLorasForChar(charName);
    loras.push({ name: '', downloadUrl: '', triggerWords: '', description: '' });
    saveLorasForChar(charName, loras);
    renderLoraEntries();

    // 追加した行までスクロール
    const modal = document.getElementById(LORA_MODAL_ID);
    if (modal) {
        const list = modal.querySelector('#' + LORA_LIST_ID);
        if (list) {
            setTimeout(() => {
                list.scrollTop = list.scrollHeight;
            }, 30);
        }
    }
}

function saveCurrentLoras() {
    const charName = _currentLoraCharName;
    if (!charName) return;

    const modal = document.getElementById(LORA_MODAL_ID);
    if (!modal) return;
    const list = modal.querySelector('#' + LORA_LIST_ID);
    if (!list) return;

    const rows = list.querySelectorAll('.crl-entry');
    const loras = [];
    rows.forEach(row => {
        const name = row.querySelector('.crl-name')?.value || '';
        const downloadUrl = row.querySelector('.crl-url')?.value || '';
        const triggerWords = row.querySelector('.crl-trigger')?.value || '';
        const description = row.querySelector('.crl-description')?.value || '';
        loras.push({ name, downloadUrl, triggerWords, description });
    });

    saveLorasForChar(charName, loras);
}

// ============================================================
// Escape キー: 開いているモーダルを上から順に閉じる
// ============================================================
document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;

    const loraModal = document.getElementById(LORA_MODAL_ID);
    if (loraModal && loraModal.classList.contains('visible')) {
        e.preventDefault();
        e.stopPropagation();
        closeLoraModal();
        return;
    }

    const helpModal = document.getElementById(HELP_MODAL_ID);
    if (helpModal && helpModal.classList.contains('visible')) {
        e.preventDefault();
        e.stopPropagation();
        closeHelpModal();
        return;
    }

    const modal = document.getElementById(MODAL_ID);
    if (modal && modal.classList.contains('visible')) {
        e.preventDefault();
        e.stopPropagation();
        closeModal();
    }
});

// ============================================================
// wildcard モーダル 開閉
// ============================================================
// random_prompt_wildcard.js 内の openModal 関数を以下のように完全に置き換え

function openModal() {
    const charName = getCurrentCharName();
    if (!charName) {
        console.warn(LOG, 'キャラクターが選択されていません');
        if (typeof window.toastr !== 'undefined' && typeof window.toastr.warning === 'function') {
            window.toastr.warning(_t('rpw.select_char'));
        } else {
            alert(_t('rpw.select_char'));
        }
        return;
    }
    _currentCharName = charName;
    const modal = ensureModal();
    const textarea = modal.querySelector('#' + TEXTAREA_ID);
    let { rawText } = loadWildcardsForChar(charName);
    
    // ★ 追加: rawText から ?? 行と全角「？」を掃除
    const cleanedRawText = (rawText || '')
        .replace(/[？]/g, '?')  // 全角「？」→半角「?」
        .split(/\r?\n/)
        .filter(line => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) return true;
            const m = trimmed.match(/^([^=]+?)\s*=/);
            if (m && m[1].trim().endsWith('??')) return false;
            return true;
        })
        .join('\n');
    
    // ★ 追加: クリーニング後の rawText を保存
    if (cleanedRawText !== rawText) {
        console.log(LOG, `🧹 通常 wildcard テキストから ?? 行を掃除しました`);
        const wildcards = parseWildcardText(cleanedRawText);
        saveWildcardsForChar(charName, cleanedRawText, wildcards);
        rawText = cleanedRawText;
    }
    
    textarea.value = rawText;
    modal.classList.add('visible');
    setTimeout(() => {
        try { textarea.focus(); } catch (e) { /* ignore */ }
    }, 50);
}

// random_prompt_wildcard.js 内の closeModal 関数を以下のように完全に置き換え

function closeModal() {
    closeHelpModal();
    const modal = document.getElementById(MODAL_ID);
    if (modal) modal.classList.remove('visible');
    if (_currentCharName) {
        const textarea = modal?.querySelector('#' + TEXTAREA_ID);
        if (textarea) {
            let rawText = textarea.value;
            
            // ★ 追加: rawText から ?? 行と全角「？」を掃除
            const cleanedRawText = (rawText || '')
                .replace(/[？]/g, '?')  // 全角「？」→半角「?」
                .split(/\r?\n/)
                .filter(line => {
                    const trimmed = line.trim();
                    if (!trimmed || trimmed.startsWith('#')) return true;
                    const m = trimmed.match(/^([^=]+?)\s*=/);
                    if (m && m[1].trim().endsWith('??')) return false;
                    return true;
                })
                .join('\n');
            
            const wildcards = parseWildcardText(cleanedRawText);
            saveWildcardsForChar(_currentCharName, cleanedRawText, wildcards);
        }
    }
    _currentCharName = null;
}

function openHelpModal() {
    const helpModal = ensureHelpModal();

    // ★ ヘルプ表示中は通常Wildcard側の outside-close を一時解除する。
    //   これをしないと、ヘルプ内クリックや❌クリックが
    //   「Wildcardの外側クリック」と判定されて親が閉じる。
    const parentModal = document.getElementById(MODAL_ID);
    if (parentModal) {
        parentModal.dataset.stjHelpParent = '1';
        if (parentModal.hasAttribute('data-stj-outside-close-bound')) {
            parentModal.dataset.stjOutsideCloseBoundBackup = '1';
            parentModal.removeAttribute('data-stj-outside-close-bound');
        }
    }

    helpModal.classList.add('visible');
    const body = helpModal.querySelector('.rpw-help-body');
    if (body) body.scrollTop = 0;
}

function closeHelpModal() {
    const helpModal = document.getElementById(HELP_MODAL_ID);
    if (helpModal) helpModal.classList.remove('visible');

    // ★ ヘルプを閉じたら通常Wildcardの outside-close を元に戻す。
    const parentModal = document.getElementById(MODAL_ID);
    if (parentModal) {
        delete parentModal.dataset.stjHelpParent;
        if (parentModal.dataset.stjOutsideCloseBoundBackup === '1') {
            parentModal.setAttribute('data-stj-outside-close-bound', '1');
            delete parentModal.dataset.stjOutsideCloseBoundBackup;
        }
    }
}

// ============================================================
// ★ ヘルプモーダル用 外側クリック遮断ガード
//   window の capture 段階で止めるため、document 側の
//   outside-close ハンドラより先に必ず実行される。
// ============================================================
if (!window._rpwHelpClickGuardInstalled) {
    window._rpwHelpClickGuardInstalled = true;

    const guardHelpEvent = (e) => {
        const helpModal = document.getElementById(HELP_MODAL_ID);
        if (!helpModal || !helpModal.classList.contains('visible')) return;

        const target = e.target;
        if (!target || !helpModal.contains(target)) return;

        // ヘルプ内のイベントを外側クリック判定へ渡さない
        e.stopImmediatePropagation();

        // ❌ボタンはガードで止まるため、ここで明示的に閉じる
        if (target.closest && target.closest('#' + HELP_CLOSE_BTN_ID)) {
            e.preventDefault();
            closeHelpModal();
        }
    };

    ['pointerdown', 'mousedown', 'click'].forEach((evtName) => {
        window.addEventListener(evtName, guardHelpEvent, true);
    });
}

// ============================================================
// ★ 追加: キャラ推奨LoRA モーダル 開閉
// ============================================================
function openLoraModal() {
    const charName = getCurrentCharName();
    if (!charName) {
        console.warn(LOG, 'キャラクターが選択されていません');
        if (typeof window.toastr !== 'undefined' && typeof window.toastr.warning === 'function') {
            window.toastr.warning(_t('rpw.select_char'));
        } else {
            alert(_t('rpw.select_char'));
        }
        return;
    }

    _currentLoraCharName = charName;
    ensureLoraModal();

    const modal = document.getElementById(LORA_MODAL_ID);

    // ★ モーダルタイトルをキャラ名に応じて更新
    if (modal) {
        const titleEl = modal.querySelector('.rpw-title');
        if (titleEl) {
            titleEl.textContent = getLoraModalTitle();
        }
    }

    renderLoraEntries();

    if (modal) modal.classList.add('visible');
}

function closeLoraModal() {
    const modal = document.getElementById(LORA_MODAL_ID);
    if (!modal) return;

    saveCurrentLoras();
    modal.classList.remove('visible');
    _currentLoraCharName = null;
}

// ============================================================
// ボタン生成・注入
// ============================================================
function createWildcardButton() {
    let btn = document.getElementById(BUTTON_ID);
    if (btn) return btn;

    btn = document.createElement('button');
    btn.id = BUTTON_ID;
    btn.type = 'button';
    btn.textContent = 'Random_Prompt_Wildcard';
    btn.title = _t('rpw.btn_title');
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openModal();
    });
    return btn;
}

function createLoraButton() {
    let btn = document.getElementById(LORA_BUTTON_ID);
    if (btn) return btn;

    btn = document.createElement('button');
    btn.id = LORA_BUTTON_ID;
    btn.type = 'button';
    btn.textContent = getLoraButtonLabel();   // ★ キャラ名に応じたラベル
    btn.title = _t('crl.btn_title');
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openLoraModal();
    });
    return btn;
}

function syncButton() {
    const target = document.getElementById(TARGET_HEADER_ID);
    let container = document.getElementById(BUTTON_CONTAINER_ID);

    if (!target) {
        if (container) container.remove();
        return;
    }

    // 既に正しい位置にある場合は中身だけ確認
    if (container && container.nextElementSibling === target && container.parentElement === target.parentElement) {
        const wildcardBtn = container.querySelector('#' + BUTTON_ID);
        const loraBtn = container.querySelector('#' + LORA_BUTTON_ID);
        if (wildcardBtn && loraBtn) {
            // ★ キャラ名変更に追従してラベルを更新
            const newLabel = getLoraButtonLabel();
            if (loraBtn.textContent !== newLabel) {
                loraBtn.textContent = newLabel;
            }
            return;
        }
    }

    // 既存の単独ボタンを削除（旧バージョンからの移行）
    const oldBtn = document.getElementById(BUTTON_ID);
    if (oldBtn && !container?.contains(oldBtn)) oldBtn.remove();
    const oldLoraBtn = document.getElementById(LORA_BUTTON_ID);
    if (oldLoraBtn && !container?.contains(oldLoraBtn)) oldLoraBtn.remove();

    if (container) container.remove();

    // コンテナ生成
    container = document.createElement('div');
    container.id = BUTTON_CONTAINER_ID;

    container.appendChild(createWildcardButton());
    container.appendChild(createLoraButton());

    target.parentElement.insertBefore(container, target);
    console.log(LOG, 'ボタンコンテナを #' + TARGET_HEADER_ID + ' の真上に注入しました');
}

let _observer = null;

function setupObserver() {
    if (_observer) _observer.disconnect();

    _observer = new MutationObserver(() => {
        syncButton();
    });

    _observer.observe(document.body, {
        childList: true,
        subtree: true,
    });

    syncButton();
}

// ============================================================
// 初期化
// ============================================================
function init() {
    console.log(LOG, '初期化開始');
    injectStyle();
    ensureModal();
    ensureHelpModal();
    ensureLoraModal();
    ensureManualModal();
    setupObserver();

    try {
        const ctx = getSTContext();
        if (ctx?.eventSource && ctx?.eventTypes) {
            const et = ctx.eventTypes;
            const es = ctx.eventSource;
            const onCharChange = () => {
                _currentCharName = null;
                _currentLoraCharName = null;
                _currentManualCharName = null;  // ★ 追加
                try { syncButton(); } catch (e) { /* ignore */ }
            };
            ['CHAT_CHANGED', 'CHARACTER_SELECTED', 'CHARACTER_PAGE_LOADED'].forEach(name => {
                if (et[name] && typeof es.on === 'function') es.on(et[name], onCharChange);
            });
        }
    } catch (e) { /* ignore */ }

    // ★ 言語変更に追従
    const retranslate = () => {
        try {
            const m = document.getElementById(MODAL_ID);
            if (m) {
                m.querySelector('.rpw-title').textContent = _t('rpw.title');
                const hb = m.querySelector('#' + HELP_BTN_ID);
                if (hb) { hb.textContent = _t('rpw.help_btn'); hb.title = _t('rpw.help_btn_title'); }
                const ta = m.querySelector('#' + TEXTAREA_ID);
                if (ta) ta.placeholder = _t('rpw.placeholder');
            }
            const h = document.getElementById(HELP_MODAL_ID);
            if (h) {
                h.querySelector('.rpw-title').textContent = _t('rpw.help_title');
                h.querySelector('.rpw-help-body').innerHTML = getHelpContentHTML();
            }
            const l = document.getElementById(LORA_MODAL_ID);
            if (l) {
                l.querySelector('.rpw-title').textContent = getLoraModalTitle();
                l.querySelector('.crl-top-header').textContent = _t('crl.top_header');
                l.querySelector('#' + LORA_ADD_BTN_ID).textContent = _t('crl.add');
                l.querySelector('.crl-help-section').innerHTML = getLoraHelpHTML();
                if (l.classList.contains('visible')) renderLoraEntries();
            }
            document.querySelectorAll('#' + MODAL_ID + ' ~ *, #' + HELP_MODAL_ID + ' button, #' + LORA_MODAL_ID + ' button[id$="close-button"]')
                .forEach(() => {});
            [CLOSE_BTN_ID, HELP_CLOSE_BTN_ID, LORA_CLOSE_BTN_ID].forEach(id => {
                const b = document.getElementById(id);
                if (b) b.title = _t('rpw.close_title');
            });
            const wb = document.getElementById(BUTTON_ID);
            if (wb) wb.title = _t('rpw.btn_title');
            const lb = document.getElementById(LORA_BUTTON_ID);
            if (lb) { lb.textContent = getLoraButtonLabel(); lb.title = _t('crl.btn_title'); }
        } catch (e) { console.warn(LOG, 'retranslate error:', e); }
    };
    window.ExpI18n?.onLanguageChange?.(retranslate);
    retranslate();   // 初期化時にも1回適用
        
    console.log(LOG, '初期化完了');
}

// ============================================================
// 公開 API
// ============================================================
window.RandomPromptWildcard = {
    applyToPrompt,
    getCurrentWildcards,
    getCurrentRawText,
    openModal,
    closeModal,
    openHelpModal,
    closeHelpModal,
    parseWildcardText,
    applyWildcards,
    testApply: (prompt) => applyWildcards(prompt, getCurrentWildcards()),
    // ★ Manual Wildcard API
    openManualModal,
    closeManualModal,
    loadManualWildcardsForChar,
    saveManualWildcardsForChar,
    changeAllManualWildcards,
    getCurrentManualSelections: () => {
        const charName = getCurrentCharName();
        return charName ? loadManualWildcardsForChar(charName).selected : {};
    },
};

window.CharacterRecommendedLora = {
    openModal: openLoraModal,
    closeModal: closeLoraModal,
    loadLorasForChar,
    saveLorasForChar,
    getCurrentLoras: () => {
        const charName = getCurrentCharName();
        return charName ? loadLorasForChar(charName) : [];
    },
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
console.log(LOG, 'window.RandomPromptWildcard / window.CharacterRecommendedLora に API を公開しました');
