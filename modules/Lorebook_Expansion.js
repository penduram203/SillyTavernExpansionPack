// Lorebook_Expansion.js
import './i18n.js';

function _t(k, fb, p) {
    try { if (window.ExpI18n?.t) return window.ExpI18n.t(k, fb, p); } catch (e) {}
    let s = fb !== undefined ? String(fb) : k;
    if (p) for (const kk of Object.keys(p)) s = s.split(`{${kk}}`).join(String(p[kk]));
    return s;
}

import {
    extension_settings,
    getContext,
} from '../../../../extensions.js';
import {
    eventSource,
    event_types,
    saveSettingsDebounced,
    getRequestHeaders,
} from '../../../../../script.js';

const MODULE_NAME = 'lorebook_expansion';
const LOG = '[LBE]';
const SETTINGS_VERSION = 4;

const DEFAULT_SETTINGS = {
    version: SETTINGS_VERSION,
    enabled: true,
    autoAppendChoices: true,
    debug: false,
    extrasCollapsedByDefault: true,
    contentHeightRatio: 0.45,
    lexStorageMigratedV1: false,
};

// ★ リトライ設定
const WORLDIINFO_FETCH_MAX_RETRIES = 3;
const WORLDIINFO_FETCH_RETRY_DELAY_MS = 500;

// ★ Phase 5: ストレージキー区切り文字（ユーザー入力に含まれない制御文字）
const STORAGE_KEY_SEPARATOR = '\x1f';

let settings = { ...DEFAULT_SETTINGS };

// ============================================================
// 設定
// ============================================================
function loadSettings() {
    if (!extension_settings[MODULE_NAME]) extension_settings[MODULE_NAME] = {};
    const stored = extension_settings[MODULE_NAME];

    if (!stored.version || stored.version < SETTINGS_VERSION) {
        const oldVersion = stored.version ?? 0;
        console.log(`${LOG} 設定を v${SETTINGS_VERSION} に移行します（旧version=${stored.version ?? 'なし'}）`);

        // ★ v3 → v4: contentHeightRatio の既定値を 0.6 → 0.45 に変更
        if (oldVersion < 4 && stored.contentHeightRatio === 0.6) {
            stored.contentHeightRatio = 0.45;
            console.log(`${LOG} contentHeightRatio を 0.6 → 0.45 に更新`);
        }

        stored.version = SETTINGS_VERSION;
        if (typeof stored.extrasCollapsedByDefault !== 'boolean') {
            stored.extrasCollapsedByDefault = true;
        }
    }

    if (!stored.data || typeof stored.data !== 'object') stored.data = {};

    settings = { ...DEFAULT_SETTINGS, ...stored };
    console.log(`${LOG} 設定:`, {
        version: settings.version,
        enabled: settings.enabled,
        autoAppendChoices: settings.autoAppendChoices,
        debug: settings.debug,
        extrasCollapsedByDefault: settings.extrasCollapsedByDefault,
        contentHeightRatio: settings.contentHeightRatio,
        lexStorageMigratedV1: settings.lexStorageMigratedV1,
        dataWorlds: Object.keys(stored.data).length,
    });
}

function saveSettings() {
    if (!extension_settings[MODULE_NAME]) extension_settings[MODULE_NAME] = {};
    const s = extension_settings[MODULE_NAME];

    s.version = SETTINGS_VERSION;
    s.enabled = settings.enabled;
    s.autoAppendChoices = settings.autoAppendChoices;
    s.debug = settings.debug;
    s.extrasCollapsedByDefault = settings.extrasCollapsedByDefault;
    s.contentHeightRatio = settings.contentHeightRatio;
    s.lexStorageMigratedV1 = settings.lexStorageMigratedV1 === true;

    if (typeof saveSettingsDebounced === 'function') saveSettingsDebounced();
}

function debugLog(...args) {
    if (settings.debug) console.log(LOG, ...args);
}

function wait(ms) {
    return new Promise(r => setTimeout(r, ms));
}

// ============================================================
// 永続ストア (extension_settings 内)
// ============================================================
function getLexStore() {
    if (!extension_settings[MODULE_NAME]) extension_settings[MODULE_NAME] = {};
    const s = extension_settings[MODULE_NAME];
    if (!s.data || typeof s.data !== 'object') s.data = {};
    return s.data;
}

// --- 選択肢の正規化・トリガー抽出ヘルパー ---
function normalizeChoiceItem(item) {
    if (typeof item === 'string') {
        return item.trim();
    }
    if (item && typeof item === 'object') {
        const num = (item.id ?? item.number ?? item.code ?? item.num ?? '').toString().trim();
        const txt = (item.text ?? item.content ?? item.label ?? '').toString().trim();
        if (num && txt) {
            return txt.startsWith(num) ? txt : `${num}${txt}`;
        }
        return num || txt;
    }
    return '';
}

function parseChangeVariableValue(value) {
    const source = String(value ?? '').trim();
    const match = source.match(/^([+\-*/])\s*=\s*(.*)$/);
    if (!match) return { operator: '+=', operand: source };
    return { operator: `${match[1]}=`, operand: match[2].trim() };
}

function formatChangeVariableValue(operator, operand) {
    const normalizedOperator = ['+=', '-=', '*=', '/='].includes(operator)
        ? operator
        : `${operator}=`;
    return `${normalizedOperator}${String(operand ?? '').trim()}`;
}

function resolveChangeVariableDisplayValue(value, values) {
    const source = String(value ?? '').trim();
    const match = source.match(/^([+\-*/])\s*=\s*(.*)$/);
    if (!match) return value;
    const operand = match[2].trim();
    if (operand && Number.isFinite(Number(operand))) return operand;
    const referenceName = operand.replace(/^<([^<>]+)>$/, '$1').trim();
    const resolved = values && typeof values.get === 'function'
        ? values.get(referenceName)
        : values?.[referenceName];
    if (resolved === undefined || resolved === null || String(resolved).trim() === '' ||
        !Number.isFinite(Number(resolved))) return value;
    return String(resolved).trim();
}

function replaceVariableText(text, worldName = null, values = null) {
    const source = String(text ?? '');
    const variableManager = typeof window !== 'undefined' ? window.VariableManager : null;
    if (!variableManager?.replaceVariablePlaceholders) return source;
    const resolvedWorldName = worldName ||
        (typeof getChoicesWorldName === 'function' ? getChoicesWorldName() : null);
    return variableManager.replaceVariablePlaceholders(source, resolvedWorldName || undefined, values);
}

function replaceUserTextVariables(text, worldName = null, values = null) {
    return String(text ?? '')
        .split(/(<\/?font\b[^>]*>)/gi)
        .map((part, index) => index % 2 === 1 ? part : replaceVariableText(part, worldName, values))
        .join('');
}

async function resolveVariableText(text, worldName = null, values = null) {
    const source = String(text ?? '');
    const variableManager = typeof window !== 'undefined' ? window.VariableManager : null;
    if (values || !variableManager?.resolveVariablePlaceholders) {
        return replaceVariableText(source, worldName, values);
    }
    const resolvedWorldName = worldName ||
        (typeof getChoicesWorldName === 'function' ? getChoicesWorldName() : null);
    return await variableManager.resolveVariablePlaceholders(source, resolvedWorldName || undefined);
}

function substituteChoiceForDisplay(choice, worldName = null, values = null) {
    if (typeof choice === 'string') return replaceVariableText(choice, worldName, values);
    if (!choice || typeof choice !== 'object') return choice;
    const result = { ...choice };
    for (const key of ['text', 'content', 'label']) {
        if (typeof result[key] === 'string') {
            result[key] = replaceVariableText(result[key], worldName, values);
        }
    }
    return result;
}

function extractChoiceTriggerText(choiceStr) {
    const str = String(choiceStr || '').trim();
    if (!str) return '';
    return str;
}

const CHOICE_MANAGER_MODES = ['manual', 'random', 'condition', 'auto'];
const CHOICE_CONDITION_OPERATORS = ['<', '<=', '==', '!=', '>=', '>'];
const CHOICE_CONDITION_OPERATOR_LABELS = {
    '<': '未満',
    '<=': '以下',
    '==': 'と同じ',
    '!=': 'ではない',
    '>=': '以上',
    '>': 'より上',
};

function createDefaultChoiceManager() {
    return { enabled: false, defaultMode: 'manual', randomLabel: 'ランダム選択', dummyVisible: null, rules: [] };
}

function normalizeDummyVisibility(value) {
    if (value === true || value === 1 || value === '1') return true;
    if (value === false || value === 0 || value === '0') return false;
    return null;
}

function normalizeChoiceCondition(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    let operator = String(source.operator ?? source.op ?? '==').trim();
    if (operator === '=' || operator === '===') operator = '==';
    if (operator === '!==') operator = '!=';
    if (!CHOICE_CONDITION_OPERATORS.includes(operator)) operator = '==';
    const join = String(source.join ?? source.logic ?? 'AND').toUpperCase() === 'OR' ? 'OR' : 'AND';
    return {
        variable: String(source.variable ?? source.name ?? source.left ?? ''),
        operator,
        value: typeof source.value === 'string' ? source.value : String(source.value ?? source.right ?? ''),
        join,
    };
}

function normalizeChoiceManager(raw) {
    const source = raw && typeof raw === 'object' ? raw : { enabled: raw === true };
    const rules = Array.isArray(source.rules) ? source.rules.map((rule, index) => {
        const item = rule && typeof rule === 'object' ? rule : {};
        const numericIndex = Number(item.choiceIndex);
        const choiceIndex = item.choiceIndex !== undefined && item.choiceIndex !== null &&
            Number.isInteger(numericIndex) && numericIndex >= 0 ? numericIndex : index;
        return {
            choiceIndex,
            mode: CHOICE_MANAGER_MODES.includes(item.mode) ? item.mode : 'manual',
            conditions: Array.isArray(item.conditions) ? item.conditions.map(normalizeChoiceCondition) : [],
        };
    }) : [];
    return {
        enabled: source.enabled === true || source.enabled === 1 || source.enabled === '1',
        defaultMode: source.defaultMode === 'random' ? 'random' : 'manual',
        randomLabel: typeof source.randomLabel === 'string' ? source.randomLabel : 'ランダム選択',
        dummyVisible: normalizeDummyVisibility(source.dummyVisible),
        rules,
    };
}

function getChoiceVariableMap(variables) {
    const map = new Map();
    const unwrap = value => value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'value')
        ? value.value
        : value;
    if (Array.isArray(variables)) {
        for (const variable of variables) {
            if (variable && typeof variable.name === 'string' && variable.name) {
                map.set(variable.name, unwrap(variable));
            }
        }
    } else if (variables instanceof Map) {
        for (const [name, value] of variables.entries()) map.set(String(name), unwrap(value));
    } else if (variables && typeof variables === 'object') {
        for (const [name, value] of Object.entries(variables)) map.set(name, unwrap(value));
    }
    if (settings.debug) {
        debugLog(`変数マップ: ${JSON.stringify(Object.fromEntries(map))}`);
    }
    return map;
}

function compareChoiceConditionValues(left, right, operator) {
    const leftText = String(left ?? '').trim();
    const rightText = String(right ?? '').trim();
    const leftNumber = Number(leftText);
    const rightNumber = Number(rightText);
    const numeric = leftText !== '' && rightText !== '' && Number.isFinite(leftNumber) && Number.isFinite(rightNumber);
    const a = numeric ? leftNumber : leftText;
    const b = numeric ? rightNumber : rightText;
    switch (operator) {
        case '<': return a < b;
        case '<=': return a <= b;
        case '==': return a === b;
        case '!=': return a !== b;
        case '>=': return a >= b;
        case '>': return a > b;
        default: return false;
    }
}

function resolveChoiceConditionName(name, variables) {
    const variableManager = typeof window !== 'undefined' ? window.VariableManager : null;
    if (!variableManager?.resolveDeclarationNameExpression) return name;
    try {
        return variableManager.resolveDeclarationNameExpression(name, null, variables, new Set(), true, []) || name;
    } catch (error) {
        return name;
    }
}

function evaluateChoiceConditions(conditions, variables) {
    if (!Array.isArray(conditions) || conditions.length === 0) return false;
    const map = getChoiceVariableMap(variables);
    let orResult = false;
    let andResult = null;
    for (const raw of conditions) {
        const condition = normalizeChoiceCondition(raw);
        const rawVariableName = condition.variable.trim();
        const rawValueName = String(condition.value ?? '').trim();
        const variableName = map.has(rawVariableName)
            ? rawVariableName
            : resolveChoiceConditionName(rawVariableName, map);
        const valueName = map.has(rawValueName)
            ? rawValueName
            : resolveChoiceConditionName(rawValueName, map);
        const matched = map.has(variableName)
            ? compareChoiceConditionValues(
                map.get(variableName),
                map.has(valueName) ? map.get(valueName) : condition.value,
                condition.operator
            )
            : false;
        if (settings.debug) {
            debugLog(`条件評価: variable="${rawVariableName}" mapHas=${map.has(rawVariableName)} resolvedName="${variableName}" mapHasResolved=${map.has(variableName)} value="${map.get(variableName)}" op="${condition.operator}" target="${condition.value}" matched=${matched}`);
        }
        if (andResult === null) {
            andResult = matched;
        } else if (condition.join === 'OR') {
            orResult = orResult || andResult;
            andResult = matched;
        } else {
            andResult = andResult && matched;
        }
    }
    return Boolean(orResult || andResult);
}

function resolveChoiceManager(data, variables) {
    const choices = Array.isArray(data?.choices) ? data.choices : [];
    const manager = normalizeChoiceManager(data?.choiceManager);
    const allIndexes = choices.map((_, index) => index);
    const result = {
        enabled: manager.enabled,
        defaultMode: manager.defaultMode,
        mode: 'manual',
        visibleIndexes: allIndexes,
        randomIndexes: [],
        autoIndex: null,
        matchedRuleIndex: null,
    };
    if (!manager.enabled) return result;

    const rules = manager.rules.map((rule, index) => {
        const choiceIndex = Number.isInteger(rule.choiceIndex) && rule.choiceIndex >= 0 && rule.choiceIndex < choices.length
            ? rule.choiceIndex
            : (index < choices.length ? index : -1);
        return { ...rule, choiceIndex, ruleIndex: index };
    }).filter(rule => rule.choiceIndex >= 0);
    const randomRules = rules.filter(rule => rule.mode === 'random');
    const randomIndexes = randomRules.length > 0
        ? [...new Set(randomRules.map(rule => rule.choiceIndex))]
        : allIndexes;
    const hasConditionalRules = rules.some(rule => rule.conditions.length > 0 &&
        ['condition', 'auto', 'random'].includes(rule.mode));
    const hasUnconditionalRandom = rules.some(rule => rule.mode === 'random' && rule.conditions.length === 0);
    const unconditionalConditionIndexes = rules
        .filter(rule => rule.mode === 'condition' && rule.conditions.length === 0)
        .map(rule => rule.choiceIndex);
    const matchedRules = rules.filter(rule => rule.conditions.length > 0 &&
        ['condition', 'auto', 'random'].includes(rule.mode) &&
        evaluateChoiceConditions(rule.conditions, variables));
    const matched = matchedRules[0];

    if (matched) {
        result.matchedRuleIndex = matched.ruleIndex;
        result.visibleIndexes = [matched.choiceIndex];
        if (matched.mode === 'auto') {
            result.mode = 'auto';
            result.autoIndex = matched.choiceIndex;
        } else if (matched.mode === 'random') {
            result.mode = 'random';
            result.visibleIndexes = [];
            result.randomIndexes = randomIndexes;
        } else {
            result.mode = 'condition';
            const visibleConditionIndexes = new Set([
                ...unconditionalConditionIndexes,
                ...matchedRules
                    .filter(rule => rule.mode === 'condition')
                    .map(rule => rule.choiceIndex),
            ]);
            result.visibleIndexes = allIndexes.filter(index => visibleConditionIndexes.has(index));
        }
        return result;
    }

    if (manager.defaultMode === 'random' || (hasUnconditionalRandom && !hasConditionalRules)) {
        result.mode = 'random';
        result.visibleIndexes = [];
        result.randomIndexes = randomIndexes;
    }
    if (hasConditionalRules && result.mode !== 'random') {
        const unconditionalIndexes = new Set(unconditionalConditionIndexes);
        result.visibleIndexes = allIndexes.filter(index => unconditionalIndexes.has(index));
    }
    return result;
}

function shouldPreserveDummyChoice(data, resolution, options = {}) {
    const manager = normalizeChoiceManager(data?.choiceManager);
    const preserveByMode = Array.isArray(options.preserveDummyModes) &&
        options.preserveDummyModes.includes(resolution?.mode);
    if (manager.dummyVisible === false) return false;
    if (manager.dummyVisible !== true) return preserveByMode;
    const hasConditionalRules = manager.rules.some(rule =>
        Array.isArray(rule.conditions) && rule.conditions.length > 0 &&
        ['condition', 'auto', 'random'].includes(rule.mode));
    const hasVisibleUnconditionalCondition = manager.rules.some(rule =>
        rule.mode === 'condition' && rule.conditions.length === 0 &&
        Array.isArray(resolution?.visibleIndexes) && resolution.visibleIndexes.includes(rule.choiceIndex));
    if (hasConditionalRules && resolution?.matchedRuleIndex === null && !hasVisibleUnconditionalCondition) return false;
    if (resolution?.mode === 'random') {
        return Array.isArray(resolution.randomIndexes) && resolution.randomIndexes.length > 0;
    }
    if (resolution?.mode === 'auto') return Number.isInteger(resolution.autoIndex);
    return Array.isArray(resolution?.visibleIndexes) && resolution.visibleIndexes.length > 0;
}

function isManagementEntry(data) {
    return normalizeChoiceManager(data?.choiceManager).enabled;
}

function normalizeLexData(raw) {
    if (!raw || typeof raw !== 'object') {
        return {
            img_prompt: '',
            negative_prompt: '',
            resolution: '1280x720',
            templates: [{ img_prompt: '', negative_prompt: '', resolution: '1280x720' }],
            selectedTemplate: '0',
            choices: [],
            choiceManager: createDefaultChoiceManager(),
            userText: '',
            userTextPosition: 'before',
            startEntry: false,
            variables: [],
        };
    }
    
    let templates = [];
    if (Array.isArray(raw.templates) && raw.templates.length > 0) {
        templates = raw.templates
            .filter(t => t && typeof t === 'object')
            .map(t => ({
                img_prompt: typeof t.img_prompt === 'string' ? t.img_prompt : '',
                negative_prompt: typeof t.negative_prompt === 'string' ? t.negative_prompt : '',
                resolution: (typeof t.resolution === 'string' && t.resolution.trim())
                    ? t.resolution.trim()
                    : ((typeof raw.resolution === 'string' && raw.resolution.trim())
                        ? raw.resolution.trim()
                        : '1280x720'),
            }));
        if (templates.length === 0) {
            templates = [{ img_prompt: '', negative_prompt: '', resolution: '1280x720' }];
        }
    } else {
        templates = [{
            img_prompt: typeof raw.img_prompt === 'string' ? raw.img_prompt : '',
            negative_prompt: typeof raw.negative_prompt === 'string' ? raw.negative_prompt : '',
            resolution: (typeof raw.resolution === 'string' && raw.resolution.trim())
                ? raw.resolution.trim()
                : '1280x720',
        }];
    }
    
    let selectedTemplate = '0';
    const rawSel = typeof raw.selectedTemplate === 'string' ? raw.selectedTemplate.trim() : '';
    if (rawSel === 'random') {
        selectedTemplate = 'random';
    } else if (/^\d+$/.test(rawSel) && parseInt(rawSel, 10) < templates.length) {
        selectedTemplate = rawSel;
    } else {
        selectedTemplate = '0';
    }
    
    const mirrorIdx = selectedTemplate === 'random' ? 0 : parseInt(selectedTemplate, 10);
    const mirror = templates[mirrorIdx] || {
        img_prompt: '',
        negative_prompt: '',
        resolution: '1280x720',
    };

    const choiceEntries = Array.isArray(raw.choices)
        ? raw.choices
            .map((choice, index) => ({ index, text: normalizeChoiceItem(choice) }))
            .filter(entry => entry.text)
        : [];
    const choices = choiceEntries.map(entry => entry.text);
    const choiceManager = normalizeChoiceManager(raw.choiceManager);
    if (choiceEntries.length > 0) {
        const retainedIndexes = new Map(choiceEntries.map((entry, index) => [entry.index, index]));
        choiceManager.rules = choiceManager.rules
            .map(rule => ({
                ...rule,
                choiceIndex: retainedIndexes.has(rule.choiceIndex) ? retainedIndexes.get(rule.choiceIndex) : -1,
            }))
            .filter(rule => rule.choiceIndex >= 0);
    }

    return {
        img_prompt: mirror.img_prompt,
        negative_prompt: mirror.negative_prompt,
        resolution: mirror.resolution,
        templates,
        selectedTemplate,
        choices,
        choiceManager,
        userText: typeof raw.userText === 'string'
            ? raw.userText
            : (typeof raw.userSpecifiedText === 'string'
                ? raw.userSpecifiedText
                : (typeof raw.choiceManager?.userText === 'string' ? raw.choiceManager.userText : '')),
        userTextPosition: raw.userTextPosition === 'after' ? 'after' : 'before',
        startEntry: raw.startEntry === true || raw.startEntry === 1 || raw.startEntry === '1',

        variables: Array.isArray(raw.variables)
            ? raw.variables
                  .filter(v => v && typeof v === 'object')
                  .map(v => {
                      const type = v.type === 'number' ? 'number' : 'string';
                      let value;
                      if (type === 'number') {
                          const rawValue = typeof v.value === 'string' ? v.value.trim() : String(v.value ?? '');
                          if (/^[+\-*/]=-?\d+(?:\.\d+)?$/.test(rawValue)) {
                              value = rawValue;
                          } else {
                              const numVal = Number(rawValue);
                              value = rawValue && isNaN(numVal) ? rawValue : (isNaN(numVal) ? '0' : String(numVal));
                          }
                      } else {
                          value = typeof v.value === 'string' ? v.value : String(v.value ?? '');
                      }
                      return {
                          type: type,
                          name: typeof v.name === 'string' ? v.name : '',
                          value: value,
                          displayType: ['none', 'display', 'bar'].includes(v.displayType) ? v.displayType : 'none',
                          displayLength: (typeof v.displayLength === 'string' || typeof v.displayLength === 'number') ? String(v.displayLength) : '',
                          displayCoordX: (typeof v.displayCoordX === 'string' || typeof v.displayCoordX === 'number') ? String(v.displayCoordX) : '',
                          displayCoordY: (typeof v.displayCoordY === 'string' || typeof v.displayCoordY === 'number') ? String(v.displayCoordY) : '',
                          displayFont: (typeof v.displayFont === 'string' || typeof v.displayFont === 'number') ? String(v.displayFont) : '14',
                          displayName: v.displayName === true,
                          nameCoordX: (typeof v.nameCoordX === 'string' || typeof v.nameCoordX === 'number') ? String(v.nameCoordX) : '',
                          nameCoordY: (typeof v.nameCoordY === 'string' || typeof v.nameCoordY === 'number') ? String(v.nameCoordY) : '',
                      };
                  })
            : [],
    };
}

// ============================================================
// ★ Phase 5: per-world ストア
// ============================================================
function getWorldLexStore(worldName) {
    const store = getLexStore();
    if (!store[worldName] || typeof store[worldName] !== 'object') {
        store[worldName] = {};
    }
    return store[worldName];
}

function saveLexStore() {
    if (typeof saveSettingsDebounced === 'function') saveSettingsDebounced();
}

// ============================================================
// ★ 削除されたロアブックエントリの LEX データ残骸を完全削除
//   - per-world store の該当 charKey を削除
//   - character.data のミラー (worldName␟charKey / 旧形式 charKey) を削除
//   - template / 解像度 / ネガティブ / 選択肢 / 変数もまとめて消える
// ============================================================
const _lexEntrySnapshots = new Map(); // worldName -> Map(uid -> charKey)

function buildLexEntrySnapshot(entries) {
    const snapshot = new Map();
    if (!entries || typeof entries !== 'object') return snapshot;

    for (const [uid, entry] of Object.entries(entries)) {
        if (!entry || typeof entry !== 'object') continue;
        const charKey = getCharKey(entry, uid);
        if (!charKey) continue;
        snapshot.set(String(uid), charKey);
    }
    return snapshot;
}

function removeLexDataEverywhere(worldName, charKey) {
    if (!worldName || !charKey) return false;

    let removed = false;

    // 1) per-world store から削除
    const store = getWorldLexStore(worldName);
    if (Object.prototype.hasOwnProperty.call(store, charKey)) {
        delete store[charKey];
        removed = true;
    }

    // 2) character.data のミラーから削除
    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        const charLex = char?.data?.extensions?.lorebook_expansion;

        if (charLex && typeof charLex === 'object') {
            const storageKey = getStorageKey(worldName, charKey);

            if (storageKey && Object.prototype.hasOwnProperty.call(charLex, storageKey)) {
                delete charLex[storageKey];
                removed = true;
            }

            // 旧形式: world 接頭辞なしの charKey
            if (Object.prototype.hasOwnProperty.call(charLex, charKey)) {
                delete charLex[charKey];
                removed = true;
            }

            if (removed && window.CharStore?.saveCharacterExtension) {
                window.CharStore.saveCharacterExtension(
                    MODULE_NAME,
                    charLex,
                    { immediate: true }
                );
            }
        }
    } catch (e) {
        console.warn(LOG, 'character.data の LEX 残骸削除に失敗:', e);
    }

    if (removed) {
        saveLexStore();
        debugLog(`削除済みエントリの LEX データを削除: ${worldName}::${charKey}`);
    }

    return removed;
}

function pruneDeletedLexEntries(worldName, entries) {
    if (!worldName) return;

    const current = buildLexEntrySnapshot(entries);
    const previous = _lexEntrySnapshots.get(worldName);

    // 初回は削除判定を行わず、現在の状態を記録するだけ
    if (!previous) {
        _lexEntrySnapshots.set(worldName, current);
        return;
    }

    let removedCount = 0;

    for (const [uid, charKey] of previous.entries()) {
        if (current.has(uid)) continue;

        // 同一 charKey を持つ別 uid が再作成されている可能性があるため、
        // 現在のエントリ群に同じ charKey が存在する場合は削除しない
        const stillUsed = Array.from(current.values()).some(k => k === charKey);
        if (stillUsed) continue;

        if (removeLexDataEverywhere(worldName, charKey)) {
            removedCount++;
        }
    }

    _lexEntrySnapshots.set(worldName, current);

    if (removedCount > 0) {
        console.log(
            `${LOG} 削除されたロアブックエントリの LEX データを ${removedCount} 件削除しました ` +
            `(world="${worldName}")`
        );
    }
}

function normalizeEntryComment(comment) {
    if (typeof comment !== 'string') return '';
    let s = comment.trim();
    if (!s) return '';
    s = s.replace(/\s*[（(](?:常時有効|無効|Constant|Disabled)[）)]\s*$/i, '').trim();
    return s;
}

// ============================================================
// ★ Phase 5: ストレージキー関連ヘルパー
// ============================================================
function getCharKey(entry, uid) {
    if (entry) {
        const normalized = normalizeEntryComment(
            typeof entry.comment === 'string' ? entry.comment : ''
        );
        if (normalized) return normalized;
    }
    const keys = getEntryKeys(entry);
    if (keys.length > 0 && String(keys[0]).trim()) {
        return String(keys[0]).trim();
    }
    return String(uid);
}

function getStorageKey(worldName, charKey) {
    if (!worldName || charKey === null || charKey === undefined) return null;
    return `${worldName}${STORAGE_KEY_SEPARATOR}${charKey}`;
}

function getCurrentCharacterInfo() {
    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (!char) return null;
        return {
            name: typeof char.name === 'string' ? char.name : '',
            associatedWorld:
                (typeof char.data?.extensions?.world === 'string' && char.data.extensions.world) ||
                (typeof char.data?.world === 'string' && char.data.world) ||
                '',
        };
    } catch (e) {
        return null;
    }
}

/**
 * ★ キャラクターに関連付けられたロアブック名を返す（キャラ関連ワールド）
 *   UI要素ではなく character.data を参照するため、キャラ切替直後でも正確。
 */
function getCharacterWorldInfoName() {
    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (!char) return null;
        const fromExt = char.data?.extensions?.world;
        if (fromExt && typeof fromExt === 'string' && fromExt.trim()) return fromExt.trim();
        const fromData = char.data?.world;
        if (fromData && typeof fromData === 'string' && fromData.trim()) return fromData.trim();
        return null;
    } catch (e) {
        return null;
    }
}

/**
 * ★ 選択肢表示用のワールド名決定
 *   キャラ関連ワールドを最優先（UI要素の stale 状態を回避）
 */
function getChoicesWorldName() {
    const charWorld = getCharacterWorldInfoName();
    if (charWorld) return charWorld;
    return getCurrentWorldName();
}

// ============================================================
// ★ Phase 5: character.data → per-world store の一括移行
// ============================================================
function migrateCharacterLexDataToWorldStore() {
    if (settings.lexStorageMigratedV1 === true) return;

    try {
        const ctx = getContext();
        const chars = ctx?.characters || [];
        if (chars.length === 0) {
            debugLog('移行スキップ: キャラクター未ロード');
            return;
        }

        const store = getLexStore();
        let migrated = 0;
        let conflicts = 0;

        for (const char of chars) {
            const charLex = char?.data?.extensions?.lorebook_expansion;
            if (!charLex || typeof charLex !== 'object') continue;

            const charName = typeof char.name === 'string' ? char.name : '';
            const assocWorld =
                (typeof char.data?.extensions?.world === 'string' && char.data.extensions.world) ||
                (typeof char.data?.world === 'string' && char.data.world) ||
                '';
            const ownWorld = assocWorld || charName;

            for (const [key, value] of Object.entries(charLex)) {
                if (!value || typeof value !== 'object') continue;

                let worldName, charKey;
                if (key.includes(STORAGE_KEY_SEPARATOR)) {
                    const idx = key.indexOf(STORAGE_KEY_SEPARATOR);
                    worldName = key.slice(0, idx);
                    charKey = key.slice(idx + 1);
                } else {
                    if (!ownWorld) continue;
                    worldName = ownWorld;
                    charKey = key;
                }

                if (!worldName || !charKey) continue;

                if (!store[worldName] || typeof store[worldName] !== 'object') {
                    store[worldName] = {};
                }

                if (!store[worldName][charKey]) {
                    store[worldName][charKey] = normalizeLexData(value);
                    migrated++;
                } else {
                    conflicts++;
                }
            }
        }

        if (migrated > 0 || conflicts > 0) {
            saveLexStore();
            console.log(
                `${LOG} character.data → per-world store 移行: ${migrated} 件` +
                (conflicts > 0 ? ` (既存値優先で ${conflicts} 件スキップ)` : '')
            );
        }

        settings.lexStorageMigratedV1 = true;
        saveSettings();
    } catch (e) {
        console.warn(LOG, 'character.data 移行エラー:', e);
    }
}

    // ============================================================
    // ★ 現在のキャラクターの character.data → per-world store 追加マージ
    //   - JSON インポート後に呼ばれる。既存の per-world store に
    //     データがある場合は上書きしない（additive）。
    //   - これにより、JSON に保存された RPGモード / 選択肢モード が
    //     per-world store に復元される。
    //   - migrateCharacterLexDataToWorldStore と異なり、フラグで
    //     1回限りに制限せず、キャラロード毎に実行される。
    // ============================================================
    async function migrateCurrentCharacterToWorldStore() {
        try {
            const ctx = getContext();
            const char = ctx?.characters?.[ctx?.characterId];
            if (!char) return;
            
            const charName = typeof char.name === 'string' ? char.name : '';
            const assocWorld =
                (typeof char.data?.extensions?.world === 'string' && char.data.extensions.world) ||
                (typeof char.data?.world === 'string' && char.data.world) ||
                '';
            const ownWorld = assocWorld || charName;
            
            // ★ 追加: 移行前に per-world store と char.data の孤立データをクリーニング（await で確実に完了を待つ）
            if (ownWorld && typeof window.LorebookExpansion?.cleanupOrphanedLexData === 'function') {
                await window.LorebookExpansion.cleanupOrphanedLexData(ownWorld);
            }
            
            const charLex = char?.data?.extensions?.lorebook_expansion;
            if (!charLex || typeof charLex !== 'object') return;
            
            // ★ 追加: 現在の有効なエントリの charKey リストを取得して、移行対象をフィルタリング
            let validCharKeys = new Set();
            if (ownWorld) {
                try {
                    const entries = await loadWorldInfoEntriesByName(ownWorld);
                    if (entries && typeof entries === 'object') {
                        for (const entry of Object.values(entries)) {
                            if (!entry) continue;
                            const ck = getCharKey(entry, getChoiceEntryUid(entries, entry));
                            if (ck) {
                                validCharKeys.add(ck);
                                validCharKeys.add(normalizeEntryComment(ck));
                            }
                            const uidAliasKey = getUidAliasKey(getChoiceEntryUid(entries, entry));
                            if (uidAliasKey) validCharKeys.add(uidAliasKey);
                        }
                    }
                } catch (e) { /* ignore */ }
            }
            
            const store = getLexStore();
            let migrated = 0;
            let skipped = 0;
            let orphanSkipped = 0;
            
            for (const [key, value] of Object.entries(charLex)) {
                if (!value || typeof value !== 'object') continue;
                
                let worldName, charKey;
                if (key.includes(STORAGE_KEY_SEPARATOR)) {
                    const idx = key.indexOf(STORAGE_KEY_SEPARATOR);
                    worldName = key.slice(0, idx);
                    charKey = key.slice(idx + 1);
                } else {
                    if (!ownWorld) continue;
                    worldName = ownWorld;
                    charKey = key;
                }
                
                if (!worldName || !charKey) continue;
                
                // ★ 重要: 現在のロアブックエントリに存在しないキーは移行しない
                if (validCharKeys.size > 0 && !validCharKeys.has(charKey)) {
                    console.log(`${LOG} 🚫 孤立したキー "${charKey}" の移行をスキップ (world="${worldName}")`);
                    orphanSkipped++;
                    continue;
                }
                
                if (!store[worldName] || typeof store[worldName] !== 'object') {
                    store[worldName] = {};
                }
                
                // ★ additive: per-world store にデータが無い場合のみ追加
                if (!store[worldName][charKey]) {
                    store[worldName][charKey] = normalizeLexData(value);
                    migrated++;
                } else {
                    skipped++;
                }
            }
            
            if (migrated > 0) {
                saveLexStore();
                debugLog(
                    `character.data → per-world store: ${migrated} 件移行 ` +
                    `(char="${charName}", 既存優先で ${skipped} 件スキップ, 孤立キー ${orphanSkipped} 件除外)`
                );
            }
            
            // ★ 重複キーをクリーンアップ
            cleanupLexDuplicateKeys();
            if (typeof saveSettingsDebounced === 'function') {
                saveSettingsDebounced();
            }
        } catch (e) {
            console.warn(LOG, 'migrateCurrentCharacterToWorldStore エラー:', e);
        }
    }
// ============================================================
// ★ per-world store と char.data の重複キーをクリーンアップ
//   - 正規化後のキー（"00_共通ルール"）が存在する場合、
//     非正規化キー（"00_共通ルール（常時有効）"）を削除
//   - プレフィックス付きキー（"咲葉学園␟XXX"）が存在する場合、
//     プレフィックスなしキー（"XXX"）を削除
//   - データ内容は正規化キーを優先（新しい編集は正規化キーに保存される）
// ============================================================
function cleanupLexDuplicateKeys() {
    try {
        const store = getLexStore();
        let removedStore = 0;

        for (const worldName of Object.keys(store)) {
            const map = store[worldName];
            if (!map || typeof map !== 'object') continue;
            for (const key of Object.keys(map)) {
                const normalizedKey = normalizeEntryComment(key);
                if (normalizedKey !== key && map[normalizedKey]) {
                    delete map[key];
                    removedStore++;
                }
            }
        }

        if (removedStore > 0) {
            saveLexStore();
            debugLog(`per-world store の重複キーを ${removedStore} 件削除`);
        }

        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (!char) return;

        const charLex = char?.data?.extensions?.lorebook_expansion;
        if (!charLex || typeof charLex !== 'object') return;

        const charName = typeof char.name === 'string' ? char.name : '';
        const assocWorld =
            (typeof char.data?.extensions?.world === 'string' && char.data.extensions.world) ||
            (typeof char.data?.world === 'string' && char.data.world) ||
            '';
        const ownWorld = assocWorld || charName;

        let removedChar = 0;
        const seenNormalized = new Set();

        for (const key of Object.keys(charLex)) {
            if (key.includes(STORAGE_KEY_SEPARATOR)) {
                const idx = key.indexOf(STORAGE_KEY_SEPARATOR);
                const w = key.slice(0, idx);
                const ck = key.slice(idx + 1);
                const normalizedCk = normalizeEntryComment(ck);
                const normalizedKey = `${w}${STORAGE_KEY_SEPARATOR}${normalizedCk}`;
                if (normalizedKey !== key && charLex[normalizedKey]) {
                    delete charLex[key];
                    removedChar++;
                    continue;
                }
                seenNormalized.add(normalizedKey);
            } else {
                if (!ownWorld) continue;
                const normalizedCk = normalizeEntryComment(key);
                const prefixedKey = `${ownWorld}${STORAGE_KEY_SEPARATOR}${normalizedCk}`;
                if (charLex[prefixedKey]) {
                    delete charLex[key];
                    removedChar++;
                }
            }
        }

        if (removedChar > 0) {
            if (window.CharStore?.saveCharacterExtension) {
                window.CharStore.saveCharacterExtension(
                    MODULE_NAME,
                    charLex,
                    { immediate: true }
                );
            }
            debugLog(`char.data の重複キーを ${removedChar} 件削除`);
        }
    } catch (e) {
        console.warn(LOG, 'cleanupLexDuplicateKeys エラー:', e);
    }
}

function getCharacterLexData() {
    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        const ext = char?.data?.extensions?.lorebook_expansion;
        return ext && typeof ext === 'object' ? ext : {};
    } catch (e) {
        return {};
    }
}

function getUidAliasKey(uid) {
    if (uid === null || uid === undefined || uid === '') return null;
    return `__uid__${String(uid)}`;
}

function mergeAliasDummyVisibility(aliasManager, namedManager) {
    if (!namedManager || aliasManager?.dummyVisible === true || aliasManager?.dummyVisible === false) {
        return aliasManager;
    }
    if (namedManager.dummyVisible === true || namedManager.dummyVisible === false) {
        return { ...(aliasManager || {}), dummyVisible: namedManager.dummyVisible };
    }
    return aliasManager;
}

const entryNameSnapshots = new Map();

function detectEntryRename(worldName, uid, entry) {
    if (!worldName || uid === null || uid === undefined || !entry) {
        return { renamed: false, oldName: '', newName: '' };
    }

    const newName = normalizeEntryComment(
        typeof entry.comment === 'string' ? entry.comment : ''
    );
    if (!newName) return { renamed: false, oldName: '', newName: '' };

    const snapshotKey = `${worldName}::${String(uid)}`;
    const oldName = entryNameSnapshots.get(snapshotKey) || '';

    if (!oldName) {
        entryNameSnapshots.set(snapshotKey, newName);
        return { renamed: false, oldName: '', newName };
    }

    if (oldName !== newName) {
        entryNameSnapshots.set(snapshotKey, newName);
        return { renamed: true, oldName, newName };
    }

    return { renamed: false, oldName, newName };
}

function migrateImageMappingOnRename(worldName, uid, entry, renameInfo) {
    if (!renameInfo?.renamed) return;

    const { oldName, newName } = renameInfo;

    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (!char?.data?.extensions) return;
        window.ImageDisplayTombstones?.unmarkDeleted?.(char.name, [oldName, newName]);

        const ext = char.data.extensions;
        const imageMap = ext.image_display_extension;
        const bagState = ext.image_display_bag_state;
        let imageChanged = false;
        let bagChanged = false;

        if (imageMap && typeof imageMap === 'object' && !imageMap[newName]) {
            if (Object.prototype.hasOwnProperty.call(imageMap, oldName)) {
                imageMap[newName] = imageMap[oldName];
                delete imageMap[oldName];
                imageChanged = true;
            }
        }

        if (bagState && typeof bagState === 'object') {
            for (const prefix of ['kw::', 'ek::']) {
                const oldKey = `${prefix}${oldName}`;
                const newKey = `${prefix}${newName}`;
                if (
                    Object.prototype.hasOwnProperty.call(bagState, oldKey) &&
                    !Object.prototype.hasOwnProperty.call(bagState, newKey)
                ) {
                    bagState[newKey] = bagState[oldKey];
                    delete bagState[oldKey];
                    bagChanged = true;
                }
            }
        }

        if (imageChanged) {
            window.CharStore?.saveCharacterExtension?.(
                'image_display_extension', imageMap, { immediate: true, replace: true }
            );
        }
        if (bagChanged) {
            window.CharStore?.saveCharacterExtension?.(
                'image_display_bag_state', bagState, { immediate: true, replace: true }
            );
        }
    } catch (e) {
        console.warn(LOG, '画像マッピング移行エラー:', e);
    }
}

function _getDataFor(worldName, uid, entry) {
    if ((uid === null || uid === undefined) && entry) {
        uid = entry.uid ?? entry.id;
    }
    const empty = {
        img_prompt: '',
        negative_prompt: '',
        resolution: '1280x720',
        templates: [{ img_prompt: '', negative_prompt: '', resolution: '1280x720' }],
        selectedTemplate: '0',
        choices: [],
        choiceManager: createDefaultChoiceManager(),
        userText: '',
        userTextPosition: 'before',
        startEntry: false,
        variables: [],
    };

    if (!worldName || uid === null || uid === undefined) {
        return empty;
    }

    const renameInfo = detectEntryRename(worldName, uid, entry);
    migrateImageMappingOnRename(worldName, uid, entry, renameInfo);

    const charKey = getCharKey(entry, uid);
    if (!charKey) {
        return empty;
    }

    const store = getWorldLexStore(worldName);
    const uidAliasKey = getUidAliasKey(uid);

    if (renameInfo.renamed && renameInfo.oldName) {
        const oldRec = store[renameInfo.oldName];
        if (oldRec && typeof oldRec === 'object') {
            store[renameInfo.newName] = normalizeLexData(oldRec);
            if (uidAliasKey) {
                store[uidAliasKey] = normalizeLexData(oldRec);
            }
            saveLexStore();
        }
    }

    if (uidAliasKey && store[uidAliasKey] && typeof store[uidAliasKey] === 'object') {
        const aliasData = normalizeLexData(store[uidAliasKey]);
        const namedData = store[charKey] && typeof store[charKey] === 'object'
            ? normalizeLexData(store[charKey])
            : null;

        const aliasHasChoiceManager = aliasData.choiceManager?.enabled === true ||
            (Array.isArray(aliasData.choiceManager?.rules) && aliasData.choiceManager.rules.length > 0);
        const choiceManager = mergeAliasDummyVisibility(aliasData.choiceManager, namedData?.choiceManager);
        const startEntry = aliasData.startEntry === true || namedData?.startEntry === true;
        const userText = aliasData.userText || namedData?.userText || '';
        const aliasHasUserTextPosition = Object.prototype.hasOwnProperty.call(store[uidAliasKey], 'userTextPosition');
        const userTextPosition = aliasHasUserTextPosition
            ? aliasData.userTextPosition
            : (namedData?.userTextPosition || 'before');

        // alias側が空でも、名前キー側に選択肢が残っていればそちらを優先する
        if (aliasData.choices.length === 0 && namedData && namedData.choices.length > 0) {
            const mergedData = {
                ...namedData,
                choiceManager: aliasHasChoiceManager ? choiceManager : namedData.choiceManager,
                userText,
                userTextPosition,
                startEntry,
            };
            store[uidAliasKey] = mergedData;
            saveLexStore();
            return mergedData;
        }

        if (startEntry !== aliasData.startEntry) {
            const mergedData = { ...aliasData, choiceManager, startEntry, userText, userTextPosition };
            store[uidAliasKey] = mergedData;
            saveLexStore();
            return mergedData;
        }

        if (choiceManager !== aliasData.choiceManager) {
            const mergedData = { ...aliasData, choiceManager, userText, userTextPosition };
            store[uidAliasKey] = mergedData;
            saveLexStore();
            return mergedData;
        }

        if (userText !== aliasData.userText || userTextPosition !== aliasData.userTextPosition) {
            const mergedData = { ...aliasData, choiceManager, startEntry, userText, userTextPosition };
            store[uidAliasKey] = mergedData;
            saveLexStore();
            return mergedData;
        }

        return aliasData;
    }

    const rec = store[charKey];
    if (rec && typeof rec === 'object') {
        if (uidAliasKey) {
            store[uidAliasKey] = normalizeLexData(rec);
            saveLexStore();
        }
        return normalizeLexData(rec);
    }

    try {
        const charLex = getCharacterLexData();
        const storageKey = getStorageKey(worldName, charKey);
        let legacyData = null;

        if (storageKey && charLex[storageKey] && typeof charLex[storageKey] === 'object') {
            legacyData = normalizeLexData(charLex[storageKey]);
        } else if (charLex[charKey] && typeof charLex[charKey] === 'object') {
            const charInfo = getCurrentCharacterInfo();
            const isOwnLorebook = !!charInfo && (
                (charInfo.name && worldName === charInfo.name) ||
                (charInfo.associatedWorld && worldName === charInfo.associatedWorld)
            );
            if (isOwnLorebook) {
                legacyData = normalizeLexData(charLex[charKey]);
            }
        }

        if (legacyData) {
            store[charKey] = legacyData;
            saveLexStore();
            debugLog(`character.data から per-world store へ移行: ${worldName}::${charKey}`);
            return legacyData;
        }
    } catch (e) {
        console.warn(LOG, 'character.data からの移行に失敗:', e);
    }

    return empty;
}

function getDataFor(worldName, uid, entry) {
    if ((uid === null || uid === undefined) && entry) {
        uid = entry.uid ?? entry.id;
    }
    const data = _getDataFor(worldName, uid, entry);
    if (!worldName || uid === null || uid === undefined) return data;
    const charKey = getCharKey(entry, uid);
    if (!charKey) return data;
    const store = getWorldLexStore(worldName);
    const uidAliasKey = getUidAliasKey(uid);
    const keys = [charKey, uidAliasKey].filter(Boolean);
    if (!keys.some(key => store[key] && typeof store[key] === 'object')) return data;
    const normalized = normalizeLexData(data);
    let storeChanged = false;
    for (const key of keys) {
        if (!store[key] || JSON.stringify(normalizeLexData(store[key])) !== JSON.stringify(normalized)) {
            store[key] = normalized;
            storeChanged = true;
        }
    }
    let mirrorChanged = false;
    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (char) {
            if (!char.data) char.data = {};
            if (!char.data.extensions) char.data.extensions = {};
            const mirror = char.data.extensions[MODULE_NAME] || {};
            char.data.extensions[MODULE_NAME] = mirror;
            const mirrorKeys = [
                getStorageKey(worldName, charKey),
                uidAliasKey ? getStorageKey(worldName, uidAliasKey) : null,
            ].filter(Boolean);
            for (const key of mirrorKeys) {
                if (!mirror[key] || JSON.stringify(normalizeLexData(mirror[key])) !== JSON.stringify(normalized)) {
                    mirror[key] = JSON.parse(JSON.stringify(normalized));
                    mirrorChanged = true;
                }
            }
            if (mirrorChanged && window.CharStore?.saveCharacterExtension) {
                window.CharStore.saveCharacterExtension(MODULE_NAME, mirror);
            }
        }
    } catch (e) {
        console.warn(`${LOG} LEXレコード同期エラー:`, e);
    }
    if (storeChanged) saveLexStore();
    return data;
}

function setDataFor(worldName, uid, entry, data) {
    if ((uid === null || uid === undefined) && entry) {
        uid = entry.uid ?? entry.id;
    }
    if (!worldName || uid === null || uid === undefined) return;

    const renameInfo = detectEntryRename(worldName, uid, entry);
    migrateImageMappingOnRename(worldName, uid, entry, renameInfo);

    const normalized = normalizeLexData(data);
    const charKey = getCharKey(entry, uid);
    if (!charKey) {
        debugLog('charKey 取得失敗のため保存スキップ:', { worldName, uid });
        return;
    }

    // ── 1) per-world store へ保存（一次情報源）──
    const store = getWorldLexStore(worldName);
    store[charKey] = normalized;

    const uidAliasKey = getUidAliasKey(uid);
    if (uidAliasKey) {
        store[uidAliasKey] = normalized;
    }

    saveLexStore();
    if (typeof saveSettingsDebounced === 'function') {
        saveSettingsDebounced();
    }
    // ギャラリー再オープンやリロード前に確実に永続化されるよう即時保存も試行
    try {
        const ctx = getContext();
        if (ctx && typeof ctx.saveSettings === 'function') {
            ctx.saveSettings();
        }
    } catch (e) { /* ignore */ }
    debugLog(`per-world store に保存: ${worldName}::${charKey}`);

    // ── 2) character.data にもミラー保存（JSONエクスポート/インポート用）──
    //    プライマリはあくまで per-world store。character.data は
    //    JSON の可搬性のためのコピー。
    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (!char) return;

        if (!char.data) char.data = {};
        if (!char.data.extensions) char.data.extensions = {};
        if (!char.data.extensions[MODULE_NAME] ||
            typeof char.data.extensions[MODULE_NAME] !== 'object') {
            char.data.extensions[MODULE_NAME] = {};
        }

        const storageKey = getStorageKey(worldName, charKey);
        if (!storageKey) return;

        char.data.extensions[MODULE_NAME][storageKey] =
            JSON.parse(JSON.stringify(normalized));
        if (uidAliasKey) {
            const aliasStorageKey = getStorageKey(worldName, uidAliasKey);
            if (aliasStorageKey) {
                char.data.extensions[MODULE_NAME][aliasStorageKey] =
                    JSON.parse(JSON.stringify(normalized));
            }
        }

        // CharStore 経由でサーバ保存（デバウンス付き・export時の _backup も同期更新される）
        if (window.CharStore?.saveCharacterExtension) {
            window.CharStore.saveCharacterExtension(
                MODULE_NAME,
                char.data.extensions[MODULE_NAME]
            );
        }
        debugLog(`character.data にミラー保存: ${storageKey}`);
    } catch (e) {
        console.warn(LOG, 'character.data へのミラー保存に失敗:', e);
    }

    // ★ イベントを発火
    try {
        window.dispatchEvent(new CustomEvent('lbe-lex-data-updated', {
            detail: { worldName, uid, entry, data: normalized }
        }));
    } catch (e) { /* ignore */ }
}

function getRawStartEntryName(entry, uid) {
    const comment = typeof entry?.comment === 'string' ? entry.comment.trim() : '';
    if (comment) return comment;
    const key = getEntryKeys(entry)
        .map(value => String(value ?? '').trim())
        .find(Boolean);
    if (key) return key;
    return uid === null || uid === undefined ? '' : String(uid);
}

function getStartEntryName(entry, uid, worldName = null) {
    return replaceVariableText(getRawStartEntryName(entry, uid), worldName);
}

function findStartEntry(worldName, entries) {
    if (!worldName || !entries || typeof entries !== 'object') return null;
    for (const entry of Object.values(entries)) {
        if (!entry) continue;
        const uid = getChoiceEntryUid(entries, entry);
        const data = getDataFor(worldName, uid, entry);
        if (data?.startEntry !== true) continue;
        return {
            worldName,
            uid: String(uid),
            entry,
            data,
            name: getStartEntryName(entry, uid, worldName),
        };
    }
    return null;
}

async function getStartEntry(worldName = getChoicesWorldName()) {
    if (!worldName) return null;
    const entries = await loadWorldInfoEntriesByName(worldName);
    const result = findStartEntry(worldName, entries);
    if (!result) return null;
    const name = await resolveVariableText(
        getRawStartEntryName(result.entry, result.uid),
        worldName
    );
    return { ...result, name };
}

function syncStartEntryCheckboxes(worldName, activeUid) {
    document.querySelectorAll('.lbe-section').forEach(section => {
        if (section.getAttribute('data-lbe-world-name') !== worldName) return;
        const checkbox = section.querySelector('.lbe-start-entry-checkbox');
        if (!checkbox) return;
        checkbox.checked = activeUid !== null && activeUid !== undefined &&
            String(section.getAttribute(ATTR_UID)) === String(activeUid);
    });
}

const _startEntryUpdateQueues = new Map();

async function setStartEntry(worldName, uid, entry, data, enabled) {
    if (!worldName || uid === null || uid === undefined) return null;
    const previous = _startEntryUpdateQueues.get(worldName) || Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
        const nextData = data || getDataFor(worldName, uid, entry);
        nextData.startEntry = enabled === true;
        let entries = null;
        if (enabled) {
            entries = await loadWorldInfoEntriesByName(worldName);
            if (!entries) throw new Error(`世界情報エントリを取得できません: ${worldName}`);
            for (const otherEntry of Object.values(entries)) {
                if (!otherEntry) continue;
                const otherUid = getChoiceEntryUid(entries, otherEntry);
                if (String(otherUid) === String(uid)) continue;
                const otherData = getDataFor(worldName, otherUid, otherEntry);
                if (otherData?.startEntry !== true) continue;
                otherData.startEntry = false;
                setDataFor(worldName, otherUid, otherEntry, otherData);
            }
        }
        setDataFor(worldName, uid, entry, nextData);
        const activeUid = enabled ? String(uid) : null;
        syncStartEntryCheckboxes(worldName, activeUid);
        if (!enabled) return null;
        return {
            worldName,
            uid: String(uid),
            entry,
            data: getDataFor(worldName, uid, entry),
            name: await resolveVariableText(getRawStartEntryName(entry, uid), worldName),
        };
    });
    _startEntryUpdateQueues.set(worldName, operation);
    try {
        return await operation;
    } finally {
        if (_startEntryUpdateQueues.get(worldName) === operation) {
            _startEntryUpdateQueues.delete(worldName);
        }
    }
}

function getExpansionData(entry) {
    const empty = {
        img_prompt: '',
        negative_prompt: '',
        resolution: '1280x720',
        templates: [{ img_prompt: '', negative_prompt: '', resolution: '1280x720' }],
        selectedTemplate: '0',
        choices: [],
        choiceManager: createDefaultChoiceManager(),
        userText: '',
        userTextPosition: 'before',
        startEntry: false,
        variables: [],
    };

    if (!entry || typeof entry !== 'object') {
        return empty;
    }
    const ext = entry.extensions?.[MODULE_NAME];
    if (!ext || typeof ext !== 'object') {
        return empty;
    }
    return normalizeLexData(ext);
}

function setExpansionData(entry, data) {
    if (!entry || typeof entry !== 'object') return;
    if (!entry.extensions || typeof entry.extensions !== 'object') entry.extensions = {};
    entry.extensions[MODULE_NAME] = normalizeLexData(data);
}

// ============================================================
// ワールドインフォ取得
// ============================================================
async function getWorldInfoModule() {
    try {
        return await import('../../../../world-info.js');
    } catch (e) {
        console.warn(LOG, 'world-info.js import 失敗:', e);
        return null;
    }
}

    // ============================================================
    // ★ world_info entries の同期キャッシュ + 失敗キャッシュ
    //   v2: fetch 最優先方式に変更
    //   - 新規エントリ追加直後は mod.world_info が古いデータを返すことがあるため、
    //     A パス（mod.world_info）を廃止し、fetch を最優先にする。
    //   - 短時間キャッシュ（WORLD_INFO_POSITIVE_CACHE_MS）で UI からの
    //     頻繁な呼び出しによる fetch 連打を防ぐ。
    //   - worldinfo_updated / worldinfo_entries_loaded 受信時は
    //     clearWorldInfoEntriesCache() で即座にキャッシュをクリアする。
    // ============================================================
    const _worldInfoEntriesSyncCache = new Map();      // worldName -> { entries, ts }
    const _worldInfoEntriesInFlight = new Map();
    const _worldInfoEntriesNegativeCache = new Map();  // worldName -> timestamp
    const WORLD_INFO_NEGATIVE_CACHE_MS = 5000;
    const WORLD_INFO_POSITIVE_CACHE_MS = 2000;         // ★ 2秒間は fetch 結果を再利用

    function _hasEntries(entries) {
        return !!entries && typeof entries === 'object' && Object.keys(entries).length > 0;
    }

    function clearWorldInfoEntriesCache(worldName) {
        if (worldName) {
            _worldInfoEntriesSyncCache.delete(worldName);
            _worldInfoEntriesNegativeCache.delete(worldName);
        } else {
            _worldInfoEntriesSyncCache.clear();
            _worldInfoEntriesNegativeCache.clear();
        }
    }

function getCurrentWorldName() {
    const ed = document.querySelector('#world_editor_select');
    if (ed) {
        const opt = ed.options?.[ed.selectedIndex];
        if (opt) {
            const v = (opt.value || '').trim();
            const t = (opt.textContent || '').trim();
            if (v && !/^\d+$/.test(v)) {
                debugLog(`world名を #world_editor_select value から取得: "${v}"`);
                return v;
            }
            if (t && t !== '--- Pick to Edit ---' && t !== '--- 編集するものを選択 ---') {
                debugLog(`world名を #world_editor_select text から取得: "${t}"`);
                return t;
            }
        }
    }

    const wi = document.querySelector('#world_info');
    if (wi) {
        const opts = Array.from(wi.selectedOptions || []);
        const opt = opts[0];
        if (opt) {
            const v = (opt.value || '').trim();
            const t = (opt.textContent || '').trim();
            if (v && !/^\d+$/.test(v)) {
                debugLog(`world名を #world_info value から取得: "${v}"`);
                return v;
            }
            if (t) {
                debugLog(`world名を #world_info text から取得: "${t}"`);
                return t;
            }
        }
    }

    const ctx = getContext();
    const char = ctx?.characters?.[ctx?.characterId];
    const fromChar = char?.data?.extensions?.world || char?.data?.world;
    if (fromChar) {
        debugLog(`world名を character.data.extensions.world から取得: "${fromChar}"`);
        return fromChar;
    }

    debugLog('world名を特定できませんでした');
    return null;
}

async function fetchWorldInfoWithRetry(worldName, maxRetries = WORLDIINFO_FETCH_MAX_RETRIES) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            const resp = await fetch('/api/worldinfo/get', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ name: worldName }),
            });
            if (resp.ok) {
                const data = await resp.json();
                if (data && data.entries) return data.entries;
            }
            debugLog(`/api/worldinfo/get 試行 ${attempt}/${maxRetries} 失敗 (HTTP ${resp.status})`);
        } catch (e) {
            debugLog(`/api/worldinfo/get 試行 ${attempt}/${maxRetries} 例外: ${e.message || e}`);
        }
        if (attempt < maxRetries) {
            await wait(WORLDIINFO_FETCH_RETRY_DELAY_MS * attempt);
        }
    }
    return null;
}

    async function loadWorldInfoEntriesByName(worldName) {
        if (!worldName) return null;

        // ── 1. 成功キャッシュ（短時間 TTL） ──
        if (_worldInfoEntriesSyncCache.has(worldName)) {
            const cached = _worldInfoEntriesSyncCache.get(worldName);
            if (_hasEntries(cached.entries) &&
                (Date.now() - cached.ts) < WORLD_INFO_POSITIVE_CACHE_MS) {
                return cached.entries;
            }
            // TTL 切れ → 削除して fetch へ
            _worldInfoEntriesSyncCache.delete(worldName);
        }

        // ── 2. 失敗キャッシュ（連続 fetch 抑止） ──
        const negTs = _worldInfoEntriesNegativeCache.get(worldName);
        if (negTs && (Date.now() - negTs < WORLD_INFO_NEGATIVE_CACHE_MS)) {
            console.warn(`[LBE] "${worldName}" は直前に失敗したため ${WORLD_INFO_NEGATIVE_CACHE_MS}ms 待機中`);
            return null;
        }

        // ── 3. 並行呼び出しの重複排除 ──
        if (_worldInfoEntriesInFlight.has(worldName)) {
            return await _worldInfoEntriesInFlight.get(worldName);
        }

        const promise = (async () => {
            // === fetch を最優先（cache: no-store で常に最新を取得） ===
            for (let attempt = 1; attempt <= 2; attempt++) {
                try {
                    const resp = await fetch('/api/worldinfo/get', {
                        method: 'POST',
                        headers: getRequestHeaders(),
                        body: JSON.stringify({ name: worldName }),
                        cache: 'no-store',
                    });
                    if (resp.ok) {
                        const data = await resp.json();
                        const e = data?.entries;
                        if (_hasEntries(e)) {
                            _worldInfoEntriesSyncCache.set(worldName, {
                                entries: e,
                                ts: Date.now(),
                            });
                            _worldInfoEntriesNegativeCache.delete(worldName);
                            debugLog(`✅ fetch ヒット: "${worldName}" (${Object.keys(e).length}件)`);
                            return e;
                        }
                        debugLog(`fetch の entries が空 (data keys: ${data ? Object.keys(data).join(',') : 'null'})`);
                    } else {
                        let errBody = '';
                        try { errBody = (await resp.text()).slice(0, 200); } catch (err) {}
                        debugLog(`fetch HTTP ${resp.status} body="${errBody}"`);
                    }
                } catch (err) {
                    debugLog(`fetch 試行 ${attempt}/2 例外: ${err.message || err}`);
                }
                if (attempt < 2) await wait(80);
            }

            // === fetch 失敗時のみ ST 内部キャッシュにフォールバック ===

            // B. window.world_info
            try {
                const e = window.world_info?.[worldName]?.entries;
                if (_hasEntries(e)) {
                    _worldInfoEntriesSyncCache.set(worldName, {
                        entries: e,
                        ts: Date.now(),
                    });
                    console.warn(`[LBE] ⚠️ fetch 失敗 → window.world_info から取得: "${worldName}" (${Object.keys(e).length}件)`);
                    return e;
                }
            } catch (err) { /* ignore */ }

            // C. mod.world_info
            try {
                const mod = await getWorldInfoModule();
                const e = mod?.world_info?.[worldName]?.entries;
                if (_hasEntries(e)) {
                    _worldInfoEntriesSyncCache.set(worldName, {
                        entries: e,
                        ts: Date.now(),
                    });
                    console.warn(`[LBE] ⚠️ fetch 失敗 → mod.world_info から取得: "${worldName}" (${Object.keys(e).length}件)`);
                    return e;
                }
            } catch (err) { /* ignore */ }

            console.warn(`[LBE] ❌ world="${worldName}" のエントリを全経路で取得できませんでした`);
            _worldInfoEntriesNegativeCache.set(worldName, Date.now());
            return null;
        })();

        _worldInfoEntriesInFlight.set(worldName, promise);
        try {
            return await promise;
        } finally {
            _worldInfoEntriesInFlight.delete(worldName);
        }
    }

// ============================================================
// 選択肢番号の抽出
// ============================================================
const CHOICE_PATTERNS = [
    /選択肢[「『"']?(\d{1,4})[」』"']?/,
    /choice[^\d]{0,3}(\d{1,4})/i,
    /(?:^|\s)(\d{3,4})(?:\s|$|[\u3000。.,])/,
    /(\d{3})/,
];

function extractChoiceNumber(text) {
    if (!text || typeof text !== 'string') return null;
    for (const pat of CHOICE_PATTERNS) {
        const m = text.match(pat);
        if (m) return String(m[1]).padStart(3, '0');
    }
    return null;
}

function getEntryKeys(entry) {
    if (!entry) return [];
    if (Array.isArray(entry.keys) && entry.keys.length) return entry.keys;
    if (Array.isArray(entry.key) && entry.key.length) return entry.key;
    if (typeof entry.keys === 'string' && entry.keys.trim()) return [entry.keys];
    if (typeof entry.key === 'string' && entry.key.trim()) return [entry.key];
    return [];
}

function findEntryByChoice(entries, choiceNum) {
    if (!entries || !choiceNum) return null;
    const list = getOrderedWorldInfoEntries(entries);
    let partial = null;
    for (const entry of list) {
        if (!entry) continue;
        for (const key of getEntryKeys(entry)) {
            const k = String(key).trim();
            if (k === choiceNum) return entry;
            if (!partial && (k.startsWith(choiceNum) || k.includes(choiceNum))) {
                partial = entry;
            }
        }
    }
    return partial;
}

// ============================================================
// ★ ユーザー発言からエントリを特定（文章方式 + 番号方式）
//   1. 発言全体がキー or コメントと完全一致するエントリ（文章方式）
//   2. 発言が番号らしい場合のみ番号で検索（旧データ互換）
//      ※「射程400…」のような文章中の数字で誤マッチしないよう限定
// ============================================================
function normalizeChoiceText(s) {
    return String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function createVariablePlaceholderRegex(text) {
    const source = String(text ?? '');
    if (!source.includes('<')) return null;
    const placeholder = /<([^<>\r\n]+)>/g;
    const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let pattern = '^';
    let lastIndex = 0;
    let match;
    let count = 0;
    while ((match = placeholder.exec(source))) {
        pattern += escape(source.slice(lastIndex, match.index)) + '.*?';
        lastIndex = placeholder.lastIndex;
        count++;
    }
    if (!count) return null;
    pattern += escape(source.slice(lastIndex)) + '$';
    return new RegExp(pattern, 'u');
}

function findEntryForUserText(entries, text, worldName = null) {
    if (!entries || !text) return null;
    const list = getOrderedWorldInfoEntries(entries);
    const rawText = String(text);
    const t = normalizeChoiceText(rawText);
    if (!t) return null;
    const textVariants = new Set([t]);
    const substitutedText = normalizeChoiceText(replaceVariableText(rawText, worldName));
    if (substitutedText) textVariants.add(substitutedText);
    const inputPattern = createVariablePlaceholderRegex(t);
    let wildcardMatch = null;

    for (const entry of list) {
        if (!entry) continue;
        const rawCandidates = [
            ...getEntryKeys(entry),
            entry.comment || '',
            normalizeEntryComment(entry.comment || ''),
        ];
        const candidates = [];
        for (const candidate of rawCandidates) {
            if (candidate === null || candidate === undefined || candidate === '') continue;
            candidates.push(candidate, replaceVariableText(candidate, worldName));
        }
        let exactMatch = false;
        let entryWildcardMatch = false;
        for (const candidate of candidates) {
            if (!candidate) continue;
            // プレースホルダ正規表現は「置換前の生の候補」から作成する
            // （置換後だと <...> が消えて正規表現が作成できない）
            const rawNormalized = normalizeChoiceText(candidate);
            const candidatePattern = createVariablePlaceholderRegex(rawNormalized);
            const normalizedCandidate = normalizeChoiceText(replaceVariableText(candidate, worldName));
            if (textVariants.has(normalizedCandidate)) {
                exactMatch = true;
                break;
            }
            if (candidatePattern && (candidatePattern.test(t) || (substitutedText && candidatePattern.test(substitutedText)))) {
                entryWildcardMatch = true;
            } else if (inputPattern && inputPattern.test(normalizedCandidate)) {
                entryWildcardMatch = true;
            }
        }
        if (exactMatch) return entry;
        if (entryWildcardMatch && !wildcardMatch) wildcardMatch = entry;
    }

    if (/^(?:選択肢|choice)?\s*[「『"'【\[]?\d{1,4}(?:$|[\s.:、。」』】\]])/i.test(t)) {
        const n = extractChoiceNumber(t);
        if (n) return findEntryByChoice(list, n);
    }
    if (wildcardMatch) return wildcardMatch;
    return null;
}

// ============================================================
// 応答末尾に choices を差し込む
// ============================================================
const CHOICE_BLOCK_CLASS = 'lbe-choices-block';
let _hiddenChoiceMessages = new WeakSet();

function hideChoicesAfterClick() {
    const chat = getContext()?.chat;
    if (Array.isArray(chat)) {
        for (const message of chat) {
            if (message && typeof message === 'object') _hiddenChoiceMessages.add(message);
        }
    }
    document.querySelectorAll('.' + CHOICE_BLOCK_CLASS).forEach(hideChoiceBlock);
}

function isChoiceMessageHidden(msgIdx) {
    const message = getContext()?.chat?.[msgIdx];
    return !!message && typeof message === 'object' && _hiddenChoiceMessages.has(message);
}

function getChoiceBlockUserText(source = {}, block = null) {
    let userText;
    if (source && Object.prototype.hasOwnProperty.call(source, 'userText')) {
        userText = String(source.userText ?? '');
    } else if (source?.data && Object.prototype.hasOwnProperty.call(source.data, 'userText')) {
        userText = String(source.data.userText ?? '');
    } else if (typeof source?.data?.choiceManager?.userText === 'string') {
        userText = source.data.choiceManager.userText;
    } else {
        return String(block?.dataset?.lbeUserText ?? '');
    }
    return replaceUserTextVariables(
        userText,
        source.worldName,
        source.userTextVariableValues ?? source.variableValues ?? null
    );
}

function getChoiceBlockUserTextPosition(source = {}, block = null) {
    if (source && Object.prototype.hasOwnProperty.call(source, 'userTextPosition')) {
        return source.userTextPosition === 'after' ? 'after' : 'before';
    }
    if (source?.data && Object.prototype.hasOwnProperty.call(source.data, 'userTextPosition')) {
        return source.data.userTextPosition === 'after' ? 'after' : 'before';
    }
    if (typeof source?.data?.choiceManager?.userTextPosition === 'string') {
        return source.data.choiceManager.userTextPosition === 'after' ? 'after' : 'before';
    }
    return block?.dataset?.lbeUserTextPosition === 'after' ? 'after' : 'before';
}

function getChoiceBlockSignature(choices, userText, userTextPosition = 'before') {
    return JSON.stringify(choices) + (userText ? `\x1f${userText}\x1f${userTextPosition}` : '');
}

function ensureChoiceList(block) {
    let list = block.querySelector('.lbe-choices-list');
    if (!list) {
        list = document.createElement('div');
        list.className = 'lbe-choices-list';
        block.appendChild(list);
    }
    return list;
}

const USER_TEXT_FONT_SIZE_CSS = {
    1: '10px',
    2: '13px',
    3: '16px',
    4: '18px',
    5: '24px',
    6: '32px',
    7: '48px',
};

function parseUserTextFontAttributes(source) {
    const attributes = {};
    const pattern = /(size|color)\s*[:=]\s*(?:"([^"]*)"|'([^']*)'|([^;]*?))(?=\s*(?:;|$|(?:size|color)\s*[:=]))/gi;
    let match;
    while ((match = pattern.exec(String(source ?? '')))) {
        const value = (match[2] ?? match[3] ?? match[4] ?? '').trim();
        if (value) attributes[match[1].toLowerCase()] = value;
    }
    if (!Object.keys(attributes).length && String(source ?? '').trim()) return null;
    return attributes;
}

function normalizeUserTextFontSize(value) {
    const size = String(value ?? '').trim();
    if (/^(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|%|pt|vw|vh)$/i.test(size)) return size;
    if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(size)) return null;
    const number = Number(size);
    if (!Number.isFinite(number) || number <= 0) return null;
    if (Number.isInteger(number) && number >= 1 && number <= 7) {
        return USER_TEXT_FONT_SIZE_CSS[String(number)];
    }
    return `${size}px`;
}

function normalizeUserTextFontColor(value) {
    const color = String(value ?? '').trim();
    if (/^(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) {
        return `#${color}`;
    }
    return color;
}

function renderUserTextWithFontTags(element, text) {
    element.textContent = '';
    const styles = [];
    const source = String(text ?? '');
    const tagPattern = /<(\/?)font\b([^>]*)>/gi;
    let cursor = 0;
    let match;

    const append = value => {
        if (!value) return;
        const style = styles[styles.length - 1];
        if (!style?.fontSize && !style?.color) {
            element.appendChild(document.createTextNode(value));
            return;
        }
        const span = document.createElement('span');
        if (style.fontSize) span.style.setProperty('font-size', style.fontSize, 'important');
        if (style.color) span.style.setProperty('color', style.color, 'important');
        span.textContent = value;
        element.appendChild(span);
    };

    while ((match = tagPattern.exec(source))) {
        const closing = match[1] === '/';
        const rawAttributes = match[2] || '';
        if (closing) {
            if (rawAttributes.trim() || styles.length === 0) continue;
            append(source.slice(cursor, match.index));
            styles.pop();
            cursor = tagPattern.lastIndex;
            continue;
        }
        const attributes = parseUserTextFontAttributes(rawAttributes);
        if (!attributes) continue;
        append(source.slice(cursor, match.index));
        const next = { ...(styles[styles.length - 1] || {}) };
        if (attributes.size) {
            const fontSize = normalizeUserTextFontSize(attributes.size);
            if (fontSize) next.fontSize = fontSize;
        }
        if (attributes.color && !/[<>;]/.test(attributes.color)) {
            next.color = normalizeUserTextFontColor(attributes.color);
        }
        styles.push(next);
        cursor = tagPattern.lastIndex;
    }
    append(source.slice(cursor));
}

function updateChoiceBlockUserText(block, userText, userTextPosition = 'before') {
    let textElement = block.querySelector(':scope > .lbe-management-user-text');
    if (!userText) {
        textElement?.remove();
        return;
    }
    if (!textElement) {
        textElement = document.createElement('div');
        textElement.className = 'lbe-management-user-text';
    }
    const list = block.querySelector('.lbe-choices-list');
    if (userTextPosition === 'after') {
        block.appendChild(textElement);
    } else {
        const reference = list || block.firstChild;
        if (reference !== textElement) block.insertBefore(textElement, reference);
    }
    renderUserTextWithFontTags(textElement, userText);
}

function hideChoiceBlock(block) {
    if (!block) return;
    block.classList.add('choice-click-hidden');
    (block.querySelectorAll?.('.lbe-choices-list') || []).forEach(element => element.remove());
    (block.querySelectorAll?.('.rb-dummy') || []).forEach(element => element.remove());
    if (!block.querySelector?.('.lbe-management-user-text')) block.remove();
}

function removeChoiceBlockForRender(block) {
    if (block.classList.contains('choice-click-hidden')) hideChoiceBlock(block);
    else block.remove();
}

function revealChoicesBlock(block) {
    if (!block) return;
    block.classList.remove('choice-click-hidden');
    block.querySelectorAll('.lbe-choice-item').forEach(item => {
        item.classList.remove('choice-click-selected', 'rb-hidden');
        item.removeAttribute('aria-disabled');
        item.style.display = '';
    });
}

function setChoiceBlockSource(block, source) {
    const userText = getChoiceBlockUserText(source, block);
    if (userText) block.dataset.lbeUserText = userText;
    else delete block.dataset.lbeUserText;
    block.dataset.lbeUserTextPosition = getChoiceBlockUserTextPosition(source, block);
    if (source.worldName) block.dataset.lbeWorldName = source.worldName;
    const entryUid = source.uid ?? source.entry?.uid ?? source.entry?.id;
    if (entryUid !== null && entryUid !== undefined) {
        block.dataset.lbeUid = String(entryUid);
    }
    if (typeof source.autoManage === 'boolean') {
        block.dataset.lbeAutoManage = String(source.autoManage);
    }
    if (typeof source.managementResolved === 'boolean') {
        block.dataset.lbeManagementResolved = String(source.managementResolved);
    } else {
        block.removeAttribute?.('data-lbe-management-resolved');
    }
    if (typeof source.managementExpanded === 'boolean') {
        block.dataset.lbeManagementExpanded = String(source.managementExpanded);
    } else {
        block.removeAttribute?.('data-lbe-management-expanded');
    }
}

function renderChoicesBlock(msgIdx, choices, source = {}) {
    const mesEl = msgIdx >= 0 ? document.querySelector(`.mes[mesid="${msgIdx}"]`) : null;
    const mesTextEl = mesEl?.querySelector('.mes_text') || null;
    let container = mesTextEl;
    if (!container && source.managementFallback) {
        const chatEl = document.getElementById('chat');
        if (!chatEl) return null;
        container = chatEl.querySelector(':scope > .lbe-management-fallback');
        if (!container) {
            container = document.createElement('div');
            container.className = 'mes_text lbe-management-fallback';
            chatEl.appendChild(container);
        } else {
            container.classList.add('mes_text');
        }
    }
    if (!container) return null;

    if (mesEl && isChoiceMessageHidden(msgIdx) && !source.stoppedGeneration) {
        mesEl.querySelectorAll('.' + CHOICE_BLOCK_CLASS).forEach(hideChoiceBlock);
        return null;
    }

    const existing = container.querySelector(':scope > .' + CHOICE_BLOCK_CLASS);
    if (source.stoppedGeneration) revealChoicesBlock(existing);
    const userText = getChoiceBlockUserText(source, existing);
    const userTextPosition = getChoiceBlockUserTextPosition(source, existing);
    if ((!Array.isArray(choices) || choices.length === 0) && !userText) {
        container.querySelectorAll('.' + CHOICE_BLOCK_CLASS).forEach(el => el.remove());
        return null;
    }

    const displayChoices = Array.isArray(choices)
        ? choices.map(choice => substituteChoiceForDisplay(choice, source.worldName, source.variableValues))
        : [];

    // ★ 同じ内容のブロックが既にあれば再描画をスキップ
    const newSig = getChoiceBlockSignature(displayChoices, userText, userTextPosition);
    if (existing && userText &&
        (existing.dataset.choiceSig !== newSig || !existing.querySelector('.lbe-choices-list')) &&
        updateChoicesBlock(existing, choices, source)) {
        return existing;
    }
    if (existing && existing.dataset.choiceSig === newSig &&
        (displayChoices.length === 0 || existing.querySelector('.lbe-choices-list'))) {
        setChoiceBlockSource(existing, source);
        updateChoiceBlockUserText(existing, userText, userTextPosition);
        if (source.managementResolved) {
            existing.querySelectorAll('.rb-dummy').forEach(element => element.remove());
            existing.querySelectorAll('.lbe-choice-item').forEach(item => {
                item.style.display = '';
                item.classList.remove('rb-hidden');
            });
        }
        return existing;
    }

    container.querySelectorAll('.' + CHOICE_BLOCK_CLASS).forEach(removeChoiceBlockForRender);

    const block = document.createElement('div');
    block.className = CHOICE_BLOCK_CLASS;
    block.dataset.choiceSig = newSig;
    setChoiceBlockSource(block, source);

    const list = document.createElement('div');
    list.className = 'lbe-choices-list';
    for (const c of displayChoices) {
        const item = document.createElement('div');
        item.className = 'lbe-choice-item';
        item.textContent = normalizeChoiceItem(c);
        list.appendChild(item);
    }
    block.appendChild(list);
    container.appendChild(block);
    updateChoiceBlockUserText(block, userText, userTextPosition);
    if (source.stoppedGeneration) revealChoicesBlock(block);
    debugLog(`選択肢ブロックをメッセージ ${msgIdx} に追加`, choices);
    return block;
}

function updateChoicesBlock(block, choices, source = {}) {
    if (!block) return false;
    const userText = getChoiceBlockUserText(source, block);
    const userTextPosition = getChoiceBlockUserTextPosition(source, block);
    let list = block.querySelector('.lbe-choices-list');
    if (!list && !block.classList.contains('choice-click-hidden')) return false;
    if (!list) list = ensureChoiceList(block);
    const previousUid = block.dataset.lbeUid;
    const nextUid = source.uid ?? source.entry?.uid ?? source.entry?.id;
    const previousText = block.querySelector(':scope > .lbe-management-user-text');
    if (source.preserveUserTextOnEntryChange && previousText && block.parentNode &&
        previousUid !== null && previousUid !== undefined &&
        nextUid !== null && nextUid !== undefined && String(previousUid) !== String(nextUid)) {
        block.parentNode.insertBefore(previousText, block);
    }
    const normalized = Array.isArray(choices)
        ? choices
            .map(choice => substituteChoiceForDisplay(choice, source.worldName, source.variableValues))
            .map(normalizeChoiceItem)
            .filter(Boolean)
        : [];
    block.querySelectorAll('.rb-dummy').forEach(element => element.remove());
    list.innerHTML = '';
    for (const choice of normalized) {
        const item = document.createElement('div');
        item.className = 'lbe-choice-item';
        item.textContent = choice;
        list.appendChild(item);
    }
    block.dataset.choiceSig = getChoiceBlockSignature(normalized, userText, userTextPosition);
    setChoiceBlockSource(block, source);
    updateChoiceBlockUserText(block, userText, userTextPosition);
    block.classList.remove('choice-click-hidden');
    block.removeAttribute('data-choice-management-processed');
    block.removeAttribute('data-choice-management-auto');
    return true;
}

function getOrderedWorldInfoEntries(entries) {
    if (!entries) return [];
    const list = Array.isArray(entries) ? entries : Object.values(entries);
    return list
        .map((entry, index) => {
            const rawOrder = entry?.order ?? entry?.insertion_order;
            const order = rawOrder === null || rawOrder === undefined || rawOrder === '' ? null : Number(rawOrder);
            return { entry, index, order: Number.isFinite(order) ? order : null };
        })
        .sort((left, right) => {
            if (left.order !== null && right.order !== null && left.order !== right.order) {
                return right.order - left.order;
            }
            return left.index - right.index;
        })
        .map(item => item.entry);
}

function getChoiceEntryUid(entries, entry) {
    if (!entry) return null;
    if (entry.uid !== null && entry.uid !== undefined) return entry.uid;
    if (entry.id !== null && entry.id !== undefined) return entry.id;
    if (Array.isArray(entries)) {
        const index = entries.indexOf(entry);
        if (index >= 0) return index;
    }
    const key = Object.keys(entries || {}).find(key => entries[key] === entry);
    return key ?? null;
}

function getChoiceEntryData(worldName, entry, uid) {
    let data = null;
    let fallback = null;
    try { data = getDataFor(worldName, uid, entry); } catch (error) {}
    try { fallback = getExpansionData(entry); } catch (error) {}
    if (isManagementEntry(data) || data?.choiceManager?.enabled === true) return data;
    if (isManagementEntry(fallback) || fallback?.choiceManager?.enabled === true) return fallback;
    return data || fallback || { choices: [] };
}

function findEntryForChoiceItem(entries, choice, worldName = null) {
    const display = normalizeChoiceItem(choice);
    const object = choice && typeof choice === 'object' ? choice : {};
    const text = String(object.text ?? object.content ?? object.label ?? '').trim();
    const id = String(object.id ?? object.number ?? object.code ?? object.num ?? '').trim();
    const normalizedDisplay = normalizeChoiceText(display);
    const normalizedText = normalizeChoiceText(text);
    const candidates = [
        display,
        text,
        normalizedDisplay,
        normalizedText,
        normalizedDisplay.replace(/^\d{1,4}\s*/, ''),
        normalizedText.replace(/^\d{1,4}\s*/, ''),
        normalizeEntryComment(normalizedDisplay),
        normalizeEntryComment(normalizedText),
        object.entry,
        object.target,
    ].filter(value => typeof value === 'string' || typeof value === 'number')
        .map(value => String(value).trim())
        .filter(Boolean);
    const targets = [];
    for (const candidate of candidates) {
        const entry = findEntryForUserText(entries, candidate, worldName);
        if (entry && !targets.includes(entry)) targets.push(entry);
    }
    const numbers = [
        id,
        /^\d+$/.test(id) ? id.padStart(3, '0') : '',
        extractChoiceNumber(display),
    ].filter(Boolean);
    for (const number of numbers) {
        const entry = findEntryByChoice(entries, number);
        if (entry && !targets.includes(entry)) targets.push(entry);
    }
    if (worldName && targets.length > 1) {
        for (const entry of targets) {
            const uid = getChoiceEntryUid(entries, entry);
            const data = getChoiceEntryData(worldName, entry, uid);
            if (isManagementEntry(data)) return entry;
        }
    }
    return targets[0] || null;
}

function getRawChoiceVariables(worldName, entries) {
    const variables = [];
    for (const entry of getOrderedWorldInfoEntries(entries)) {
        if (!entry) continue;
        try {
            const data = getChoiceEntryData(worldName, entry, getChoiceEntryUid(entries, entry));
            variables.push(...(data?.variables || []));
        } catch (error) {}
    }
    if (window.VariableManager?.resolveVariableDeclarationsInOrder) {
        try {
            const resolved = window.VariableManager.resolveVariableDeclarationsInOrder(variables, worldName);
            const values = {};
            for (const name of resolved.definitions.keys()) {
                values[name] = resolved.values[name] ?? resolved.definitions.get(name)?.value;
            }
            return values;
        } catch (error) {}
    }
    const values = {};
    for (const variable of variables) {
        if (variable?.name) values[variable.name] = variable.value;
    }
    return values;
}

async function getChoiceVariables(worldName, entries, entry, cache, forDisplay = false) {
    const cacheKey = forDisplay ? `display:${String(getChoiceEntryUid(entries, entry))}` : entry;
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    const promise = (async () => {
        let values = null;
        if (window.VariableManager?.getVariablesForConditions) {
            try {
                const result = forDisplay
                    ? await window.VariableManager.getVariablesForConditions(worldName, entry, { includeCurrent: false })
                    : await window.VariableManager.getVariablesForConditions(worldName, entry);
                if (result?.ok) values = result.values || {};
            } catch (error) {}
        }
        if (!values) values = getRawChoiceVariables(worldName, entries);
        return values;
    })();
    cache.set(cacheKey, promise);
    return promise;
}

async function getChoiceUserTextVariables(worldName, entries, entry, data, cache = new Map()) {
    const values = await getChoiceVariables(worldName, entries, entry, cache, true);
    const displayValues = { ...values };
    const collectChangeVariables = rawData => {
        for (const variable of rawData?.variables || []) {
            if (String(variable?.name ?? '').endsWith('_change')) {
                displayValues[variable.name] = resolveChangeVariableDisplayValue(variable.value, displayValues);
            }
        }
    };
    for (const item of getOrderedWorldInfoEntries(entries)) {
        if (!item) continue;
        try {
            collectChangeVariables(getChoiceEntryData(worldName, item, getChoiceEntryUid(entries, item)));
        } catch (error) {}
    }
    collectChangeVariables(data);
    return displayValues;
}

async function expandChoiceForDisplay(choice, worldName, entries, visited, variablesCache, options = {}) {
    const target = findEntryForChoiceItem(entries, choice, worldName);
    if (!target) return [choice];
    const uid = getChoiceEntryUid(entries, target);
    const data = getChoiceEntryData(worldName, target, uid);
    if (!isManagementEntry(data)) return [choice];
    const dummyVisibility = normalizeChoiceManager(data.choiceManager).dummyVisible;
    if (options.preserveDummyModes?.length || dummyVisibility !== null) {
        const variables = await getChoiceVariables(worldName, entries, target, variablesCache);
        const resolution = resolveChoiceManager(data, variables);
        if (resolution && shouldPreserveDummyChoice(data, resolution, options)) return [choice];
    }
    return resolveManagementChoicesForDisplay(worldName, entries, target, data, visited, variablesCache, options);
}

async function resolveManagementChoicesForDisplay(worldName, entries, entry, data, visited, variablesCache, options = {}) {
    const uid = getChoiceEntryUid(entries, entry);
    const key = uid === null ? entry : String(uid);
    if (visited.has(key)) return [];
    const nextVisited = new Set(visited);
    nextVisited.add(key);
    const variables = await getChoiceVariables(worldName, entries, entry, variablesCache, true);
    const resolution = resolveChoiceManager(data, variables);
    if (!resolution) return [];
    const choices = Array.isArray(data?.choices) ? data.choices : [];
    let indexes = resolution.visibleIndexes || [];
    if (resolution.mode === 'random') indexes = resolution.randomIndexes || [];
    else if (resolution.mode === 'auto' && Number.isInteger(resolution.autoIndex)) indexes = [resolution.autoIndex];
    const selected = [...new Set(indexes)]
        .filter(index => Number.isInteger(index) && index >= 0 && index < choices.length)
        .map(index => choices[index]);
    if (settings.debug) {
        debugLog(`resolveManagementChoicesForDisplay: uid=${uid} mode=${resolution.mode} visibleIndexes=${JSON.stringify(resolution.visibleIndexes)} selected=${JSON.stringify(selected)}`);
    }
    // random モードでは選択肢を展開せず、元の選択肢をそのまま返す
    // allowAutoSelect が true の場合はランダムな選択肢を autoSelect に設定する
    if (resolution.mode === 'random') {
        if (options.allowAutoSelect && selected.length > 0) {
            if (!options.autoSelect) options.autoSelect = {};
            if (options.autoSelect.choice === undefined) {
                options.autoSelect.choice = selected[Math.floor(Math.random() * selected.length)];
            }
        }
        return selected;
    }
    if (options.allowAutoSelect && resolution.mode === 'auto' && selected.length === 1) {
        if (!options.autoSelect) options.autoSelect = {};
        if (options.autoSelect.choice === undefined) options.autoSelect.choice = selected[0];
        return selected;
    }
    const result = [];
    for (const choice of selected) {
        const target = findEntryForChoiceItem(entries, choice, worldName);
        const targetUid = target ? getChoiceEntryUid(entries, target) : null;
        const targetData = target ? getChoiceEntryData(worldName, target, targetUid) : null;
        const hiddenDummy = targetData && isManagementEntry(targetData) &&
            normalizeChoiceManager(targetData.choiceManager).dummyVisible === false;
        if (hiddenDummy) {
            options.managementExpanded = true;
            result.push(...await expandChoiceForDisplay(choice, worldName, entries, nextVisited, variablesCache, options));
        } else {
            result.push(choice);
        }
    }
    if (settings.debug) {
        debugLog(`resolveManagementChoicesForDisplay result: uid=${uid} mode=${resolution.mode} result=${JSON.stringify(result)}`);
    }
    return result;
}

async function resolveChoicesForDisplay(worldName, entries, entry, data, variablesCache = new Map(), options = {}) {
    const uid = getChoiceEntryUid(entries, entry);
    const visited = new Set();
    let result = [];
    let rootManagementHandled = false;
    if (settings.debug) {
        debugLog(`resolveChoicesForDisplay: uid=${uid} isManagementEntry=${isManagementEntry(data)} resolveRootManagement=${options.resolveRootManagement} choiceManagerEnabled=${data?.choiceManager?.enabled}`);
    }
    if (options.resolveRootManagement || isManagementEntry(data)) {
        const rootData = isManagementEntry(data) ? data : getChoiceEntryData(worldName, entry, uid);
        if (isManagementEntry(rootData)) {
            rootManagementHandled = true;
            result = await resolveManagementChoicesForDisplay(worldName, entries, entry, rootData, visited, variablesCache, options);
        }
    }
    if (!rootManagementHandled) {
        if (settings.debug) {
            debugLog(`resolveChoicesForDisplay: uid=${uid} taking non-management branch, choices=${JSON.stringify(data?.choices)}`);
        }
        const choices = Array.isArray(data?.choices) ? data.choices : [];
        if (entry) visited.add(uid === null ? entry : String(uid));
        for (const choice of choices) {
            result.push(...await expandChoiceForDisplay(choice, worldName, entries, visited, variablesCache, options));
        }
    }
    const variables = await getChoiceVariables(worldName, entries, entry, variablesCache, true);
    if (options.autoSelect?.choice !== undefined) {
        options.autoSelect.choice = substituteChoiceForDisplay(options.autoSelect.choice, worldName, variables);
    }
    return result.map(choice => substituteChoiceForDisplay(choice, worldName, variables));
}

async function prepareEntryOutput(worldName, entries, entry, data, options = {}) {
    const autoOptions = options.autoOptions || {
        allowAutoSelect: options.allowAutoSelect === true,
        resolveRootManagement: options.resolveRootManagement === true,
        preserveDummyModes: options.preserveDummyModes || ['random', 'auto'],
        autoSelect: {},
    };
    const variablesCache = options.variablesCache || new Map();
    const choices = options.resolveChoices !== false && typeof resolveChoicesForDisplay === 'function'
        ? await resolveChoicesForDisplay(worldName, entries, entry, data, variablesCache, autoOptions)
        : (Array.isArray(data?.choices) ? data.choices : []);
    let userTextVariableValues = null;
    if (typeof getChoiceUserTextVariables === 'function') {
        try {
            userTextVariableValues = await getChoiceUserTextVariables(worldName, entries, entry, data, variablesCache);
        } catch (error) {}
    }
    const source = {
        worldName,
        entry: options.sourceEntry || entry,
        autoManage: options.autoManage === true,
        managementResolved: options.managementResolved !== false,
        managementExpanded: autoOptions.managementExpanded === true,
        managementFallback: options.managementFallback === true,
        stoppedGeneration: options.stoppedGeneration === true,
        preserveUserTextOnEntryChange: options.preserveUserTextOnEntryChange === true,
        userText: data?.userText || data?.choiceManager?.userText || '',
        userTextVariableValues,
        userTextPosition: data?.userTextPosition || data?.choiceManager?.userTextPosition || 'before',
    };
    return { choices, userTextVariableValues, autoOptions, source, variablesCache };
}

const _autoSelectedMessages = new WeakSet();
let _stoppedGenerationMessages = new WeakSet();
let _stoppedGenerationActive = false;
let _stoppedGenerationTimer = null;

function clearStoppedGeneration() {
    _stoppedGenerationActive = false;
    _stoppedGenerationMessages = new WeakSet();
    if (_stoppedGenerationTimer) {
        clearTimeout(_stoppedGenerationTimer);
        _stoppedGenerationTimer = null;
    }
}

// ★ 自動遷移の無限ループ防止: 時間ウィンドウ内の自動遷移回数を制限
let _autoNavWindowStart = 0;
let _autoNavCount = 0;
const AUTO_NAV_WINDOW_MS = 10000;
const AUTO_NAV_MAX_STEPS = 20;

function checkAutoNavLimit() {
    const now = Date.now();
    if (now - _autoNavWindowStart > AUTO_NAV_WINDOW_MS) {
        _autoNavWindowStart = now;
        _autoNavCount = 0;
    }
    _autoNavCount++;
    return _autoNavCount <= AUTO_NAV_MAX_STEPS;
}

function clickAutoChoice(block, choice) {
    if (!block || choice === undefined || choice === null) return false;
    const rawTargetText = normalizeChoiceItem(choice);
    const targetTexts = new Set([
        normalizeChoiceText(rawTargetText),
        normalizeChoiceText(replaceVariableText(rawTargetText, block.dataset.lbeWorldName)),
    ]);
    const allItems = Array.from(block.querySelectorAll('.lbe-choice-item'));
    const item = allItems.find(element =>
        !element.classList.contains('rb-dummy') &&
        targetTexts.has(normalizeChoiceText(element.textContent))
    );
    if (settings.debug) {
        debugLog(`clickAutoChoice: choice="${choice}" targetTexts=${JSON.stringify([...targetTexts])} items=${JSON.stringify(allItems.map(el => el.textContent))} found=${!!item}`);
    }
    if (!item || typeof item.click !== 'function') return false;
    if (item.dataset) item.dataset.lbeAutoSelect = 'true';
    item.click();
    if (item.dataset) delete item.dataset.lbeAutoSelect;
    return true;
}

function applyManagementChangesForAutoSelection(worldName, entries, entry, data, autoOptions) {
    if (!autoOptions.allowAutoSelect || autoOptions.autoSelect?.choice === undefined || !isManagementEntry(data)) return;
    try {
        window.VariableManager?.applyChangeVariablesForEntry?.(worldName, entries, entry, data, { force: true });
    } catch (error) {
        console.warn(LOG, '自動選択の管理エントリ変数更新に失敗しました:', error);
    }
}

function removeAllChoicesBlocks() {
    document.querySelectorAll('.' + CHOICE_BLOCK_CLASS).forEach(hideChoiceBlock);
}

async function appendChoicesToLastAiMessage(options = {}) {
    if (!settings.enabled || !settings.autoAppendChoices) return;
    if (_stoppedGenerationActive) return appendChoicesForStoppedGeneration();

    const ctx = getContext();
    if (!ctx?.chat || ctx.chat.length === 0) return;

    // ★ 非同期処理中のキャラ切替を検出するため、開始時のキャラIDを記録
    const startCharId = ctx?.characterId;
    const startCharName = ctx?.characters?.[ctx?.characterId]?.name || null;

    let lastAiIdx = -1;
    let lastNonSystemIdx = -1;
    for (let i = ctx.chat.length - 1; i >= 0; i--) {
        const m = ctx.chat[i];
        if (m.is_system) continue;
        if (lastNonSystemIdx < 0) lastNonSystemIdx = i;
        if (!m.is_user) { lastAiIdx = i; break; }
    }
    if (lastAiIdx < 0) return;

    let lastUserIdx = -1;
    for (let i = lastAiIdx - 1; i >= 0; i--) {
        const m = ctx.chat[i];
        if (m.is_system) continue;
        if (m.is_user) { lastUserIdx = i; break; }
    }
    if (lastUserIdx < 0) return;

    const userText = ctx.chat[lastUserIdx].mes || '';
    if (!userText.trim()) return;

    // ★ キャラ関連ワールドを最優先（UIの stale 状態を回避）
    const worldName = getChoicesWorldName();
    if (!worldName) return;

    const entries = await loadWorldInfoEntriesByName(worldName);
    if (!entries) return;
    if (_stoppedGenerationActive) return appendChoicesForStoppedGeneration();

    // ★ 非同期処理後にキャラが切り替わっていないか確認
    const ctxAfter = getContext();
    if (ctxAfter?.characterId !== startCharId) {
        debugLog(
            `キャラが切り替わったため選択肢表示をスキップ ` +
            `(start="${startCharName}", current="${ctxAfter?.characters?.[ctxAfter?.characterId]?.name || '?'}")`
        );
        return;
    }

    const entry = findEntryForUserText(entries, userText, worldName);
    if (!entry) return;

    // ★ エントリが実際に期待するワールドのものか防御的チェック
    const entryWorld = typeof entry.world === 'string' ? entry.world : '';
    if (entryWorld && entryWorld !== worldName) {
        debugLog(
            `エントリのワールド不一致を検出: expected="${worldName}", actual="${entryWorld}" ` +
            `（別キャラのロアブック混入を防止）`
        );
        return;
    }

    const uid = getChoiceEntryUid(entries, entry);
    if (uid === null || uid === undefined) return;

    const data = getDataFor(worldName, uid, entry);
    if (!data) return;
    const autoMessage = ctx.chat[lastAiIdx];
    const autoOptions = {
        allowAutoSelect: options.allowAutoSelect === true && lastNonSystemIdx === lastAiIdx &&
            autoMessage && typeof autoMessage === 'object' && !_autoSelectedMessages.has(autoMessage) &&
            !_stoppedGenerationMessages.has(autoMessage) && !_stoppedGenerationMessages.has(ctx.chat[lastUserIdx]) &&
            checkAutoNavLimit(),
        preserveDummyModes: ['random', 'auto'],
        autoSelect: {},
    };
    const output = await prepareEntryOutput(worldName, entries, entry, data, {
        autoOptions,
        autoManage: lastNonSystemIdx === lastAiIdx,
        managementResolved: true,
    });
    if (_stoppedGenerationActive) return appendChoicesForStoppedGeneration();
    if (getContext()?.characterId !== startCharId) return;

    const block = renderChoicesBlock(lastAiIdx, output.choices, output.source);
    if (block && autoOptions.allowAutoSelect && autoOptions.autoSelect?.choice !== undefined) {
        applyManagementChangesForAutoSelection(worldName, entries, entry, data, autoOptions);
        if (clickAutoChoice(block, autoOptions.autoSelect.choice)) {
            _autoSelectedMessages.add(autoMessage);
        }
    }
}

// ============================================================
// ★ 全 AI メッセージに対して選択肢ブロックを描画
// ============================================================
async function appendChoicesToAllAiMessages(options = {}) {
    if (!settings.enabled || !settings.autoAppendChoices) return;
    if (_stoppedGenerationActive) return appendChoicesForStoppedGeneration();

    const ctx = getContext();
    if (!ctx?.chat || ctx.chat.length === 0) return;

    // ★ 非同期処理中のキャラ切替を検出するため、開始時のキャラIDを記録
    const startCharId = ctx?.characterId;
    const startCharName = ctx?.characters?.[ctx?.characterId]?.name || null;

    let lastAiIdx = -1;
    let lastNonSystemIdx = -1;
    for (let i = ctx.chat.length - 1; i >= 0; i--) {
        const message = ctx.chat[i];
        if (message.is_system) continue;
        if (lastNonSystemIdx < 0) lastNonSystemIdx = i;
        if (!message.is_user) {
            lastAiIdx = i;
            break;
        }
    }

    // ★ キャラ関連ワールドを最優先
    const worldName = getChoicesWorldName();
    if (!worldName) return;

    const entries = await loadWorldInfoEntriesByName(worldName);
    if (!entries) return;
    if (_stoppedGenerationActive) return appendChoicesForStoppedGeneration();

    // ★ 非同期処理後にキャラが切り替わっていないか確認
    const ctxAfter = getContext();
    if (ctxAfter?.characterId !== startCharId) {
        debugLog(
            `キャラが切り替わったため選択肢表示をスキップ ` +
            `(start="${startCharName}", current="${ctxAfter?.characters?.[ctxAfter?.characterId]?.name || '?'}")`
        );
        return;
    }

    const variablesCache = new Map();
    let pendingUserText = null;
    let pendingUserMessage = null;
    for (let i = 0; i < ctx.chat.length; i++) {
        const m = ctx.chat[i];
        if (m.is_system) continue;
        if (m.is_user) {
            pendingUserText = m.mes || '';
            pendingUserMessage = m;
            continue;
        }
        // AI メッセージ
        if (pendingUserText === null) continue;
        const userText = pendingUserText;
        const userMessage = pendingUserMessage;
        pendingUserText = null;
        pendingUserMessage = null;
        if (!userText.trim()) continue;

        const entry = findEntryForUserText(entries, userText, worldName);
        if (!entry) continue;

        // ★ エントリのワールド不一致チェック（別キャラのロアブック混入防止）
        const entryWorld = typeof entry.world === 'string' ? entry.world : '';
        if (entryWorld && entryWorld !== worldName) continue;

        const uid = getChoiceEntryUid(entries, entry);
        if (uid === null || uid === undefined) continue;

        const data = getDataFor(worldName, uid, entry);
        if (!data) continue;
        const autoMessage = ctx.chat[i];
        const autoOptions = {
            allowAutoSelect: options.allowAutoSelect === true && i === lastAiIdx &&
                lastNonSystemIdx === lastAiIdx && autoMessage && typeof autoMessage === 'object' &&
                !_autoSelectedMessages.has(autoMessage) && !_stoppedGenerationMessages.has(autoMessage) &&
                !_stoppedGenerationMessages.has(userMessage) && checkAutoNavLimit(),
            preserveDummyModes: ['random', 'auto'],
            autoSelect: {},
        };
        const output = await prepareEntryOutput(worldName, entries, entry, data, {
            autoOptions,
            variablesCache,
            autoManage: i === lastAiIdx && lastNonSystemIdx === lastAiIdx,
            managementResolved: true,
        });
        if (_stoppedGenerationActive) return appendChoicesForStoppedGeneration();
        if (getContext()?.characterId !== startCharId) return;

        const block = renderChoicesBlock(i, output.choices, output.source);
        if (block && autoOptions.allowAutoSelect && autoOptions.autoSelect?.choice !== undefined) {
            applyManagementChangesForAutoSelection(worldName, entries, entry, data, autoOptions);
            if (clickAutoChoice(block, autoOptions.autoSelect.choice)) {
                _autoSelectedMessages.add(autoMessage);
            }
        }
    }
}

async function appendChoicesForStoppedGeneration() {
    if (!settings.enabled || !settings.autoAppendChoices) return;

    const ctx = getContext();
    if (!ctx?.chat || ctx.chat.length === 0) return;

    const startCharId = ctx?.characterId;
    let lastUserIdx = -1;
    for (let i = ctx.chat.length - 1; i >= 0; i--) {
        const message = ctx.chat[i];
        if (!message.is_system && message.is_user) {
            lastUserIdx = i;
            break;
        }
    }
    if (lastUserIdx < 0) return;

    const userText = ctx.chat[lastUserIdx].mes || '';
    if (!userText.trim()) return;

    let lastAiIdx = -1;
    for (let i = lastUserIdx + 1; i < ctx.chat.length; i++) {
        const message = ctx.chat[i];
        if (!message.is_system && !message.is_user) lastAiIdx = i;
    }

    const autoMessage = lastAiIdx >= 0 ? ctx.chat[lastAiIdx] : null;
    _stoppedGenerationActive = true;
    for (const message of [ctx.chat[lastUserIdx], autoMessage]) {
        if (!message || typeof message !== 'object') continue;
        _stoppedGenerationMessages.add(message);
        _hiddenChoiceMessages.delete(message);
    }

    const worldName = getChoicesWorldName();
    if (!worldName) return;
    const entries = await loadWorldInfoEntriesByName(worldName);
    if (!entries || !_stoppedGenerationActive || getContext()?.characterId !== startCharId) return;

    const entry = findEntryForUserText(entries, userText, worldName);
    if (!entry) return;
    const entryWorld = typeof entry.world === 'string' ? entry.world : '';
    if (entryWorld && entryWorld !== worldName) return;

    const uid = getChoiceEntryUid(entries, entry);
    if (uid === null || uid === undefined) return;
    const data = getDataFor(worldName, uid, entry);
    if (!data) return;

    const autoOptions = {
        allowAutoSelect: false,
        preserveDummyModes: ['random', 'auto'],
        autoSelect: {},
        managementExpanded: true,
    };
    const output = await prepareEntryOutput(worldName, entries, entry, data, {
        autoOptions,
        autoManage: true,
        managementResolved: true,
        managementFallback: true,
        stoppedGeneration: true,
    });
    if (!_stoppedGenerationActive || getContext()?.characterId !== startCharId) return;

    document.querySelectorAll('.lbe-management-fallback').forEach(element => element.remove());
    removeAllChoicesBlocks();
    const block = renderChoicesBlock(lastAiIdx, output.choices, output.source);
    if (block) revealChoicesBlock(block);
}

let _choicesRefreshTimer = null;
function scheduleChoicesRefresh() {
    const navigationGeneration = window.__lbeManagementNavigationGeneration || 0;
    if (window.__lbeManagementNavigationInFlight) return;
    if (_choicesRefreshTimer) clearTimeout(_choicesRefreshTimer);
    _choicesRefreshTimer = setTimeout(() => {
        _choicesRefreshTimer = null;
        if (window.__lbeManagementNavigationInFlight ||
            (window.__lbeManagementNavigationGeneration || 0) !== navigationGeneration) return;
        refreshAllChoicesBlocks();
    }, 100);
}

function refreshAllChoicesBlocks() {
    removeAllChoicesBlocks();
    appendChoicesToAllAiMessages().catch(e => console.warn(LOG, e));
}

// ============================================================
// UI 注入 (ロアブック編集画面)
// ============================================================
const UI_SECTION_CLASS = 'lbe-section';
const ATTR_UID = 'data-lbe-uid';

const COLLAPSIBLE_CLASS = 'lbe-collapsible';
const COLLAPSED_CLASS = 'lbe-extras-collapsed';
const TOGGLE_BTN_CLASS = 'lbe-extras-toggle';
const TOGGLE_ICON_CLASS = 'lbe-extras-icon';

let _saveTimer = null;
function triggerWorldInfoSave() {
    if (_saveTimer) clearTimeout(_saveTimer);
    _saveTimer = setTimeout(async () => {
        const worldName = getCurrentWorldName();
        if (!worldName) return;
        const mod = await getWorldInfoModule();

        try {
            if (mod && (!mod.world_info || !mod.world_info[worldName])) {
                debugLog(`world_info["${worldName}"] 未ロード → 復元を試行`);
                try {
                    const resp = await fetch('/api/worldinfo/get', {
                        method: 'POST',
                        headers: getRequestHeaders(),
                        body: JSON.stringify({ name: worldName }),
                    });
                    if (resp.ok) {
                        const data = await resp.json();
                        if (data && data.entries) {
                            if (!mod.world_info) mod.world_info = {};
                            mod.world_info[worldName] = {
                                entries: data.entries,
                                name: data.name || worldName,
                            };
                            debugLog(`world_info["${worldName}"] 復元完了`);
                        }
                    }
                } catch (e) {
                    console.warn(LOG, 'world_info 復元失敗:', e);
                }
            }

            if (mod && typeof mod.saveWorldInfo === 'function') {
                await mod.saveWorldInfo(worldName, true);
                debugLog('saveWorldInfo 実行:', worldName);
            } else {
                const entryEl = document.querySelector('.world_entry[uid]');
                if (entryEl && window.$) {
                    window.$(entryEl).trigger('change');
                }
            }
        } catch (e) {
            console.warn(LOG, 'world info 保存失敗:', e);
        }
    }, 500);
}

// ============================================================
// ★ SD 拡張が対応している解像度のリストを取得
// ============================================================
function getAvailableResolutionsFromSD() {
    const result = [];
    try {
        const sel = document.getElementById('sd_resolution');
        if (sel && sel.options && sel.options.length > 0) {
            for (const opt of sel.options) {
                const v = (opt.value || '').trim();
                const t = (opt.textContent || '').trim();
                if (!v) continue;
                const res = v.replace(/^sd_res_/, '');
                if (/^\d+x\d+$/.test(res)) {
                    if (!result.some(r => r.value === res)) {
                        result.push({ value: res, label: t || res });
                    }
                }
            }
        }
    } catch (e) { /* ignore */ }
    return result;
}

function getResolutionOptionsForLex() {
    const fromSD = getAvailableResolutionsFromSD();
    if (fromSD.length > 0) {
        if (!fromSD.some(o => o.value === '1280x720')) {
            fromSD.unshift({ value: '1280x720', label: '1280×720 (横長)' });
        }
        return fromSD;
    }
    return [
        { value: '1280x720',  label: '1280×720 (横長)' },
        { value: '1152x896',  label: '1152×896' },
        { value: '1024x1024', label: '1024×1024 (正方形)' },
        { value: '896x1152',  label: '896×1152' },
        { value: '720x1280',  label: '720×1280 (縦長)' },
    ];
}

const _managementControlStates = new WeakMap();

function setManagementControlDisabled(control, disabled) {
    if (!control) return;
    if (disabled) {
        if (!_managementControlStates.has(control)) {
            _managementControlStates.set(control, {
                disabled: control.disabled === true,
                readOnly: control.readOnly === true,
            });
        }
        if ('readOnly' in control && (control.tagName === 'TEXTAREA' || control.tagName === 'INPUT')) {
            control.readOnly = true;
        } else {
            control.disabled = true;
        }
        control.classList.add('lbe-management-disabled');
        control.setAttribute('aria-disabled', 'true');
        return;
    }
    const state = _managementControlStates.get(control);
    if (state) {
        control.disabled = state.disabled;
        if ('readOnly' in control) control.readOnly = state.readOnly;
        _managementControlStates.delete(control);
    }
    control.classList.remove('lbe-management-disabled');
    control.removeAttribute('aria-disabled');
}

function applyManagementEntryState(entryEl, enabled, section = null) {
    if (entryEl) {
        entryEl.classList.toggle('lbe-management-entry', enabled);
        if (enabled) entryEl.setAttribute('data-lbe-management', 'true');
        else entryEl.removeAttribute('data-lbe-management');
        entryEl.querySelectorAll([
            'textarea[name="content"]',
            'input[name="content"]',
            'textarea[name="key"]',
            'textarea[name="keys"]',
            'input[name="key"]',
            'input[name="keys"]',
            'textarea[name="keysecondary"]',
            'input[name="keysecondary"]',
        ].join(',')).forEach(control => setManagementControlDisabled(control, enabled));
    }
    const root = section || entryEl;
    if (root) {
        root.classList.toggle('lbe-management-section', enabled);
        root.querySelectorAll([
            '.lbe-template-select',
            '.lbe-template-add',
            '.lbe-template-del',
            '.lbe-resolution-select',
            '.lbe-img-prompt',
            '.lbe-negative-prompt',
        ].join(',')).forEach(control => setManagementControlDisabled(control, enabled));
    }
}

function buildExpansionSection(uid, worldName, data, onChange, entryEl = null, entry = null) {
    const section = document.createElement('div');
    section.className = UI_SECTION_CLASS;
    section.setAttribute(ATTR_UID, String(uid));
    section.setAttribute('data-lbe-world-name', worldName);
    section.style.cssText = 'display:flex;flex-direction:column;gap:3px;margin:2px 0;padding:2px 0;';

    // ── data の正規化（念のため） ──
    if (!Array.isArray(data.templates) || data.templates.length === 0) {
        data.templates = [{
            img_prompt: typeof data.img_prompt === 'string' ? data.img_prompt : '',
            negative_prompt: typeof data.negative_prompt === 'string' ? data.negative_prompt : '',
            resolution: (typeof data.resolution === 'string' && data.resolution.trim())
                ? data.resolution.trim()
                : '1280x720',
        }];
    }
    for (const t of data.templates) {
        if (!t || typeof t !== 'object') continue;
        if (typeof t.resolution !== 'string' || !t.resolution.trim()) {
            t.resolution = (typeof data.resolution === 'string' && data.resolution.trim())
                ? data.resolution.trim()
                : '1280x720';
        }
    }
    if (typeof data.selectedTemplate !== 'string' || !data.selectedTemplate) {
        data.selectedTemplate = '0';
    }
    if (typeof data.userText !== 'string') {
        data.userText = typeof data.userSpecifiedText === 'string'
            ? data.userSpecifiedText
            : (typeof data.choiceManager?.userText === 'string' ? data.choiceManager.userText : '');
    }
    if (data.userTextPosition !== 'after') data.userTextPosition = 'before';

    const userTextRow = document.createElement('div');
    userTextRow.className = 'lbe-management-user-text-row';
    userTextRow.style.cssText = 'display:flex;flex-direction:column;gap:2px;margin:0 0 3px;padding:0;';
    const userTextLabel = document.createElement('label');
    userTextLabel.className = 'lbe-label';
    userTextLabel.textContent = 'ユーザー指定テキスト';
    const userTextInput = document.createElement('textarea');
    userTextInput.className = 'lbe-management-user-text-input text_pole';
    userTextInput.rows = 2;
    userTextInput.placeholder = '選択肢の前後に表示するテキスト';
    userTextInput.value = data.userText;
    userTextInput.style.cssText = 'margin:0;padding:3px 6px;min-height:0;line-height:1.25;resize:vertical;';
    userTextInput.addEventListener('input', () => {
        data.userText = userTextInput.value;
        onChange(data);
    });
    userTextRow.appendChild(userTextLabel);
    userTextRow.appendChild(userTextInput);
    const userTextPositionRow = document.createElement('div');
    userTextPositionRow.style.cssText = 'display:flex;align-items:center;gap:4px;margin:0;padding:0;';
    const userTextPositionLabel = document.createElement('label');
    userTextPositionLabel.className = 'lbe-label';
    userTextPositionLabel.textContent = '表示位置';
    const userTextPositionSelect = document.createElement('select');
    userTextPositionSelect.className = 'lbe-management-user-text-position text_pole';
    for (const [value, label] of [['before', '選択肢の前'], ['after', '選択肢の後']]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        userTextPositionSelect.appendChild(option);
    }
    userTextPositionSelect.value = data.userTextPosition;
    userTextPositionSelect.addEventListener('change', () => {
        data.userTextPosition = userTextPositionSelect.value === 'after' ? 'after' : 'before';
        onChange(data);
    });
    userTextPositionRow.appendChild(userTextPositionLabel);
    userTextPositionRow.appendChild(userTextPositionSelect);
    userTextRow.appendChild(userTextPositionRow);
    section.appendChild(userTextRow);

    // ── template state ──
    let _activeRandomIndex = null;

    function resolveEditIndex() {
        if (data.selectedTemplate === 'random') {
            if (_activeRandomIndex === null || _activeRandomIndex >= data.templates.length) {
                _activeRandomIndex = Math.floor(Math.random() * data.templates.length);
            }
            return _activeRandomIndex;
        }
        let idx = parseInt(data.selectedTemplate, 10);
        if (!Number.isFinite(idx) || idx < 0 || idx >= data.templates.length) {
            idx = 0;
            data.selectedTemplate = '0';
        }
        return idx;
    }

    // ── template ラベル行 ──
    const templateLabelRow = document.createElement('div');
    templateLabelRow.className = 'lbe-label-row lbe-template-row';
    templateLabelRow.style.cssText = 'display:flex;align-items:center;gap:4px;margin:0;padding:0;flex-wrap:wrap;';
 
    const templateLabel = document.createElement('label');
    templateLabel.className = 'lbe-label';
    templateLabel.textContent = 'template';
    templateLabel.style.cssText = 'margin: 0px; padding: 0px; line-height: 1.2; font-size: calc(var(--exp-scale, 1) * 16px);';
    templateLabelRow.appendChild(templateLabel);

    const templateSelect = document.createElement('select');
    templateSelect.className = 'lbe-template-select text_pole';
    templateSelect.title = _t('lbe.template.title', 'プロンプトのテンプレートを切り替える');
    templateSelect.style.cssText = 'margin:0;padding:2px 4px;height:auto;width:auto;';
    templateLabelRow.appendChild(templateSelect);
 
    const templateAddBtn = document.createElement('button');
    templateAddBtn.type = 'button';
    templateAddBtn.className = 'lbe-template-add menu_button';
    templateAddBtn.textContent = _t('lbe.template.add', '追加');
    templateAddBtn.title = _t('lbe.template.add_title', '新しいテンプレートを追加');
    templateAddBtn.style.cssText = 'margin: 0px; padding: 2px 6px; height: auto; line-height: 1.2; font-size: calc(var(--exp-scale, 1) * 12px);';
    templateLabelRow.appendChild(templateAddBtn);

    const templateDelBtn = document.createElement('button');
    templateDelBtn.type = 'button';
    templateDelBtn.className = 'lbe-template-del menu_button';
    templateDelBtn.textContent = _t('lbe.template.del', '削除');
    templateDelBtn.title = _t('lbe.template.del_title', '現在のテンプレートを削除');
    templateDelBtn.style.cssText = 'margin: 0px; padding: 2px 6px; height: auto; line-height: 1.2; font-size: calc(var(--exp-scale, 1) * 12px);';
    templateLabelRow.appendChild(templateDelBtn);

    const RESOLUTION_OPTIONS = getResolutionOptionsForLex().concat([
        { value: 'random', label: _t('lbe.random', 'ランダム') },
    ]);
 
    const isResolutionValid = (v) => RESOLUTION_OPTIONS.some(o => o.value === v);
    const LEX_DEFAULT_RESOLUTION = '1280x720';
    const fallbackResolution = LEX_DEFAULT_RESOLUTION;
 
    const resolutionSelect = document.createElement('select');
    resolutionSelect.className = 'lbe-resolution-select text_pole';
    resolutionSelect.title = _t('lbe.resolution.title', 'このエントリで画像を生成する際の解像度');
    resolutionSelect.style.cssText = 'margin:0 0 0 4px;padding:2px 4px;height:auto;width:auto;';
    for (const opt of RESOLUTION_OPTIONS) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        resolutionSelect.appendChild(o);
    }
    // template 0 追加 削除 1280×720 の順に1行へ配置
    templateLabelRow.appendChild(resolutionSelect);
    section.appendChild(templateLabelRow);
 
    // ── Img_prompt textarea ──
    const imgTextarea = document.createElement('textarea');
    imgTextarea.className = 'lbe-img-prompt text_pole';
    imgTextarea.rows = 3;
    imgTextarea.style.cssText = 'margin:0;padding:3px 6px;min-height:0;line-height:1.25;';
    imgTextarea.placeholder = '例: 4girls:1.4, schoo sailor uniform, miniskirt, sitting on chair, looking at viewer, school, classroom, smile';
    section.appendChild(imgTextarea);

    // ── Negative_prompt textarea ──
    const negTextarea = document.createElement('textarea');
    negTextarea.className = 'lbe-negative-prompt text_pole';
    negTextarea.rows = 2;
    negTextarea.style.cssText = 'margin:0;padding:3px 6px;min-height:0;line-height:1.25;';
    negTextarea.placeholder = '例: bad hands, extra fingers, lowres, ugly, blurry, watermark';
    section.appendChild(negTextarea);

    let _currentIndex = resolveEditIndex();

    const rebuildTemplateOptions = (selectedValue) => {
        templateSelect.innerHTML = '';
        data.templates.forEach((_, i) => {
            const opt = document.createElement('option');
            opt.value = String(i);
            opt.textContent = String(i);
            templateSelect.appendChild(opt);
        });
        const rnd = document.createElement('option');
        rnd.value = 'random';
        rnd.textContent = _t('lbe.random', 'ランダム');
        templateSelect.appendChild(rnd);
        templateSelect.value = selectedValue;
    };

    const updateReadOnlyState = () => {
        const isRandom = data.selectedTemplate === 'random';
        imgTextarea.readOnly = isRandom;
        negTextarea.readOnly = isRandom;
        resolutionSelect.disabled = isRandom;
        imgTextarea.classList.toggle('lbe-prompt-readonly', isRandom);
        negTextarea.classList.toggle('lbe-prompt-readonly', isRandom);
        resolutionSelect.classList.toggle('lbe-prompt-readonly', isRandom);
        const msg = isRandom
            ? _t('lbe.readonly_random', 'ランダム選択中は編集できません。具体的なテンプレートを選んでください')
            : '';
        imgTextarea.title = msg;
        negTextarea.title = msg;
        resolutionSelect.title = msg || _t('lbe.resolution.title', 'このエントリで画像を生成する際の解像度');
    };

    const loadPromptIntoTextareas = () => {
        const t = data.templates[_currentIndex] || {
            img_prompt: '',
            negative_prompt: '',
            resolution: LEX_DEFAULT_RESOLUTION,
        };
        imgTextarea.value = t.img_prompt || '';
        negTextarea.value = t.negative_prompt || '';
        data.img_prompt = t.img_prompt || '';
        data.negative_prompt = t.negative_prompt || '';

        let validRes;
        if (isResolutionValid(t.resolution)) {
            validRes = t.resolution;
        } else {
            validRes = LEX_DEFAULT_RESOLUTION;
        }
        resolutionSelect.value = validRes;
        data.resolution = validRes;
        t.resolution = validRes;

        updateReadOnlyState();
    };

    rebuildTemplateOptions(data.selectedTemplate);
    loadPromptIntoTextareas();

    resolutionSelect.addEventListener('change', () => {
        if (data.selectedTemplate === 'random') {
            const t = data.templates[_currentIndex];
            const validRes = (t && isResolutionValid(t.resolution)) ? t.resolution : fallbackResolution;
            resolutionSelect.value = validRes;
            return;
        }
        const t = data.templates[_currentIndex];
        if (!t) return;
        t.resolution = resolutionSelect.value;
        data.resolution = resolutionSelect.value;
        onChange(data);
    });

    imgTextarea.addEventListener('input', () => {
        if (data.selectedTemplate === 'random') return;
        const t = data.templates[_currentIndex];
        if (!t) return;
        t.img_prompt = imgTextarea.value;
        data.img_prompt = imgTextarea.value;
        onChange(data);
    });

    negTextarea.addEventListener('input', () => {
        if (data.selectedTemplate === 'random') return;
        const t = data.templates[_currentIndex];
        if (!t) return;
        t.negative_prompt = negTextarea.value;
        data.negative_prompt = negTextarea.value;
        onChange(data);
    });

    templateSelect.addEventListener('change', () => {
        data.selectedTemplate = templateSelect.value;
        if (data.selectedTemplate === 'random') {
            _activeRandomIndex = null;
        }
        _currentIndex = resolveEditIndex();
        loadPromptIntoTextareas();
        onChange(data);
    });

    templateAddBtn.addEventListener('click', () => {
        if (data.templates.length >= 99) return;
        const srcTpl = data.templates[_currentIndex] || {
            img_prompt: '',
            negative_prompt: '',
            resolution: LEX_DEFAULT_RESOLUTION,
        };
        const copiedResolution =
            (typeof srcTpl.resolution === 'string' && srcTpl.resolution.trim())
                ? srcTpl.resolution.trim()
                : LEX_DEFAULT_RESOLUTION;

        const newTpl = {
            img_prompt: typeof srcTpl.img_prompt === 'string' ? srcTpl.img_prompt : '',
            negative_prompt: typeof srcTpl.negative_prompt === 'string' ? srcTpl.negative_prompt : '',
            resolution: copiedResolution,
        };
        data.templates.push(newTpl);

        const newIdx = data.templates.length - 1;
        data.selectedTemplate = String(newIdx);
        _activeRandomIndex = null;
        _currentIndex = newIdx;
        rebuildTemplateOptions(String(newIdx));
        loadPromptIntoTextareas();
        onChange(data);
    });

    templateDelBtn.addEventListener('click', () => {
        if (data.templates.length <= 1) return;
        if (data.selectedTemplate === 'random') return;
        const idx = parseInt(data.selectedTemplate, 10);
        if (!Number.isFinite(idx) || idx < 0 || idx >= data.templates.length) return;
        if (!confirm(_t(
            'lbe.template.del_confirm',
             'テンプレート「{n}」を削除しますか？\nこの操作は取り消せません。',
            { n: idx }
        ))) return;
        data.templates.splice(idx, 1);
        data.selectedTemplate = '0';
        _activeRandomIndex = null;
        _currentIndex = 0;
        rebuildTemplateOptions('0');
        loadPromptIntoTextareas();
        onChange(data);
    });

    const varsContainer = document.createElement('div');
    varsContainer.className = 'lbe-variables-editor';
    varsContainer.style.cssText = 'margin:0;padding:0;display:flex;flex-direction:column;gap:2px;';

    const updateValuePlaceholder = (input, type, isChange = false) => {
        if (!input) return;
        if (type === 'number') {
            input.placeholder = isChange
                ? _t('lbe.var.value_ph_change', '値 / 変数名')
                : _t('lbe.var.value_ph_num', '例: 100, 変数A_max');
            input.title = isChange
                ? _t('lbe.var.value_title_change', '演算子を選択し、値または参照先変数名を入力します')
                : _t('lbe.var.value_title_num', 'エントリ表示時に反映する宣言値、計算式、または参照先変数名');
        } else {
            input.placeholder = _t('lbe.var.value_ph_str', '例: テキスト');
            input.title = _t('lbe.var.value_title_str', '任意の文字列');
        }
    };

    // ★ 計算式適用ヘルパー
    const applyNumericFormula = (currentVal, inputStr) => {
        const str = String(inputStr).trim();
        const match = str.match(/^([+\-*/])=(-?\d+(?:\.\d+)?)$/);
        if (!match) return null;
        const op = match[1];
        const operand = parseFloat(match[2]);
        const base = parseFloat(currentVal);
        if (isNaN(base)) return null;
        let result = base;
        switch (op) {
            case '+': result = base + operand; break;
            case '-': result = base - operand; break;
            case '*': result = Math.round(base * operand); break;
            case '/': if (operand === 0) return null; result = Math.round(base / operand); break;
            default: return null;
        }
        return String(result);
    };
    
    const renderVariables = () => {
        varsContainer.innerHTML = '';
        const variables = Array.isArray(data.variables) ? data.variables : [];
         
        // ★ 追加: 現在の data.variables 内のペアも検出（即座にUI無効化するため）
        const localPairedNowNames = new Set();
        {
            const maxPrefixes = new Set();
            const nowPrefixes = new Set();
            for (const v of variables) {
                if (v && v.type === 'number' && typeof v.name === 'string') {
                    if (v.name.endsWith('_max')) {
                        const prefix = v.name.slice(0, -4);
                        if (prefix) maxPrefixes.add(prefix);
                    } else if (v.name.endsWith('_now')) {
                        const prefix = v.name.slice(0, -4);
                        if (prefix) nowPrefixes.add(prefix);
                    }
                }
            }
            for (const prefix of maxPrefixes) {
                if (nowPrefixes.has(prefix)) {
                    localPairedNowNames.add(`${prefix}_now`);
                }
            }
        }
        
        const variableModeNote = document.createElement('div');
        variableModeNote.className = 'lbe-variable-mode-note';
        variableModeNote.style.cssText = 'font-size:11px;line-height:1.4;opacity:0.75;margin:0 0 4px;';
        variableModeNote.textContent = _t(
            'lbe.var.mode_note',
            '宣言値はエントリ表示時に実行時値へ反映されます。_change は宣言を変更せず、実行時値だけを更新します。'
        );
        varsContainer.appendChild(variableModeNote);

        variables.forEach((v, idx) => {
            const row = document.createElement('div');
            row.className = 'lbe-variable-row';
            row.style.cssText = 'display:flex;align-items:center;gap:4px;margin:0;padding:0;';
            
            // ★ 修正: ローカルなペア判定とグローバルなペア判定を組み合わせる
            const isPairedNow = localPairedNowNames.has(v.name) || 
                               (window.VariableManager?.isVariablePairedNow?.(v.name) || false);
            
            // 1. type
            const typeSelect = document.createElement('select');
            typeSelect.className = 'lbe-variable-type text_pole';
            typeSelect.title = '変数の型';
            const optNum = document.createElement('option'); optNum.value = 'number'; optNum.textContent = '数値';
            const optStr = document.createElement('option'); optStr.value = 'string'; optStr.textContent = '文字列';
            typeSelect.appendChild(optNum); typeSelect.appendChild(optStr);
            typeSelect.value = v.type === 'number' ? 'number' : 'string';
            row.appendChild(typeSelect);
            
            // 2. name
            const nameInput = document.createElement('input');
            nameInput.type = 'text'; nameInput.className = 'lbe-variable-name text_pole';
            nameInput.placeholder = '変数名'; nameInput.value = v.name || '';
            nameInput.addEventListener('input', () => { v.name = nameInput.value; onChange(data); });
            nameInput.addEventListener('change', () => renderVariables());
            row.appendChild(nameInput);
            
            // 3. value
            const isChangeVariable = String(v.name || '').endsWith('_change');
            const changeValue = isChangeVariable ? parseChangeVariableValue(v.value) : null;
            let changeOperatorSelect = null;
            if (isChangeVariable) {
                changeOperatorSelect = document.createElement('select');
                changeOperatorSelect.className = 'lbe-variable-change-operator text_pole';
                changeOperatorSelect.title = '四則演算';
                for (const operator of ['+=', '-=', '*=', '/=']) {
                    const option = document.createElement('option');
                    option.value = operator;
                    option.textContent = operator;
                    changeOperatorSelect.appendChild(option);
                }
                changeOperatorSelect.value = changeValue.operator;
                row.appendChild(changeOperatorSelect);
            }
            const valueInput = document.createElement('input');
            valueInput.type = 'text'; valueInput.className = 'lbe-variable-value text_pole';
            valueInput.value = isChangeVariable ? changeValue.operand : v.value || '';
            updateValuePlaceholder(valueInput, v.type, isChangeVariable);
            const updateValue = () => {
                v.value = isChangeVariable
                    ? formatChangeVariableValue(changeOperatorSelect.value, valueInput.value)
                    : valueInput.value;
                onChange(data);
            };
            valueInput.addEventListener('input', updateValue);
            valueInput.addEventListener('change', updateValue);
            changeOperatorSelect?.addEventListener('change', updateValue);
            row.appendChild(valueInput);

            const runtimeValue = window.VariableManager?.getVariableRuntimeValue?.(v.name, worldName);
            const valueKind = document.createElement('span');
            valueKind.className = 'lbe-variable-value-kind';
            valueKind.style.cssText = 'font-size:11px;line-height:1.2;opacity:0.7;white-space:nowrap;';
            valueKind.textContent = `${isChangeVariable ? '一時変化' : '宣言'}${runtimeValue !== null && runtimeValue !== undefined ? ` / 実行時 ${runtimeValue}` : ''}`;
            valueKind.title = isChangeVariable
                ? '実行時値だけを変化させます。宣言値は保存されません'
                : 'エントリ表示時に実行時値へ反映される宣言値です';
            row.appendChild(valueKind);
            
            // ★ 修正: type変更時に renderVariables() を再呼び出ししてUIを更新
            typeSelect.addEventListener('change', () => {
                v.type = typeSelect.value === 'number' ? 'number' : 'string';
                updateValuePlaceholder(valueInput, v.type, isChangeVariable);
                onChange(data);
                renderVariables();  // ★ 追加: UIを再描画してdispTypeSelectの選択肢を更新
            });
            
            // 4. displayType
            const dispTypeSelect = document.createElement('select');
            dispTypeSelect.className = 'lbe-variable-disp-type text_pole';
            dispTypeSelect.title = isPairedNow ? '表示タイプ（_max側に準拠）' : '表示タイプ';
            dispTypeSelect.style.cssText = 'margin:0;padding:2px 4px;height:auto;width:auto;min-width:60px;';
            const getOpts = () => { const o = ['none', 'display']; if (v.type !== 'string') o.push('bar'); return o; };
            const rebuildOpts = () => {
                const opts = getOpts();
                dispTypeSelect.innerHTML = '';
                opts.forEach(optVal => {
                    const opt = document.createElement('option'); opt.value = optVal; opt.textContent = optVal;
                    dispTypeSelect.appendChild(opt);
                });
                if (!opts.includes(v.displayType)) v.displayType = 'none';
                dispTypeSelect.value = v.displayType || 'none';
            };
            rebuildOpts();
            row.appendChild(dispTypeSelect);
            
            // 5. displayLength
            const dispLengthInput = document.createElement('input');
            dispLengthInput.type = 'text'; dispLengthInput.className = 'lbe-variable-disp-length text_pole';
            dispLengthInput.placeholder = isPairedNow ? 'length(_max側)' : 'length';
            dispLengthInput.title = isPairedNow ? 'バーの最大幅(px)（_max側の設定が優先されます）' : '';
            dispLengthInput.style.cssText = 'margin:0;padding:2px 4px;height:auto;width:60px;';
            dispLengthInput.value = v.displayLength || '';
            dispLengthInput.addEventListener('input', () => { v.displayLength = dispLengthInput.value; onChange(data); });
            row.appendChild(dispLengthInput);
            
            // 6. displayCoordX
            const dispCoordXInput = document.createElement('input');
            dispCoordXInput.type = 'text'; dispCoordXInput.className = 'lbe-variable-disp-coord-x text_pole';
            dispCoordXInput.placeholder = 'x';
            dispCoordXInput.title = isPairedNow ? 'X座標（_max側の設定が優先されます）' : 'X座標';
            dispCoordXInput.style.cssText = 'margin:0;padding:2px 4px;height:auto;width:2.5vw;';
            dispCoordXInput.value = v.displayCoordX || '';
            dispCoordXInput.addEventListener('input', () => { v.displayCoordX = dispCoordXInput.value; onChange(data); });
            row.appendChild(dispCoordXInput);
            
            // 7. displayCoordY
            const dispCoordYInput = document.createElement('input');
            dispCoordYInput.type = 'text'; dispCoordYInput.className = 'lbe-variable-disp-coord-y text_pole';
            dispCoordYInput.placeholder = 'y';
            dispCoordYInput.title = isPairedNow ? 'Y座標（_max側の設定が優先されます）' : 'Y座標';
            dispCoordYInput.style.cssText = 'margin:0;padding:2px 4px;height:auto;width:2.5vw;';
            dispCoordYInput.value = v.displayCoordY || '';
            dispCoordYInput.addEventListener('input', () => { v.displayCoordY = dispCoordYInput.value; onChange(data); });
            row.appendChild(dispCoordYInput);
            
            // 8. displayName (checkbox)
            const dispNameCheck = document.createElement('input');
            dispNameCheck.type = 'checkbox'; dispNameCheck.className = 'lbe-variable-disp-name';
            dispNameCheck.title = isPairedNow ? '名前表示（_max側の設定が優先されます）' : '名前表示ON/OFF';
            dispNameCheck.style.cssText = 'margin:0;width:18px;height:18px;cursor:pointer;';
            dispNameCheck.checked = v.displayName === true;
            dispNameCheck.addEventListener('change', () => { v.displayName = dispNameCheck.checked; updateDisplayStates(); onChange(data); });
            row.appendChild(dispNameCheck);
            
            // 9. displayFont
            const dispFontSelect = document.createElement('select');
            dispFontSelect.className = 'lbe-variable-disp-font text_pole';
            dispFontSelect.title = isPairedNow ? 'フォントサイズ（_max側の設定が優先されます）' : 'フォントサイズ';
            dispFontSelect.style.cssText = 'margin:0;padding:2px 4px;height:auto;width:auto;min-width:50px;';
            for (let i = 1; i <= 100; i++) {
                const opt = document.createElement('option'); opt.value = String(i); opt.textContent = String(i);
                dispFontSelect.appendChild(opt);
            }
            const fontVal = parseInt(v.displayFont, 10);
            dispFontSelect.value = (Number.isFinite(fontVal) && fontVal >= 1 && fontVal <= 100) ? String(fontVal) : '14';
            dispFontSelect.addEventListener('change', () => { v.displayFont = dispFontSelect.value; onChange(data); });
            row.appendChild(dispFontSelect);
            
            // 10. nameCoordX
            const nameCoordXInput = document.createElement('input');
            nameCoordXInput.type = 'text'; nameCoordXInput.className = 'lbe-variable-name-coord-x text_pole';
            nameCoordXInput.placeholder = 'nx';
            nameCoordXInput.title = isPairedNow ? '名前X座標（_max側の設定が優先されます）' : '名前表示X座標';
            nameCoordXInput.style.cssText = 'margin:0;padding:2px 4px;height:auto;width:2.5vw;';
            nameCoordXInput.value = v.nameCoordX || '';
            nameCoordXInput.addEventListener('input', () => { v.nameCoordX = nameCoordXInput.value; onChange(data); });
            row.appendChild(nameCoordXInput);
            
            // 11. nameCoordY
            const nameCoordYInput = document.createElement('input');
            nameCoordYInput.type = 'text'; nameCoordYInput.className = 'lbe-variable-name-coord-y text_pole';
            nameCoordYInput.placeholder = 'ny';
            nameCoordYInput.title = isPairedNow ? '名前Y座標（_max側の設定が優先されます）' : '名前表示Y座標';
            nameCoordYInput.style.cssText = 'margin:0;padding:2px 4px;height:auto;width:2.5vw;';
            nameCoordYInput.value = v.nameCoordY || '';
            nameCoordYInput.addEventListener('input', () => { v.nameCoordY = nameCoordYInput.value; onChange(data); });
            row.appendChild(nameCoordYInput);
            
            const moveVariable = (targetIndex) => {
                if (!Array.isArray(data.variables)) return;
                if (targetIndex < 0 || targetIndex >= data.variables.length || targetIndex === idx) return;
                const [moved] = data.variables.splice(idx, 1);
                data.variables.splice(targetIndex, 0, moved);
                renderVariables();
                onChange(data);
                try {
                    const flushing = window.CharStore?.flushCharacterExtension?.('lorebook_expansion');
                    if (flushing?.catch) flushing.catch(error => console.warn(LOG, '変数宣言順の保存に失敗:', error));
                } catch (error) {
                    console.warn(LOG, '変数宣言順の保存に失敗:', error);
                }
            };
            const reorderControls = document.createElement('div');
            reorderControls.className = 'lbe-variable-reorder';
            reorderControls.style.cssText = 'display:flex;gap:2px;align-items:center;flex-shrink:0;';
            const upBtn = document.createElement('button');
            upBtn.type = 'button';
            upBtn.className = 'lbe-variable-up menu_button';
            upBtn.textContent = '△';
            upBtn.title = '上へ移動（先に宣言）';
            upBtn.disabled = idx === 0;
            upBtn.addEventListener('click', () => moveVariable(idx - 1));
            reorderControls.appendChild(upBtn);
            const downBtn = document.createElement('button');
            downBtn.type = 'button';
            downBtn.className = 'lbe-variable-down menu_button';
            downBtn.textContent = '▽';
            downBtn.title = '下へ移動（後に宣言）';
            downBtn.disabled = idx === data.variables.length - 1;
            downBtn.addEventListener('click', () => moveVariable(idx + 1));
            reorderControls.appendChild(downBtn);
            row.appendChild(reorderControls);

            // 12. delete button
            const delBtn = document.createElement('button');
            delBtn.type = 'button'; delBtn.className = 'lbe-variable-del menu_button';
            delBtn.textContent = '✕'; delBtn.title = 'この変数を削除';
            delBtn.addEventListener('click', () => {
                const deletedVarName = v.name; // ★ 削除する変数名を保持
                data.variables.splice(idx, 1);
                // ★ 追加: キャッシュからも即座に削除
                if (deletedVarName && window.VariableManager?._removeFromCache) {
                    window.VariableManager._removeFromCache(deletedVarName);
                }
                renderVariables();
                onChange(data);
            });
            row.appendChild(delBtn);

            varsContainer.appendChild(row);
            
            // ============================================================
            // ★ 表示状態の更新関数（ペアの_now側は全表示設定を無効化）
            // ============================================================
            const updateDisplayStates = () => {
                const dt = v.type === 'number' ? (v.displayType || 'none') : 'none';
                const effectiveType = (v.type === 'string') ? (dt === 'bar' ? 'none' : dt) : dt;
                const isNone = (effectiveType === 'none');
                const isBar = (effectiveType === 'bar');
                const isNameOn = (v.displayName === true);
                
                // ★ ペアの_now側は、すべての表示設定UIを半透明・クリック不能にする
                if (isPairedNow) {
                    const disabledInputs = [
                        dispTypeSelect, dispLengthInput, dispCoordXInput, dispCoordYInput,
                        dispFontSelect, dispNameCheck, nameCoordXInput, nameCoordYInput
                    ];
                    for (const el of disabledInputs) {
                        el.disabled = true;
                        el.style.opacity = '0.5';
                        el.style.pointerEvents = 'none';
                        el.style.cursor = 'not-allowed';
                    }
                    return;
                }
                
                // 通常の表示状態制御
                const nameRelatedEnabled = (!isNone) && isNameOn;
                
                dispLengthInput.disabled = !isBar;
                dispLengthInput.style.opacity = isBar ? '1' : '0.5';
                dispLengthInput.style.pointerEvents = isBar ? 'auto' : 'none';
                dispLengthInput.style.cursor = isBar ? 'text' : 'not-allowed';
                
                const coordDisabled = isNone;
                dispCoordXInput.disabled = coordDisabled; dispCoordYInput.disabled = coordDisabled;
                dispCoordXInput.style.opacity = coordDisabled ? '0.5' : '1'; dispCoordYInput.style.opacity = coordDisabled ? '0.5' : '1';
                dispCoordXInput.style.pointerEvents = coordDisabled ? 'none' : 'auto'; dispCoordYInput.style.pointerEvents = coordDisabled ? 'none' : 'auto';
                dispCoordXInput.style.cursor = coordDisabled ? 'not-allowed' : 'text'; dispCoordYInput.style.cursor = coordDisabled ? 'not-allowed' : 'text';
                
                dispFontSelect.disabled = !nameRelatedEnabled;
                dispFontSelect.style.opacity = nameRelatedEnabled ? '1' : '0.5';
                dispFontSelect.style.pointerEvents = nameRelatedEnabled ? 'auto' : 'none';
                dispFontSelect.style.cursor = nameRelatedEnabled ? 'pointer' : 'not-allowed';
                
                nameCoordXInput.disabled = !nameRelatedEnabled; nameCoordYInput.disabled = !nameRelatedEnabled;
                nameCoordXInput.style.opacity = nameRelatedEnabled ? '1' : '0.5'; nameCoordYInput.style.opacity = nameRelatedEnabled ? '1' : '0.5';
                nameCoordXInput.style.pointerEvents = nameRelatedEnabled ? 'auto' : 'none'; nameCoordYInput.style.pointerEvents = nameRelatedEnabled ? 'auto' : 'none';
                nameCoordXInput.style.cursor = nameRelatedEnabled ? 'text' : 'not-allowed'; nameCoordYInput.style.cursor = nameRelatedEnabled ? 'text' : 'not-allowed';
            };
            updateDisplayStates();
            
            dispTypeSelect.addEventListener('change', () => {
                v.displayType = dispTypeSelect.value;
                updateDisplayStates();
                onChange(data);
            });
        });
        
        // 「＋ 宣言変数を追加」「＋ 一時変化を追加」と「🔄 更新」ボタン
        const buttonContainer = document.createElement('div');
        buttonContainer.style.cssText = 'display:flex;gap:4px;align-items:center;flex-wrap:wrap;';
        
        const addVariable = isChange => {
            if (!Array.isArray(data.variables)) data.variables = [];
            data.variables.push({
                type: 'number', name: isChange ? '変数_change' : '', value: isChange ? '-=1' : '',
                displayType: 'none', displayLength: '', displayCoordX: '', displayCoordY: '',
                displayFont: '14', displayName: false, nameCoordX: '', nameCoordY: ''
            });
            renderVariables();
            onChange(data);
        };
        const addBtn = document.createElement('button');
        addBtn.type = 'button'; addBtn.className = 'lbe-variable-add menu_button';
        addBtn.textContent = '＋ 宣言変数を追加';
        addBtn.style.cssText = 'margin: 0px; padding: 2px 6px; height: auto; width: 8vw; line-height: 1.5; font-size: calc(var(--exp-scale, 1) * 13px);';
        addBtn.addEventListener('click', () => addVariable(false));
        buttonContainer.appendChild(addBtn);

        const addChangeBtn = document.createElement('button');
        addChangeBtn.type = 'button'; addChangeBtn.className = 'lbe-variable-change-add menu_button';
        addChangeBtn.textContent = '＋ 一時変化を追加';
        addChangeBtn.title = '実行時値だけを変化させる _change 変数を追加します';
        addChangeBtn.style.cssText = addBtn.style.cssText;
        addChangeBtn.addEventListener('click', () => addVariable(true));
        buttonContainer.appendChild(addChangeBtn);
        
        const refreshBtn = document.createElement('button');
        refreshBtn.type = 'button'; refreshBtn.className = 'lbe-variable-refresh menu_button';
        refreshBtn.textContent = '🔄 更新';
        refreshBtn.title = '変数キャッシュを掃除して即座に反映';
        refreshBtn.style.cssText = 'margin: 0px; padding: 2px 6px; height: auto; width: 5vw; line-height: 1.5; font-size: calc(var(--exp-scale, 1) * 13px); background: #2d3748; color: #fff;';
        refreshBtn.addEventListener('click', async () => {
            // 1. 全エントリの変数状態（座標・表示設定・値のすべて）をキャッシュに反映
            if (window.VariableManager?.refreshAllVariableStates) {
                await window.VariableManager.refreshAllVariableStates();
            }
            // 2. 孤立した変数を掃除
            if (window.VariableManager?.purgeOrphanedVariables) {
                const removed = await window.VariableManager.purgeOrphanedVariables();
                if (removed > 0) {
                    console.log(`[LBE] 🔄 更新ボタン: ${removed}件の残骸を削除`);
                }
            }
　          // 3. 即座に再描画（変数パネル）
            if (window.VariableManager?.refresh) {
                window.VariableManager.refresh();
            }
            // ★ 追加: ロアブックエディタの変数設定 UI も再描画して、ペア判定（_now側の無効化）を即時反映
            renderVariables();
            
            // 4. ユーザーにフィードバック
            try {
                if (window.toastr?.success) {
                    window.toastr.success('変数を更新しました', '', { timeOut: 1500 });
                }
            } catch (e) { /* ignore */ }
        });
        buttonContainer.appendChild(refreshBtn);
        
        varsContainer.appendChild(buttonContainer);
    };
    
    renderVariables();

    const choicesContainer = document.createElement('div');
    choicesContainer.className = 'lbe-choices-editor';
    choicesContainer.style.cssText = 'margin:0;padding:0;display:flex;flex-direction:column;gap:2px;';
    section.appendChild(choicesContainer);

    const ensureManagerRules = () => {
        if (!data.choiceManager || typeof data.choiceManager !== 'object') {
            data.choiceManager = normalizeChoiceManager(data.choiceManager);
        }
        if (!Array.isArray(data.choiceManager.rules)) data.choiceManager.rules = [];
        if (typeof data.choiceManager.randomLabel !== 'string') data.choiceManager.randomLabel = 'ランダム選択';
        data.choiceManager.dummyVisible = normalizeDummyVisibility(data.choiceManager.dummyVisible);
        while (data.choiceManager.rules.length < data.choices.length) {
            const index = data.choiceManager.rules.length;
            data.choiceManager.rules.push({ choiceIndex: index, mode: 'manual', conditions: [] });
        }
        if (data.choices.length > 0 && data.choiceManager.rules.length > data.choices.length) {
            data.choiceManager.rules.length = data.choices.length;
        }
        data.choiceManager.rules.forEach((rule, index) => {
            rule.choiceIndex = index;
            if (!CHOICE_MANAGER_MODES.includes(rule.mode)) rule.mode = 'manual';
            if (data.choiceManager.enabled === true && rule.mode === 'manual') rule.mode = 'condition';
            if (!Array.isArray(rule.conditions)) rule.conditions = [];
        });
        return data.choiceManager;
    };

    const updateManagementControls = () => {
        const manager = ensureManagerRules();
        updateReadOnlyState();
        applyManagementEntryState(entryEl, manager.enabled === true, section);
    };

    function moveChoice(fromIndex, toIndex) {
        if (!Array.isArray(data.choices) || fromIndex === toIndex
            || fromIndex < 0 || fromIndex >= data.choices.length
            || toIndex < 0 || toIndex >= data.choices.length) return;
        const manager = ensureManagerRules();
        if (!manager.rules[fromIndex]) return;
        const [choice] = data.choices.splice(fromIndex, 1);
        const [rule] = manager.rules.splice(fromIndex, 1);
        data.choices.splice(toIndex, 0, choice);
        manager.rules.splice(toIndex, 0, rule);
        manager.rules.forEach((item, index) => { item.choiceIndex = index; });
        onChange(data);
        renderChoices();
    }

    let selectedDisplayMode = null;

    function renderChoices() {
        choicesContainer.innerHTML = '';
        const manager = ensureManagerRules();

        data.choices.forEach((choice, idx) => {
            const row = document.createElement('div');
            row.className = 'lbe-choice-row';
            row.style.cssText = manager.enabled
                ? 'display:flex;align-items:flex-start;gap:4px;margin:0;padding:0;flex-wrap:wrap;height:auto;'
                : 'display:flex;align-items:center;gap:4px;margin:0;padding:0;';
            const rule = manager.rules[idx];

            if (manager.enabled) {
                const editor = document.createElement('div');
                editor.className = 'lbe-choice-rule-editor';
                const modeSelect = document.createElement('select');
                modeSelect.className = 'lbe-choice-mode text_pole';
                modeSelect.title = 'この選択肢への分岐方法';
                for (const [value, label] of [
                    ['random', 'ランダム'],
                    ['condition', '条件で表示'],
                    ['auto', '条件で選択'],
                ]) {
                    const option = document.createElement('option');
                    option.value = value;
                    option.textContent = label;
                    modeSelect.appendChild(option);
                }
                modeSelect.value = rule.mode;
                modeSelect.addEventListener('change', () => {
                    rule.mode = modeSelect.value;
                    if (rule.mode === 'auto' && rule.conditions.length === 0) {
                        rule.conditions.push({ variable: '', operator: '==', value: '', join: 'AND' });
                    }
                    onChange(data);
                    renderChoices();
                });
                editor.appendChild(modeSelect);

                if (rule.mode !== 'manual') {
                    const conditionsContainer = document.createElement('div');
                    conditionsContainer.className = 'lbe-condition-list';
                    rule.conditions.forEach((condition, conditionIdx) => {
                        const conditionRow = document.createElement('div');
                        conditionRow.className = 'lbe-condition-row';

                        const joinSelect = document.createElement('select');
                        joinSelect.className = 'lbe-condition-join text_pole';
                        joinSelect.title = '前の条件との結合';
                        for (const value of ['AND', 'OR']) {
                            const option = document.createElement('option');
                            option.value = value;
                            option.textContent = value;
                            joinSelect.appendChild(option);
                        }
                        joinSelect.value = condition.join === 'OR' ? 'OR' : 'AND';
                        joinSelect.style.display = conditionIdx === 0 ? 'none' : '';
                        joinSelect.addEventListener('change', () => {
                            condition.join = joinSelect.value === 'OR' ? 'OR' : 'AND';
                            onChange(data);
                        });
                        conditionRow.appendChild(joinSelect);

                        const variableInput = document.createElement('input');
                        variableInput.type = 'text';
                        variableInput.className = 'lbe-condition-variable text_pole';
                        variableInput.placeholder = '変数名 (例: HP_now)';
                        variableInput.value = condition.variable || '';
                        variableInput.addEventListener('input', () => {
                            condition.variable = variableInput.value;
                            onChange(data);
                        });
                        conditionRow.appendChild(variableInput);

                        const conditionParticle = document.createElement('span');
                        conditionParticle.className = 'lbe-condition-particle';
                        conditionParticle.textContent = 'が';
                        conditionRow.appendChild(conditionParticle);

                        const operatorSelect = document.createElement('select');
                        operatorSelect.className = 'lbe-condition-operator text_pole';
                        operatorSelect.title = '比較演算子';
                        for (const value of CHOICE_CONDITION_OPERATORS) {
                            const option = document.createElement('option');
                            option.value = value;
                            option.textContent = CHOICE_CONDITION_OPERATOR_LABELS[value] ?? value;
                            operatorSelect.appendChild(option);
                        }
                        operatorSelect.value = condition.operator;
                        operatorSelect.addEventListener('change', () => {
                            condition.operator = operatorSelect.value;
                            onChange(data);
                        });
                        const valueInput = document.createElement('input');
                        valueInput.type = 'text';
                        valueInput.className = 'lbe-condition-value text_pole';
                        valueInput.placeholder = '値 / 変数名';
                        valueInput.value = condition.value || '';
                        valueInput.addEventListener('input', () => {
                            condition.value = valueInput.value;
                            onChange(data);
                        });
                        conditionRow.appendChild(valueInput);
                        conditionRow.appendChild(operatorSelect);

                        const conditionDelBtn = document.createElement('button');
                        conditionDelBtn.type = 'button';
                        conditionDelBtn.className = 'lbe-condition-del menu_button';
                        conditionDelBtn.textContent = '✕';
                        conditionDelBtn.title = 'この条件を削除';
                        conditionDelBtn.addEventListener('click', () => {
                            rule.conditions.splice(conditionIdx, 1);
                            onChange(data);
                            renderChoices();
                        });
                        conditionRow.appendChild(conditionDelBtn);
                        conditionsContainer.appendChild(conditionRow);
                    });

                    const addConditionBtn = document.createElement('button');
                    addConditionBtn.type = 'button';
                    addConditionBtn.className = 'lbe-condition-add menu_button';
                    addConditionBtn.textContent = '＋条件';
                    addConditionBtn.title = 'AND/OR条件を追加';
                    addConditionBtn.addEventListener('click', () => {
                        rule.conditions.push({ variable: '', operator: '==', value: '', join: 'AND' });
                        onChange(data);
                        renderChoices();
                    });
                    editor.appendChild(conditionsContainer);
                    editor.appendChild(addConditionBtn);
                }
                row.appendChild(editor);
            }

            const textInput = document.createElement('input');
            textInput.type = 'text';
            textInput.className = 'lbe-choice-input text_pole';
            textInput.placeholder = _t('lbe.choice.text_ph', '例: 001ドアを開ける / ドアを開ける');
            textInput.value = normalizeChoiceItem(choice);
            textInput.style.cssText = manager.enabled
                ? 'flex:1 1 220px;min-width:0;margin:1vh;padding:2px 6px;height:auto;line-height:1.25;'
                : 'flex:1;min-width:0;margin:1vh;padding:2px 6px;height:auto;line-height:1.25;';
            textInput.addEventListener('input', () => {
                data.choices[idx] = textInput.value;
                onChange(data);
            });
            row.appendChild(textInput);

            const reorderControls = document.createElement('div');
            reorderControls.className = 'lbe-choice-reorder';
            reorderControls.style.cssText = 'display:flex;gap:2px;align-items:center;flex-shrink:0;margin:0vh 1vh 1vh 0vh;';
            const upBtn = document.createElement('button');
            upBtn.type = 'button';
            upBtn.className = 'lbe-choice-up menu_button interactable';
            upBtn.textContent = '↑';
            upBtn.title = _t('lbe.choice.up_title', '選択肢を上に移動');
            upBtn.disabled = idx === 0;
            upBtn.style.cssText = 'width:2.75vh;margin:1vh 0vh 0vh 0vh;;padding:2px 6px;height:2.75vh;line-height:1.2;font-size:12px;flex-shrink:0;';
            upBtn.addEventListener('click', () => moveChoice(idx, idx - 1));
            reorderControls.appendChild(upBtn);
            const downBtn = document.createElement('button');
            downBtn.type = 'button';
            downBtn.className = 'lbe-choice-down menu_button interactable';
            downBtn.textContent = '↓';
            downBtn.title = _t('lbe.choice.down_title', '選択肢を下に移動');
            downBtn.disabled = idx === data.choices.length - 1;
            downBtn.style.cssText = 'width:2.75vh;margin:1vh 0vh 0vh 0vh;padding:2px 6px;height:2.75vh;line-height:1.2;font-size:12px;flex-shrink:0;';
            downBtn.addEventListener('click', () => moveChoice(idx, idx + 1));
            reorderControls.appendChild(downBtn);
            row.appendChild(reorderControls);

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'lbe-choice-del menu_button';
            delBtn.textContent = '✕';
            delBtn.title = _t('lbe.choice.del_title', 'この選択肢を削除');
            delBtn.style.cssText = 'width:2.75vh;margin:1vh 5vh 1vh 0vh;padding:2px 6px;height:2.75vh;line-height:1.2;font-size:12px;flex-shrink:0;';
            delBtn.addEventListener('click', () => {
                data.choices.splice(idx, 1);
                manager.rules.splice(idx, 1);
                manager.rules.forEach((item, index) => { item.choiceIndex = index; });
                onChange(data);
                renderChoices();
            });
            row.appendChild(delBtn);
            choicesContainer.appendChild(row);
        });

        const actions = document.createElement('div');
        actions.className = 'lbe-choice-actions';
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'lbe-choice-add menu_button';
        addBtn.textContent = _t('lbe.choice.add', '＋ 選択肢を追加');
        addBtn.style.cssText = 'margin:5px 0px 0px 5px;padding:2px 6px;height:auto;line-height:1.5;font-size:calc(var(--exp-scale, 1) * 17px);';
        addBtn.addEventListener('click', () => {
            if (!Array.isArray(data.choices)) data.choices = [];
            if (data.choices.length === 0) manager.rules = [];
            const mode = manager.enabled ? (selectedDisplayMode || manager.rules[0]?.mode || 'condition') : 'manual';
            data.choices.push('');
            manager.rules.push({
                choiceIndex: data.choices.length - 1,
                mode,
                conditions: manager.enabled && mode === 'auto'
                    ? [{ variable: '', operator: '==', value: '', join: 'AND' }]
                    : [],
            });
            onChange(data);
            renderChoices();
        });

        const managementBtn = document.createElement('button');
        managementBtn.type = 'button';
        managementBtn.className = 'lbe-management-toggle menu_button';
        managementBtn.textContent = manager.enabled ? '管理エントリ解除' : '管理エントリ化';
        managementBtn.title = manager.enabled ? '通常エントリに戻す' : '選択肢を管理エントリとして処理する';
        managementBtn.addEventListener('click', () => {
            manager.enabled = !manager.enabled;
            ensureManagerRules();
            onChange(data);
            renderChoices();
        });
        const displayModes = [
            ['random', 'ランダム'],
            ['condition', '条件手動選択'],
            ['auto', '条件自動選択'],
        ];
        const displaySelect = document.createElement('select');
        displaySelect.className = 'lbe-management-display-select text_pole';
        displaySelect.title = '表示選択';
        displaySelect.setAttribute('aria-label', '表示選択');
        for (const [value, label] of displayModes) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            displaySelect.appendChild(option);
        }
        const initialDisplayMode = manager.rules[0]?.mode;
        if (!selectedDisplayMode) {
            selectedDisplayMode = displayModes.some(([value]) => value === initialDisplayMode) ? initialDisplayMode : 'random';
        }
        displaySelect.value = selectedDisplayMode;
        displaySelect.addEventListener('change', () => {
            const mode = displaySelect.value;
            selectedDisplayMode = mode;
            manager.rules.forEach(rule => {
                rule.mode = mode;
                if (mode === 'auto' && rule.conditions.length === 0) {
                    rule.conditions.push({ variable: '', operator: '==', value: '', join: 'AND' });
                }
            });
            onChange(data);
            renderChoices();
        });
        const dummySelect = document.createElement('select');
        dummySelect.className = 'lbe-management-dummy-select text_pole';
        dummySelect.title = 'ダミー選択肢の表示設定';
        dummySelect.setAttribute('aria-label', 'ダミー選択肢表示');
        for (const [value, label] of [['show', '表示'], ['hide', '非表示']]) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            dummySelect.appendChild(option);
        }
        const defaultDummyVisible = selectedDisplayMode === 'random' || selectedDisplayMode === 'auto';
        const dummyVisible = manager.dummyVisible === true ||
            (manager.dummyVisible !== false && defaultDummyVisible);
        dummySelect.value = dummyVisible ? 'show' : 'hide';
        dummySelect.addEventListener('change', () => {
            manager.dummyVisible = dummySelect.value === 'show';
            onChange(data);
        });
        const startEntryLabel = document.createElement('label');
        startEntryLabel.className = 'lbe-start-entry-control';
        startEntryLabel.title = _t('lbe.start_entry.title', 'このエントリを開始エントリに設定する');
        const startEntryCheckbox = document.createElement('input');
        startEntryCheckbox.type = 'checkbox';
        startEntryCheckbox.className = 'lbe-start-entry-checkbox';
        startEntryCheckbox.checked = data.startEntry === true;
        startEntryCheckbox.addEventListener('change', async () => {
            const enabled = startEntryCheckbox.checked;
            startEntryCheckbox.disabled = true;
            try {
                const targetEntry = entry || buildFallbackEntryFromDOM(entryEl, uid, worldName) || { uid };
                await setStartEntry(worldName, uid, targetEntry, data, enabled);
            } catch (error) {
                startEntryCheckbox.checked = !enabled;
                console.warn(LOG, '開始エントリ設定エラー:', error);
            } finally {
                startEntryCheckbox.disabled = false;
            }
        });
        const startEntryText = document.createElement('span');
        startEntryText.textContent = _t('lbe.start_entry', '開始エントリ化');
        startEntryLabel.appendChild(startEntryCheckbox);
        startEntryLabel.appendChild(startEntryText);
        const managementControls = document.createElement('div');
        managementControls.className = 'lbe-management-controls';
        managementControls.appendChild(managementBtn);
        managementControls.appendChild(displaySelect);
        managementControls.appendChild(dummySelect);
        managementControls.appendChild(startEntryLabel);
        actions.appendChild(addBtn);
        actions.appendChild(managementControls);
        choicesContainer.appendChild(actions);
        updateManagementControls();
    }

    renderChoices();
    // choices の後ろに変数を配置
    section.appendChild(varsContainer);
    return section;
}

function findInsertionPoint(entryEl) {
    const contentTextarea = entryEl.querySelector('textarea[name="content"]');
    if (contentTextarea && contentTextarea.parentElement) {
        return { parent: contentTextarea.parentElement, ref: null };
    }
    const editBlock = entryEl.querySelector('.world_entry_edit');
    return { parent: editBlock || entryEl, ref: null };
}

function shrinkContentTextarea(entryEl) {
    const ta = entryEl.querySelector('textarea[name="content"]');
    if (!ta) return;

    if (!ta.dataset.lbeOriginalRows) {
        const orig = parseInt(ta.getAttribute('rows') || '8', 10);
        if (!isNaN(orig) && orig > 0) {
            ta.dataset.lbeOriginalRows = String(orig);
        }
    }

    const originalRows = parseInt(ta.dataset.lbeOriginalRows || '8', 10);
    const newRows = 3;

    if (parseInt(ta.getAttribute('rows') || '0', 10) !== newRows) {
        ta.setAttribute('rows', String(newRows));
        debugLog(`uid=${entryEl.getAttribute('uid')}: content textarea rows を ${originalRows} → ${newRows} に縮小`);
    }
}

function reorganizeEntryLayout(entryEl) {
    const edit = entryEl.querySelector('.world_entry_edit');
    if (!edit) return;

    const existingToggle = edit.querySelector(':scope > .' + TOGGLE_BTN_CLASS);
    if (existingToggle) {
        return;
    }

    const firstFlex = edit.querySelector(':scope > .flex-container.wide100p.alignitemscenter');
    if (!firstFlex) return;

    let contentLabel = null;
    const contentBlock = firstFlex.querySelector(':scope > [name="contentAndCharFilterBlock"]');
    if (contentBlock) {
        const labels = contentBlock.querySelectorAll('label[for]');
        for (const lbl of labels) {
            const f = (lbl.getAttribute('for') || '').trim();
            if (f === 'content') {
                contentLabel = lbl;
                break;
            }
        }
    }

    const perEntry = firstFlex.querySelector(':scope > [name="perEntryOverridesBlock"]');

    if (perEntry) {
        firstFlex.insertAdjacentElement('afterend', perEntry);
        debugLog('perEntryOverridesBlock を折りたたみエリアへ移動');
    }
    if (contentLabel) {
        firstFlex.insertAdjacentElement('afterend', contentLabel);
        debugLog('label[for="content"] を折りたたみエリアへ移動');
    }

    const togglables = [];
    let node = firstFlex.nextElementSibling;
    while (node) {
        if (!node.classList.contains(TOGGLE_BTN_CLASS)) togglables.push(node);
        node = node.nextElementSibling;
    }

    if (togglables.length === 0) return;

    togglables.forEach(el => el.classList.add(COLLAPSIBLE_CLASS));

    const toggleBtn = document.createElement('div');
    toggleBtn.className = TOGGLE_BTN_CLASS;
    toggleBtn.setAttribute('role', 'button');
    toggleBtn.setAttribute('tabindex', '0');

    const labelEl = document.createElement('strong');
    labelEl.textContent = _t('lbe.extras_toggle', '詳細設定 (キャラクター設定・追加マッチング等)');
    toggleBtn.appendChild(labelEl);

    const iconEl = document.createElement('i');
    iconEl.className = `fa-solid fa-circle-chevron-up ${TOGGLE_ICON_CLASS}`;
    toggleBtn.appendChild(iconEl);

    const setCollapsed = (collapsed) => {
        edit.classList.toggle(COLLAPSED_CLASS, collapsed);
        iconEl.classList.toggle('fa-circle-chevron-down', collapsed);
        iconEl.classList.toggle('fa-circle-chevron-up', !collapsed);
    };

    toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const collapsed = !edit.classList.contains(COLLAPSED_CLASS);
        setCollapsed(collapsed);
    });

    firstFlex.insertAdjacentElement('afterend', toggleBtn);

    setCollapsed(!!settings.extrasCollapsedByDefault);

    debugLog(`uid=${entryEl.getAttribute('uid')}: レイアウト再編 + 折りたたみトグル挿入`);
}

function buildFallbackEntryFromDOM(entryEl, uid, worldName) {
    if (!entryEl) return null;
    try {
        let comment = '';
        const commentInput = entryEl.querySelector(
            'input[name="comment"], textarea[name="comment"], ' +
            '.world_entry_comment input, .world_entry_comment textarea'
        );
        if (commentInput) {
            comment = (commentInput.value || '').trim();
        }

        let keys = [];
        const keysInput = entryEl.querySelector(
            'textarea[name="key"], textarea[name="keys"], ' +
            'input[name="key"], input[name="keys"]'
        );
        if (keysInput && keysInput.value) {
            keys = keysInput.value
                .split(',')
                .map(s => s.trim())
                .filter(Boolean);
        }

        let content = '';
        const contentTextarea = entryEl.querySelector('textarea[name="content"]');
        if (contentTextarea) {
            content = contentTextarea.value || '';
        }

        const numericUid = /^\d+$/.test(String(uid)) ? Number(uid) : uid;
        return {
            uid: numericUid,
            comment,
            key: keys,
            keys,
            content,
            world: worldName,
        };
    } catch (e) {
        console.warn(LOG, 'buildFallbackEntryFromDOM error:', e);
        return null;
    }
}

async function injectExpansionSections() {
    if (!settings.enabled) return;

    const worldName = getCurrentWorldName();
    if (!worldName) {
        debugLog('inject: world名取得失敗');
        return;
    }

    const entryEls = document.querySelectorAll(
        '#stj_cell_modal_entry_host .world_entry[uid], #world_popup .world_entry[uid], .world_entry[uid]'
    );

    let needsWork = false;
    for (const entryEl of entryEls) {
        const uid = String(entryEl.getAttribute('uid'));
        const contentTextarea = entryEl.querySelector('textarea[name="content"]');
        if (!contentTextarea) continue;

        const existing = entryEl.querySelector('.' + UI_SECTION_CLASS);
        if (!existing || existing.getAttribute(ATTR_UID) !== uid) {
            needsWork = true;
            break;
        }
        const edit = entryEl.querySelector('.world_entry_edit');
        if (edit && !edit.querySelector(':scope > .' + TOGGLE_BTN_CLASS)) {
            needsWork = true;
            break;
        }
        if (!entryEl.querySelector('.lbe-negative-prompt')) {
            needsWork = true;
            break;
        }
    }

    if (!needsWork) {
        return;
    }

    let entries = await loadWorldInfoEntriesByName(worldName);
    if (!entries) {
        entries = {};
        debugLog(`inject: world "${worldName}" のエントリ取得失敗 → DOM フォールバックで続行`);
    }
    
    // ★ 削除済みエントリの LEX データ残骸を掃除
    pruneDeletedLexEntries(worldName, entries);

    const domUids = Array.from(entryEls)
        .map(el => String(el.getAttribute('uid')))
        .filter(uid => uid && uid !== 'null' && uid !== 'undefined');
    const missingUids = domUids.filter(uid => !entries[uid]);
    if (missingUids.length > 0) {
        debugLog(`DOM 上に存在するが entries に無い uid: [${missingUids.join(', ')}] → 再取得を試行`);

        try {
            const mod = await getWorldInfoModule();
            const liveEntries = mod?.world_info?.[worldName]?.entries;
            if (liveEntries && typeof liveEntries === 'object') {
                const liveCount = Object.keys(liveEntries).length;
                const curCount = Object.keys(entries).length;
                if (liveCount > curCount) {
                    entries = liveEntries;
                    debugLog(`ST 内部の world_info から再取得: ${liveCount} 件 (旧: ${curCount} 件)`);
                }
            }
        } catch (e) {
            debugLog('ST 内部 world_info 参照エラー:', e);
        }

        const stillMissing = domUids.filter(uid => !entries[uid]);
        if (stillMissing.length > 0) {
            try {
                clearWorldInfoEntriesCache(worldName);
                const freshEntries = await loadWorldInfoEntriesByName(worldName);
                if (freshEntries && typeof freshEntries === 'object') {
                    entries = freshEntries;
                    debugLog(`キャッシュクリア後の再取得: ${Object.keys(entries).length} 件`);
                }
            } catch (e) {
                debugLog('キャッシュクリア後の再取得エラー:', e);
            }
        }
    }

    const scrollSnapshots = [];
    try {
        const seen = new Set();
        const collect = (el) => {
            if (!el || seen.has(el)) return;
            seen.add(el);
            if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight + 1) {
                scrollSnapshots.push({ el, scrollTop: el.scrollTop, scrollLeft: el.scrollLeft });
            }
        };

        const popup = document.getElementById('world_popup');
        if (popup) {
            popup.querySelectorAll('*').forEach(collect);
            collect(popup);
            let p = popup.parentElement;
            while (p && p !== document.body) {
                collect(p);
                p = p.parentElement;
            }
        }
        if (document.scrollingElement) collect(document.scrollingElement);
    } catch (e) { /* ignore */ }

    let injected = 0;
    let skippedNoEntry = 0;
    let skippedCollapsed = 0;
    let skippedAlready = 0;

    for (const entryEl of entryEls) {
        const uid = String(entryEl.getAttribute('uid'));
        if (uid === null || uid === 'null' || uid === 'undefined') continue;
        // セルモーダル表示中は、モーダル外の #world_popup 内エントリーには触れない
        if (document.body.classList.contains('stj-cell-modal-active') && !entryEl.closest('#stj_cell_modal_entry_host')) {
            continue;
        }
        
        let entry = entries[uid];
        if (!entry) {
            entry = buildFallbackEntryFromDOM(entryEl, uid, worldName);
            if (!entry) {
                skippedNoEntry++;
                continue;
            }
            debugLog(`uid=${uid}: entries に無いため DOM から仮 entry を構築 (comment="${entry.comment}", keys=[${entry.keys.join(',')}])`);
        }

        const contentTextarea = entryEl.querySelector('textarea[name="content"]');
        if (!contentTextarea) {
            skippedCollapsed++;
            continue;
        }

        try {
            shrinkContentTextarea(entryEl);
        } catch (e) {
            console.warn(LOG, 'content textarea 縮小に失敗:', e);
        }

        try {
            reorganizeEntryLayout(entryEl);
        } catch (e) {
            console.warn(LOG, 'レイアウト再編に失敗:', e);
        }

        const existing = entryEl.querySelector('.' + UI_SECTION_CLASS);
        if (existing && existing.getAttribute(ATTR_UID) === uid
            && entryEl.querySelector('.lbe-negative-prompt')) {
            skippedAlready++;
            continue;
        }
        if (existing) existing.remove();

        const data = getDataFor(worldName, uid, entry);

        const onChange = (newData) => {
            const storedData = getDataFor(worldName, uid, entry);
            newData.startEntry = storedData?.startEntry === true;
            setDataFor(worldName, uid, entry, newData);
        };

        const section = buildExpansionSection(uid, worldName, data, onChange, entryEl, entry);

        const { parent, ref } = findInsertionPoint(entryEl);
        if (ref) {
            parent.insertBefore(section, ref);
        } else {
            parent.appendChild(section);
        }
        injected++;
        debugLog(`uid=${uid}: LEXセクション注入完了`);
    }

    // ★ DOM 上に存在しないエントリの残骸も掃除
    try {
        const liveEntries = await loadWorldInfoEntriesByName(worldName);
        pruneDeletedLexEntries(worldName, liveEntries || {});
    } catch (e) {
        debugLog('削除済み LEX エントリの掃除に失敗:', e);
    }
                
    if (injected > 0 || settings.debug) {
        debugLog(
            `inject完了: world="${worldName}", 注入=${injected}, ` +
            `未展開=${skippedCollapsed}, entryなし=${skippedNoEntry}, 注入済=${skippedAlready}`
        );
    }

    const restore = () => {
        scrollSnapshots.forEach(({ el, scrollTop, scrollLeft }) => {
            try {
                if (el.scrollTop !== scrollTop) el.scrollTop = scrollTop;
                if (el.scrollLeft !== scrollLeft) el.scrollLeft = scrollLeft;
            } catch (e) { /* ignore */ }
        });
    };
    restore();
    requestAnimationFrame(restore);
    requestAnimationFrame(() => requestAnimationFrame(restore));
}

// ============================================================
// 監視
// ============================================================
let _observer = null;
let _injectTimer = null;
let _pollTimer = null;
let _lastWorldPopupScrollAt = 0;

let _lbeLastScrollTop = 0;
let _lbeLastScrollLeft = 0;
let _lbeLastUserInputAt = 0;
let _lbeScrollEnforceUntil = 0;
let _lbeScrollEnforceRunning = false;
let _lbeRestoreScheduled = false;

function _lbeFindScrollable() {
    const popup = document.getElementById('world_popup');
    if (!popup) return null;
    const candidates = [popup, ...popup.querySelectorAll('*')];
    for (const el of candidates) {
        if (el.scrollHeight > el.clientHeight + 2 && el.clientHeight > 0) {
            return el;
        }
    }
    return null;
}

function _lbeRestoreScroll() {
    if (_lbeLastScrollTop <= 0) return false;
    const el = _lbeFindScrollable();
    if (!el) return false;
    if (Math.abs(el.scrollTop - _lbeLastScrollTop) <= 0.5) return false;
    el.scrollTop = _lbeLastScrollTop;
    if (Math.abs(el.scrollLeft - _lbeLastScrollLeft) > 0.5) {
        el.scrollLeft = _lbeLastScrollLeft;
    }
    return true;
}

function _lbeScrollEnforceLoop() {
    if (Date.now() > _lbeScrollEnforceUntil) {
        _lbeScrollEnforceRunning = false;
        return;
    }
    _lbeRestoreScroll();
    requestAnimationFrame(_lbeScrollEnforceLoop);
}

function _lbeStartScrollEnforcement(durationMs = 1500) {
    _lbeScrollEnforceUntil = Math.max(_lbeScrollEnforceUntil, Date.now() + durationMs);
    if (!_lbeScrollEnforceRunning) {
        _lbeScrollEnforceRunning = true;
        requestAnimationFrame(_lbeScrollEnforceLoop);
    }
}

function _lbeScheduleRestore() {
    if (_lbeRestoreScheduled) return;
    _lbeRestoreScheduled = true;
    _lbeRestoreScroll();
    requestAnimationFrame(() => {
        _lbeRestoreScroll();
        requestAnimationFrame(() => {
            _lbeRestoreScroll();
            _lbeRestoreScheduled = false;
        });
    });
    setTimeout(_lbeRestoreScroll, 30);
    setTimeout(_lbeRestoreScroll, 100);
    setTimeout(_lbeRestoreScroll, 250);
    setTimeout(_lbeRestoreScroll, 500);
}

(function installWorldPopupScrollTracker() {
    if (window.__lbeScrollTrackerInstalled) return;
    window.__lbeScrollTrackerInstalled = true;

    const trackUser = (e) => {
        const t = e.target;
        if (t && t.closest && t.closest('#world_popup')) {
            _lbeLastUserInputAt = Date.now();
        }
    };
    document.addEventListener('pointerdown', trackUser, true);
    document.addEventListener('pointermove', trackUser, true);
    document.addEventListener('wheel', trackUser, { capture: true, passive: true });
    document.addEventListener('keydown', trackUser, true);

    document.addEventListener('scroll', (e) => {
        const t = e.target;
        if (!t || !t.closest || !t.closest('#world_popup')) return;
        if (document.body.classList.contains('stj-cell-modal-active')) return;
        _lastWorldPopupScrollAt = Date.now();
        const recentInput = (Date.now() - _lbeLastUserInputAt) < 100;
        if (recentInput || t.scrollTop > _lbeLastScrollTop) {
            _lbeLastScrollTop = t.scrollTop;
            _lbeLastScrollLeft = t.scrollLeft;
        }
        _lbeStartScrollEnforcement(1500);
        if (_injectTimer) {
            clearTimeout(_injectTimer);
            _injectTimer = null;
        }
    }, true);
})();

function scheduleInjection() {
    if (Date.now() - _lastWorldPopupScrollAt < 400) {
        if (_injectTimer) clearTimeout(_injectTimer);
        _injectTimer = setTimeout(() => {
            _injectTimer = null;
            scheduleInjection();
        }, 400);
        return;
    }

    if (_injectTimer) clearTimeout(_injectTimer);
    _injectTimer = setTimeout(() => {
        _injectTimer = null;
        injectExpansionSections().catch(e => console.warn(LOG, e));
    }, 500);
}

function setupObserver() {
    if (_observer) _observer.disconnect();

    const target = document.getElementById('world_popup');
    if (!target) {
        setTimeout(setupObserver, 500);
        return;
    }

    _observer = new MutationObserver((mutations) => {
        if (!document.getElementById('world_popup')) return;

        if (_lbeLastScrollTop > 0) {
            let bulkRemoval = false;
            for (const m of mutations) {
                if (m.type === 'childList' && m.removedNodes.length > 3) {
                    bulkRemoval = true;
                    break;
                }
            }
            if (bulkRemoval || Date.now() < _lbeScrollEnforceUntil) {
                _lbeScheduleRestore();
            }
        }

        scheduleInjection();
    });

    _observer.observe(target, {
        childList: true,
        subtree: true,
    });

    if (_pollTimer) clearInterval(_pollTimer);
    _pollTimer = setInterval(() => {
        if (document.getElementById('world_popup')) {
            scheduleInjection();
        }
    }, 1500);

    console.log(LOG, 'DOM 監視を開始しました（#world_popup 限定 + スクロール保護強化）');
}

// ============================================================
// イベントハンドラ
// ============================================================
function onCharacterMessageRendered() {
    setTimeout(() => {
        appendChoicesToAllAiMessages({ allowAutoSelect: true }).catch(e => console.warn(LOG, e));
    }, 250);
}

function onGenerationStarted(_type, _options, dryRun) {
    if (!dryRun) clearStoppedGeneration();
}

function onGenerationStopped() {
    clearStoppedGeneration();
    _stoppedGenerationActive = true;
    const ctx = getContext();
    const chat = ctx?.chat || [];
    let lastUserIdx = -1;
    for (let i = chat.length - 1; i >= 0; i--) {
        const message = chat[i];
        if (!message.is_system && message.is_user) {
            lastUserIdx = i;
            break;
        }
    }
    let lastAiIdx = -1;
    if (lastUserIdx >= 0) {
        for (let i = lastUserIdx + 1; i < chat.length; i++) {
            const message = chat[i];
            if (!message.is_system && !message.is_user) lastAiIdx = i;
        }
    }
    for (const message of [chat[lastUserIdx], lastAiIdx >= 0 ? chat[lastAiIdx] : null]) {
        if (!message || typeof message !== 'object') continue;
        _stoppedGenerationMessages.add(message);
        _hiddenChoiceMessages.delete(message);
    }
    _stoppedGenerationTimer = setTimeout(() => {
        _stoppedGenerationTimer = null;
        if (!_stoppedGenerationActive) return;
        appendChoicesForStoppedGeneration().catch(e => console.warn(LOG, e));
    }, 250);
}

function onChatChanged() {
    clearStoppedGeneration();
    removeAllChoicesBlocks();
    setTimeout(() => {
        refreshAllChoicesBlocks();
    }, 400);
}

function onMessageUpdatedOrDeleted() {
    setTimeout(() => {
        refreshAllChoicesBlocks();
    }, 250);
}

// ============================================================
// 初期化
// ============================================================
function registerEventListeners() {
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, onCharacterMessageRendered);
    if (event_types.GENERATION_STARTED) {
        eventSource.on(event_types.GENERATION_STARTED, onGenerationStarted);
    }
    if (event_types.GENERATION_STOPPED) {
        eventSource.on(event_types.GENERATION_STOPPED, onGenerationStopped);
    }
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    if (event_types.MESSAGE_UPDATED) {
        eventSource.on(event_types.MESSAGE_UPDATED, onMessageUpdatedOrDeleted);
    }
    if (event_types.MESSAGE_DELETED) {
        eventSource.on(event_types.MESSAGE_DELETED, onMessageUpdatedOrDeleted);
    }
    if (event_types.CHARACTER_SELECTED) {
        eventSource.on(event_types.CHARACTER_SELECTED, () => {
            clearStoppedGeneration();
            removeAllChoicesBlocks();
            setTimeout(() => {
                refreshAllChoicesBlocks();
            }, 500);
        });
    }
    if (event_types.CHARACTER_PAGE_LOADED) {
        eventSource.on(event_types.CHARACTER_PAGE_LOADED, () => {
            migrateCharacterLexDataToWorldStore();
            migrateCurrentCharacterToWorldStore();
        });
    }
    if (event_types.CHAT_CHANGED) {
        eventSource.on(event_types.CHAT_CHANGED, () => {
            setTimeout(() => {
                try { migrateCurrentCharacterToWorldStore(); } catch (e) { /* ignore */ }
            }, 200);
        });
    }
    const worldInfoCacheClearEvents = [
        'WORLDINFO_UPDATED',
        'WORLDINFO_SETTINGS_UPDATED',
        'WORLDINFO_ENTRIES_LOADED',
    ];
    for (const evtName of worldInfoCacheClearEvents) {
        if (event_types[evtName] && typeof eventSource.on === 'function') {
            eventSource.on(event_types[evtName], async () => {
                clearWorldInfoEntriesCache();
                console.log(`[LBE] ${evtName} を受信 → エントリキャッシュをクリア`);

                try {
                    const worldName = getCurrentWorldName();
                    if (worldName) {
                        const entries = await loadWorldInfoEntriesByName(worldName);
                        pruneDeletedLexEntries(worldName, entries);
                    }
                } catch (e) {
                    console.warn(LOG, '削除済み LEX エントリの掃除に失敗:', e);
                }
            });
        }
    }
    window.addEventListener('lbe-lex-data-updated', scheduleChoicesRefresh);
    window.addEventListener('variable-manager-start-changed', scheduleChoicesRefresh);
    window.addEventListener('variable-manager-value-changed', scheduleChoicesRefresh);
}

async function init() {
    console.log(LOG, 'Lorebook Expansion 初期化開始');
    loadSettings();

    migrateCharacterLexDataToWorldStore();

    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (char?.data && char?.data?.extensions) {
            const existing = char.data.extensions.lorebook_expansion;
            console.log(
                LOG,
                `character.data.extensions.lorebook_expansion: ${
                    existing ? Object.keys(existing).length : 0
                } 件`
            );
        }
    } catch (e) { /* ignore */ }

    setupObserver();
    registerEventListeners();

    setTimeout(() => {
        injectExpansionSections().catch(() => {});
    }, 1000);

    try {
        window.ExpI18n?.onLanguageChange?.(() => {
            document.querySelectorAll('.' + UI_SECTION_CLASS).forEach(el => el.remove());
            document.querySelectorAll('.' + TOGGLE_BTN_CLASS + ' > strong').forEach(s => {
                s.textContent = _t('lbe.extras_toggle', '詳細設定 (キャラクター設定・追加マッチング等)');
            });
            injectExpansionSections().catch(() => {});
        });
    } catch (e) {}    
    
    console.log(LOG, '初期化完了');
}

function bootstrap() {
    let started = false;
    const startOnce = () => {
        if (started) return;
        started = true;
        init().catch(e => console.error(LOG, '初期化中に例外:', e));
    };

    if (eventSource && event_types && event_types.APP_READY) {
        eventSource.on(event_types.APP_READY, startOnce);
        setTimeout(startOnce, 5000);
    } else {
        startOnce();
    }
}

// ============================================================
// ★ ST起動時のWIドロワー自動オープン問題への対策（強化版）
// ============================================================
(function setupWIDrawerAutoOpenBlocker() {
    let blocking = true;
    let released = false;

    function findWIDrawer() {
        return document.getElementById('WorldInfo') ||
               document.querySelector('#world_info') ||
               document.querySelector('.drawer[id*="WorldInfo" i]');
    }

    function forceCloseWIDrawer(reason) {
        const wi = findWIDrawer();
        if (!wi) return false;

        let changed = false;

        if (wi.classList.contains('openDrawer')) {
            wi.classList.remove('openDrawer');
            changed = true;
        }

        wi.querySelectorAll('.drawer-content, .drawer-toggle, .drawer-header, .drawer-icon').forEach(el => {
            if (el.classList.contains('openDrawer')) {
                el.classList.remove('openDrawer');
                changed = true;
            }
        });

        const content = wi.querySelector('.drawer-content');
        if (content && !content.classList.contains('closedDrawer')) {
            content.classList.add('closedDrawer');
            changed = true;
        }

        if (changed) {
            console.log(`${LOG} 🚫 WIドロワー自動オープンを検知して強制クローズ (${reason})`);
        }
        return changed;
    }

    const observedEls = new WeakSet();

    function attachObserverTo(el) {
        if (!el || observedEls.has(el)) return;
        observedEls.add(el);

        const mo = new MutationObserver(() => {
            if (!blocking) return;
            forceCloseWIDrawer('MutationObserver');
        });
        mo.observe(el, {
            attributes: true,
            attributeFilter: ['class', 'style'],
        });
    }

    function attachAll() {
        const wi = findWIDrawer();
        if (!wi) return;
        attachObserverTo(wi);
        wi.querySelectorAll('.drawer-content, .drawer-toggle, .drawer-header, .drawer-icon')
          .forEach(attachObserverTo);
    }

    attachAll();
    const attachWatcher = setInterval(attachAll, 300);

    ['click', 'mousedown', 'pointerdown'].forEach(evtType => {
        document.addEventListener(evtType, (e) => {
            if (!blocking) return;
            if (!e.target || !e.target.closest) return;

            const wi = findWIDrawer();
            if (!wi || !wi.contains(e.target)) return;

            const toggleHit = e.target.closest('.drawer-toggle, .drawer-header, .drawer-icon');
            if (!toggleHit) return;

            e.stopImmediatePropagation();
            e.preventDefault();
            console.log(`${LOG} 🚫 起動時のWIドロワー自動オープンをブロック (${evtType})`);
        }, true);
    });

    const safetyWatcher = setInterval(() => {
        if (!blocking) return;
        forceCloseWIDrawer('safety-net');
    }, 100);

    function releaseBlocking() {
        if (released) return;
        released = true;

        forceCloseWIDrawer('final-close');

        blocking = false;
        clearInterval(attachWatcher);
        clearInterval(safetyWatcher);
        console.log(`${LOG} 🔓 WIドロワー自動オープンブロックを解除しました`);
    }

    let releaseScheduled = false;
    const scheduleRelease = () => {
        if (releaseScheduled) return;
        releaseScheduled = true;
        setTimeout(releaseBlocking, 1500);
    };

    if (eventSource && event_types && event_types.APP_READY) {
        eventSource.on(event_types.APP_READY, scheduleRelease);
        setTimeout(scheduleRelease, 8000);
    } else {
        setTimeout(scheduleRelease, 8000);
    }
})();

jQuery(async () => {
    bootstrap();
});

// ============================================================
// ★ 現在のロアブックエントリに存在しない孤立した (orphaned) LEX データを削除
//   - エントリ名が変更された場合、古い charKey のデータが残るのを防ぐ
//   - 起動時やキャラ切替時に呼び出され、JSON/settingsに残骸が含まれるのを防止
// ============================================================
async function cleanupOrphanedLexData(worldName) {
    if (!worldName) return { removed: 0 };
    
    // 1. 現在の有効なエントリの charKey リストを取得
    const entries = await loadWorldInfoEntriesByName(worldName);
    if (!entries || typeof entries !== 'object') return { removed: 0 };
    
    const validCharKeys = new Set();
    for (const entry of Object.values(entries)) {
        if (!entry) continue;
        const charKey = getCharKey(entry, getChoiceEntryUid(entries, entry));
        if (charKey) {
            validCharKeys.add(charKey);
            validCharKeys.add(normalizeEntryComment(charKey));
        }
        const uidAliasKey = getUidAliasKey(getChoiceEntryUid(entries, entry));
        if (uidAliasKey) validCharKeys.add(uidAliasKey);
    }

    let removedStore = 0;
    // 2. per-world store のクリーンアップ
    const store = getWorldLexStore(worldName);
    for (const charKey of Object.keys(store)) {
        if (!validCharKeys.has(charKey)) {
            delete store[charKey];
            removedStore++;
        }
    }
    
    let removedChar = 0;
    // 3. character.data のミラーのクリーンアップ
    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (char) {
            const charLex = char?.data?.extensions?.lorebook_expansion;
            if (charLex && typeof charLex === 'object') {
                const assocWorld =
                    (typeof char.data?.extensions?.world === 'string' && char.data.extensions.world) ||
                    (typeof char.data?.world === 'string' && char.data.world) ||
                    '';
                const ownWorld = assocWorld || (typeof char.name === 'string' ? char.name : '');

                const keysToDelete = [];
                for (const key of Object.keys(charLex)) {
                    let targetCharKey = null;
                    if (key.includes(STORAGE_KEY_SEPARATOR)) {
                        const idx = key.indexOf(STORAGE_KEY_SEPARATOR);
                        const w = key.slice(0, idx);
                        const ck = key.slice(idx + 1);
                        if (w === worldName || w === ownWorld) {
                            targetCharKey = ck;
                        }
                    } else {
                        if (ownWorld === worldName) {
                            targetCharKey = key;
                        }
                    }

                    if (targetCharKey && !validCharKeys.has(targetCharKey)) {
                        keysToDelete.push(key);
                    }
                }

                for (const key of keysToDelete) {
                    delete charLex[key];
                    removedChar++;
                }

                if (removedChar > 0 && window.CharStore?.saveCharacterExtension) {
                    // ★ 即座に保存して debounce 競合を防ぐ
                    await window.CharStore.saveCharacterExtension(
                        MODULE_NAME,
                        charLex,
                        { immediate: true }
                    );
                }
            }
        }
    } catch (e) {
        console.warn(LOG, 'cleanupOrphanedLexData (character.data) エラー:', e);
    }

    if (removedStore > 0 || removedChar > 0) {
        saveLexStore();
        if (typeof saveSettingsDebounced === 'function') {
            saveSettingsDebounced();
        }
        console.log(`${LOG} 🧹 孤立した LEX データを削除: per-world=${removedStore}件, char.data=${removedChar}件 (world="${worldName}")`);
    }
    
    return { removed: removedStore + removedChar };
}

function migrateLexDataByName(worldName, oldName, newName, uid) {
    if (!worldName || !oldName || !newName || oldName === newName) return;

    const store = getWorldLexStore(worldName);
    const oldRec = store[oldName];
    if (oldRec && typeof oldRec === 'object') {
        if (!store[newName]) {
            store[newName] = normalizeLexData(oldRec);
        }
        const uidAliasKey = getUidAliasKey(uid);
        if (uidAliasKey && !store[uidAliasKey]) {
            store[uidAliasKey] = normalizeLexData(oldRec);
        }
        saveLexStore();
    }
}

function migrateImageMappingKeys(oldKeys, newKeys) {
    const olds = Array.from(new Set((oldKeys || []).map((v) => String(v ?? '').trim()).filter(Boolean)));
    const news = Array.from(new Set((newKeys || []).map((v) => String(v ?? '').trim()).filter(Boolean)));
    if (olds.length === 0 || news.length === 0) return;

    try {
        const ctx = getContext();
        const char = ctx?.characters?.[ctx?.characterId];
        if (!char?.data?.extensions) return;
        window.ImageDisplayTombstones?.unmarkDeleted?.(char.name, [...olds, ...news]);

        const ext = char.data.extensions;
        const imageMap = ext.image_display_extension;
        const bagState = ext.image_display_bag_state;
        let imageChanged = false;
        let bagChanged = false;

        for (const oldKey of olds) {
            // 画像マッピング: 旧キーが存在する場合、新キーへ移す
            if (imageMap && typeof imageMap === 'object' &&
                Object.prototype.hasOwnProperty.call(imageMap, oldKey)) {
                const targetKey = news.find((k) => !imageMap[k]) || news[0];
                if (targetKey && !imageMap[targetKey]) {
                    imageMap[targetKey] = imageMap[oldKey];
                    delete imageMap[oldKey];
                    imageChanged = true;
                }
            }

            // シャッフルバッグ: kw:: / ek:: の旧キーを新キーへ移す
            if (bagState && typeof bagState === 'object') {
                for (const prefix of ['kw::', 'ek::']) {
                    const oldBagKey = `${prefix}${oldKey}`;
                    if (!Object.prototype.hasOwnProperty.call(bagState, oldBagKey)) continue;
                    const targetName = news.find(
                        (k) => !Object.prototype.hasOwnProperty.call(bagState, `${prefix}${k}`)
                    ) || news[0];
                    if (targetName && !Object.prototype.hasOwnProperty.call(bagState, `${prefix}${targetName}`)) {
                        bagState[`${prefix}${targetName}`] = bagState[oldBagKey];
                        delete bagState[oldBagKey];
                        bagChanged = true;
                    }
                }
            }
        }

        if (imageChanged) {
            window.CharStore?.saveCharacterExtension?.(
                'image_display_extension', imageMap, { immediate: true, replace: true }
            );
        }
        if (bagChanged) {
            window.CharStore?.saveCharacterExtension?.(
                'image_display_bag_state', bagState, { immediate: true, replace: true }
            );
        }
    } catch (e) {
        console.warn(LOG, '画像マッピングキー移行エラー:', e);
    }
}

function setupEntryRenameHook() {
    if (window.__lbeEntryRenameHookInstalled) return;
    window.__lbeEntryRenameHookInstalled = true;

    document.addEventListener('focusin', (e) => {
        const input = e.target?.closest?.(
            'textarea[name="comment"], input[name="comment"]'
        );
        if (!input) return;
        input.dataset.lbeOldComment = input.value;

        const entryEl = input.closest('.world_entry');
        const keyInput = entryEl?.querySelector?.(
            'textarea[name="key"], input[name="key"]'
        );
        input.dataset.lbeOldKeys = keyInput?.value || '';
    }, true);

    document.addEventListener('change', (e) => {
        const input = e.target?.closest?.(
            'textarea[name="comment"], input[name="comment"]'
        );
        if (!input) return;

        const oldName = String(input.dataset.lbeOldComment ?? '').trim();
        const newName = String(input.value ?? '').trim();

        if (!oldName || !newName || oldName === newName) {
            input.dataset.lbeOldComment = newName;
            return;
        }

        const entryEl = input.closest('.world_entry');
        const uid = entryEl?.getAttribute?.('uid') || entryEl?.dataset?.uid || null;
        const worldName = getCurrentWorldName();

        const keyInput = entryEl?.querySelector?.(
            'textarea[name="key"], input[name="key"]'
        );

        const oldKeys = [
            oldName,
            ...String(input.dataset.lbeOldKeys || '')
                .split(',')
                .map((v) => v.trim())
                .filter(Boolean),
        ];

        const newKeys = [
            newName,
            ...String(keyInput?.value || '')
                .split(',')
                .map((v) => v.trim())
                .filter(Boolean),
        ];

        // 選択肢データ（名前キー）を新名へ移行
        migrateLexDataByName(worldName, oldName, newName, uid);

        // 画像マッピング・シャッフルバッグを旧名/旧キーから新名/新キーへ移行
        migrateImageMappingKeys(oldKeys, newKeys);

        migrateImageMappingOnRename(
            worldName,
            uid,
            { comment: newName },
            { renamed: true, oldName, newName }
        );

        input.dataset.lbeOldComment = newName;
        input.dataset.lbeOldKeys = keyInput?.value || '';
    }, true);
}

// ============================================================
// 外部公開 API
// ============================================================
setupEntryRenameHook();

window.LorebookExpansion = {
    getDataFor,
    setDataFor,
    getStartEntry,
    setStartEntry,
    getRawStartEntryName,
    getStartEntryName,
    replaceVariableText,
    resolveVariableText,
    substituteChoiceForDisplay,
    findStartEntry,
    removeEntryData: (worldName, charKey) => removeLexDataEverywhere(worldName, charKey),
    getData: getExpansionData,
    setData: setExpansionData,
    removeEntryData: (worldName, charKey) => removeLexDataEverywhere(worldName, charKey),
    dumpCharacterLex: () => {
        try {
            const ctx = getContext();
            const char = ctx?.characters?.[ctx?.characterId];
            const lex = char?.data?.extensions?.lorebook_expansion || {};
            return JSON.parse(JSON.stringify(lex));
        } catch (e) { return {}; }
    },

    dumpWorldLex: () => {
        try {
            return JSON.parse(JSON.stringify(getLexStore()));
        } catch (e) { return {}; }
    },

    resetMigration: () => {
        settings.lexStorageMigratedV1 = false;
        saveSettings();
        console.log(`${LOG} 移行フラグをリセットしました（次回起動時に再移行）`);
        return true;
    },

    getCharKey,
    getStorageKey,

    extractChoiceNumber,
    findEntryByChoice,
    findEntryForUserText,
    normalizeChoiceManager,
    evaluateChoiceConditions,
    resolveChoiceManager,
    resolveChoicesForDisplay,
    prepareEntryOutput,
    getChoiceUserTextVariables,
    clickAutoChoice,
    isManagementEntry,
    getEntryKeys,
    getChoiceEntryUid,
    getOrderedWorldInfoEntries,

    appendChoicesToLastAiMessage,
    appendChoicesToAllAiMessages,
    appendChoicesForStoppedGeneration,
    clearStoppedGeneration,
    hideChoicesAfterClick,
    renderChoicesBlock,
    updateChoicesBlock,
    refreshAllChoicesBlocks,

    loadWorldInfoEntriesByName,
    getCurrentWorldName,
    getWorldInfoModule,

    forceInject: () => injectExpansionSections(),
    debugInfo: async () => {
        const worldName = getCurrentWorldName();
        const entries = await loadWorldInfoEntriesByName(worldName);
        const entryEls = document.querySelectorAll('#world_popup .world_entry[uid]');
        const textareaEls = document.querySelectorAll('#world_popup .world_entry textarea[name="content"]');
        const sections = document.querySelectorAll('.lbe-section');
        const toggles = document.querySelectorAll('.lbe-extras-toggle');
        const togglables = document.querySelectorAll('.lbe-collapsible');
        const store = getLexStore();
        const charLex = (() => {
            try {
                const ctx = getContext();
                const char = ctx?.characters?.[ctx?.characterId];
                return char?.data?.extensions?.lorebook_expansion || {};
            } catch (e) { return {}; }
        })();
        return {
            worldName,
            entryCount: entries ? Object.keys(entries).length : 0,
            entryElsCount: entryEls.length,
            expandedEntryCount: textareaEls.length,
            injectedSectionCount: sections.length,
            toggleCount: toggles.length,
            collapsibleCount: togglables.length,
            storeWorlds: Object.keys(store),
            storeEntryCounts: Object.fromEntries(
                Object.entries(store).map(([w, m]) => [w, Object.keys(m).length])
            ),
            characterLexCount: Object.keys(charLex).length,
            characterLexKeys: Object.keys(charLex),
            lexStorageMigratedV1: settings.lexStorageMigratedV1,
            settings: { ...settings, data: undefined },
        };
    },
    setDebug: (enabled) => {
        settings.debug = !!enabled;
        saveSettings();
        console.log(LOG, `debug=${settings.debug}`);
    },
    setExtrasCollapsedByDefault: (collapsed) => {
        settings.extrasCollapsedByDefault = !!collapsed;
        saveSettings();
        if (settings.extrasCollapsedByDefault) {
            window.LorebookExpansion.collapseAll();
        } else {
            window.LorebookExpansion.expandAll();
        }
        console.log(LOG, `extrasCollapsedByDefault=${settings.extrasCollapsedByDefault}`);
    },
    setContentHeightRatio: (ratio) => {
        const r = Number(ratio);
        if (!isFinite(r) || r <= 0 || r > 2) {
            console.warn(LOG, `不正な比率: ${ratio} (0 < ratio <= 2 で指定してください)`);
            return;
        }
        settings.contentHeightRatio = r;
        saveSettings();
        document.querySelectorAll('.world_entry[uid]').forEach(entryEl => {
            const ta = entryEl.querySelector('textarea[name="content"]');
            if (ta && ta.dataset.lbeOriginalRows) {
                ta.setAttribute('rows', ta.dataset.lbeOriginalRows);
                delete ta.dataset.lbeOriginalRows;
            }
            shrinkContentTextarea(entryEl);
        });
        console.log(LOG, `contentHeightRatio=${r}`);
    },
    collapseAll: () => {
        document.querySelectorAll('.world_entry_edit').forEach(edit => {
            edit.classList.add(COLLAPSED_CLASS);
            const icon = edit.querySelector(':scope > .' + TOGGLE_BTN_CLASS + ' .' + TOGGLE_ICON_CLASS);
            if (icon) {
                icon.classList.remove('fa-circle-chevron-up');
                icon.classList.add('fa-circle-chevron-down');
            }
        });
        console.log(LOG, '全詳細設定エリアを折りたたみました');
    },
    expandAll: () => {
        document.querySelectorAll('.world_entry_edit').forEach(edit => {
            edit.classList.remove(COLLAPSED_CLASS);
            const icon = edit.querySelector(':scope > .' + TOGGLE_BTN_CLASS + ' .' + TOGGLE_ICON_CLASS);
            if (icon) {
                icon.classList.remove('fa-circle-chevron-down');
                icon.classList.add('fa-circle-chevron-up');
            }
        });
        console.log(LOG, '全詳細設定エリアを展開しました');
    },
    forceMigrateSettings: () => {
        const stored = extension_settings[MODULE_NAME];
        if (stored) {
            stored.version = SETTINGS_VERSION;
            if (typeof stored.extrasCollapsedByDefault !== 'boolean') {
                stored.extrasCollapsedByDefault = true;
            }
            if (!stored.data || typeof stored.data !== 'object') stored.data = {};
            saveSettings();
            console.log(LOG, `設定を v${SETTINGS_VERSION} に移行しました`);
        }
    },

    _lbeDebugScrollState: () => ({
        lastScrollTop: _lbeLastScrollTop,
        lastScrollLeft: _lbeLastScrollLeft,
        enforceUntil: _lbeScrollEnforceUntil,
        enforceRunning: _lbeScrollEnforceRunning,
        lastUserInputAt: _lbeLastUserInputAt,
        lastScrollAt: _lastWorldPopupScrollAt,
    }),
    _lbeForceRestoreScroll: () => _lbeRestoreScroll(),
    _lbeResetScrollTracker: () => {
        _lbeLastScrollTop = 0;
        _lbeLastScrollLeft = 0;
        _lbeScrollEnforceUntil = 0;
        console.log(`${LOG} スクロールトラッカーをリセットしました`);
    },
    getCharacterWorldInfoName,
    getChoicesWorldName,
    
    MODULE_NAME,
    clearWorldInfoEntriesCache,
    migrateCurrentCharacterToWorldStore,
    cleanupLexDuplicateKeys,
    cleanupOrphanedLexData,
};
console.log(LOG, 'window.LorebookExpansion に API を公開しました');
