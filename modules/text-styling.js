// text-styling.js
// SillyTavern.getContext() を実行時に呼び出す方式（公式ドキュメント推奨）
function initTextStyling() {
    console.log('テキストスタイル拡張機能 (修正版): 初期化開始');

    // ★ 多言語対応ヘルパー（window.ExpI18n が読まれていなくても安全）
    function _t(k, fb, p) {
        try {
            if (window.ExpI18n?.t) return window.ExpI18n.t(k, fb, p);
        } catch (e) { /* ignore */ }
        let s = (fb !== undefined) ? String(fb) : k;
        if (p && typeof p === 'object') {
            for (const kk of Object.keys(p)) s = s.split(`{${kk}}`).join(String(p[kk]));
        }
        return s;
    }

    const MODULE_NAME = 'text_styling';
    const OLD_STORAGE_KEY = 'textStylingSettings_v6_modified';

    const TAG_CONFIG = {
        p: {
            label: '通常テキスト',
            isDynamic: false,
            defaults: { enabled: true, fontSize: 100, fontWeight: 400, textColor: '#dddddd', outlineColor: '#000000', outlineWidth: 1, lineHeight: 1.5, letterSpacing: 0, bottomMargin: 0, textOpacity: 1.0 }
        },
        q: {
            label: 'セリフ',
            isDynamic: false,
            defaults: { enabled: true, fontSize: 100, fontWeight: 400, textColor: '#dddddd', outlineColor: '#000000', outlineWidth: 1, lineHeight: 1.5, letterSpacing: 0, bottomMargin: 0, textOpacity: 1.0 }
        }
    };

    const OTHER_DEFAULTS = {
        chatWindowOpacity: 1.0,
        panelMinimized: false,
        activeTab: 'p',
        layoutMode: 'center'  // 'center' | 'split' | 'manual'
    };

    // ★ 3状態のレイアウトモード
    const LAYOUT_MODES = ['center', 'split', 'manual'];

    const controls = {};
    let chatObserver = null;

    // ★ 現在のレイアウトモード
    let currentLayoutMode = OTHER_DEFAULTS.layoutMode;

    function getSTContext() {
        return (window.SillyTavern && typeof window.SillyTavern.getContext === 'function')
            ? window.SillyTavern.getContext()
            : null;
    }

    function hexToRgb(hex) {
        const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
        return result ? `${parseInt(result[1], 16)}, ${parseInt(result[2], 16)}, ${parseInt(result[3], 16)}` : '0, 0, 0';
    }

    // ============================================================
    //  セグメントのラップ処理（2パス方式）
    // ============================================================
    function ensureSegmentsWrapped(mesTextEl) {
        if (!mesTextEl) return;

        const rejectInsideSegments = (node) => {
            let p = node.parentNode;
            while (p && p !== mesTextEl) {
                if (p.classList && (p.classList.contains('stj-dialogue') ||
                    p.classList.contains('stj-normal-text') ||
                    p.classList.contains('lbe-management-user-text'))) {
                    return NodeFilter.FILTER_REJECT;
                }
                p = p.parentNode;
            }
            return NodeFilter.FILTER_ACCEPT;
        };

        const walker1 = document.createTreeWalker(mesTextEl, NodeFilter.SHOW_TEXT, { acceptNode: rejectInsideSegments });
        const nodes1 = [];
        let n1;
        while ((n1 = walker1.nextNode())) nodes1.push(n1);

        nodes1.forEach(textNode => {
            const txt = textNode.nodeValue;
            if (!txt || txt.indexOf('「') < 0) return;

            const regex = /「[^」]*」/g;
            const segments = [];
            let last = 0;
            let m;
            let hasDialogue = false;
            while ((m = regex.exec(txt)) !== null) {
                hasDialogue = true;
                if (m.index > last) {
                    segments.push({ text: txt.slice(last, m.index), isDialogue: false });
                }
                segments.push({ text: m[0], isDialogue: true });
                last = regex.lastIndex;
            }
            if (!hasDialogue) return;
            if (last < txt.length) {
                segments.push({ text: txt.slice(last), isDialogue: false });
            }

            const frag = document.createDocumentFragment();
            segments.forEach(seg => {
                if (seg.text === '') return;
                if (!seg.isDialogue && seg.text.trim() === '') {
                    frag.appendChild(document.createTextNode(seg.text));
                    return;
                }
                const span = document.createElement('span');
                span.className = seg.isDialogue ? 'stj-dialogue' : 'stj-normal-text';
                span.textContent = seg.text;
                frag.appendChild(span);
            });
            if (textNode.parentNode) {
                textNode.parentNode.replaceChild(frag, textNode);
            }
        });

        const hasAnySegment = mesTextEl.querySelector('.stj-dialogue, .stj-normal-text');
        if (hasAnySegment) {
            const walker2 = document.createTreeWalker(mesTextEl, NodeFilter.SHOW_TEXT, { acceptNode: rejectInsideSegments });
            const nodes2 = [];
            let n2;
            while ((n2 = walker2.nextNode())) nodes2.push(n2);

            nodes2.forEach(textNode => {
                const txt = textNode.nodeValue;
                if (!txt || txt.trim() === '') return;
                const parent = textNode.parentNode;
                if (!parent) return;
                const span = document.createElement('span');
                span.className = 'stj-normal-text';
                span.textContent = txt;
                parent.replaceChild(span, textNode);
            });
        }

        mesTextEl.querySelectorAll('p').forEach(p => {
            if (p.querySelector('.stj-dialogue, .stj-normal-text')) {
                p.classList.add('stj-has-segment');
            } else {
                p.classList.remove('stj-has-segment');
            }
        });

        const hasP = mesTextEl.querySelector('p');
        if (!hasP && !hasAnySegment) {
            mesTextEl.classList.add('stj-empty-text');
        } else {
            mesTextEl.classList.remove('stj-empty-text');
        }
    }

    // ============================================================
    //  UI生成
    // ============================================================
    const panel = document.createElement('div');
    panel.id = 'text-styling-panel';
    document.body.appendChild(panel);

    const header = document.createElement('div');
    header.id = 'text-styling-header';
    header.textContent = _t('ts.panel_title', 'テキストスタイル設定');
    panel.appendChild(header);

    // 左下の T アイコン
    const restoreButton = document.createElement('button');
    restoreButton.id = 'restore-panel-button';
    restoreButton.textContent = 'T';
    restoreButton.title = _t('ts.restore_title', '設定パネルの表示/非表示');
    restoreButton.onclick = () => {
        panel.classList.toggle('hidden');
        saveSettings();
    };
    document.body.appendChild(restoreButton);

    const tabContainer = document.createElement('div');
    tabContainer.className = 'tab-container';
    panel.appendChild(tabContainer);

    const tabButtons = document.createElement('div');
    tabButtons.className = 'tab-buttons';
    tabContainer.appendChild(tabButtons);

    const tabContents = document.createElement('div');
    tabContents.className = 'tab-contents';
    tabContainer.appendChild(tabContents);

    function createTagControlSection(tagName) {
        return `
            <div class="enable-styling-toggle">
                <input type="checkbox" id="${tagName}-enabled">
                <label for="${tagName}-enabled"><span data-ts-i18n="ts.label.enable">${_t('ts.label.enable', 'このスタイルを有効にする')}</span></label>
            </div>
            <div class="columns-container">
                <div class="column">
                    <div class="text-styling-control-group">
                        <label for="${tagName}-font-size"><span data-ts-i18n="ts.label.font_size">${_t('ts.label.font_size', '文字サイズ')}</span>: <span id="${tagName}-font-size-value"></span>%</label>
                        <input type="range" id="${tagName}-font-size" min="50" max="250" step="10">
                    </div>
                    <div class="text-styling-control-group">
                        <label for="${tagName}-font-weight"><span data-ts-i18n="ts.label.font_weight">${_t('ts.label.font_weight', '文字の太さ')}</span>: <span id="${tagName}-font-weight-value"></span></label>
                        <input type="range" id="${tagName}-font-weight" min="100" max="900" step="100">
                    </div>
                    <div class="text-styling-control-group">
                        <label for="${tagName}-line-height"><span data-ts-i18n="ts.label.line_height">${_t('ts.label.line_height', '行間')}</span>: <span id="${tagName}-line-height-value"></span></label>
                        <input type="range" id="${tagName}-line-height" min="1.0" max="3.0" step="0.1">
                    </div>
                    <div class="text-styling-control-group">
                        <label for="${tagName}-letter-spacing"><span data-ts-i18n="ts.label.letter_spacing">${_t('ts.label.letter_spacing', '字間')}</span>: <span id="${tagName}-letter-spacing-value"></span>px</label>
                        <input type="range" id="${tagName}-letter-spacing" min="-5" max="20" step="0.5">
                    </div>
                    <div class="text-styling-control-group">
                        <label for="${tagName}-text-opacity"><span data-ts-i18n="ts.label.text_opacity">${_t('ts.label.text_opacity', '透過度')}</span>: <span id="${tagName}-text-opacity-value"></span>%</label>
                        <input type="range" id="${tagName}-text-opacity" min="0" max="100" step="1">
                    </div>
                </div>
                <div class="column">
                    <div class="text-styling-control-group">
                        <label for="${tagName}-text-color"><span data-ts-i18n="ts.label.text_color">${_t('ts.label.text_color', '文字色')}</span></label>
                        <input type="color" id="${tagName}-text-color">
                    </div>
                    <div class="text-styling-control-group">
                        <label for="${tagName}-outline-color"><span data-ts-i18n="ts.label.outline_color">${_t('ts.label.outline_color', '縁取り色')}</span></label>
                        <input type="color" id="${tagName}-outline-color">
                    </div>
                    <div class="text-styling-control-group">
                        <label for="${tagName}-outline-width"><span data-ts-i18n="ts.label.outline_width">${_t('ts.label.outline_width', '縁取り幅')}</span>: <span id="${tagName}-outline-width-value"></span>px</label>
                        <input type="range" id="${tagName}-outline-width" min="0" max="10" step="0.5">
                    </div>
                    <div class="text-styling-control-group">
                        <label for="${tagName}-bottom-margin"><span data-ts-i18n="ts.label.bottom_margin">${_t('ts.label.bottom_margin', '下余白')}</span>: <span id="${tagName}-bottom-margin-value"></span>px</label>
                        <input type="range" id="${tagName}-bottom-margin" min="0" max="200" step="1">
                    </div>
                </div>
            </div>`;
    }

    Object.keys(TAG_CONFIG).forEach(tagName => {
        const button = document.createElement('button');
        button.className = 'tab-button';
        button.dataset.tab = tagName;
        button.textContent = _t(`ts.tag.${tagName}`, TAG_CONFIG[tagName].label);
        tabButtons.appendChild(button);

        const content = document.createElement('div');
        content.className = 'tab-content';
        content.dataset.tabContent = tagName;
        content.innerHTML = createTagControlSection(tagName);
        tabContents.appendChild(content);

        controls[tagName] = {
            content: content,
            enabledCheckbox: content.querySelector(`#${tagName}-enabled`),
            fontSizeInput: content.querySelector(`#${tagName}-font-size`),
            fontSizeValue: content.querySelector(`#${tagName}-font-size-value`),
            fontWeightInput: content.querySelector(`#${tagName}-font-weight`),
            fontWeightValue: content.querySelector(`#${tagName}-font-weight-value`),
            lineHeightInput: content.querySelector(`#${tagName}-line-height`),
            lineHeightValue: content.querySelector(`#${tagName}-line-height-value`),
            letterSpacingInput: content.querySelector(`#${tagName}-letter-spacing`),
            letterSpacingValue: content.querySelector(`#${tagName}-letter-spacing-value`),
            bottomMarginInput: content.querySelector(`#${tagName}-bottom-margin`),
            bottomMarginValue: content.querySelector(`#${tagName}-bottom-margin-value`),
            textColorInput: content.querySelector(`#${tagName}-text-color`),
            outlineColorInput: content.querySelector(`#${tagName}-outline-color`),
            outlineWidthInput: content.querySelector(`#${tagName}-outline-width`),
            outlineWidthValue: content.querySelector(`#${tagName}-outline-width-value`),
            textOpacityInput: content.querySelector(`#${tagName}-text-opacity`),
            textOpacityValue: content.querySelector(`#${tagName}-text-opacity-value`)
        };

        controls[tagName].enabledCheckbox.addEventListener('change', () => updateStyleAndAllMessages(tagName));
        Object.values(controls[tagName]).forEach(element => {
            if (element && element.tagName === 'INPUT' && element.type !== 'checkbox') {
                element.addEventListener('input', () => updateStyleAndAllMessages(tagName));
            }
        });
    });

    const chatSection = document.createElement('div');
    chatSection.className = 'text-styling-section';
    chatSection.style.marginTop = '15px';
    chatSection.innerHTML = `
        <h3><span data-ts-i18n="ts.chat_section">${_t('ts.chat_section', 'チャットウィンドウ設定')}</span></h3>
        <div class="text-styling-control-group">
            <label for="chat-opacity"><span data-ts-i18n="ts.chat_opacity">${_t('ts.chat_opacity', '透過度')}</span>: <span id="chat-opacity-value"></span>%</label>
            <input type="range" id="chat-opacity" min="0" max="100" step="1">
        </div>`;
    panel.appendChild(chatSection);

    controls.chatOpacityInput = chatSection.querySelector('#chat-opacity');
    controls.chatOpacityValue = chatSection.querySelector('#chat-opacity-value');
    controls.chatOpacityInput.addEventListener('input', updateChatWindowOpacity);

    tabButtons.addEventListener('click', e => {
        if (e.target.matches('.tab-button')) {
            setActiveTab(e.target.dataset.tab);
            saveSettings();
        }
    });

    function setActiveTab(tabId) {
        tabButtons.querySelectorAll('.tab-button').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === tabId));
        tabContents.querySelectorAll('.tab-content').forEach(content => content.classList.toggle('active', content.dataset.tabContent === tabId));
    }

    function applyStylesToMessage(mesTextElement) {
        if (!mesTextElement) return;
        ensureSegmentsWrapped(mesTextElement);
        Object.keys(TAG_CONFIG).forEach(tagName => {
            if (!TAG_CONFIG[tagName].isDynamic) {
                const isEnabled = controls[tagName].enabledCheckbox.checked;
                mesTextElement.classList.toggle(`style-${tagName}-enabled`, isEnabled);
            }
        });
    }

    function updateStyleAndAllMessages(tagName) {
        const tagControls = controls[tagName];
        const rootStyle = document.documentElement.style;
        const enabled = tagControls.enabledCheckbox.checked;
        tagControls.content.classList.toggle('disabled', !enabled);

        if (enabled) {
            const fontSize = parseInt(tagControls.fontSizeInput.value);
            const fontWeight = parseInt(tagControls.fontWeightInput.value);
            const lineHeight = parseFloat(tagControls.lineHeightInput.value);
            const letterSpacing = parseFloat(tagControls.letterSpacingInput.value);
            const bottomMargin = parseInt(tagControls.bottomMarginInput.value);
            const textColor = tagControls.textColorInput.value;
            const outlineColor = tagControls.outlineColorInput.value;
            const outlineWidth = parseFloat(tagControls.outlineWidthInput.value);
            const textOpacity = parseFloat(tagControls.textOpacityInput.value) / 100;

            tagControls.fontSizeValue.textContent = fontSize;
            tagControls.fontWeightValue.textContent = fontWeight;
            tagControls.lineHeightValue.textContent = lineHeight.toFixed(1);
            tagControls.letterSpacingValue.textContent = letterSpacing.toFixed(1);
            tagControls.bottomMarginValue.textContent = bottomMargin;
            tagControls.outlineWidthValue.textContent = outlineWidth.toFixed(1);
            tagControls.textOpacityValue.textContent = Math.round(textOpacity * 100);

            rootStyle.setProperty(`--${tagName}-font-size`, `${fontSize}%`);
            rootStyle.setProperty(`--${tagName}-font-weight`, fontWeight);
            rootStyle.setProperty(`--${tagName}-line-height`, lineHeight);
            rootStyle.setProperty(`--${tagName}-letter-spacing`, `${letterSpacing}px`);
            rootStyle.setProperty(`--${tagName}-bottom-margin`, `${bottomMargin}px`);
            rootStyle.setProperty(`--${tagName}-text-rgb`, hexToRgb(textColor));
            rootStyle.setProperty(`--${tagName}-text-opacity`, textOpacity);
            rootStyle.setProperty(`--${tagName}-outline-width`, `${outlineWidth}px`);
            rootStyle.setProperty(`--${tagName}-outline-rgb`, hexToRgb(outlineColor));
        }

        document.querySelectorAll('#chat .mes_text').forEach(applyStylesToMessage);
        saveSettings();
    }

    function updateChatWindowOpacity() {
        const opacity = parseInt(controls.chatOpacityInput.value) / 100;
        controls.chatOpacityValue.textContent = controls.chatOpacityInput.value;
        document.documentElement.style.setProperty('--chat-opacity', opacity);
        saveSettings();
    }

    function setupObservers() {
        if (chatObserver) chatObserver.disconnect();
        const chatElement = document.getElementById('chat');
        if (!chatElement) return;

        const pending = new Set();
        let timer = null;

        function scheduleProcess(el) {
            if (!el) return;
            pending.add(el);
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                pending.forEach(x => applyStylesToMessage(x));
                pending.clear();
            }, 100);
        }

        chatObserver = new MutationObserver(mutations => {
            for (const mutation of mutations) {
                if (mutation.type === 'characterData') {
                    const parent = mutation.target.parentNode;
                    const mesTextEl = parent && parent.closest ? parent.closest('.mes_text') : null;
                    if (mesTextEl) scheduleProcess(mesTextEl);
                } else if (mutation.type === 'childList') {
                    for (const node of mutation.addedNodes) {
                        if (node.nodeType === 1) {
                            if (node.classList.contains('mes_text')) {
                                scheduleProcess(node);
                            } else if (node.querySelectorAll) {
                                node.querySelectorAll('.mes_text').forEach(scheduleProcess);
                            }
                        }
                    }
                }
            }
        });
        chatObserver.observe(chatElement, { childList: true, subtree: true, characterData: true });
        console.log("チャット監視オブザーバーをセットアップしました。");
    }

    function saveSettings() {
        const settings = {
            tags: {},
            chatWindowOpacity: parseFloat(controls.chatOpacityInput.value) / 100,
            panelMinimized: panel.classList.contains("hidden"),
            activeTab: tabButtons.querySelector(".tab-button.active")?.dataset.tab || "p",
            layoutMode: currentLayoutMode,
        };
        Object.keys(TAG_CONFIG).forEach(tagName => {
            const t = controls[tagName];
            settings.tags[tagName] = {
                enabled: t.enabledCheckbox.checked,
                fontSize: parseInt(t.fontSizeInput.value),
                fontWeight: parseInt(t.fontWeightInput.value),
                lineHeight: parseFloat(t.lineHeightInput.value),
                letterSpacing: parseFloat(t.letterSpacingInput.value),
                bottomMargin: parseInt(t.bottomMarginInput.value),
                textColor: t.textColorInput.value,
                outlineColor: t.outlineColorInput.value,
                outlineWidth: parseFloat(t.outlineWidthInput.value),
                textOpacity: parseFloat(t.textOpacityInput.value) / 100,
            };
        });

        const context = getSTContext();
        if (context && context.extensionSettings) {
            context.extensionSettings[MODULE_NAME] = settings;
            if (typeof context.saveSettingsDebounced === 'function') {
                context.saveSettingsDebounced();
            }
        } else {
            localStorage.setItem(OLD_STORAGE_KEY, JSON.stringify(settings));
        }
    }

    function restoreSettings() {
        const context = getSTContext();
        let settings = context && context.extensionSettings ? context.extensionSettings[MODULE_NAME] : null;

        if (!settings) {
            const oldSaved = localStorage.getItem(OLD_STORAGE_KEY);
            if (oldSaved) {
                try {
                    settings = JSON.parse(oldSaved);
                    if (context && context.extensionSettings) {
                        context.extensionSettings[MODULE_NAME] = settings;
                        if (typeof context.saveSettingsDebounced === 'function') {
                            context.saveSettingsDebounced();
                        }
                        localStorage.removeItem(OLD_STORAGE_KEY);
                        console.log('[Text Styling] localStorage から extensionSettings に移行しました。');
                    }
                } catch (e) {
                    console.error('[Text Styling] 旧データの移行に失敗しました:', e);
                }
            }
        }

        if (settings) {
            try {
                Object.keys(TAG_CONFIG).forEach(tagName => {
                    const savedTag = settings.tags?.[tagName] || {};
                    const defaultTag = TAG_CONFIG[tagName].defaults;
                    const tagControls = controls[tagName];
                    tagControls.enabledCheckbox.checked = savedTag.enabled ?? defaultTag.enabled;
                    tagControls.fontSizeInput.value = savedTag.fontSize ?? defaultTag.fontSize;
                    tagControls.fontWeightInput.value = savedTag.fontWeight ?? defaultTag.fontWeight;
                    tagControls.lineHeightInput.value = savedTag.lineHeight ?? defaultTag.lineHeight;
                    tagControls.letterSpacingInput.value = savedTag.letterSpacing ?? defaultTag.letterSpacing;
                    tagControls.bottomMarginInput.value = savedTag.bottomMargin ?? defaultTag.bottomMargin;
                    tagControls.textColorInput.value = savedTag.textColor ?? defaultTag.textColor;
                    tagControls.outlineColorInput.value = savedTag.outlineColor ?? defaultTag.outlineColor;
                    tagControls.outlineWidthInput.value = savedTag.outlineWidth ?? defaultTag.outlineWidth;
                    tagControls.textOpacityInput.value = Math.round((savedTag.textOpacity ?? defaultTag.textOpacity) * 100);
                });
                controls.chatOpacityInput.value = Math.round((settings.chatWindowOpacity ?? OTHER_DEFAULTS.chatWindowOpacity) * 100);
                if (settings.panelMinimized) {
                    panel.classList.add('hidden');
                }
                setActiveTab(settings.activeTab || OTHER_DEFAULTS.activeTab);

                // レイアウトモードの復元
                const savedMode = settings.layoutMode || OTHER_DEFAULTS.layoutMode;
                currentLayoutMode = LAYOUT_MODES.includes(savedMode) ? savedMode : 'center';
            } catch (e) {
                console.error('設定復元エラー:', e);
                setDefaultSettings();
            }
        } else {
            setDefaultSettings();
        }

        const originalSave = saveSettings;
        saveSettings = () => {};
        Object.keys(TAG_CONFIG).forEach(tagName => updateStyleAndAllMessages(tagName));
        updateChatWindowOpacity();
        document.querySelectorAll('#chat .mes_text').forEach(applyStylesToMessage);
        saveSettings = originalSave;
    }

    function setDefaultSettings() {
        Object.keys(TAG_CONFIG).forEach(tagName => {
            const defaults = TAG_CONFIG[tagName].defaults;
            const tagControls = controls[tagName];
            tagControls.enabledCheckbox.checked = defaults.enabled;
            Object.keys(defaults).forEach(key => {
                if (key !== "enabled") {
                    const input = tagControls[key + "Input"] || tagControls[key];
                    if (input) {
                        if (key.includes("Color")) {
                            input.value = defaults[key];
                        } else if (key === "textOpacity") {
                            input.value = defaults[key] * 100;
                        } else {
                            input.value = defaults[key];
                        }
                    }
                }
            });
        });

        controls.chatOpacityInput.value = Math.round(OTHER_DEFAULTS.chatWindowOpacity * 100);
        panel.classList.remove('hidden');
        setActiveTab(OTHER_DEFAULTS.activeTab);
        currentLayoutMode = OTHER_DEFAULTS.layoutMode;

        const originalSave = saveSettings;
        saveSettings = () => {};
        Object.keys(TAG_CONFIG).forEach(tagName => updateStyleAndAllMessages(tagName));
        updateChatWindowOpacity();
        saveSettings = originalSave;
    }

    // ============================================================
    // ★ レイアウト適用関数
    // ============================================================
    function applyCenterLayout() {
        const sheld = document.getElementById('sheld');
        if (!sheld) return;

        // ★ image-display.js の idp-chat-explicit を強制除去
        //   （過去のドラッグ/リサイズで保存された px 幅を無効化）
        sheld.classList.remove('idp-chat-explicit', 'idp-chat-maximized');
        sheld.style.removeProperty('--idp-chat-left');
        sheld.style.removeProperty('--idp-chat-top');
        sheld.style.removeProperty('--idp-chat-width');
        sheld.style.removeProperty('--idp-chat-height');
        sheld.style.removeProperty('--idp-form-max-width');

        // ★ !important 付きで設定（image-display.js の CSS !important に勝つため）
        sheld.style.setProperty('resize', 'none', 'important');
        sheld.style.setProperty('inset', '3.5vh 0px 60px 25vw', 'important');
        sheld.style.setProperty('height', '100vh', 'important');
        sheld.style.setProperty('width', '50vw', 'important');
        sheld.style.setProperty('margin', 'unset', 'important');

        try {
            if (window.ImageDisplayExtension?.applyMaximizeMode) {
                window.ImageDisplayExtension.applyMaximizeMode();
                console.log('[Text Styling] レイアウト: 中央（画像フル）');
            }
        } catch (e) {
            console.warn('[Text Styling] Image Display 連携エラー（中央）:', e);
        }
    }

    function applySplitLayout() {
        const sheld = document.getElementById('sheld');
        if (!sheld) return;

        // ★ idp-chat-explicit を強制除去
        sheld.classList.remove('idp-chat-explicit', 'idp-chat-maximized');
        sheld.style.removeProperty('--idp-chat-left');
        sheld.style.removeProperty('--idp-chat-top');
        sheld.style.removeProperty('--idp-chat-width');
        sheld.style.removeProperty('--idp-chat-height');
        sheld.style.removeProperty('--idp-form-max-width');

        sheld.style.setProperty('resize', 'none', 'important');
        sheld.style.setProperty('inset', '3.5vh 0px 60px 50vw', 'important');
        sheld.style.setProperty('height', '100vh', 'important');
        sheld.style.setProperty('width', '50vw', 'important');
        sheld.style.setProperty('margin', 'unset', 'important');

        try {
            if (window.ImageDisplayExtension?.applyHalfMaximizeMode) {
                window.ImageDisplayExtension.applyHalfMaximizeMode();
                console.log('[Text Styling] レイアウト: 左右（テキスト右、画像左）');
            }
        } catch (e) {
            console.warn('[Text Styling] Image Display 連携エラー（左右）:', e);
        }
    }

    // ★ 手動モード: チャットウィンドウは自由にドラッグ・リサイズ可能
    //   image-display.js の idp-chat-explicit モード（--idp-chat-* 変数制御）に任せる。
    //   inline の inset/width/height を除去しないと、ドラッグ/リサイズが効かない。
    function applyManualLayout() {
        const sheld = document.getElementById('sheld');
        if (sheld) {
            // ★ inline 固定をすべて除去
            //   （image-display.js が --idp-chat-left/top/width/height で制御できるように）
            sheld.style.removeProperty('resize');
            sheld.style.removeProperty('inset');
            sheld.style.removeProperty('width');
            sheld.style.removeProperty('height');
            sheld.style.removeProperty('margin');
        }

        try {
            // ① chatPreState を初期化 + idp-chat-explicit クラス付与
            //    （chatPreState が null でも現在位置から初期化される）
            if (typeof window.ImageDisplayExtension?.ensureChatExplicitPosition === 'function') {
                window.ImageDisplayExtension.ensureChatExplicitPosition();
            }
            // ② chatCurrentMode を 'normal' にし、--idp-chat-* 変数を反映
            //    （chatPreState が初期化済みなので applyChatNormalState が動く）
            if (typeof window.ImageDisplayExtension?.applyNormalMode === 'function') {
                window.ImageDisplayExtension.applyNormalMode();
            }
            console.log('[Text Styling] レイアウト: 手動（画像位置・サイズを手動設定）');
        } catch (e) {
            console.warn('[Text Styling] Image Display 連携エラー（手動）:', e);
        }
    }

    /**
     * ★ レイアウトモードを設定し、ボタンのテキストも同期する。
     */
    function setLayoutMode(mode, options = {}) {
        const prevMode = currentLayoutMode;

        if (!LAYOUT_MODES.includes(mode)) mode = 'center';
        currentLayoutMode = mode;

        // ★ 手動モードから抜けるとき、カスタムウィンドウを閉じる
        if (prevMode === 'manual' && currentLayoutMode !== 'manual') {
            try {
                if (window.ImageDisplayExtension?.closeCustomWindow) {
                    window.ImageDisplayExtension.closeCustomWindow();
                    console.log('[Text Styling] 手動モードを抜けるため、カスタムウィンドウを閉じました');
                }
            } catch (e) {
                console.warn('[Text Styling] closeCustomWindow エラー:', e);
            }
        }

        // ボタンテキストの更新
        const toggleBtn = document.getElementById('center-button');
        if (toggleBtn) {
            switch (currentLayoutMode) {
                case 'center':
                    toggleBtn.textContent = _t('ts.layout.center', '中央');
                    toggleBtn.title = _t('ts.layout.toggle.center_title', 'クリックで「左右」に切替');
                    break;
                case 'split':
                    toggleBtn.textContent = _t('ts.layout.split', '左右');
                    toggleBtn.title = _t('ts.layout.toggle.split_title', 'クリックで「手動」に切替');
                    break;
                case 'manual':
                    toggleBtn.textContent = _t('ts.layout.manual', '手動');
                    toggleBtn.title = _t('ts.layout.toggle.manual_title', 'クリックで「中央」に切替');
                    break;
            }
            console.log(`[Text Styling] ボタンテキスト更新: "${toggleBtn.textContent}" (mode=${currentLayoutMode})`);
        } else {
            console.warn('[Text Styling] center-button が見つかりません');
        }

        // ★ 「位置・サイズの設定」ボタンの表示/非表示
        const manualSettingsBtn = document.getElementById('manual-settings-button');
        if (manualSettingsBtn) {
            if (currentLayoutMode === 'manual') {
                manualSettingsBtn.style.removeProperty('display');
            } else {
                manualSettingsBtn.style.display = 'none';
            }
        }

        // モード別のレイアウト適用
        switch (currentLayoutMode) {
            case 'center':
                applyCenterLayout();
                break;
            case 'split':
                applySplitLayout();
                break;
            case 'manual':
                applyManualLayout();
                break;
        }

        if (!options.skipSave) {
            saveSettings();
        }
    }

    // ★ 3状態をサイクルで切替
    function cycleLayoutMode() {
        const currentIdx = LAYOUT_MODES.indexOf(currentLayoutMode);
        const nextIdx = (currentIdx + 1) % LAYOUT_MODES.length;
        const nextMode = LAYOUT_MODES[nextIdx];
        console.log(`[Text Styling] トグル: ${currentLayoutMode} → ${nextMode}`);
        setLayoutMode(nextMode);
    }

    // ============================================================
    // ★ 言語変更時に UI を再翻訳
    // ============================================================
    function retranslateTextStylingUI() {
        // パネルヘッダー
        const hdr = document.getElementById('text-styling-header');
        if (hdr) hdr.textContent = _t('ts.panel_title', 'テキストスタイル設定');

        // T アイコン
        const rb = document.getElementById('restore-panel-button');
        if (rb) rb.title = _t('ts.restore_title', '設定パネルの表示/非表示');

        // タブボタン
        tabButtons.querySelectorAll('.tab-button').forEach(btn => {
            const tag = btn.dataset.tab;
            if (tag) btn.textContent = _t(`ts.tag.${tag}`, TAG_CONFIG[tag]?.label || tag);
        });

        // data-ts-i18n 属性を持つ要素を再翻訳
        panel.querySelectorAll('[data-ts-i18n]').forEach(el => {
            const key = el.getAttribute('data-ts-i18n');
            const fb = el.textContent;
            el.textContent = _t(key, fb);
        });

        // レイアウト切替ボタン
        const toggleBtn = document.getElementById('center-button');
        if (toggleBtn) {
            switch (currentLayoutMode) {
                case 'center':
                    toggleBtn.textContent = _t('ts.layout.center', '中央');
                    toggleBtn.title = _t('ts.layout.toggle.center_title', 'クリックで「左右」に切替');
                    break;
                case 'split':
                    toggleBtn.textContent = _t('ts.layout.split', '左右');
                    toggleBtn.title = _t('ts.layout.toggle.split_title', 'クリックで「手動」に切替');
                    break;
                case 'manual':
                    toggleBtn.textContent = _t('ts.layout.manual', '手動');
                    toggleBtn.title = _t('ts.layout.toggle.manual_title', 'クリックで「中央」に切替');
                    break;
            }
        }

        // サイズ設定ボタン
        const manualBtn = document.getElementById('manual-settings-button');
        if (manualBtn) {
            manualBtn.textContent = _t('ts.manual_settings', 'サイズ設定');
            manualBtn.title = _t('ts.manual_settings_title', '背景画像ウィンドウの位置とサイズを設定');
        }
    }
    
    // --- 初期化処理 ---
    setTimeout(() => {
        console.log('拡張機能の初期化処理を開始');

        const windowControlContainer = document.createElement('div');
        windowControlContainer.id = 'window-control-buttons';
        document.body.appendChild(windowControlContainer);

        // ★ 統合トグルボタン（中央 ⇄ 左右 ⇄ 手動）
        const layoutToggleButton = document.createElement('button');
        layoutToggleButton.id = 'center-button';
        layoutToggleButton.className = 'window-control-button';
        layoutToggleButton.textContent = _t('ts.layout.center', '中央');
        layoutToggleButton.title = _t('ts.layout.toggle.center_title', 'クリックで「左右」に切替');
        windowControlContainer.appendChild(layoutToggleButton);

        // ★ 「位置・サイズの設定」ボタン（手動モード専用）
        //    初期状態は非表示。手動モード時のみ表示する。
        const manualSettingsButton = document.createElement('button');
        manualSettingsButton.id = 'manual-settings-button';
        manualSettingsButton.className = 'window-control-button';
        manualSettingsButton.textContent = _t('ts.manual_settings', 'サイズ設定');
        manualSettingsButton.title = _t('ts.manual_settings_title', '背景画像ウィンドウの位置とサイズを設定');
        manualSettingsButton.style.display = 'none';
        manualSettingsButton.addEventListener('click', (e) => {
            e.stopPropagation();
            try {
                if (window.ImageDisplayExtension?.openCustomWindow) {
                    window.ImageDisplayExtension.openCustomWindow();
                }
            } catch (err) {
                console.warn('[Text Styling] openCustomWindow エラー:', err);
            }
        });
        windowControlContainer.appendChild(manualSettingsButton);

        const sheld = document.getElementById('sheld');
        const sheldheader = document.getElementById('sheldheader');

        // クリックハンドラ: 中央 → 左右 → 手動 → 中央 ...
        layoutToggleButton.addEventListener('click', () => {
            cycleLayoutMode();
        });

        if (sheld && sheldheader) {
            const topLimit = 35;
            sheldheader.addEventListener('mousedown', () => {
                sheld.style.resize = 'both';
                const onMouseUp = () => {
                    requestAnimationFrame(() => {
                        const top = parseFloat(sheld.style.top);
                        if (!isNaN(top) && top < topLimit) {
                            sheld.style.top = `${topLimit}px`;
                        }
                    });
                };
                document.addEventListener('mouseup', onMouseUp, { once: true });
            });
        }

        restoreSettings();
        setupObservers();

        // ★ 保存されたレイアウトモードを適用（保存はしない）
        setLayoutMode(currentLayoutMode, { skipSave: true });
        // ★ ExpI18n のロード完了を待ってから、初回翻訳 + 言語変更リスナー登録
        (function bindI18n(tries = 0) {
            if (window.ExpI18n?.t && window.ExpI18n?.onLanguageChange) {
                try { retranslateTextStylingUI(); } catch (e) { /* ignore */ }
                window.ExpI18n.onLanguageChange(() => {
                    try { retranslateTextStylingUI(); } catch (e) { /* ignore */ }
                });
                return;
            }
            if (tries < 50) setTimeout(() => bindI18n(tries + 1), 200);
        })();

        // ★ ウィンドウリサイズ時にレイアウトを再適用
        //   （4K ⇄ 1920 切替時も 50vw が再計算される）
        let _tsResizeTimer = null;
        window.addEventListener('resize', () => {
            if (_tsResizeTimer) clearTimeout(_tsResizeTimer);
            _tsResizeTimer = setTimeout(() => {
                _tsResizeTimer = null;
                try {
                    setLayoutMode(currentLayoutMode, { skipSave: true });
                } catch (e) {
                    console.warn('[Text Styling] resize 時のレイアウト再適用に失敗:', e);
                }
            }, 150);
        });        
    }, 500);
}

if (document.readyState === 'complete' || document.readyState === 'interactive') {
    initTextStyling();
} else {
    document.addEventListener('DOMContentLoaded', initTextStyling);
}
